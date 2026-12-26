// 学习平台 · 后端服务（Node + Express）
const fs = require('fs');
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const childProcess = require('child_process');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const XLSX = require('xlsx');
const compression = require('compression');  // Gzip压缩
const store = require('./store');

function optionalRequire(name) {
  try { return require(name); }
  catch (e) { return null; }
}
const mammoth = optionalRequire('mammoth');
const { pathToFileURL } = require('url');
let pdfModulePromise = null;

loadEnvFile();
const ds = require('./deepseek');
const PORT = Number(process.env.PORT) || 3001;
// 令牌密钥：优先用 .env 的 JWT_SECRET；没配则自动生成一段强随机密钥并落到 .secret 文件（重启后保持一致），避免使用默认弱密钥
const SECRET = (function () {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET !== 'change-this-to-a-long-random-string-学习平台') return process.env.JWT_SECRET;
  try {
    const f = path.join(__dirname, '.secret');
    if (fs.existsSync(f)) { const s = fs.readFileSync(f, 'utf8').trim(); if (s) return s; }
    const s = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(f, s);
    console.log('已自动生成令牌密钥 .secret（请勿删除/外传）');
    return s;
  } catch (e) { return 'learning-' + crypto.randomBytes(12).toString('hex'); }
})();
const app = express();
// 启用Gzip压缩（优化传输速度）
app.use(compression({
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  },
  level: 6,  // 压缩级别1-9，6是性能与压缩率的平衡点
  threshold: 1024  // 大于1KB的响应才压缩
}));
// 反向代理（nginx）后面取真实客户端 IP：否则登录锁定/审计里所有人都成了 127.0.0.1。
// 默认信任本机回环上的代理；如代理层级不同可用 TRUST_PROXY 覆盖（如 "1" 或具体网段）。
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');
app.disable('x-powered-by');
app.get('/api/health', (req, res) => {
  res.json({ ok: true, at: new Date().toISOString(), port: PORT });
});
// Nginx auth_request 接口：验证用户是否有权访问 /uploads 资源
app.get('/api/auth-check', (req, res) => {
  const originalUri = req.headers['x-original-uri'] || '';
  const tok = readCookie(req, 'zauth') || (req.headers.authorization || '').replace(/^Bearer /, '');
  const uid = verify(tok);
  const user = uid && store.DB.users.find(x => x.id === uid && !x.isDeleted);
  const url = originalUri || '/uploads' + decodeURIComponent(req.path || '');
  if (canAccessUpload(user, url)) {
    return res.status(200).send('OK');
  }
  return res.status(403).send('Forbidden');
});
app.use(express.json({ limit: '12mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // 走 HTTPS 时启用 HSTS（机密内容务必走 HTTPS）；设 DISABLE_HSTS=1 可关闭
  if (process.env.DISABLE_HSTS !== '1' && (req.secure || req.headers['x-forwarded-proto'] === 'https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
});
app.use((req, res, next) => {
  if (hasUnsafeKey(req.body)) return res.status(400).json({ error: '请求数据包含不安全字段' });
  next();
});
// 机密资料保护：/uploads 下的文件必须登录后才能访问（防止未登录直接下载机密 PDF/视频/图片）
app.use('/uploads', uploadsAuth, express.static(path.join(__dirname, 'uploads'), {
  maxAge: '7d',  // 启用7天缓存，提升性能
  immutable: true,  // 标记资源为不可变，浏览器可长期缓存
  etag: true,  // 启用ETag，减少重复传输
  lastModified: true,  // 启用Last-Modified
  setHeaders(res, filePath) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');  // 支持断点续传，视频可快进
    if (isInlineRiskFile(filePath)) res.setHeader('Content-Disposition', 'attachment');
  }
}));
// 静态文件启用缓存
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '7d',  // vendor资源可长期缓存
  etag: true,  // 启用ETag
  lastModified: true,
  setHeaders(res, filePath) {
    // vendor目录下的资源设置更长缓存
    if (filePath.includes('vendor')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }
}));
const loginGuard = new Map();
const MAX_LOGIN_FAILS = Number(process.env.LOGIN_MAX_FAILS || 5);
const LOGIN_LOCK_MS = Number(process.env.LOGIN_LOCK_MINUTES || 10) * 60 * 1000;
// This guard is process-local; multi-process deployments need a shared limiter.
const forceDeleteGuard = new Map();
const FORCE_DELETE_MAX_FAILS = 5;
const FORCE_DELETE_LOCK_MS = 10 * 60 * 1000;

/* ---------- 令牌 ---------- */
function readCookie(req, name) {
  const h = req.headers.cookie || '';
  const m = h.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : '';
}
function setAuthCookie(res, token) {
  res.setHeader('Set-Cookie', 'zauth=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (7 * 24 * 3600));
}
// /uploads 访问鉴权：浏览器加载 img/video/iframe/下载时会自动带上 zauth Cookie；也兼容 ?t=token 与 Bearer
function uploadsAuth(req, res, next) {
  const tok = (req.query && req.query.t) || readCookie(req, 'zauth') || (req.headers.authorization || '').replace(/^Bearer /, '');
  const uid = verify(tok);
  const user = uid && store.DB.users.find(x => x.id === uid && !x.isDeleted);
  const url = '/uploads' + decodeURIComponent(req.path || '');
  if (canAccessUpload(user, url)) return next();
  return res.status(403).send('请先登录后再访问该文件');
}
function sign(uid) {
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 7;
  const payload = uid + '.' + exp;
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
  return Buffer.from(payload + '.' + sig).toString('base64');
}
function verify(token) {
  try {
    const s = Buffer.from(token, 'base64').toString();
    const [uid, exp, sig] = s.split('.');
    const good = crypto.createHmac('sha256', SECRET).update(uid + '.' + exp).digest('hex');
    if (!safeEqualHex(sig, good) || Date.now() > +exp) return null;
    return uid;
  } catch (e) { return null; }
}
function sameUploadUrl(a, b) {
  a = String(a || '').split('?')[0];
  b = String(b || '').split('?')[0];
  return a && b && a === b;
}
function materialFileUrls(mat) {
  const f = (mat && mat.file) || {}, c = (mat && mat.cover) || {};
  return [f.url, f.previewUrl, c.url].filter(Boolean);
}
function projectMaterialIdsForUser(db, user) {
  const ids = new Set();
  activeRows(db.maps || []).filter(m => projectVisibleForUser(db, m, user)).forEach(m => {
    (m.materialIds || []).forEach(id => ids.add(id));
    (m.stages || []).forEach(st => {
      (st.materialIds || []).forEach(id => ids.add(id));
      (st.packageIds || []).forEach(pid => {
        const p = (db.packages || []).find(x => x.id === pid && !x.isDeleted);
        (p && p.items || []).forEach(it => { if (it.type !== '试题') ids.add(it.ref); });
      });
    });
  });
  activeRows(db.projects || []).filter(p => projectVisibleForUser(db, p, user)).forEach(p => {
    (p.stages || []).forEach(st => (st.materialIds || []).forEach(id => ids.add(id)));
  });
  return ids;
}
function learningMapMaterialIdsForUser(db, user) {
  const ids = new Set();
  activeRows(db.learningMaps || []).filter(lm => lm.published !== false && learningMapVisibleForUser(lm, user)).forEach(lm => {
    (lm.stages || []).forEach(st => (st.days || []).forEach(day => {
      (day.materialIds || []).forEach(id => ids.add(id));
      (day.toolIds || []).forEach(id => ids.add(id));
    }));
  });
  return ids;
}
function sharedUploadUrl(db, url) {
  if ((db.users || []).some(u => sameUploadUrl(u.avatarUrl, url))) return true;
  return (db.companyProfile || []).some(c => {
    const urls = [];
    (c.carousel || []).forEach(x => urls.push(x.img));
    (c.benchmarks || []).forEach(x => { urls.push(x.img); (x.storyImgs || []).forEach(y => urls.push(y)); });
    (c.stories || []).forEach(x => urls.push(x.img));
    (c.photos || []).forEach(x => urls.push(x.img));
    return urls.some(x => sameUploadUrl(x, url));
  });
}
function canAccessUpload(user, url) {
  const db = store.DB;
  if (!user || user.isDeleted) return false;
  if (user.role !== 'student') return true;
  if (sharedUploadUrl(db, url)) return true;
  const directIds = projectMaterialIdsForUser(db, user);
  const lmapIds = learningMapMaterialIdsForUser(db, user);
  const dept = studentDepartment(user);
  const visibleMaterial = activeRows(db.materials || []).some(m => {
    const visible = m.published !== false && (m.board === dept || m.board === '通用' || directIds.has(m.id) || lmapIds.has(m.id));
    return visible && materialFileUrls(m).some(u => sameUploadUrl(u, url));
  });
  if (visibleMaterial) return true;
  return activeRows(db.homeworkSubmissions || []).some(s => {
    return s.userId === user.id && (sameUploadUrl(s.url, url) || sameUploadUrl(s.fileSnapshot && s.fileSnapshot.url, url));
  });
}
function auth(req, res, next) {
  const uid = verify((req.headers.authorization || '').replace(/^Bearer /, ''));
  const u = uid && store.DB.users.find(x => x.id === uid && !x.isDeleted);
  if (!u) return res.status(401).json({ error: '未登录或账号已失效' });
  req.user = u;
  next();
  return;
  if (!u) return res.status(401).json({ error: '未登录或登录已过期' });
  // 已取消"首次登录强制修改密码"的拦截
  req.user = u; next();
}
function staff(req, res, next) { if (req.user.role === 'student') return res.status(403).json({ error: '需要管理员权限' }); next(); }
function superOnly(req, res, next) { if (req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可操作' }); next(); }
function pub(u) { return { id: u.id, account: u.account, jobNo: u.jobNo, name: u.name, role: u.role, tier: u.tier || (u.role === 'super' ? 1 : (u.role === 'admin' ? 2 : 0)), adminId: u.adminId, parentId: u.parentId, studentProfileId: u.studentProfileId || '', linkedStaffId: u.linkedStaffId || '', department: u.department || '', subDepartment: u.subDepartment || '', nickname: u.nickname || '', career: u.career || '', jobLevel: u.jobLevel || '', warzone: u.warzone || '', phone: u.phone || '', avatarId: u.avatarId || '', avatarUrl: u.avatarUrl || '', dingUserId: u.dingUserId || '', dingUnionId: u.dingUnionId || '', dingCorpId: u.dingCorpId || '', mokaUuid: u.mokaUuid || '', mokaDepartmentId: u.mokaDepartmentId || '', departmentPath: u.departmentPath || '', mokaPositionId: u.mokaPositionId || '', mokaJobLevelId: u.mokaJobLevelId || '', leaderEmployeeNo: u.leaderEmployeeNo || '', employmentStatus: u.employmentStatus || '', source: u.source || '', usageSeconds: u.usageSeconds || 0, cultureFloor: u.cultureFloor || 0, towerFloors: u.towerFloors || {}, mustChangePwd: !!u.mustChangePwd, onboardingDone: u.onboardingDone !== false, isDeleted: !!u.isDeleted }; }
function pubSuper(u) { return Object.assign(pub(u), { passwordChangedAt: u.passwordChangedAt || '' }); }
function pruneWrongs(db) {
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  const before = (db.wrongs || []).length;
  db.wrongs = (db.wrongs || []).filter(w => {
    if (!w.mastered) return true;
    const t = Date.parse(w.masteredDate || w.lastDate || '') || 0;
    return t >= cutoff;
  });
  return before !== db.wrongs.length;
}
function audit(req, action, target, detail) { try { store.audit(req.user, action, target, detail); } catch (e) { console.error('审计日志写入失败', e.message); } }
function loginKey(req, account) { return (req.ip || req.socket.remoteAddress || 'local') + '|' + String(account || '').trim().toLowerCase(); }
function loginBlocked(req, account) {
  const key = loginKey(req, account), row = loginGuard.get(key);
  if (!row || !row.lockUntil || Date.now() > row.lockUntil) return null;
  return Math.ceil((row.lockUntil - Date.now()) / 60000);
}
function recordLoginFail(req, account) {
  const key = loginKey(req, account), row = loginGuard.get(key) || { fails: 0, lockUntil: 0 };
  row.fails++;
  if (row.fails >= MAX_LOGIN_FAILS) row.lockUntil = Date.now() + LOGIN_LOCK_MS;
  loginGuard.set(key, row);
}
function recordLoginSuccess(req, account) { loginGuard.delete(loginKey(req, account)); }
function forceDeleteBlocked(userId) {
  const row = forceDeleteGuard.get(userId), now = Date.now();
  if (!row) return 0;
  if (row.lockUntil && now < row.lockUntil) return Math.ceil((row.lockUntil - now) / 1000);
  if ((row.lockUntil && now >= row.lockUntil) || now - row.startedAt >= FORCE_DELETE_LOCK_MS) forceDeleteGuard.delete(userId);
  return 0;
}
function recordForceDeleteFailure(userId) {
  const now = Date.now(), row = forceDeleteGuard.get(userId) || { fails: 0, startedAt: now, lockUntil: 0 };
  row.fails++;
  if (row.fails >= FORCE_DELETE_MAX_FAILS) row.lockUntil = now + FORCE_DELETE_LOCK_MS;
  forceDeleteGuard.set(userId, row);
}
function dirStats(dir) {
  const out = { exists: fs.existsSync(dir), files: 0, bytes: 0 };
  if (!out.exists) return out;
  const walk = d => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name), st = fs.statSync(p);
      if (st.isDirectory()) walk(p); else { out.files++; out.bytes += st.size; }
    }
  };
  try { walk(dir); } catch (e) { out.error = e.message; }
  return out;
}
function fileState(file) {
  try {
    const st = fs.statSync(file);
    return { exists: true, bytes: st.size, updatedAt: st.mtime.toISOString() };
  } catch (e) {
    return { exists: false };
  }
}
function opsHealth() {
  const info = store.info();
  const sqliteFile = path.join(__dirname, 'data.sqlite');
  const uploadsDir = path.join(__dirname, 'uploads');
  const backupsDir = path.join(__dirname, 'backups');
  const backupDirs = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).filter(n => {
    try { return fs.statSync(path.join(backupsDir, n)).isDirectory(); } catch (e) { return false; }
  }) : [];
  return {
    ok: true,
    at: new Date().toISOString(),
    port: PORT,
    storage: {
      engine: info.engine,
      file: info.file,
      sqlite: fileState(sqliteFile),
      wal: fileState(sqliteFile + '-wal'),
      shm: fileState(sqliteFile + '-shm')
    },
    uploads: dirStats(uploadsDir),
    backups: { dir: backupsDir, count: backupDirs.length, latest: backupDirs.sort().slice(-1)[0] || '' },
    officePreview: { libreOffice: !!findSoffice() },
    node: process.version
  };
}
function loadEnvFile() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  String(fs.readFileSync(file, 'utf8')).split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m || process.env[m[1]]) return;
    let v = m[2];
    const q = v.match(/^(['"])([\s\S]*)\1\s*(?:#.*)?$/); // 带引号的值：取引号内内容，忽略后面的注释
    if (q) v = q[2];
    else v = v.replace(/\s+#.*$/, '').trim();           // 不带引号：去掉行内 “ # 注释”，并去除首尾空格
    process.env[m[1]] = v;
  });
}
function hasUnsafeKey(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasUnsafeKey);
  return Object.keys(value).some(k => k === '__proto__' || k === 'prototype' || k === 'constructor' || hasUnsafeKey(value[k]));
}
function safeEqualHex(a, b) {
  if (!/^[a-f0-9]+$/i.test(String(a || '')) || !/^[a-f0-9]+$/i.test(String(b || ''))) return false;
  const aa = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function isInlineRiskFile(filePath) {
  return ['.html', '.htm', '.svg', '.xml', '.js', '.mjs', '.css'].includes(path.extname(filePath || '').toLowerCase());
}
function activeRows(rows) { return (rows || []).filter(x => !x.isDeleted); }
function isLearnerRecord(u) { return !!(u && !u.isDeleted && ['student', 'admin', 'super'].includes(u.role)); }
function sameIdList(a, b) {
  return JSON.stringify((a || []).slice().sort()) === JSON.stringify((b || []).slice().sort());
}
function recordUsageCount(db, coll, id) {
  if (!id) return 0;
  if (coll === 'materials') {
    return (db.materialProgress || []).filter(p => p.materialId === id).length +
      (db.notes || []).filter(n => n.materialId === id).length +
      (db.maps || []).filter(m => taskHasTargetLearners(db, m) && ((m.materialIds || []).includes(id) || (m.stages || []).some(s => (s.materialIds || []).includes(id)))).length +
      (db.packages || []).filter(p => (p.items || []).some(it => it.ref === id) && recordUsageCount(db, 'packages', p.id) > 0).length;
  }
  if (coll === 'quizzes') {
    return (db.submissions || []).filter(s => s.quizId === id).length +
      (db.exams || []).filter(e => e.quizId === id).length +
      (db.wrongs || []).filter(w => w.quizId === id).length +
      (db.maps || []).filter(m => taskHasTargetLearners(db, m) && ((m.quizIds || []).includes(id) || (m.stages || []).some(s => (s.quizIds || []).includes(id)))).length +
      (db.packages || []).filter(p => (p.items || []).some(it => it.ref === id) && recordUsageCount(db, 'packages', p.id) > 0).length;
  }
  if (coll === 'packages') {
    return (db.progress || []).filter(p => p.pkgId === id).length +
      (db.materialProgress || []).filter(p => p.pkgId === id).length +
      (db.maps || []).filter(m => (m.packageIds || []).includes(id) || (m.stages || []).some(s => (s.packageIds || []).includes(id))).length;
  }
  if (coll === 'maps') {
    const m = (db.maps || []).find(x => x.id === id);
    return m ? (taskTargetLearnerIds(db, m).length + (db.taskReports || []).filter(r => r.taskId === id).length) : 0;
  }
  if (coll === 'learningMaps') {
    const lm = (db.learningMaps || []).find(x => x.id === id);
    return lm && lm.published ? 1 : 0;
  }
  if (coll === 'projects') {
    const p = (db.projects || []).find(x => x.id === id);
    return p ? (p.assignedTo || []).length : 0;
  }
  return 0;
}
function cascadeDeleteLearningRecords(db, coll, row) {
  // 深度收集节点引用的课程、试卷、课包资源（兼容 stages[].days[] 结构）
  const collectRes = (node, mat, quiz, pkg) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(n => collectRes(n, mat, quiz, pkg)); return; }
    (node.materialIds || []).forEach(id => mat.add(id));
    (node.quizIds || []).forEach(id => quiz.add(id));
    (node.packageIds || []).forEach(id => pkg.add(id));
    Object.keys(node).forEach(k => { const v = node[k]; if (v && typeof v === 'object') collectRes(v, mat, quiz, pkg); });
  };
  const matSet = new Set(), quizSet = new Set(), pkgSet = new Set();
  collectRes(row, matSet, quizSet, pkgSet);
  // 其它幸存的地图/项目仍在引用的资源要保留，避免误删共享资源的学习记录
  const otherMat = new Set(), otherQuiz = new Set(), otherPkg = new Set();
  ['maps', 'learningMaps', 'projects'].forEach(c => {
    (db[c] || []).forEach(other => { if (c === coll && other.id === row.id) return; collectRes(other, otherMat, otherQuiz, otherPkg); });
  });
  const exMat = new Set([...matSet].filter(id => !otherMat.has(id)));
  const exQuiz = new Set([...quizSet].filter(id => !otherQuiz.has(id)));
  const exPkg = new Set([...pkgSet].filter(id => !otherPkg.has(id)));
  // 学习进度、课件进度、笔记、错题、考试记录、提交、证书 —— 清除本地图独有资源的学习记录
  db.progress = (db.progress || []).filter(p => !exPkg.has(p.pkgId));
  db.materialProgress = (db.materialProgress || []).filter(p => !(exMat.has(p.materialId) || exPkg.has(p.pkgId)));
  db.notes = (db.notes || []).filter(n => !exMat.has(n.materialId));
  db.wrongs = (db.wrongs || []).filter(w => !exQuiz.has(w.quizId));
  db.submissions = (db.submissions || []).filter(s => !exQuiz.has(s.quizId));
  db.exams = (db.exams || []).filter(e => !exQuiz.has(e.quizId));
  db.certificates = (db.certificates || []).filter(c => c.mapId !== row.id);
  db.taskReports = (db.taskReports || []).filter(r => r.taskId !== row.id);
}
function protectedChange(coll, oldObj, obj) {
  if (!oldObj) return false;
  const allowed = {
    materials: ['published', 'featured', 'order', 'sort', 'updatedAt', 'version', 'lockedAt', 'lockedBy'],
    quizzes: ['published', 'updatedAt', 'version', 'lockedAt', 'lockedBy'],
    packages: ['published', 'featured', 'order', 'sort', 'updatedAt', 'version', 'lockedAt', 'lockedBy'],
    maps: ['published', 'assignedTo', 'endDate', 'updatedAt', 'version', 'lockedAt', 'lockedBy'],
    learningMaps: ['published', 'updatedAt', 'version', 'lockedAt', 'lockedBy'],
    projects: ['published', 'assignedTo', 'endDate', 'updatedAt', 'version', 'lockedAt', 'lockedBy']
  }[coll];
  if (!allowed) return false;
  const keys = new Set(Object.keys(oldObj).concat(Object.keys(obj)).filter(k => k !== 'id'));
  for (const k of keys) {
    if (allowed.includes(k)) continue;
    if (JSON.stringify(oldObj[k] === undefined ? null : oldObj[k]) !== JSON.stringify(obj[k] === undefined ? null : obj[k])) return true;
  }
  return false;
}
function protectPublishedRecord(db, coll, oldObj, obj, user) {
  if (!oldObj) {
    obj.version = obj.version || 1;
    if (obj.published) { obj.lockedAt = obj.lockedAt || new Date().toISOString(); obj.lockedBy = obj.lockedBy || (user && user.id); }
    return null;
  }
  obj.version = oldObj.version || obj.version || 1;
  const used = recordUsageCount(db, coll, oldObj.id);
  if (used > 0) {
    obj.lockedAt = oldObj.lockedAt || new Date().toISOString();
    obj.lockedBy = oldObj.lockedBy || (user && user.id);
    if (protectedChange(coll, oldObj, obj)) return '该内容已有学习/考试/分配记录，不能直接改核心结构；请复制为新版本后再发布。';
  }
  return null;
}
function loginMatch(u, account) {
  const a = String(account || '').trim();
  return !!(a && u && !u.isDeleted && u.jobNo === a);
}
function findLoginUser(account) {
  const a = String(account || '').trim();
  if (!a) return null;
  const users = activeRows(store.DB.users || []);
  return users.find(u => u.jobNo === a) || null;
}
function issueLogin(res, user, source) {
  const token = sign(user.id);
  setAuthCookie(res, token);
  try { store.audit(user, '登录', '系统', source || '账号登录成功'); } catch (e) {}
  return { token, user: pub(user) };
}
function dingConfig() {
  return {
    enabled: !!(process.env.DINGTALK_APP_KEY && process.env.DINGTALK_APP_SECRET && process.env.DINGTALK_CORP_ID),
    appKey: process.env.DINGTALK_APP_KEY || '',
    appSecret: process.env.DINGTALK_APP_SECRET || '',
    corpId: process.env.DINGTALK_CORP_ID || ''
  };
}
function httpJson(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? require('https') : require('http');
    const req = mod.request(u, Object.assign({ method: 'GET', headers: {} }, opts || {}), res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let json = {};
        try { json = body ? JSON.parse(body) : {}; } catch (e) { return reject(new Error('钉钉返回非 JSON：' + body.slice(0, 120))); }
        if (res.statusCode >= 400) return reject(new Error(json.message || json.errmsg || ('钉钉接口失败 ' + res.statusCode)));
        resolve(json);
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('钉钉接口超时')));
    if (opts && opts.body) req.write(opts.body);
    req.end();
  });
}
async function dingAccessToken() {
  const cfg = dingConfig();
  if (!cfg.enabled) throw new Error('钉钉配置未完成');
  const r = await httpJson('https://oapi.dingtalk.com/gettoken?appkey=' + encodeURIComponent(cfg.appKey) + '&appsecret=' + encodeURIComponent(cfg.appSecret));
  const token = r.access_token || r.accessToken;
  if (!token) throw new Error(r.errmsg || '未获取到钉钉 access_token');
  return token;
}
async function dingUserByCode(code) {
  const token = await dingAccessToken();
  const basic = await httpJson('https://oapi.dingtalk.com/topapi/v2/user/getuserinfo?access_token=' + encodeURIComponent(token), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code })
  });
  const result = basic.result || {};
  const userid = result.userid || basic.userid || basic.userId;
  if (!userid) throw new Error(basic.errmsg || '未获取到钉钉用户 ID');
  let detail = {};
  try {
    const full = await httpJson('https://oapi.dingtalk.com/topapi/v2/user/get?access_token=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userid, language: 'zh_CN' })
    });
    detail = full.result || {};
  } catch (e) {
    detail = {};
  }
  return {
    userid,
    unionid: detail.unionid || result.unionid || '',
    name: detail.name || result.name || '',
    mobile: detail.mobile || '',
    jobNumber: detail.job_number || detail.jobNumber || '',
    avatar: detail.avatar || ''
  };
}
function findDingUser(db, ding) {
  const users = activeRows(db.users || []);
  const cfg = dingConfig();
  const byUnion = ding.unionid && users.find(u => u.dingUnionId === ding.unionid);
  if (byUnion) return byUnion;
  const byUserId = ding.userid && users.find(u => u.dingUserId === ding.userid && (!u.dingCorpId || u.dingCorpId === cfg.corpId));
  if (byUserId) return byUserId;
  const byJob = ding.jobNumber && users.filter(u => String(u.jobNo || '') === String(ding.jobNumber));
  if (byJob && byJob.length === 1) return byJob[0];
  const mobile = String(ding.mobile || '').replace(/\s+/g, '');
  const byMobile = mobile && users.filter(u => String(u.phone || '').replace(/\s+/g, '') === mobile);
  if (byMobile && byMobile.length === 1) return byMobile[0];
  return null;
}
function maskMobile(v) {
  return String(v || '').replace(/^(\d{3})\d{4}(\d+)/, '$1****$2');
}
function bindDingUser(user, ding) {
  const cfg = dingConfig(), changes = {};
  function set(k, v) { if (v && String(user[k] || '') !== String(v)) { changes[k] = { from: user[k] || '', to: v }; user[k] = v; } }
  set('dingUserId', ding.userid);
  set('dingUnionId', ding.unionid);
  set('dingCorpId', cfg.corpId);
  set('dingMobile', ding.mobile);
  if (!user.phone && ding.mobile) set('phone', String(ding.mobile).replace(/\s+/g, ''));
  if (!user.jobNo && ding.jobNumber) set('jobNo', ding.jobNumber);
  if (!user.avatarUrl && ding.avatar) set('avatarUrl', ding.avatar);
  if (Object.keys(changes).length) {
    user.dingBindAt = new Date().toISOString();
    user.dingBindHistory = (user.dingBindHistory || []).concat([{ at: user.dingBindAt, corpId: cfg.corpId, changes }]).slice(-50);
    store.persist('users');
  }
}
function studentDepartment(user) {
  return user && user.department ? user.department : '通用';
}

function normalizeOrgScope(raw) {
  const scope = raw && typeof raw === 'object' ? raw : {};
  const arr = (...names) => {
    for (const name of names) {
      if (Array.isArray(scope[name])) return scope[name].map(x => String(x || '').trim()).filter(Boolean);
    }
    return [];
  };
  return {
    // New Moka master-data scope. These are the fields that future modules should use.
    departmentIds: arr('departmentIds', 'mokaDepartmentIds'),
    includeChildDepartments: scope.includeChildDepartments !== false,
    positionIds: arr('positionIds', 'mokaPositionIds'),
    positions: arr('positions', 'careers'),
    jobLevelIds: arr('jobLevelIds', 'mokaJobLevelIds'),
    jobLevels: arr('jobLevels'),
    employeeNos: arr('employeeNos', 'jobNos'),
    userIds: arr('userIds', 'assignedTo'),

    // Legacy compatibility. Keep these while old UI pages are migrated.
    departments: arr('departments'),
    subDepartments: arr('subDepartments'),
    careers: arr('careers')
  };
}
function orgChildIdMap(db) {
  const map = new Map();
  for (const n of (db.orgUnits || [])) {
    const id = String(n.mokaDepartmentId || n.id || '').trim();
    const parent = String(n.parentMokaDepartmentId || n.parentId || '').trim();
    if (!id || !parent) continue;
    if (!map.has(parent)) map.set(parent, []);
    map.get(parent).push(id);
  }
  return map;
}
function expandDepartmentIds(db, ids) {
  const out = new Set((ids || []).map(x => String(x || '').trim()).filter(Boolean));
  const children = orgChildIdMap(db);
  const queue = Array.from(out);
  while (queue.length) {
    const id = queue.shift();
    for (const child of (children.get(id) || [])) {
      if (!out.has(child)) { out.add(child); queue.push(child); }
    }
  }
  return out;
}
function valueInList(list, actual) {
  const arr = (list || []).map(x => String(x || '').trim()).filter(Boolean);
  actual = String(actual || '').trim();
  return !arr.length || arr.includes(actual);
}
function userMatchesOrgScope(db, rawScope, user) {
  if (!user || user.isDeleted) return false;
  const scope = normalizeOrgScope(rawScope);
  if (scope.userIds.length && scope.userIds.includes(user.id)) return true;
  if (scope.employeeNos.length && scope.employeeNos.includes(String(user.jobNo || '').trim())) return true;

  if (scope.departmentIds.length) {
    const allowed = scope.includeChildDepartments ? expandDepartmentIds(db, scope.departmentIds) : new Set(scope.departmentIds);
    const userDeptId = String(user.mokaDepartmentId || user.departmentId || '').trim();
    if (!userDeptId || !allowed.has(userDeptId)) return false;
  } else if (!valueInList(scope.departments, user.department)) return false;

  if (!valueInList(scope.subDepartments, user.subDepartment)) return false;
  if (!valueInList(scope.positionIds, user.mokaPositionId || user.positionId)) return false;
  if (!valueInList(scope.positions, user.career || user.position)) return false;
  if (!valueInList(scope.jobLevelIds, user.mokaJobLevelId || user.jobLevelId)) return false;
  if (!valueInList(scope.jobLevels, user.jobLevel)) return false;
  return true;
}
function scopeHasAny(scope) {
  const s = normalizeOrgScope(scope);
  return ['departmentIds', 'positionIds', 'positions', 'jobLevelIds', 'jobLevels', 'employeeNos', 'userIds', 'departments', 'subDepartments', 'careers']
    .some(k => (s[k] || []).length);
}
function resolveScopeUserIds(db, rawScope) {
  return activeRows(db.users || []).filter(isLearnerRecord).filter(u => userMatchesOrgScope(db, rawScope, u)).map(u => u.id);
}
function projectVisibleForUser(db, project, user) {
  if (!project || !user || project.published === false) return false;
  if ((project.assignedTo || []).includes(user.id)) return true;
  return scopeHasAny(project.targetScope) && userMatchesOrgScope(db, project.targetScope, user);
}
function taskTargetLearners(db, task) {
  const ids = new Set(Array.isArray(task && task.assignedTo) ? task.assignedTo : []);
  if (scopeHasAny(task && task.targetScope)) resolveScopeUserIds(db, task.targetScope).forEach(id => ids.add(id));
  return activeRows(db.users || []).filter(u => ids.has(u.id) && isLearnerRecord(u));
}
function taskTargetLearnerIds(db, task) {
  return taskTargetLearners(db, task).map(u => u.id);
}
function taskHasTargetLearners(db, task) {
  return taskTargetLearnerIds(db, task).length > 0;
}

function ensureLearningMapRecord(lm) {
  if (!lm) return lm;
  lm.stages = Array.isArray(lm.stages) ? lm.stages : [];
  lm.jobLevel = lm.jobLevel || '';
  lm.targetScope = normalizeOrgScope(lm.targetScope);
  lm.stages.forEach((st, si) => {
    st.id = st.id || ('st' + crypto.randomBytes(4).toString('hex'));
    st.days = Array.isArray(st.days) ? st.days : [];
    st.days.forEach((day, di) => {
      day.id = day.id || ('day' + crypto.randomBytes(4).toString('hex'));
      day.dayNum = day.dayNum || di + 1;
      day.todayGoals = Array.isArray(day.todayGoals) ? day.todayGoals : [];
      day.evalCriteria = Array.isArray(day.evalCriteria) ? day.evalCriteria : [];
      day.todoList = Array.isArray(day.todoList) ? day.todoList : [];
      day.materialIds = Array.isArray(day.materialIds) ? day.materialIds : [];
      day.quizIds = Array.isArray(day.quizIds) ? day.quizIds : [];
      day.toolIds = Array.isArray(day.toolIds) ? day.toolIds : [];
    });
  });
  return lm;
}
function learningMapVisibleForUser(lm, user) {
  if (!lm || !user) return false;
  ensureLearningMapRecord(lm);
  const scope = lm.targetScope || {};
  if (scopeHasAny(scope)) return userMatchesOrgScope(store.DB, scope, user);
  const same = (target, actual) => {
    target = String(target || '').trim();
    actual = String(actual || '').trim();
    return !target || target === '通用' || target === '閫氱敤' || target === actual;
  };
  if (!same(lm.department, user.department)) return false;
  if (String(lm.subDepartment || '').trim() && String(lm.subDepartment || '').trim() !== String(user.subDepartment || '').trim()) return false;
  if (String(lm.career || '').trim() && String(lm.career || '').trim() !== String(user.career || '').trim()) return false;
  if (String(lm.jobLevel || '').trim() && String(lm.jobLevel || '').trim() !== String(user.jobLevel || '').trim()) return false;
  return true;
}
function learningMapPublishError(lm) {
  ensureLearningMapRecord(lm);
  if (!String((lm && lm.name) || '').trim()) return '请先填写学习地图名称';
  if (!lm.stages.length) return '请至少配置 1 个阶段后再发布';
  let hasMeasurable = false;
  for (let si = 0; si < lm.stages.length; si++) {
    const st = lm.stages[si];
    if (!String(st.name || '').trim()) return `第 ${si + 1} 个阶段还没有名称`;
    if (!st.days.length) return `阶段「${st.name || si + 1}」还没有配置学习天数`;
    for (let di = 0; di < st.days.length; di++) {
      const d = st.days[di];
      const measurable = (d.materialIds || []).length + (d.toolIds || []).length + (d.quizIds || []).length + (String(d.homework || '').trim() ? 1 : 0);
      if (!measurable) return `阶段「${st.name || si + 1}」的 D${di + 1} 没有可计入进度的课程、考试、工具或作业`;
      hasMeasurable = true;
    }
  }
  return hasMeasurable ? '' : '请至少配置 1 个可计入进度的学习内容';
}
function materialPublishError(mat) {
  if (!String((mat && mat.title) || '').trim()) return '请先填写资料标题';
  if (!String((mat && mat.board) || '').trim()) return '请先选择资料板块';
  const hasBody = String((mat && mat.content) || '').trim();
  const hasFile = !!(mat && mat.file && mat.file.url);
  if (!hasBody && !hasFile) return '发布资料前请上传文件或填写文字内容';
  return '';
}
function mapPublishError(mp) {
  if (!String((mp && mp.title) || '').trim()) return '请先填写学习项目名称';
  if ((!Array.isArray(mp.assignedTo) || !mp.assignedTo.length) && !scopeHasAny(mp.targetScope)) return '发布学习项目前请至少选择 1 名学员或设置 Moka 组织范围';
  const stages = Array.isArray(mp.stages) ? mp.stages : [];
  if (!stages.length) return '发布学习项目前请至少配置 1 个阶段';
  const hasItem = stages.some(st => {
    return String(st.content || st.homework || '').trim() ||
      (st.materialIds || []).length || (st.quizIds || []).length || (st.packageIds || []).length;
  });
  return hasItem ? '' : '发布学习项目前请至少配置课程、考试、作业或阶段内容';
}
function projectPublishError(p) {
  if (!String((p && p.name) || '').trim()) return '请先填写项目名称';
  if ((!Array.isArray(p.assignedTo) || !p.assignedTo.length) && !scopeHasAny(p.targetScope)) return '发布学习项目前请至少选择 1 名学员或设置 Moka 组织范围';
  if (!Array.isArray(p.stages) || !p.stages.length) return '发布项目前请至少配置 1 个阶段';
  return '';
}
function publishError(coll, obj) {
  if (!obj || obj.published === false) return '';
  if (coll === 'materials') return materialPublishError(obj);
  if (coll === 'maps') return mapPublishError(obj);
  if (coll === 'projects') return projectPublishError(obj);
  if (coll === 'learningMaps') return learningMapPublishError(obj);
  return '';
}
function assignedPackageIds(db, maps) {
  const ids = new Set();
  (maps || []).forEach(m => {
    (m.packageIds || []).forEach(pid => ids.add(pid));
    (m.stages || []).forEach(s => (s.packageIds || []).forEach(pid => ids.add(pid)));
  });
  return ids;
}
function assignedMaterialIds(db, pkgIds, maps) {
  const ids = new Set();
  (db.packages || []).forEach(p => {
    if (!pkgIds.has(p.id)) return;
    (p.items || []).forEach(it => { if (it.type !== '试题') ids.add(it.ref); });
  });
  (maps || []).forEach(m => {
    (m.materialIds || []).forEach(mid => ids.add(mid));
    (m.stages || []).forEach(s => (s.materialIds || []).forEach(mid => ids.add(mid)));
  });
  return ids;
}
function courseStatsFor(db, materialId) {
  const views = new Set();
  (db.materialProgress || []).forEach(p => { if (p.materialId === materialId) views.add(p.userId + '|' + (p.pkgId || '')); });
  const likes = (db.notes || []).filter(n => n.materialId === materialId && n.liked).length;
  const favorites = (db.notes || []).filter(n => n.materialId === materialId && n.favorite).length;
  return { views: views.size, likes, favorites };
}
function withCourseStats(db, list) {
  return (list || []).map(m => Object.assign({}, m, { stats: courseStatsFor(db, m.id) }));
}
/* ===== 经验积分 / 等级 / 勋章：可在后台「成长成就」配置 ===== */
const DEFAULT_STUDY_XP = 30;   // 完成一个学习组件（课程）默认积分
const DEFAULT_EXAM_XP = 50;    // 完成一份试卷（满分）默认积分，按得分比例折算
const DEFAULT_BOSS_XP = 70;    // 击败答题 Boss 的固定加成
const FALLBACK_LEVELS = [
  { id: 'lv1', level: 1, minXp: 0, title: '见习伙伴' },
  { id: 'lv2', level: 2, minXp: 120, title: '成长新星' },
  { id: 'lv3', level: 3, minXp: 300, title: '进阶达人' },
  { id: 'lv4', level: 4, minXp: 600, title: '通关高手' },
  { id: 'lv5', level: 5, minXp: 1000, title: '学习合伙人' }
];
function getLevelDefs(db) {
  const arr = (db.levelDefs || []).filter(l => l && typeof l.minXp === 'number');
  return (arr.length ? arr : FALLBACK_LEVELS).slice().sort((a, b) => (a.minXp || 0) - (b.minXp || 0));
}
function getBadgeDefs(db) { return (db.badgeDefs || []).filter(b => b && b.enabled !== false); }
function matXpOf(db, matId) { const m = (db.materials || []).find(x => x.id === matId); const v = m ? m.xp : undefined; return (v === 0 ? 0 : (Number(v) || DEFAULT_STUDY_XP)); }
function quizXpOf(db, quizId) { const q = (db.quizzes || []).find(x => x.id === quizId); const v = q ? q.xp : undefined; return (v === 0 ? 0 : (Number(v) || DEFAULT_EXAM_XP)); }
function badgeEarned(b, m) {
  const c = b.cond || {}, v = Number(c.value) || 0;
  switch (c.type) {
    case 'studied': return m.studied >= v;
    case 'defeated': return m.defeated >= v;
    case 'bestPct': return m.bestPct >= v;
    case 'streak': return m.streak >= v;
    case 'completedMaps': return m.completedMaps >= v;
    case 'usageHours': return m.usageHours >= v;
    case 'xp': return m.xp >= v;
    default: return false;
  }
}
function levelFromXp(levels, xp) {
  const sorted = levels.slice().sort((a, b) => (a.minXp || 0) - (b.minXp || 0));
  let idx = 0;
  for (let i = 0; i < sorted.length; i++) { if (xp >= (sorted[i].minXp || 0)) idx = i; else break; }
  const cur = sorted[idx] || { level: 1, minXp: 0, title: '见习伙伴' };
  const next = sorted[idx + 1] || null;
  const prevXp = cur.minXp || 0;
  const nextXp = next ? next.minXp : prevXp;
  const progress = next ? Math.max(0, Math.min(100, Math.round((xp - prevXp) / Math.max(1, next.minXp - prevXp) * 100))) : 100;
  return { level: cur.level || (idx + 1), title: cur.title || '', nextXp, prevXp, progress, isMax: !next };
}
// 兼容旧调用
function levelForXp(xp) { return levelFromXp(FALLBACK_LEVELS, xp).level; }
function titleForXp(xp) { return levelFromXp(FALLBACK_LEVELS, xp).title; }
function streakForDates(dates) {
  const set = new Set(dates.filter(Boolean));
  let d = new Date(), n = 0;
  for (;;) {
    const key = d.toISOString().slice(0, 10);
    if (!set.has(key)) break;
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}
function growthFor(db, user) {
  const progress = db.progress.filter(p => p.userId === user.id);
  const submissions = db.submissions.filter(s => s.userId === user.id);
  const defeatedList = progress.filter(p => p.defeated);
  const defeated = defeatedList.length;
  // 完成的学习资料（按 materialId 去重，避免同一资料在多个学习包里重复计分）
  const doneMats = new Set();
  (db.materialProgress || []).forEach(p => { if (p.userId === user.id && p.completed) doneMats.add(p.materialId); });
  const studied = doneMats.size;
  // 经验积分：每份资料按其配置积分，试卷按得分比例折算其配置积分，击败 Boss 固定加成
  const studyXp = Array.from(doneMats).reduce((s, id) => s + matXpOf(db, id), 0);
  const bossXp = defeated * DEFAULT_BOSS_XP;
  const examXp = submissions.reduce((sum, s) => sum + (s.full ? Math.round((s.score / s.full) * quizXpOf(db, s.quizId)) : 0), 0);
  // 文化爬塔：每个主题按「历史最高楼层 × 每层积分」计入经验（刷新更高楼层才会增加，不重复领取）
  const towerCfg = getTowerConfig(db);
  const towerXp = towerCfg.topics.reduce((s, t) => s + towerFloorOf(user, t) * towerCfg.xpPerFloor, 0);
  const baseXp = studyXp + bossXp + examXp + towerXp;
  const checkins = (db.checkins || []).filter(c => c.userId === user.id);
  const dates = progress.map(p => p.date).concat(submissions.map(s => s.date), checkins.map(c => c.date));
  const streak = streakForDates(dates);
  const bestPct = submissions.reduce((m, s) => Math.max(m, s.full ? Math.round(s.score / s.full * 100) : 0), 0);
  const assignedMaps = db.maps.filter(m => projectVisibleForUser(db, m, user));
  const completedMaps = assignedMaps.filter(m => taskDoneFor(db, user.id, m)).length;
  const usageSeconds = user.usageSeconds || 0;
  const usageHours = usageSeconds / 3600;
  const metrics = { studied, defeated, bestPct, streak, completedMaps, usageHours, xp: baseXp };
  const defs = getBadgeDefs(db).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  const badges = defs.map(b => ({
    id: b.id, icon: b.icon || '🏅', iconUrl: b.iconUrl || '', name: b.name || '勋章',
    desc: b.desc || '', xp: Number(b.xp) || 0, earned: badgeEarned(b, metrics)
  }));
  const badgeXp = badges.reduce((s, b) => s + (b.earned ? b.xp : 0), 0);
  const xp = baseXp + badgeXp;
  const lv = levelFromXp(getLevelDefs(db), xp);
  return {
    userId: user.id,
    name: user.nickname || user.name,
    xp,
    level: lv.level,
    title: lv.title,
    nextXp: lv.nextXp,
    levelProgress: lv.progress,
    levelIsMax: lv.isMax,
    streak,
    studied,
    defeated,
    bestPct,
    completedMaps,
    usageSeconds,
    badges,
    certificateReady: completedMaps > 0
  };
}
function leaderboard(db) {
  return db.users.filter(isLearnerRecord).map(u => {
    const g = growthFor(db, u);
    return { userId: u.id, name: u.nickname || u.name, xp: g.xp, level: g.level, title: g.title, streak: g.streak, badges: g.badges.filter(b => b.earned).length, avatarUrl: u.avatarUrl || '', avatarId: u.avatarId || '' };
  }).sort((a, b) => b.xp - a.xp).slice(0, 20);
}
function userName(db, userId) {
  const u = db.users.find(x => x.id === userId);
  return (u && (u.nickname || u.name)) || '同学';
}
// ===== 文化爬塔：三大主题（文化/制度/产品）配置与楼层 =====
const TOWER_TOPICS = ['文化', '制度', '产品'];
function getTowerConfig(db) {
  const c = (db.towerConfig || [])[0] || {};
  return { dailyLimit: Number(c.dailyLimit) > 0 ? Number(c.dailyLimit) : 3, xpPerFloor: c.xpPerFloor != null ? Number(c.xpPerFloor) : 10, topics: Array.isArray(c.topics) && c.topics.length ? c.topics : TOWER_TOPICS };
}
function towerFloorOf(u, topic) {
  const tf = u.towerFloors || {};
  if (topic === '文化') return Math.max(Number(tf['文化']) || 0, Number(u.cultureFloor) || 0);
  return Number(tf[topic]) || 0;
}
function setTowerFloor(u, topic, floor) {
  u.towerFloors = u.towerFloors || {};
  u.towerFloors[topic] = floor;
  if (topic === '文化') u.cultureFloor = floor;
}
function towerResumeOf(u, topic, max) {
  const tr = u.towerResume || {};
  return Math.max(0, Math.min(Number(max) || 0, Number(tr[topic] || 0)));
}
function setTowerResume(u, topic, floor) {
  u.towerResume = u.towerResume || {};
  u.towerResume[topic] = Math.max(0, Number(floor) || 0);
}
// 某主题的排行：按该主题最高楼层排序，取前 10 名
function cultureRanking(db, topic) {
  topic = topic || '文化';
  return db.users.filter(u => isLearnerRecord(u) && towerFloorOf(u, topic) > 0)
    .map(u => ({ userId: u.id, name: u.nickname || u.name, department: u.department || '', avatarId: u.avatarId || '', avatarUrl: u.avatarUrl || '', floor: towerFloorOf(u, topic) }))
    .sort((a, b) => b.floor - a.floor).slice(0, 10);
}
// 三个主题的排行/题量/我的楼层，供学员端切换显示
function towerSnapshot(db, user) {
  const cfg = getTowerConfig(db);
  const counts = {}, rankings = {}, floors = {}, resumes = {};
  cfg.topics.forEach(t => {
    counts[t] = (db.cultureQuestions || []).filter(q => (q.topic || '文化') === t).length;
    rankings[t] = cultureRanking(db, t);
    floors[t] = towerFloorOf(user, t);
    resumes[t] = towerResumeOf(user, t, counts[t]);
  });
  return { config: cfg, counts, rankings, floors, resumes, attemptsUsed: towerAttemptsToday(user) };
}
function towerAttemptsToday(u) {
  const today = store.nowDate();
  const a = u.towerAttempts || {};
  if (a.date !== today) return {};
  return a.used || {};
}
function quizTitle(db, quizId) {
  const q = db.quizzes.find(x => x.id === quizId);
  return (q && q.title) || '测验';
}
function packageTitle(db, pkgId) {
  const p = db.packages.find(x => x.id === pkgId);
  return (p && p.title) || '学习关卡';
}
function mapTitleForUser(db, userId) {
  const mp = certificateReadyMap(db, userId);
  return (mp && mp.title) || '学习项目';
}
function activityFeed(db) {
  const rows = [];
  (db.materialProgress || []).forEach(p => {
    if (!p.completed) return;
    const mat = db.materials.find(m => m.id === p.materialId);
    if (mat) rows.push({ type: 'study', name: userName(db, p.userId), text: userName(db, p.userId) + ' 完成了《' + mat.title + '》学习', at: p.updatedAt || p.date || store.nowDate() });
  });
  (db.progress || []).forEach(p => {
    if (p.studied) rows.push({ type: 'package', name: userName(db, p.userId), text: userName(db, p.userId) + ' 完成了《' + packageTitle(db, p.pkgId) + '》学习项目', at: p.date || store.nowDate() });
    if (p.defeated) rows.push({ type: 'battle', name: userName(db, p.userId), text: userName(db, p.userId) + ' 击败了《' + packageTitle(db, p.pkgId) + '》Boss 怪兽', at: p.date || store.nowDate() });
  });
  (db.submissions || []).forEach(s => {
    const pct = s.full ? Math.round(s.score / s.full * 100) : 0;
    const action = pct >= 100 ? '获得满分通过' : (subPassed(db, s) ? '通过了' : '完成了');
    rows.push({ type: 'exam', name: userName(db, s.userId), text: userName(db, s.userId) + ' ' + action + '《' + quizTitle(db, s.quizId) + '》考试，得分 ' + pct, at: s.date || store.nowDate() });
  });
  (db.exams || []).forEach(e => {
    const pct = e.full ? Math.round(e.score / e.full * 100) : 0;
    rows.push({ type: 'exam', name: userName(db, e.userId), text: userName(db, e.userId) + ' 提交正式考试《' + quizTitle(db, e.quizId) + '》，得分 ' + pct, at: e.date || store.nowDate() });
  });
  (db.certificates || []).forEach(c => {
    rows.push({ type: 'cert', name: c.name || userName(db, c.userId), text: (c.name || userName(db, c.userId)) + ' 完成学习项目《' + (c.mapTitle || mapTitleForUser(db, c.userId)) + '》并生成结业证书', at: c.date || store.nowDate() });
  });
  rows.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const unique = [];
  const seen = new Set();
  rows.forEach(r => {
    const key = r.text + '|' + r.at;
    if (!seen.has(key)) { seen.add(key); unique.push(r); }
  });
  if (!unique.length) {
    return [
      { type: 'study', name: '张伟', text: '张伟完成了《新人融入与文化》学习', at: store.nowDate() },
      { type: 'exam', name: '李娜', text: '李娜通过了《京东自营基础知识测验》考试，得分 100', at: store.nowDate() },
      { type: 'battle', name: '王芳', text: '王芳击败了《客服上岗必修》Boss 怪兽', at: store.nowDate() }
    ];
  }
  return unique.slice(0, 30);
}

function adminManageScope(user) {
  return (user && (user.manageScope || user.adminScope || user.targetScope)) || null;
}
function adminCanManageLearner(db, admin, learner) {
  if (!admin || !learner || learner.isDeleted) return false;
  if (admin.role === 'super') return true;
  if (admin.id === learner.id) return true;
  const scope = adminManageScope(admin);
  if (scopeHasAny(scope)) return userMatchesOrgScope(db, scope, learner);
  return learner.adminId === admin.id;
}

function scopedStudents(db, user) {
  return activeRows(db.users).filter(u => isLearnerRecord(u) && adminCanManageLearner(db, user, u));
}
function scopedMaps(db, user) {
  if (user.role === 'super') return activeRows(db.maps || []);
  return activeRows(db.maps || []).filter(m => m.createdBy === user.id);
}
function studentProfileFor(db, user) {
  return null;
}
function learningUser(req) {
  return req && req.user;
}
function scopedHomeworkSubmissions(db, user) {
  const rows = activeRows(db.homeworkSubmissions || []);
  if (user.role === 'super') return rows;
  if (user.role === 'admin') {
    const ids = new Set(scopedStudents(db, user).map(u => u.id));
    return rows.filter(s => ids.has(s.userId));
  }
  return rows.filter(s => s.userId === user.id);
}
function pkgDoneFor(db, userId, pid) {
  const pkg = db.packages.find(p => p.id === pid);
  const pg = db.progress.find(p => p.userId === userId && p.pkgId === pid);
  const quizIds = pkg ? (pkg.items || []).filter(it => it.type === '试题').map(it => it.ref) : [];
  const formal = quizIds.filter(id => isExamOnly(db, id));
  if (formal.some(id => !quizDoneFor(db, userId, id))) return false;
  const needsBattle = quizIds.some(id => !isExamOnly(db, id));
  return !!(pg && pg.studied && (!needsBattle || pg.defeated));
}
function materialDoneFor(db, userId, materialId, pkgId) {
  const mp = (db.materialProgress || []).find(p => p.userId === userId && p.materialId === materialId && (!pkgId || p.pkgId === pkgId));
  return !!(mp && mp.completed);
}
function quizDoneFor(db, userId, quizId) {
  if (isExamOnly(db, quizId)) return (db.exams || []).some(s => s.userId === userId && s.quizId === quizId && s.full > 0 && subPassed(db, s));
  return (db.submissions || []).some(s => s.userId === userId && s.quizId === quizId && (!s.full || subPassed(db, s))) ||
    (db.exams || []).some(s => s.userId === userId && s.quizId === quizId && (!s.full || subPassed(db, s)));
}
function projectHomeworkRef(task, stage, index) {
  return 'task:' + ((task && task.id) || '') + ':' + ((stage && (stage.id || stage.title)) || index || 0);
}
function projectHomeworkDoneFor(db, userId, refId) {
  return activeRows(db.homeworkSubmissions || []).some(s => s.userId === userId && s.refId === refId);
}
function taskStages(task) {
  const stages = (task && task.stages || []).filter(Boolean);
  if (stages.length) return stages.map(s => ({
    id: s.id || '',
    day: s.day || 0,
    title: s.title || '',
    content: s.content || '',
    goal: s.goal || '',
    evaluation: s.evaluation || '',
    packageIds: s.packageIds || [],
    materialIds: s.materialIds || [],
    quizIds: s.quizIds || [],
    homework: s.homework || s.homeworkTitle || '',
    todo: s.todo || ''
  }));
  return [{ id: '', title: '学习内容', content: task && task.desc || '', packageIds: task && task.packageIds || [], materialIds: task && task.materialIds || [], quizIds: task && task.quizIds || [], homework: task && (task.homework || task.homeworkTitle) || '' }];
}
function taskResourceIds(task) {
  const out = { packageIds: new Set(), materialIds: new Set(), quizIds: new Set(), homeworkRefs: new Set() };
  taskStages(task).forEach((s, i) => {
    (s.packageIds || []).forEach(id => out.packageIds.add(id));
    (s.materialIds || []).forEach(id => out.materialIds.add(id));
    (s.quizIds || []).forEach(id => out.quizIds.add(id));
    if (String(s.homework || '').trim()) out.homeworkRefs.add(projectHomeworkRef(task, s, i));
  });
  return {
    packageIds: Array.from(out.packageIds),
    materialIds: Array.from(out.materialIds),
    quizIds: Array.from(out.quizIds),
    homeworkRefs: Array.from(out.homeworkRefs)
  };
}
function taskQuizIds(db, task) {
  const ids = new Set(taskResourceIds(task).quizIds);
  taskResourceIds(task).packageIds.forEach(pid => {
    const p = (db.packages || []).find(x => x.id === pid && !x.isDeleted);
    (p && p.items || []).forEach(it => { if (it.type === '试题' && it.ref) ids.add(it.ref); });
  });
  return Array.from(ids);
}
function taskProgressStats(db, userId, task) {
  const ids = taskResourceIds(task);
  const total = ids.materialIds.length + ids.quizIds.length + ids.packageIds.length + ids.homeworkRefs.length;
  const done = ids.materialIds.filter(mid => materialDoneFor(db, userId, mid)).length +
    ids.quizIds.filter(qid => quizDoneFor(db, userId, qid)).length +
    ids.packageIds.filter(pid => pkgDoneFor(db, userId, pid)).length +
    ids.homeworkRefs.filter(ref => projectHomeworkDoneFor(db, userId, ref)).length;
  return { total, done, pct: total ? Math.round(done / total * 100) : 0 };
}
function taskDoneFor(db, userId, task) {
  const s = taskProgressStats(db, userId, task);
  return s.total > 0 && s.done >= s.total;
}
function taskReportFor(db, task) {
  const assigned = taskTargetLearners(db, task);
  const rows = assigned.map(u => {
    const p = taskProgressStats(db, u.id, task);
    const quizIds = taskQuizIds(db, task);
    const subs = (db.submissions || []).filter(s => s.userId === u.id && quizIds.includes(s.quizId));
    const avgScore = subs.length ? Math.round(subs.reduce((sum, s) => sum + (s.full ? s.score / s.full * 100 : 0), 0) / subs.length) : 0;
    return { userId: u.id, name: u.name, jobNo: u.jobNo || '', department: u.department || '', progress: p.pct, done: p.done, total: p.total, avgScore, status: p.total && p.pct >= 100 ? '已完成' : (p.done === 0 ? '未开始' : '进行中') };
  });
  const total = rows.length;
  const completed = rows.filter(r => r.progress >= 100).length;
  const notStarted = rows.filter(r => r.done === 0 && r.total > 0).length;
  const lagging = rows.filter(r => r.progress > 0 && r.progress < 60).length;
  const avgProgress = total ? Math.round(rows.reduce((s, r) => s + r.progress, 0) / total) : 0;
  const scoreRows = rows.filter(r => r.avgScore);
  const avgScore = scoreRows.length ? Math.round(scoreRows.reduce((s, r) => s + r.avgScore, 0) / scoreRows.length) : 0;
  const suggestions = [];
  if (notStarted) suggestions.push('还有 ' + notStarted + ' 名学员未开始，建议创建人逐一提醒并确认是否收到任务。');
  if (lagging) suggestions.push(lagging + ' 名学员进度低于 60%，建议安排补学或主管带教。');
  if (avgScore && avgScore < 75) suggestions.push('本任务考试平均分偏低，建议复盘试卷错题并补充讲解资料。');
  if (!suggestions.length) suggestions.push('整体完成情况良好，可沉淀优秀学员方法，并准备下一阶段任务。');
  return {
    id: store.uid('tr'),
    taskId: task.id,
    title: task.title || task.name || '未命名学习项目',
    creatorId: task.createdBy || '',
    creatorName: userName(db, task.createdBy),
    startDate: task.startDate || '',
    endDate: task.endDate || '',
    generatedAt: new Date().toISOString(),
    recipients: Array.from(new Set(['u_super', task.createdBy].filter(Boolean))),
    assigned: total,
    completed,
    notStarted,
    lagging,
    avgProgress,
    avgScore,
    rows: rows.sort((a, b) => a.progress - b.progress).slice(0, 20),
    suggestions
  };
}
function ensureTaskReports(db) {
  db.taskReports = db.taskReports || [];
  const today = store.nowDate();
  let changed = false;
  (db.maps || []).forEach(task => {
    if (task.published === false || !task.endDate || task.endDate > today) return;
    if (db.taskReports.some(r => r.taskId === task.id)) return;
    db.taskReports.unshift(taskReportFor(db, task));
    changed = true;
  });
  if (changed) store.persist('taskReports');
}
// 老库迁移：若 DB 里没有勋章库 / 等级设置，则注入默认值（一次性，便于后台直接编辑）
function ensureGrowthDefaults(db) {
  let changed = false;
  if (!Array.isArray(db.badgeDefs) || !db.badgeDefs.length) {
    db.badgeDefs = [
      { id: 'bd_first_study', icon: '📚', iconUrl: '', name: '初次启程', desc: '完成第一份学习资料', cond: { type: 'studied', value: 1 }, xp: 10, order: 1, enabled: true },
      { id: 'bd_first_boss', icon: '⚔️', iconUrl: '', name: '首胜 Boss', desc: '击败第一个答题 Boss', cond: { type: 'defeated', value: 1 }, xp: 15, order: 2, enabled: true },
      { id: 'bd_high_score', icon: '💯', iconUrl: '', name: '高分达人', desc: '任意试卷达到 90 分', cond: { type: 'bestPct', value: 90 }, xp: 20, order: 3, enabled: true },
      { id: 'bd_streak_3', icon: '🔥', iconUrl: '', name: '连续打卡', desc: '连续学习 3 天', cond: { type: 'streak', value: 3 }, xp: 15, order: 4, enabled: true },
      { id: 'bd_graduate', icon: '🎓', iconUrl: '', name: '结业勋章', desc: '完成一项学习项目', cond: { type: 'completedMaps', value: 1 }, xp: 30, order: 5, enabled: true },
      { id: 'bd_time_2h', icon: '⏱️', iconUrl: '', name: '勤学 2 小时', desc: '累计学习满 2 小时', cond: { type: 'usageHours', value: 2 }, xp: 10, order: 6, enabled: true },
      { id: 'bd_time_5h', icon: '🕔', iconUrl: '', name: '专注 5 小时', desc: '累计学习满 5 小时', cond: { type: 'usageHours', value: 5 }, xp: 20, order: 7, enabled: true },
      { id: 'bd_time_10h', icon: '🏅', iconUrl: '', name: '深耕 10 小时', desc: '累计学习满 10 小时', cond: { type: 'usageHours', value: 10 }, xp: 30, order: 8, enabled: true }
    ];
    changed = true;
  }
  if (!Array.isArray(db.levelDefs) || !db.levelDefs.length) {
    db.levelDefs = FALLBACK_LEVELS.concat([{ id: 'lv6', level: 6, minXp: 1600, title: '金牌导师' }]);
    changed = true;
  }
  if (changed) store.persist(['badgeDefs', 'levelDefs']);
}
function reportsFor(db, user) {
  ensureTaskReports(db);
  const rows = db.taskReports || [];
  if (user.role === 'super') return rows;
  return rows.filter(r => (r.recipients || []).includes(user.id) || r.creatorId === user.id);
}
function materialItemsOfPackage(db, pkgId) {
  const pkg = db.packages.find(p => p.id === pkgId);
  if (!pkg) return [];
  return (pkg.items || []).filter(it => it.type !== '试题').map(it => db.materials.find(m => m.id === it.ref)).filter(Boolean);
}
function upsertPackageStudied(db, userId, pkgId) {
  if (!pkgId) return null;
  const mats = materialItemsOfPackage(db, pkgId);
  if (mats.length && !mats.every(m => materialDoneFor(db, userId, m.id, pkgId))) return null;
  let e = db.progress.find(p => p.userId === userId && p.pkgId === pkgId);
  if (!e) { e = { userId, pkgId, studied: false, defeated: false, score: 0, date: store.nowDate() }; db.progress.push(e); }
  e.studied = true; e.date = store.nowDate();
  return e;
}
function updateWrongsFromSubmission(db, user, quiz, sub) {
  db.wrongs = db.wrongs || [];
  const detail = sub.detail || [];
  detail.forEach(it => {
    const q = quiz && quiz.questions && ((it.qid && quiz.questions.find(x => x.id === it.qid)) || quiz.questions[it.i]);
    if (!q) return;
    const wrong = (it.got || 0) < (it.points || q.points || 0);
    const old = db.wrongs.find(w => w.userId === user.id && w.quizId === quiz.id && w.questionId === q.id);
    if (wrong) {
      const row = old || { id: store.uid('w'), userId: user.id, quizId: quiz.id, questionId: q.id, times: 0, mastered: false };
      row.times = (row.times || 0) + 1;
      row.mastered = false;
      row.lastDate = store.nowDate();
      row.snapshot = { quizTitle: quiz.title, type: q.type, stem: q.stem, options: q.options || [], answer: q.answer, analysis: q.analysis || '', points: q.points };
      row.lastFeedback = it.fb || '';
      if (!old) db.wrongs.push(row);
    } else if (old) {
      old.mastered = true;
      old.masteredDate = store.nowDate();
    }
  });
}
function certificateReadyMap(db, userId) {
  const user = (db.users || []).find(u => u.id === userId);
  return db.maps.find(m => projectVisibleForUser(db, m, user) && taskDoneFor(db, userId, m));
}
function snapshotQuiz(quiz) {
  return quiz ? {
    id: quiz.id,
    title: quiz.title || '',
    board: quiz.board || '',
    passScore: quiz.passScore || 90,
    questions: (quiz.questions || []).map((q, idx) => ({
      id: q.id || String(idx + 1),
      stem: q.stem || q.title || '',
      type: q.type || '',
      options: Array.isArray(q.options) ? q.options.slice() : [],
      answer: q.answer,
      analysis: q.analysis || '',
      score: q.score || q.points || 1
    }))
  } : null;
}
function gradeSnapshot(sub) {
  return {
    score: sub.score || 0,
    full: sub.full || 0,
    pct: sub.full ? Math.round(sub.score / sub.full * 100) : 0,
    detail: sub.detail || []
  };
}
// 试卷通过分数：默认 90，可在后台按卷设置。返回及格百分比（0-100）
function quizPassPct(db, quizId) {
  const q = (db && db.quizzes || []).find(x => x.id === quizId);
  const v = q && Number(q.passScore);
  return (v && v > 0 && v <= 100) ? v : 90;
}
// 判断一条考试/提交记录是否通过（按其所属试卷的通过分数）
function subPassed(db, sub) {
  if (!sub || !sub.full) return false;
  const pct = sub.score / sub.full * 100;
  return pct >= quizPassPct(db, sub.quizId);
}
function lastStudyDate(db, userId) {
  const dates = []
    .concat(db.progress.filter(p => p.userId === userId).map(p => p.date))
    .concat(db.submissions.filter(s => s.userId === userId).map(s => s.date))
    .concat((db.checkins || []).filter(c => c.userId === userId).map(c => c.date))
    .filter(Boolean).sort();
  return dates.length ? dates[dates.length - 1] : '';
}
function homeworkStatsFor(db, students) {
  const ids = new Set(students.map(s => s.id));
  const rows = activeRows(db.homeworkSubmissions || []).filter(s => ids.has(s.userId));
  const submitted = rows.length;
  const reviewed = rows.filter(s => s.reviewed).length;
  const pendingReview = submitted - reviewed;
  const scoreRows = rows.filter(s => s.reviewed && s.score != null);
  const avgScore = scoreRows.length ? Math.round(scoreRows.reduce((n, s) => n + Number(s.score || 0), 0) / scoreRows.length) : null;
  return { submitted, reviewed, pendingReview, avgScore };
}
function assessmentRiskRows(db, students, subs) {
  return students.map(u => {
    const my = (subs || []).filter(s => s.userId === u.id && s.full);
    const avgScore = my.length ? Math.round(my.reduce((n, s) => n + s.score / s.full * 100, 0) / my.length) : 0;
    const failCount = my.filter(s => !subPassed(db, s)).length;
    const focusLost = my.reduce((n, s) => n + Number(s.focusLost || 0), 0);
    const wrongCount = (db.wrongs || []).filter(w => w.userId === u.id && !w.mastered).length;
    const pendingHomework = activeRows(db.homeworkSubmissions || []).filter(s => s.userId === u.id && !s.reviewed).length;
    const risk = (avgScore && avgScore < 60 ? 35 : 0) + Math.min(25, failCount * 8) + Math.min(20, wrongCount * 3) + Math.min(10, focusLost) + Math.min(10, pendingHomework * 2);
    return { userId: u.id, name: u.name, jobNo: u.jobNo || '', department: u.department || '', avgScore, attempts: my.length, failCount, wrongCount, focusLost, pendingHomework, risk };
  }).filter(r => r.risk > 0).sort((a, b) => b.risk - a.risk).slice(0, 8);
}
function dashboardFor(db, user) {
  const students = scopedStudents(db, user);
  const maps = scopedMaps(db, user);
  const today = store.nowDate();
  const studentIds = new Set(students.map(s => s.id));
  const subs = db.submissions.filter(s => studentIds.has(s.userId));
  const examSubs = subs.filter(s => s.mode === 'exam');
  const scoreSubs = examSubs.length ? examSubs : subs;
  const homeworkStats = homeworkStatsFor(db, students);
  const progress = db.progress.filter(p => studentIds.has(p.userId));
  const avgScore = subs.length ? Math.round(subs.reduce((sum, s) => sum + (s.full ? s.score / s.full * 100 : 0), 0) / subs.length) : 0;
  const avgExamScore = scoreSubs.length ? Math.round(scoreSubs.reduce((sum, s) => sum + (s.full ? s.score / s.full * 100 : 0), 0) / scoreSubs.length) : 0;
  const examPassRate = scoreSubs.length ? Math.round(scoreSubs.filter(s => subPassed(db, s)).length / scoreSubs.length * 100) : 0;
  const examParticipants = new Set(scoreSubs.map(s => s.userId)).size;
  const activeToday = new Set(progress.filter(p => p.date === today).map(p => p.userId).concat(subs.filter(s => s.date === today).map(s => s.userId))).size;
  const assignedPairs = [];
  maps.forEach(mp => {
    const ids = taskResourceIds(mp);
    taskTargetLearnerIds(db, mp).filter(uid => studentIds.has(uid)).forEach(uid => {
      ids.materialIds.forEach(id => assignedPairs.push({ uid, kind: 'mat', id, mapId: mp.id }));
      ids.quizIds.forEach(id => assignedPairs.push({ uid, kind: 'quiz', id, mapId: mp.id }));
    });
  });
  const donePairs = assignedPairs.filter(x => x.kind === 'pkg' ? pkgDoneFor(db, x.uid, x.id) : (x.kind === 'mat' ? materialDoneFor(db, x.uid, x.id) : quizDoneFor(db, x.uid, x.id))).length;
  const completionRate = assignedPairs.length ? Math.round(donePairs / assignedPairs.length * 100) : 0;
  const studentRows = students.map(u => {
    const mineMaps = maps.filter(mp => projectVisibleForUser(db, mp, u));
    const stats = mineMaps.reduce((acc, mp) => { const s = taskProgressStats(db, u.id, mp); acc.total += s.total; acc.done += s.done; return acc; }, { total: 0, done: 0 });
    const mySubs = subs.filter(s => s.userId === u.id);
    const myAvg = mySubs.length ? Math.round(mySubs.reduce((sum, s) => sum + (s.full ? s.score / s.full * 100 : 0), 0) / mySubs.length) : 0;
    const lastDate = lastStudyDate(db, u.id);
    const pct = stats.total ? Math.round(stats.done / stats.total * 100) : 0;
    return { id: u.id, name: u.name, jobNo: u.jobNo, maps: mineMaps.length, assigned: stats.total, done: stats.done, completion: pct, avgScore: myAvg, lastDate, status: stats.total && pct < 60 ? '需关注' : (pct >= 100 && stats.total ? '已完成' : '进行中') };
  }).sort((a, b) => a.completion - b.completion);
  const lagging = studentRows.filter(r => r.status === '需关注').length;
  const notStarted = studentRows.filter(r => r.assigned > 0 && r.done === 0).length;
  const passUsers = new Set(scoreSubs.filter(s => subPassed(db, s)).map(s => s.userId));
  const passedStudents = studentRows.filter(r => r.completion >= 100 || passUsers.has(r.id)).length;
  const mapRows = maps.map(mp => {
    const assigned = taskTargetLearnerIds(db, mp).filter(uid => studentIds.has(uid));
    const resourceCount = Object.values(taskResourceIds(mp)).reduce((n, arr) => n + arr.length, 0);
    const total = assigned.length * resourceCount;
    let done = 0;
    assigned.forEach(uid => { done += taskProgressStats(db, uid, mp).done; });
    return { id: mp.id, title: mp.title, assigned: assigned.length, packages: resourceCount, completion: total ? Math.round(done / total * 100) : 0 };
  }).sort((a, b) => a.completion - b.completion);
  const quizRows = db.quizzes.map(q => {
    const qSubs = subs.filter(s => s.quizId === q.id);
    const avg = qSubs.length ? Math.round(qSubs.reduce((sum, s) => sum + (s.full ? s.score / s.full * 100 : 0), 0) / qSubs.length) : 0;
    const pass = qSubs.length ? Math.round(qSubs.filter(s => subPassed(db, s)).length / qSubs.length * 100) : 0;
    return { id: q.id, title: q.title, attempts: qSubs.length, avg, pass };
  }).filter(r => r.attempts).sort((a, b) => a.avg - b.avg);
  const wrongMap = new Map();
  (db.wrongs || []).filter(w => studentIds.has(w.userId) && !w.mastered).forEach(w => {
    const snap = w.snapshot || {};
    const key = (w.quizId || '') + '|' + (w.questionId || snap.stem || w.id);
    const old = wrongMap.get(key) || { quizId: w.quizId, quizTitle: snap.quizTitle || '', stem: snap.stem || '未命名错题', count: 0, users: new Set() };
    old.count += Number(w.times || 1);
    old.users.add(w.userId);
    wrongMap.set(key, old);
  });
  const wrongRows = Array.from(wrongMap.values()).map(x => ({ quizId: x.quizId, quizTitle: x.quizTitle, stem: x.stem, count: x.count, users: x.users.size })).sort((a, b) => b.count - a.count).slice(0, 8);
  const riskRows = assessmentRiskRows(db, students, scoreSubs);
  const followSuggestions = [];
  if (notStarted) followSuggestions.push('先提醒 ' + notStarted + ' 名未开始学员完成第一步学习，建议由直属管理员逐个确认卡点。');
  if (lagging) followSuggestions.push('对 ' + lagging + ' 名进度低于 60% 的学员安排补学提醒或带教陪跑。');
  if (quizRows[0]) followSuggestions.push('优先复盘《' + quizRows[0].title + '》，当前平均分 ' + quizRows[0].avg + '，通过率 ' + quizRows[0].pass + '%。');
  if (wrongRows[0]) followSuggestions.push('把高频错题“' + wrongRows[0].stem.slice(0, 36) + '”沉淀成讲解资料或训战题。');
  if (!followSuggestions.length) followSuggestions.push('整体学习状态稳定，可继续推出下一阶段任务并关注优秀学员经验复盘。');
  if (homeworkStats.pendingReview) followSuggestions.push('还有 ' + homeworkStats.pendingReview + ' 份作业待批阅，建议优先处理并沉淀优秀样例。');
  if (riskRows[0]) followSuggestions.push('优先跟进 ' + riskRows[0].name + ' 等考核风险学员，结合低分、错题、作业和切屏记录复盘。');
  return { totalStudents: students.length, activeToday, avgScore, avgExamScore, examPassRate, examParticipants, completionRate, lagging, notStarted, passedStudents, homeworkStats, riskRows, studentRows: studentRows.slice(0, 8), mapRows: mapRows.slice(0, 8), quizRows: quizRows.slice(0, 8), wrongRows, followSuggestions };
}

/* ---------- 登录 ---------- */
app.post('/api/login', (req, res) => {
  const { account, pwd } = req.body || {};
  const left = loginBlocked(req, account);
  if (left) return res.status(429).json({ error: '登录失败次数过多，请 ' + left + ' 分钟后再试' });
  const u = findLoginUser(account);
  if (!u || !bcrypt.compareSync(String(pwd || ''), u.pwd)) {
    recordLoginFail(req, account);
    return res.status(401).json({ error: '工号或密码错误' });
  }
  recordLoginSuccess(req, account);
  try { store.audit(u, '登录', '系统', '工号登录成功'); } catch (e) {}
  const token = sign(u.id);
  setAuthCookie(res, token);
  res.json({ token, user: pub(u) });
});
app.get('/api/dingtalk/config', (req, res) => {
  const cfg = dingConfig();
  res.json({ enabled: cfg.enabled, corpId: cfg.corpId });
});
app.post('/api/dingtalk/login', async (req, res) => {
  try {
    const cfg = dingConfig();
    if (!cfg.enabled) return res.status(400).json({ error: '钉钉配置未完成' });
    const code = String((req.body || {}).code || '').trim();
    if (!code) return res.status(400).json({ error: '缺少钉钉免登授权码' });
    const ding = await dingUserByCode(code);
    const user = findDingUser(store.DB, ding);
    if (!user) {
      return res.status(404).json({
        error: '未找到可绑定的学习平台账号，请联系管理员先维护手机号或工号',
        bindRequired: true,
        dingUser: { name: ding.name || '', mobile: maskMobile(ding.mobile), jobNumber: ding.jobNumber || '' }
      });
    }
    bindDingUser(user, ding);
    res.json(issueLogin(res, user, '钉钉免登成功'));
  } catch (e) {
    res.status(500).json({ error: e.message || '钉钉免登失败' });
  }
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'zauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});
app.post('/api/change-password', auth, (req, res) => {
  const { oldPwd, newPwd } = req.body || {};
  if (!newPwd || String(newPwd).length < 12) return res.status(400).json({ error: '新密码至少 12 位' });
  if (!bcrypt.compareSync(String(oldPwd || ''), req.user.pwd)) return res.status(400).json({ error: '原密码不正确' });
  req.user.pwd = bcrypt.hashSync(String(newPwd), 8);
  delete req.user.plainPwd;
  req.user.mustChangePwd = false;
  req.user.passwordChangedAt = new Date().toISOString();
  store.persist();
  audit(req, '修改密码', '账号安全', '用户完成密码修改');
  res.json({ ok: true, user: pub(req.user) });
});
let lastBeatSave = 0;
app.post('/api/heartbeat', auth, (req, res) => {
  const sec = Math.max(0, Math.min(120, Number((req.body || {}).seconds) || 0));
  req.user.usageSeconds = (req.user.usageSeconds || 0) + sec;
  const now = Date.now();
  if (now - lastBeatSave > 30000) { lastBeatSave = now; store.persist('users'); } // 限频写盘（只写 users 集合）
  res.json({ usageSeconds: req.user.usageSeconds });
});
app.post('/api/ai-analyze', auth, staff, async (req, res) => {
  try {
    const summary = String((req.body || {}).summary || '').slice(0, 8000);
    if (!summary) return res.status(400).json({ error: '缺少分析数据' });
    if (!ds.hasKey) return res.json({ analysis: '〔未配置大模型 key · 模拟分析〕当前看板已完成结构化诊断：先跟进未开始学员，再复盘通过率和平均分偏低的试卷；常见错题建议沉淀为讲解资料或训战题。配置 DeepSeek/千问/豆包 key 后，这里会结合筛选明细输出更具体的学员名单、错题原因和跟进行动。', ai: false });
    const sys = '你是企业培训运营分析师。根据给出的学习数据摘要，用中文输出简洁的 BI 诊断：①考试通过率/平均分/学习进度的核心判断 ②未开始学员、已通过学员、需关注学员的管理动作 ③常见错题原因与复盘建议 ④3 条下一步跟进建议。分点、短句、务实，不要套话。';
    const r = await ds.complete([{ role: 'system', content: sys }, { role: 'user', content: summary }], 0.4, { provider: (req.body || {}).provider });
    res.json({ analysis: r.text || '(无结果)', ai: true, provider: r.providerName });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/onboarding-complete', auth, (req, res) => {
  req.user.onboardingDone = true;
  req.user.onboardingCompletedAt = new Date().toISOString();
  store.persist();
  audit(req, '完成入职引导', '学员端', '首次欢迎信与入职引导已完成');
  res.json({ ok: true, user: pub(req.user) });
});
app.post('/api/profile-setup', auth, (req, res) => {
  const learner = learningUser(req);
  if (!learner) return res.status(403).json({ error: '请先登录后再创建学习角色' });
  const b = req.body || {};
  const nickname = String(b.nickname || '').trim().slice(0, 16);
  const center = String(b.department || b.center || '').trim().slice(0, 32);
  const dept = String(b.subDepartment || b.dept || '').trim().slice(0, 32);
  const position = String(b.career || b.position || '').trim().slice(0, 32);
  if (!nickname) return res.status(400).json({ error: '请输入你的花名' });
  if (!center) return res.status(400).json({ error: '请选择中心' });
  if (!position) return res.status(400).json({ error: '请选择岗位' });
  learner.nickname = nickname;
  learner.department = center;
  learner.subDepartment = dept;
  learner.career = position;
  learner.warzone = dept || center;
  learner.avatarId = String(b.avatarId || position || center || '运营').trim().slice(0, 32);
  if (typeof b.avatarUrl === 'string') learner.avatarUrl = b.avatarUrl.slice(0, 400);
  learner.onboardingDone = true;
  learner.onboardingCompletedAt = new Date().toISOString();
  store.persist('users');
  audit(req, '创建学员角色', '学员端', nickname + ' · ' + center + ' · ' + dept + ' · ' + position);
  res.json({ ok: true, user: pub(req.user), studentProfile: learner.id === req.user.id ? null : pub(learner) });
});
// 学员自助更新花名 / 头像（不强校验职业，供「设置」面板使用）
app.post('/api/profile-update', auth, (req, res) => {
  const learner = learningUser(req);
  if (!learner) return res.status(403).json({ error: '请先登录后再设置学员头像' });
  const b = req.body || {};
  if (typeof b.nickname === 'string') { const n = b.nickname.trim().slice(0, 16); if (n) learner.nickname = n; }
  if (typeof b.avatarUrl === 'string') learner.avatarUrl = b.avatarUrl.slice(0, 400);
  store.persist('users');
  audit(req, '更新角色资料', '学员端', (learner.nickname || '') + (b.avatarUrl ? ' · 头像' : ''));
  res.json({ ok: true, user: pub(req.user), studentProfile: learner.id === req.user.id ? null : pub(learner) });
});
// 文生图：火山引擎/豆包（AI 头像、知识卡片配图）。save=true 落盘到 uploads 返回可访问链接
app.post('/api/staff/student-profile', auth, staff, (req, res) => {
  req.user.studentProfileId = '';
  store.persist('users');
  audit(req, '确认学员身份', '管理员账号', '管理员本人即学员，不再绑定独立学员档案');
  res.json({ ok: true, user: pub(req.user), studentProfile: null });
});
app.post('/api/ai-image', auth, async (req, res) => {
  try {
    const { prompt, save, size } = req.body || {};
    if (!ds.genImage || !ds.hasImage) return res.json({ url: '', note: '未配置火山引擎/豆包文生图。请在 .env 配置 DOUBAO_API_KEY，并把 DOUBAO_IMAGE_MODEL 设为你开通的文生图模型ID。' });
    if (!prompt) return res.status(400).json({ error: '缺少图片描述' });
    const r = await ds.genImage(String(prompt), { size });
    if (r.url) return res.json({ url: r.url });
    if (r.b64) {
      if (save) {
        const buf = Buffer.from(r.b64, 'base64');
        const name = Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '.png';
        fs.writeFileSync(path.join(__dirname, 'uploads', name), buf);
        return res.json({ url: '/uploads/' + name });
      }
      return res.json({ url: 'data:image/png;base64,' + r.b64 });
    }
    res.json({ url: '', note: '模型未返回图片' });
  } catch (e) {
    if (e && e.noKey) return res.json({ url: '', note: e.message });
    res.status(500).json({ error: e.message });
  }
});

// Formal exams and practice quizzes are separate: practice answers are intentionally reviewable.
function publicExamQuiz(quiz) {
  if (!quiz || !quiz.examOnly) return quiz;
  const safe = {};
  for (const k of ['id', 'title', 'board', 'passScore', 'maxAttempts', 'xp', 'stars', 'cover', 'published', 'version', 'examOnly']) {
    if (Object.prototype.hasOwnProperty.call(quiz, k)) safe[k] = quiz[k];
  }
  safe.questions = (quiz.questions || []).map(q => ({
    id:q.id, type:q.type, stem:q.stem,
    options:(q.options || []).map(o => typeof o === 'string' ? o : {text:String((o && o.text) || ''), img:String((o && o.img) || '')}),
    points:q.points
  }));
  return safe;
}
function examQuizAssigned(db, quizId, user) {
  const maps = activeRows(db.maps || []).filter(m => projectVisibleForUser(db, m, user));
  const pkgIds = assignedPackageIds(db, maps);
  if ((db.packages || []).some(p => !p.isDeleted && pkgIds.has(p.id) && (p.items || []).some(it => it.type === '试题' && it.ref === quizId))) return true;
  if (maps.some(m => (m.quizIds || []).includes(quizId) || (m.stages || []).some(st => (st.quizIds || []).includes(quizId)))) return true;
  const projects = activeRows(db.projects || []).filter(p => projectVisibleForUser(db, p, user));
  if (projects.some(p => (p.quizIds || []).includes(quizId) || (p.stages || []).some(st => (st.quizIds || []).includes(quizId)))) return true;
  return activeRows(db.learningMaps || []).filter(lm => lm.published !== false && learningMapVisibleForUser(lm, user)).some(lm =>
    (lm.stages || []).some(st => (st.days || []).some(d => (d.quizIds || []).includes(quizId))));
}
function isExamOnly(db, quizId) { return !!(db.quizzes || []).find(q => q.id === quizId && q.examOnly === true); }
function publicStudentRecord(db, record) {
  if (!isExamOnly(db, record.quizId)) return record;
  const clean = Object.assign({}, record);
  if (clean.quizSnapshot) clean.quizSnapshot = publicExamQuiz(Object.assign({}, clean.quizSnapshot, { examOnly:true }));
  return clean;
}
function visibleStudentWrongs(db, userId) {
  return (db.wrongs || []).filter(w => w.userId === userId && !isExamOnly(db, w.quizId));
}
/* ---------- 启动数据（按角色） ---------- */
app.get('/api/bootstrap', auth, (req, res) => {
  const db = store.DB, me = req.user;
  setAuthCookie(res, sign(me.id)); // 刷新 /uploads 访问用的 Cookie
  if (pruneWrongs(db)) store.persist();
  if (me.role !== 'student') ensureTaskReports(db);
  ensureGrowthDefaults(db);
  const activeUsers = activeRows(db.users || []);
  const activeMaterials = activeRows(db.materials || []);
  const activeQuizzes = activeRows(db.quizzes || []);
  const activePackages = activeRows(db.packages || []);
  const activeMaps = activeRows(db.maps || []);
  const activeProjects = activeRows(db.projects || []);
  const activeLearningMaps = activeRows(db.learningMaps || []);
  const base = { me: pub(me), materials: activeMaterials, quizzes: activeQuizzes, packages: activePackages, badgeDefs: db.badgeDefs || [], levelDefs: getLevelDefs(db), subDepartments: db.subDepartments || [], orgUnits: db.orgUnits || [], rolePerms: db.rolePerms || [], competencies: db.competencies || [], competencyAssignments: db.competencyAssignments || [], companyProfile: db.companyProfile || [], homeworkSubmissions: scopedHomeworkSubmissions(db, me), aiEnabled: ds.hasKey, aiProviders: ds.providers ? ds.providers() : [], aiDefaultProvider: ds.defaultProvider ? ds.defaultProvider() : 'deepseek', leaderboard: leaderboard(db), activityFeed: activityFeed(db), storage: store.info(), questions: questionsFor(db, me), cultureRanking: cultureRanking(db, '文化'), cultureCount: (db.cultureQuestions || []).length, tower: towerSnapshot(db, me) };
  base.studentProfile = null;
  if (me.role === 'super') {
    base.users = activeUsers.map(pubSuper);
    base.growth = growthFor(db, me);
    base.maps = activeMaps;
    base.tasks = base.maps;
    base.submissions = db.submissions;
    base.progress = db.progress;
    base.materialProgress = db.materialProgress;
    base.notes = db.notes;
    base.wrongs = db.wrongs;
    base.exams = db.exams;
    base.certificates = db.certificates;
    base.auditLogs = db.auditLogs;
    base.drills = db.drills;
    base.projects = activeProjects;
    base.cultureQuestions = db.cultureQuestions || [];
    base.csRules = db.csRules || [];
    base.learningMaps = activeLearningMaps;
    base.taskReports = reportsFor(db, me);
    base.marketItems = db.marketItems || [];
    base.marketJobs = db.marketJobs || [];
    base.dashboard = dashboardFor(db, me);
  } else if (me.role === 'admin') {
    base.users = activeUsers.filter(u => isLearnerRecord(u) && adminCanManageLearner(db, me, u)).map(pub);
    base.maps = activeMaps.filter(m => m.createdBy === me.id || projectVisibleForUser(db, m, me));
    base.tasks = base.maps;
    base.growth = growthFor(db, me);
    const mine = new Set(base.users.map(u => u.id));
    base.submissions = db.submissions.filter(s => mine.has(s.userId));
    base.progress = db.progress.filter(p => mine.has(p.userId));
    base.materialProgress = db.materialProgress.filter(p => mine.has(p.userId));
    base.notes = db.notes.filter(n => mine.has(n.userId));
    base.wrongs = db.wrongs.filter(w => mine.has(w.userId));
    base.exams = db.exams.filter(e => mine.has(e.userId));
    base.certificates = db.certificates.filter(c => mine.has(c.userId));
    base.auditLogs = (db.auditLogs || []).filter(x => x.userId === me.id || mine.has(x.userId)).slice(0, 200);
    base.drills = db.drills;
    base.projects = activeProjects;
    base.cultureQuestions = db.cultureQuestions || [];
    base.csRules = db.csRules || [];
    base.learningMaps = activeLearningMaps;
    base.taskReports = reportsFor(db, me);
    base.marketItems = (db.marketItems || []).filter(x => x.createdBy === me.id || x.shared === true);
    base.marketJobs = (db.marketJobs || []).filter(x => x.createdBy === me.id || x.shared === true);
    base.dashboard = dashboardFor(db, me);
  } else {
    base.users = [pub(me)];
    base.quizzes = activeQuizzes.filter(q => !q.examOnly || (q.published !== false && examQuizAssigned(db, q.id, me))).map(publicExamQuiz);
    base.maps = activeMaps.filter(m => projectVisibleForUser(db, m, me));
    base.tasks = base.maps;
    const pkgIds = assignedPackageIds(db, base.maps);
    const matIds = assignedMaterialIds(db, pkgIds, base.maps);
    const dept = studentDepartment(me);
    base.materials = withCourseStats(db, db.materials.filter(m => m.published !== false && (m.board === dept || m.board === '通用' || matIds.has(m.id))));
    base.packages = activePackages.filter(p => pkgIds.has(p.id));
    base.submissions = db.submissions.filter(s => s.userId === me.id).map(s => publicStudentRecord(db, s));
    base.progress = db.progress.filter(p => p.userId === me.id);
    base.materialProgress = db.materialProgress.filter(p => p.userId === me.id);
    base.notes = db.notes.filter(n => n.userId === me.id);
    base.wrongs = visibleStudentWrongs(db, me.id);
    base.exams = db.exams.filter(e => e.userId === me.id).map(e => publicStudentRecord(db, e));
    base.certificates = db.certificates.filter(c => c.userId === me.id);
    base.projects = activeProjects.filter(p => p.published !== false && projectVisibleForUser(db, p, me));
    // 学习地图按中心可见：只推送学员所在中心（或通用）的已发布地图
    base.learningMaps = activeLearningMaps.map(ensureLearningMapRecord).filter(lm => lm.published !== false && learningMapVisibleForUser(lm, me));
    base.taskReports = [];
    base.growth = growthFor(db, me);
  }
  res.json(base);
});

app.get('/api/dashboard', auth, staff, (req, res) => {
  ensureTaskReports(store.DB);
  res.json(dashboardFor(store.DB, req.user));
});
app.get('/api/activity-feed', auth, (req, res) => {
  res.json(activityFeed(store.DB));
});
app.get('/api/tasks', auth, (req, res) => {
  const db = store.DB;
  const maps = activeRows(db.maps || []);
  if (req.user.role === 'super') return res.json(maps);
  if (req.user.role === 'admin') return res.json(maps.filter(m => m.createdBy === req.user.id));
  return res.json(maps.filter(m => projectVisibleForUser(db, m, req.user)));
});
app.get('/api/courses', auth, (req, res) => {
  const db = store.DB;
  const materials = activeRows(db.materials || []);
  if (req.user.role !== 'student') return res.json(withCourseStats(db, materials));
  const tasks = activeRows(db.maps || []).filter(m => projectVisibleForUser(db, m, req.user));
  const pkgIds = assignedPackageIds(db, tasks);
  const matIds = assignedMaterialIds(db, pkgIds, tasks);
  const dept = studentDepartment(req.user);
  res.json(withCourseStats(db, materials.filter(m => m.published !== false && (m.board === dept || m.board === '通用' || matIds.has(m.id)))));
});
app.get('/api/audit-logs', auth, staff, (req, res) => {
  const db = store.DB;
  const ownIds = new Set(db.users.filter(u => u.id === req.user.id || u.adminId === req.user.id).map(u => u.id));
  const visible = req.user.role === 'super' ? (db.auditLogs || []) : (db.auditLogs || []).filter(x => ownIds.has(x.userId));
  res.json(visible.slice(0, 200));
});
app.get('/api/storage-info', auth, staff, (req, res) => {
  res.json(store.info());
});
app.get('/api/ops-health', auth, staff, (req, res) => {
  res.json(opsHealth());
});
app.post('/api/backup', auth, staff, superOnly, (req, res) => {
  const r = store.backupNow('manual', { uploads: true }); // 手动备份整包含资料文件，便于迁移
  audit(req, '手动备份', '系统', r.dir);
  res.json(r);
});

/* ---------- 内容集合 CRUD（super/admin 共享内容库；users 按层级） ---------- */
const COLLS = { materials: 1, quizzes: 1, packages: 1, maps: 1, tasks: 1, users: 1, drills: 1, projects: 1, cultureQuestions: 1, csRules: 1, learningMaps: 1, subDepartments: 1, orgUnits: 1, competencies: 1, competencyAssignments: 1, companyProfile: 1, homeworkSubmissions: 1, rolePerms: 1, marketItems: 1, marketJobs: 1, taskReports: 1, badgeDefs: 1, levelDefs: 1, towerConfig: 1 };
const SUPER_ONLY_COLLS = { projects: 1, rolePerms: 1, orgUnits: 1, badgeDefs: 1, levelDefs: 1, towerConfig: 1 };
const SOFT_DELETE_COLLS = { users: 1, materials: 1, quizzes: 1, packages: 1, maps: 1, projects: 1, learningMaps: 1, homeworkSubmissions: 1 };
const VERSIONED_COLLS = { materials: 1, quizzes: 1, packages: 1, maps: 1, tasks: 1, projects: 1, learningMaps: 1, competencies: 1 };
app.post('/api/:coll/:id/new-version', auth, staff, (req, res) => {
  if (!VERSIONED_COLLS[req.params.coll]) return res.status(404).json({ error: '该内容不支持复制新版' });
  if (SUPER_ONLY_COLLS[req.params.coll] && req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可复制该项' });
  const db = store.DB, rawColl = req.params.coll, coll = rawColl === 'tasks' ? 'maps' : rawColl;
  const arr = db[coll] || [], old = arr.find(x => x.id === req.params.id && !x.isDeleted);
  if (!old) return res.status(404).json({ error: '原内容不存在' });
  if (coll === 'maps' && req.user.role === 'admin' && old.createdBy !== req.user.id) return res.status(403).json({ error: '只能复制自己创建的学习项目' });
  const next = JSON.parse(JSON.stringify(old));
  next.id = store.uid(coll.slice(0, 3));
  next.version = (Number(old.version) || 1) + 1;
  next.sourceId = old.sourceId || old.id;
  next.sourceVersion = old.version || 1;
  next.published = false;
  next.lockedAt = '';
  next.lockedBy = '';
  next.createdAt = new Date().toISOString();
  next.updatedAt = next.createdAt;
  next.isDeleted = false;
  if (next.title) next.title = next.title + ' v' + next.version;
  if (next.name) next.name = next.name + ' v' + next.version;
  if (coll === 'maps') {
    next.assignedTo = [];
    next.createdBy = req.user.role === 'admin' ? req.user.id : (next.createdBy || req.user.id);
  }  if (coll === 'projects') {
      next.assignedTo = [];
      next.targetScope = normalizeOrgScope(next.targetScope);
  }
arr.unshift(next);
  store.persist(coll);
  audit(req, '复制新版', rawColl === 'tasks' ? '学习项目' : coll, old.id + ' -> ' + next.id);
  res.json(next);
});
app.put('/api/:coll/:id', auth, staff, (req, res) => {
  if (!COLLS[req.params.coll]) return res.status(404).json({ error: '未知集合' });
  if (SUPER_ONLY_COLLS[req.params.coll] && req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可设置该项' });
  const db = store.DB, rawColl = req.params.coll, coll = rawColl === 'tasks' ? 'maps' : rawColl, id = req.params.id, obj = req.body || {};
  obj.id = id;
  if (coll === 'quizzes') {
    const previous = db.quizzes.find(q => q.id === id);
    if (previous && !!previous.examOnly !== !!obj.examOnly) return res.status(400).json({ error: '试卷创建后不能更改练习卷或考试卷类型，请新建试卷' });
    obj.examOnly = !!obj.examOnly;
    if (obj.examOnly && (!Number.isSafeInteger(Number(obj.maxAttempts)) || Number(obj.maxAttempts) < 1)) obj.maxAttempts = 1;
  }
  if (coll === 'users') {
    const ex = db.users.find(u => u.id === id);
    // 一级管理员拥有二级管理员的全部功能，并额外可以管理二级管理员。
    if (req.user.role === 'super') {
      if (obj.role === 'student') {
        const owner = db.users.find(u => u.role === 'admin' && u.id === obj.adminId);
        if (!owner) return res.status(400).json({ error: '请选择学员归属的二级管理员' });
        obj.parentId = undefined;
      } else {
        obj.role = 'admin';
        obj.parentId = req.user.id;
        obj.adminId = undefined;
      }
    } else {
      obj.role = 'student';
      obj.adminId = req.user.id;
      obj.parentId = undefined;
    }
    if (ex && req.user.role === 'admin' && ex.adminId !== req.user.id) return res.status(403).json({ error: '只能管理自己的学员' });
    obj.account = String(obj.account || '').trim();
    obj.jobNo = String(obj.jobNo || '').trim();
      obj.targetScope = normalizeOrgScope(obj.targetScope);
    obj.phone = String(obj.phone || '').replace(/\s+/g, '');
    obj.dingUserId = String(obj.dingUserId || '').trim();
    obj.dingUnionId = String(obj.dingUnionId || '').trim();
    obj.dingCorpId = String(obj.dingCorpId || '').trim();
    obj.dingMobile = String(obj.dingMobile || '').replace(/\s+/g, '');
    obj.studentProfileId = '';
    delete obj.createStudentProfile;
    const dup = activeRows(db.users).find(u => u.id !== id && ((obj.account && u.account === obj.account) || (obj.jobNo && u.jobNo === obj.jobNo) || (obj.phone && String(u.phone || '') === obj.phone)));
    if (dup) return res.status(409).json({ error: '\u8d26\u53f7\u3001\u5de5\u53f7\u6216\u624b\u673a\u53f7\u5df2\u5b58\u5728' });
    if (ex) {
      const changes = {};
      ['account', 'jobNo', 'phone', 'department', 'subDepartment', 'career', 'jobLevel', 'adminId', 'dingUserId', 'dingUnionId', 'dingCorpId'].forEach(k => {
        if (String(ex[k] || '') !== String(obj[k] || '')) changes[k] = { from: ex[k] || '', to: obj[k] || '' };
      });
      obj.identityHistory = Object.keys(changes).length
        ? (ex.identityHistory || []).concat([{ at: new Date().toISOString(), by: req.user.id, changes }]).slice(-100)
        : (ex.identityHistory || []);
    }
    if (obj.pwd && (!ex || obj.pwd !== ex.pwd)) {
      if (String(obj.pwd).length < 12) return res.status(400).json({ error: '密码至少 12 位' });
      obj.pwd = bcrypt.hashSync(String(obj.pwd), 8);
      delete obj.plainPwd;
      obj.mustChangePwd = true;
    } else if (ex) {
      obj.pwd = ex.pwd;
      delete obj.plainPwd;
      obj.mustChangePwd = !!ex.mustChangePwd;
      obj.passwordChangedAt = ex.passwordChangedAt;
      obj.onboardingDone = ex.onboardingDone !== false;
      obj.department = obj.department || ex.department || '';
    } else {
      return res.status(400).json({ error: '创建用户时必须设置密码' });
    }
    if (!ex && obj.role === 'student') obj.onboardingDone = false;
    if (!ex && obj.role !== 'student') obj.onboardingDone = true;
    obj.department = obj.department || '';
  }
  if (coll === 'maps') {
    obj.targetScope = normalizeOrgScope(obj.targetScope);
    if (req.user.role === 'admin') {
      const allowed = new Set(scopedStudents(db, req.user).map(u => u.id));
      obj.createdBy = req.user.id;
      obj.assignedTo = (obj.assignedTo || []).filter(uid => allowed.has(uid));
    } else {
      obj.createdBy = obj.createdBy || req.user.id;
    }
  }
  if (coll === 'learningMaps') {
    ensureLearningMapRecord(obj);
  }
  const publishErr = publishError(coll, obj);
  if (publishErr) return res.status(400).json({ error: publishErr });
  const arr = db[coll], i = arr.findIndex(x => x.id === id);
  const exRow = i >= 0 ? arr[i] : null;
  if (coll === 'homeworkSubmissions' && exRow) {
    if (req.user.role === 'admin') {
      const stu = db.users.find(u => u.id === exRow.userId);
      if (!stu || stu.adminId !== req.user.id) return res.status(403).json({ error: '只能批阅自己学员的作业' });
    }
    const sc = obj.score === '' || obj.score === undefined ? null : Math.max(0, Math.min(100, Math.round(Number(obj.score) || 0)));
    const next = Object.assign({}, exRow, {
      reviewed: !!obj.reviewed,
      score: sc,
      comment: String(obj.comment || '').slice(0, 2000),
      reviewedAt: obj.reviewedAt || new Date().toISOString(),
      reviewedBy: req.user.id
    });
    next.reviewHistory = (exRow.reviewHistory || []).concat([{ at: next.reviewedAt, by: req.user.id, score: next.score, comment: next.comment }]).slice(-50);
    arr[i] = next;
    store.persist();
    audit(req, '批阅', '作业', id);
    return res.json(next);
  }
  const lockErr = protectPublishedRecord(db, coll, exRow, obj, req.user);
  if (lockErr) return res.status(409).json({ error: lockErr });
  if (coll === 'maps') db.taskReports = (db.taskReports || []).filter(r => r.taskId !== id);
  if (i >= 0) arr[i] = Object.assign({}, arr[i], obj); else { if (!obj.createdAt) obj.createdAt = new Date().toISOString(); arr.unshift(obj); }
  store.persist();
  const saved = arr.find(x => x.id === id);
  audit(req, (i >= 0 ? '更新' : '新建'), rawColl === "tasks" ? "å­¦ä¹ é¡¹ç®" : coll, id);
  res.json(coll === 'users' ? pub(saved) : saved);
});
app.delete('/api/:coll/:id', auth, staff, (req, res) => {
  if (!COLLS[req.params.coll]) return res.status(404).json({ error: '未知集合' });
  if (SUPER_ONLY_COLLS[req.params.coll] && req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可删除该项' });
  const db = store.DB, rawColl = req.params.coll, coll = rawColl === 'tasks' ? 'maps' : rawColl;
  if (coll === 'users') {
    const u = db.users.find(x => x.id === req.params.id);
    if (u) {
      if (u.id === req.user.id) return res.status(400).json({ error: '不能删除当前登录账号' });
      if (u.role === 'super') return res.status(403).json({ error: '一级管理员账号不能删除' });
      if (req.user.role === 'admin' && u.role !== 'student') return res.status(403).json({ error: '二级管理员只能删除自己管理的学员' });
      if (req.user.role === 'admin' && u.adminId !== req.user.id) return res.status(403).json({ error: '只能删除自己的学员' });
      if (u.role === 'admin') db.users.filter(x => x.adminId === u.id).forEach(x => { x.isDeleted = true; x.deletedAt = new Date().toISOString(); x.deletedBy = req.user.id; });
    }
  }
  const row = (db[coll] || []).find(x => x.id === req.params.id);
  // 学习地图/学习项目：一级管理员输入删除密码后可强制删除，并级联清除相关学习记录
  const FORCE_DELETE_COLLS = { maps: 1, learningMaps: 1, projects: 1 };
  const wantForce = FORCE_DELETE_COLLS[coll] && (req.query.force === '1' || (req.body && req.body.force));
  let forced = false;
  if (wantForce) {
    if (req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可强制删除并清除学习记录' });
    const wait = forceDeleteBlocked(req.user.id);
    if (wait) { res.set('Retry-After', String(wait)); return res.status(429).json({ error: '验证失败次数过多，请稍后再试' }); }
    const pw = (req.body && req.body.pw) || '';
    if (!pw || !req.user.pwd || !bcrypt.compareSync(String(pw), req.user.pwd)) { recordForceDeleteFailure(req.user.id); return res.status(403).json({ error: '当前管理员密码不正确' }); }
    forceDeleteGuard.delete(req.user.id);
    forced = true;
    if (row) cascadeDeleteLearningRecords(db, coll, row);
  }
  if (coll === 'homeworkSubmissions' && row && req.user.role === 'admin') {
    const stu = db.users.find(u => u.id === row.userId);
    if (!stu || stu.adminId !== req.user.id) return res.status(403).json({ error: '只能管理自己学员的作业' });
  }
  if (!forced && row && ['materials', 'quizzes', 'packages', 'maps', 'projects', 'learningMaps'].includes(coll) && recordUsageCount(db, coll, row.id) > 0) {
    return res.status(409).json({ error: '该内容已有历史学习/考试/分配记录，不能删除；请改为下架或停用。' });
  }
  if (SOFT_DELETE_COLLS[coll] && row && !forced) {
    row.isDeleted = true;
    row.deletedAt = new Date().toISOString();
    row.deletedBy = req.user.id;
  } else {
    db[coll] = db[coll].filter(x => x.id !== req.params.id);
  }
  if (coll === 'maps') db.taskReports = (db.taskReports || []).filter(r => r.taskId !== req.params.id);
  if (coll === 'users') {
    db.maps.forEach(m => { m.assignedTo = (m.assignedTo || []).filter(id => db.users.some(u => u.id === id && !u.isDeleted)); });
  }
  store.persist(); audit(req, '删除', rawColl === "tasks" ? "å­¦ä¹ é¡¹ç®" : coll, req.params.id); res.json({ ok: true });
});

/* ---------- 问题反馈：学员提交，仅一级管理员查看 ---------- */
app.post('/api/feedback', auth, (req, res) => {
  const db = store.DB, b = req.body || {}, me = learningUser(req);
  const types = ['学习内容', '操作体验', '其他'];
  const type = types.indexOf(b.type) >= 0 ? b.type : '其他';
  const content = String(b.content || '').trim();
  if (!content) return res.status(400).json({ error: '请填写反馈内容' });
  const rec = { id: store.uid('fb'), userId: me.id, userName: me.name, jobNo: me.jobNo || '', dept: me.department || '', role: me.role, type, content: content.slice(0, 2000), status: '未读', at: new Date().toISOString() };
  db.feedback = db.feedback || [];
  db.feedback.unshift(rec);
  store.persist();
  audit(req, '提交', '问题反馈', rec.id);
  res.json({ ok: true, feedback: rec });
});
app.get('/api/feedback', auth, (req, res) => {
  if (req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可查看问题反馈' });
  res.json(store.DB.feedback || []);
});
app.post('/api/feedback/:id/read', auth, (req, res) => {
  if (req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可操作' });
  const db = store.DB, f = (db.feedback || []).find(x => x.id === req.params.id);
  if (f) { f.status = (req.body && req.body.status) || '已读'; store.persist(); }
  res.json({ ok: true });
});
app.delete('/api/feedback/:id', auth, (req, res) => {
  if (req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可操作' });
  const db = store.DB;
  db.feedback = (db.feedback || []).filter(x => x.id !== req.params.id);
  store.persist();
  res.json({ ok: true });
});

/* ---------- 课后作业提交：学员上传 ---------- */
app.post('/api/homework', auth, (req, res) => {
  const db = store.DB, b = req.body || {}, me = learningUser(req);
  const refId = String(b.refId || '').trim();
  if (!refId) return res.status(400).json({ error: '缺少作业标识' });
  const rec = { id: store.uid('hw'), userId: me.id, userName: me.name, jobNo: me.jobNo || '', dept: me.department || '', refId, refTitle: String(b.title || '').slice(0, 120), url: b.url || '', name: String(b.name || '作业文件').slice(0, 200), at: new Date().toISOString() };
  db.homeworkSubmissions = db.homeworkSubmissions || [];
  const prev = activeRows(db.homeworkSubmissions).filter(x => x.userId === me.id && x.refId === refId);
  rec.version = prev.length + 1;
  rec.status = 'submitted';
  rec.requirementSnapshot = { refId, title: String(b.title || '').slice(0, 120) };
  rec.fileSnapshot = { url: b.url || '', name: String(b.name || '作业文件').slice(0, 200) };
  db.homeworkSubmissions.push(rec);
  store.persist();
  audit(req, '提交', '课后作业', refId);
  res.json({ ok: true, submission: rec });
});

/* ---------- 学员：进度 / 交卷 ---------- */
app.post('/api/progress', auth, (req, res) => {
  const db = store.DB, b = req.body || {}, me = learningUser(req);
  const pkg = (db.packages || []).find(p => p.id === b.pkgId && !p.isDeleted);
  const formalIds = pkg ? (pkg.items || []).filter(it => it.type === '试题' && isExamOnly(db, it.ref)).map(it => it.ref) : [];
  if (b.defeated && formalIds.some(id => !quizDoneFor(db, me.id, id))) return res.status(403).json({ error: '请先通过正式考试' });
  let e = db.progress.find(p => p.userId === me.id && p.pkgId === b.pkgId);
  if (!e) { e = { userId: me.id, pkgId: b.pkgId, studied: false, defeated: false, score: 0, date: store.nowDate() }; db.progress.push(e); }
  if (b.studied) e.studied = true;
  if (b.defeated) { e.defeated = true; e.score = Math.max(e.score || 0, b.score || 0); }
  store.persist('progress'); audit(req, '学习进度', '学习包', b.pkgId); res.json(e);
});
app.post('/api/checkin', auth, (req, res) => {
  const db = store.DB, today = store.nowDate(), me = learningUser(req);
  db.checkins = db.checkins || [];
  let e = db.checkins.find(c => c.userId === me.id && c.date === today);
  if (!e) { e = { id: store.uid('ck'), userId: me.id, date: today }; db.checkins.push(e); }
  store.persist('checkins'); audit(req, '打卡', '学习成长', today); res.json({ checkin: e, growth: growthFor(db, me), leaderboard: leaderboard(db) });
});
app.post('/api/submission', auth, (req, res) => {
  const db = store.DB, b = req.body || {}, me = learningUser(req);
  const quiz = db.quizzes.find(q => q.id === b.quizId);
  if (!quiz) return res.status(404).json({ error: '试卷不存在' });
  if (quiz.examOnly) return res.status(403).json({ error: '正式考试卷不能作为练习提交' });
  const sub = { id: store.uid('s'), userId: me.id, quizId: b.quizId, mode: b.mode || 'practice', score: b.score, full: b.full, date: store.nowDate(), submittedAt: new Date().toISOString(), detail: b.detail || [], durationSec: b.durationSec || 0, focusLost: b.focusLost || 0 };
  sub.quizSnapshot = snapshotQuiz(quiz);
  sub.answerSnapshot = b.answers || b.detail || [];
  sub.gradingSnapshot = gradeSnapshot(sub);
  db.submissions.push(sub);
  if (quiz) updateWrongsFromSubmission(db, me, quiz, sub);
  store.persist(['submissions', 'wrongs']); audit(req, '提交练习', '试卷', b.quizId); res.json({ submission: sub, wrongs: db.wrongs.filter(w => w.userId === me.id) });
});
app.get('/api/wrongs', auth, (req, res) => {
  const me = learningUser(req);
  res.json(visibleStudentWrongs(store.DB, me.id));
});
app.post('/api/wrongs/:id/master', auth, (req, res) => {
  const db = store.DB;
  const me = learningUser(req);
  const w = (db.wrongs || []).find(x => x.id === req.params.id && x.userId === me.id);
  if (!w || isExamOnly(db, w.quizId)) return res.status(404).json({ error: '错题不存在' });
  w.mastered = true; w.masteredDate = store.nowDate();
  store.persist(); audit(req, '掌握错题', '错题本', req.params.id); res.json(w);
});
/* ---------- 文化爬塔 ---------- */
// 爬塔题目含答案下发（前端答错即时失败需要本地判定；本功能为低风险趣味答题）
function towerQ(q) {
  return { id: q.id, type: q.type, stem: q.stem, options: q.options || [], timeSec: Math.max(3, Math.min(120, q.timeSec || 5)), answer: q.answer, analysis: q.analysis || '' };
}
function cultureAnswerRight(q, given) {
  if (q.type === 'multi') {
    const want = (Array.isArray(q.answer) ? q.answer : [q.answer]).map(Number).sort().join(',');
    const got = (Array.isArray(given) ? given : (given == null ? [] : [given])).map(Number).sort().join(',');
    return want === got && want !== '';
  }
  return Number(given) === Number(q.answer);
}
function normTopic(db, t) {
  const cfg = getTowerConfig(db);
  t = String(t || '文化').trim();
  return cfg.topics.indexOf(t) >= 0 ? t : cfg.topics[0];
}
function towerUseAttempt(u, topic, limit) {
  const today = store.nowDate();
  if (!u.towerAttempts || u.towerAttempts.date !== today) u.towerAttempts = { date: today, used: {} };
  const used = u.towerAttempts.used[topic] || 0;
  if (used >= limit) return false;
  u.towerAttempts.used[topic] = used + 1;
  return true;
}
// 开始挑战：校验当日次数，扣减一次，返回该主题打乱后的题目（含答案，前端答错即时判负）
app.get('/api/culture/start', auth, (req, res) => {
  const db = store.DB, cfg = getTowerConfig(db);
  const topic = normTopic(db, req.query.topic);
  const me = db.users.find(u => u.id === req.user.id);
  const usedToday = (towerAttemptsToday(me)[topic]) || 0;
  if (usedToday >= cfg.dailyLimit) {
    return res.status(429).json({ error: '今日「' + topic + '」挑战次数已用完（每日 ' + cfg.dailyLimit + ' 次），明天再来吧！', attemptsLeft: 0 });
  }
  const bank = (db.cultureQuestions || []).filter(q => (q.topic || '文化') === topic);
  if (!bank.length) return res.status(400).json({ error: '「' + topic + '」题库还没有题目，请联系管理员添加。' });
  let resumeFloor = towerResumeOf(me, topic, bank.length);
  if (resumeFloor >= bank.length) {
    resumeFloor = 0;
    setTowerResume(me, topic, 0);
  }
  const runBank = bank.slice(resumeFloor);
  towerUseAttempt(me, topic, cfg.dailyLimit);
  store.persist(['users']);
  res.json({ topic, questions: runBank.map(towerQ), best: towerFloorOf(me, topic), resumeFloor, total: bank.length, attemptsLeft: cfg.dailyLimit - (usedToday + 1), xpPerFloor: cfg.xpPerFloor });
});
// 交卷：floor = 从第一题起连续答对的题数（答错/超时即止）；刷新该主题最高楼层；错题入错题集
app.post('/api/culture/submit', auth, (req, res) => {
  const db = store.DB, b = req.body || {}, items = b.answers || [];
  const topic = normTopic(db, b.topic);
  const total = (db.cultureQuestions || []).filter(q => (q.topic || '文化') === topic).length;
  const me = db.users.find(u => u.id === req.user.id);
  const startFloor = towerResumeOf(me, topic, total);
  db.wrongs = db.wrongs || [];
  let floor = startFloor, stopped = false;
  const review = [];
  for (const it of items) {
    const q = (db.cultureQuestions || []).find(x => x.id === it.qid && (x.topic || '文化') === topic);
    if (!q) continue;
    const timedOut = !!it.timedOut;
    const right = !stopped && !timedOut && cultureAnswerRight(q, it.answer);
    review.push({ qid: q.id, stem: q.stem, right, timedOut, answer: q.answer, analysis: q.analysis || '' });
    if (right) { floor++; continue; }
    // 第一道答错/超时：记录错题并结束统计
    if (!stopped) {
      stopped = true;
      const old = db.wrongs.find(w => w.userId === req.user.id && w.quizId === 'culture' && w.questionId === q.id);
      const row = old || { id: store.uid('w'), userId: req.user.id, quizId: 'culture', questionId: q.id, times: 0, mastered: false };
      row.times = (row.times || 0) + 1; row.mastered = false; row.lastDate = store.nowDate();
      row.snapshot = { quizTitle: '文化爬塔·' + topic, type: q.type, stem: q.stem, options: q.options || [], answer: q.answer, analysis: q.analysis || '', points: 0 };
      row.lastFeedback = timedOut ? '答题超时' : '';
      if (!old) db.wrongs.push(row);
    }
  }
  setTowerResume(me, topic, floor >= total ? 0 : floor);
  const prevBest = towerFloorOf(me, topic);
  const isBest = floor > prevBest;
  if (isBest) setTowerFloor(me, topic, floor);
  store.persist(['wrongs', 'users']);
  audit(req, '文化爬塔', topic + '题库', '到达 ' + floor + ' 层');
  res.json({ topic, floor, resumeFloor: towerResumeOf(me, topic, total), total, answered: items.length, best: towerFloorOf(me, topic), isBest, review, ranking: cultureRanking(db, topic), growth: growthFor(db, me), wrongs: db.wrongs.filter(w => w.userId === me.id) });
});
app.get('/api/culture/ranking', auth, (req, res) => {
  const db = store.DB, topic = normTopic(db, req.query.topic);
  res.json({ topic, ranking: cultureRanking(db, topic), best: towerFloorOf(req.user, topic) });
});
app.get('/api/tower/snapshot', auth, (req, res) => {
  const db = store.DB, me = db.users.find(u => u.id === req.user.id) || req.user;
  res.json(towerSnapshot(db, me));
});

app.post('/api/material-progress', auth, (req, res) => {
  const db = store.DB, b = req.body || {}, me = learningUser(req);
  if (!b.materialId) return res.status(400).json({ error: '缺少资料 ID' });
  db.materialProgress = db.materialProgress || [];
  let e = db.materialProgress.find(p => p.userId === me.id && p.materialId === b.materialId && (p.pkgId || '') === (b.pkgId || ''));
  if (!e) { e = { id: store.uid('mp'), userId: me.id, materialId: b.materialId, pkgId: b.pkgId || '', readPct: 0, videoPct: 0, completed: false, date: store.nowDate() }; db.materialProgress.push(e); }
  e.readPct = Math.max(e.readPct || 0, Math.min(100, Number(b.readPct) || 0));
  e.videoPct = Math.max(e.videoPct || 0, Math.min(100, Number(b.videoPct) || 0));
  e.completed = !!(e.completed || b.completed || e.readPct >= 95 || e.videoPct >= 90);
  e.date = store.nowDate();
  const pkgProgress = e.completed ? upsertPackageStudied(db, me.id, e.pkgId) : null;
  store.persist(['materialProgress', 'progress']); audit(req, '资料学习', '资料', b.materialId); res.json({ materialProgress: e, packageProgress: pkgProgress, growth: growthFor(db, me) });
});
app.post('/api/note', auth, (req, res) => {
  const db = store.DB, b = req.body || {}, me = learningUser(req);
  if (!b.materialId) return res.status(400).json({ error: '缺少资料 ID' });
  db.notes = db.notes || [];
  let e = db.notes.find(n => n.userId === me.id && n.materialId === b.materialId);
  if (!e) { e = { id: store.uid('n'), userId: me.id, materialId: b.materialId, note: '', favorite: false, liked: false, date: store.nowDate() }; db.notes.push(e); }
  if (typeof b.note === 'string') e.note = b.note.slice(0, 6000);
  if (typeof b.favorite === 'boolean') e.favorite = b.favorite;
  if (typeof b.liked === 'boolean') e.liked = b.liked;
  e.date = store.nowDate();
  store.persist('notes'); audit(req, '保存笔记收藏', '资料', b.materialId); res.json(e);
});
async function gradeFormalExam(quiz, answers, provider) {
  if (!Array.isArray(quiz.questions) || !quiz.questions.length || !Array.isArray(answers) || answers.length !== quiz.questions.length) {
    const err = new Error('请提交完整的考试作答'); err.status = 400; throw err;
  }
  const items = []; let total = 0, full = 0, ai = false, providerName = '';
  for (let i = 0; i < quiz.questions.length; i++) {
    const q = quiz.questions[i], points = Number(q.points);
    if (!Number.isFinite(points) || points <= 0 || points > 10000) { const e = new Error('试题分值无效'); e.status = 400; throw e; }
    let got = 0, ok = false, fb = '';
    if (q.type === 'single' || q.type === 'judge') {
      const a = answers[i];
      if (a !== null && (!Number.isInteger(a) || a < 0 || a >= (q.options || []).length)) { const e = new Error('作答选项无效'); e.status = 400; throw e; }
      ok = a !== null && a === q.answer; got = ok ? points : 0; fb = ok ? '回答正确。' : '回答有误。';
    } else if (q.type === 'multi') {
      const a = answers[i];
      if (!Array.isArray(a) || a.some(x => !Number.isInteger(x) || x < 0 || x >= (q.options || []).length) || new Set(a).size !== a.length || !Array.isArray(q.answer)) { const e = new Error('作答选项无效'); e.status = 400; throw e; }
      const correct = q.answer.slice().sort((x,y)=>x-y), selected = a.slice().sort((x,y)=>x-y);
      ok = selected.length > 0 && selected.length === correct.length && selected.every((x,n)=>x===correct[n]);
      got = ok ? points : (selected.length && selected.every(x=>correct.includes(x)) ? Math.round(points * 0.4) : 0);
      fb = ok ? '全部选对。' : (got ? '部分选对。' : '回答有误。');
    } else if (q.type === 'essay') {
      if (typeof answers[i] !== 'string' || answers[i].length > 10000) { const e = new Error('问答题作答无效'); e.status = 400; throw e; }
      const result = await ds.gradeEssay(q, answers[i], { provider });
      got = Math.max(0, Math.min(points, Number(result.score) || 0)); ok = got >= points * 0.6;
      fb = '问答题已批阅。';
      ai = ai || !!result.ai; providerName = providerName || result.providerName || '';
    } else { const e = new Error('不支持的考试题型'); e.status = 400; throw e; }
    total += got; full += points; items.push({i, qid:q.id, got, points, ok, fb, type:q.type});
  }
  return {total, full, items, ai, providerName};
}
const examGradingLocks = new Set();
app.post('/api/exam-submit', auth, async (req, res) => {
  const db = store.DB, b = req.body || {}, me = learningUser(req);
  const quiz = db.quizzes.find(q => q.id === b.quizId);
  if (!quiz || quiz.isDeleted || quiz.published === false) return res.status(404).json({ error: '试卷不存在' });
  if (!quiz.examOnly) return res.status(400).json({ error: '练习卷不能用于正式考试，请创建正式考试卷' });
  if (req.user.role === 'student' && !examQuizAssigned(db, quiz.id, me)) return res.status(403).json({ error: '该考试未分配给你' });
  const lockKey = me.id + ':' + quiz.id;
  if (examGradingLocks.has(lockKey)) return res.status(409).json({ error: '考试正在批阅，请稍候' });
  examGradingLocks.add(lockKey);
  try {
  // 考试次数上限：quiz.maxAttempts>0 时，超过则拒绝（0/空=不限）
  const maxAtt = Number(quiz.maxAttempts) || 0;
  if (maxAtt > 0) {
    const used = (db.exams || []).filter(e => e.userId === me.id && e.quizId === b.quizId).length;
    if (used >= maxAtt) return res.status(403).json({ error: '本场考试最多可考 ' + maxAtt + ' 次，你已考满，如需补考请联系管理员。' });
  }
  let graded;
  try { graded = await gradeFormalExam(quiz, b.answers, b.provider); }
  catch (e) { return res.status(e.status || 500).json({ error: e.message || '考试批阅失败' }); }
  const exam = { id: store.uid('ex'), userId: me.id, quizId: b.quizId, score: graded.total, full: graded.full, date: store.nowDate(), submittedAt: new Date().toISOString(), durationSec: b.durationSec || 0, focusLost: b.focusLost || 0, detail: graded.items };
  exam.quizSnapshot = snapshotQuiz(quiz);
  exam.answerSnapshot = b.answers || b.detail || [];
  exam.gradingSnapshot = gradeSnapshot(exam);
  db.exams = db.exams || []; db.exams.push(exam);
  db.submissions.push(Object.assign({}, exam, { id: store.uid('s'), examId: exam.id, mode: 'exam' }));
  // Exam questions stay private, including from the learner's practice wrong-answer review.

  const ranking = db.exams.filter(e => e.quizId === b.quizId).map(e => {
    const u = db.users.find(x => x.id === e.userId);
    return { id: e.id, name: u ? (u.nickname || u.name) : '学员', score: e.score, full: e.full, pct: e.full ? Math.round(e.score / e.full * 100) : 0, durationSec: e.durationSec, focusLost: e.focusLost, date: e.date };
  }).sort((a, b) => b.pct - a.pct || a.durationSec - b.durationSec).slice(0, 20);
  store.persist(['exams', 'submissions', 'wrongs']); audit(req, '提交正式考试', '试卷', b.quizId); res.json({ exam: req.user.role === 'student' ? publicStudentRecord(db, exam) : exam, ranking, grading: { ai: graded.ai, providerName: graded.providerName }, wrongs: visibleStudentWrongs(db, me.id) });
  } catch (e) {
    console.error('正式考试处理失败', e.message);
    if (!res.headersSent) res.status(500).json({ error: '考试提交失败，请稍后重试' });
  } finally { examGradingLocks.delete(lockKey); }
});
app.post('/api/certificate', auth, (req, res) => {
  const db = store.DB, me = learningUser(req);
  const mp = certificateReadyMap(db, me.id);
  if (!mp) return res.status(400).json({ error: '完成任意一项学习项目后才能生成证书' });
  db.certificates = db.certificates || [];
  let cert = db.certificates.find(c => c.userId === me.id && c.mapId === mp.id);
  if (!cert) {
    cert = { id: store.uid('cert'), serial: 'ZC-' + new Date().getFullYear() + '-' + crypto.randomBytes(3).toString('hex').toUpperCase(), userId: me.id, name: me.nickname || me.name, mapId: mp.id, mapTitle: mp.title, date: store.nowDate() };
    db.certificates.push(cert);
  }
  store.persist(); audit(req, '生成证书', '学习项目', mp.id); res.json(cert);
});

/* ---------- AI 批阅 ---------- */
app.post('/api/ai-grade', auth, async (req, res) => {
  const { quizId, answers, provider } = req.body || {};
  const quiz = store.DB.quizzes.find(q => q.id === quizId);
  if (!quiz) return res.status(404).json({ error: '试卷不存在' });
  if (quiz.examOnly && req.user.role === 'student') return res.status(403).json({ error: '正式考试卷不能单独批阅' });
  const results = [];
  for (const q of quiz.questions) { if (q.type !== 'essay') continue; const r = await ds.gradeEssay(q, (answers || {})[q.id], { provider }); results.push(Object.assign({ qid: q.id }, r)); }
  res.json({ results, ai: ds.hasKey });
});

/* ---------- 文件上传（各类文件/视频/音频，最大 500MB） ---------- */
function cleanText(text) {
  return String(text || '').replace(/\u0000/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
function workbookText(filePath) {
  const wb = XLSX.readFile(filePath, { sheetRows: 1000 });
  return cleanText(wb.SheetNames.map(name => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
    return '【工作表：' + name + '】\n' + rows.map(r => r.map(c => String(c || '').trim()).filter(Boolean).join(' | ')).filter(Boolean).join('\n');
  }).join('\n\n'));
}
function localUploadPathFromUrl(url) {
  const base = path.basename(String(url || ''));
  if (!base) return '';
  const root = path.resolve(__dirname, 'uploads');
  const filePath = path.resolve(root, base);
  if (filePath !== root && filePath.startsWith(root + path.sep)) return filePath;
  return '';
}
function workbookPreview(filePath, sheetName, offset, limit) {
  offset = Math.max(0, Math.min(10000, Number(offset) || 0));
  limit = Math.max(1, Math.min(80, Number(limit) || 40));
  const wb = XLSX.readFile(filePath, { sheetRows: Math.min(10080, offset + limit + 1) });
  const sheets = wb.SheetNames || [];
  const sheet = sheets.includes(sheetName) ? sheetName : sheets[0];
  if (!sheet) return { sheet: '', sheets: [], offset, limit, rows: [], hasMore: false };
  const allRows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '', raw: false });
  const rows = allRows.slice(offset, offset + limit).map(r => (r || []).slice(0, 30).map(c => String(c == null ? '' : c)));
  return { sheet, sheets, offset, limit, rows, hasMore: allRows.length > offset + limit };
}
let cachedSoffice = undefined;
function findSoffice() {
  if (cachedSoffice !== undefined) return cachedSoffice;
  const list = [process.env.SOFFICE_PATH, 'soffice', 'libreoffice'].filter(Boolean);
  for (const cmd of list) {
    try {
      const r = childProcess.spawnSync(cmd, ['--version'], { timeout: 2500, windowsHide: true });
      if (!r.error && r.status === 0) { cachedSoffice = cmd; return cmd; }
    } catch (e) {}
  }
  cachedSoffice = '';
  return '';
}
function convertOfficeToPdf(filePath) {
  return new Promise(resolve => {
    const ext = path.extname(filePath || '').toLowerCase();
    if (!['.doc', '.docx', '.ppt', '.pptx'].includes(ext)) return resolve(null);
    const soffice = findSoffice();
    if (!soffice) return resolve({ url: '', status: '未检测到 LibreOffice，已保留原文件；如需在线翻页预览，请把 Office 文件另存为 PDF 后上传，或在服务器安装 LibreOffice' });
    const outDir = path.join(__dirname, 'uploads', 'previews');
    fs.mkdirSync(outDir, { recursive: true });
    const child = childProcess.spawn(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', outDir, filePath], { windowsHide: true });
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; child.kill(); resolve({ url: '', status: 'Office 转 PDF 超时，已保留原文件' }); } }, 60000);
    child.on('close', code => {
      if (done) return;
      done = true; clearTimeout(timer);
      const pdfName = path.basename(filePath, ext) + '.pdf';
      const pdfPath = path.join(outDir, pdfName);
      if (code === 0 && fs.existsSync(pdfPath)) return resolve({ url: '/uploads/previews/' + pdfName, status: '已自动转为 PDF 预览' });
      resolve({ url: '', status: 'Office 转 PDF 未成功，已保留原文件' });
    });
    child.on('error', () => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ url: '', status: 'Office 转 PDF 未成功，已保留原文件' });
    });
  });
}
async function extractPdfText(filePath) {
  const maxBytes = 20 * 1024 * 1024, maxPages = 200, maxChars = 120000;
  if (fs.statSync(filePath).size > maxBytes) return { text:'', status:'PDF 超过自动提取大小限制，请手动补充正文' };
  if (!pdfModulePromise) pdfModulePromise = import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
  const lib = await pdfModulePromise;
  const data = new Uint8Array(fs.readFileSync(filePath));
  const task = lib.getDocument({ data, isEvalSupported:false, useSystemFonts:true });
  let doc;
  try {
    doc = await task.promise;
    const chunks = []; let chars = 0;
    for (let i=1; i<=Math.min(doc.numPages,maxPages) && chars<maxChars; i++) {
      const page = await doc.getPage(i), content = await page.getTextContent();
      const line = content.items.map(item => item.str || '').join(' ');
      chunks.push(line); chars += line.length;
      page.cleanup();
    }
    const limited = doc.numPages > maxPages || chars >= maxChars;
    return { text:cleanText(chunks.join('\n')).slice(0,maxChars), status:limited ? '已提取 PDF 正文（部分内容）' : '已提取 PDF 正文' };
  } finally { await task.destroy(); }
}
async function extractTextFromFile(file) {
  const original = Buffer.from(file.originalname, 'latin1').toString('utf8');
  const ext = path.extname(original || file.originalname).toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase();
  try {
    if (['.txt', '.md', '.csv', '.json'].includes(ext) || mime.startsWith('text/')) {
      return { text: cleanText(fs.readFileSync(file.path, 'utf8')), status: '已提取纯文本' };
    }
    if (['.xlsx', '.xls', '.csv'].includes(ext)) {
      return { text: workbookText(file.path), status: '已提取表格文字' };
    }
    if (ext === '.docx') {
      if (!mammoth) return { text: '', status: '未安装 Word 提取依赖 mammoth，请重新运行 start.bat 安装依赖' };
      const r = await mammoth.extractRawText({ path: file.path });
      return { text: cleanText(r.value), status: '已提取 Word 正文' };
    }
    if (ext === '.pdf' || mime === 'application/pdf') {
      return await extractPdfText(file.path);
    }
    if (['.ppt', '.pptx'].includes(ext)) {
      return { text: '', status: 'PPT 已上传；前端提供原文件打开/下载，如需 AI 读取可补充文字简介或后续接入课件转换' };
    }
    if (mime.startsWith('video/') || mime.startsWith('audio/')) {
      return { text: '', status: '视频/音频已上传；如需 AI 读取，请补充文字简介或后续接入转写' };
    }
    if (mime.startsWith('image/')) {
      return { text: '', status: '图片已上传；如需 AI 读取，请补充文字简介或后续接入 OCR' };
    }
    return { text: '', status: '该文件类型暂未提取正文，可在资料正文中手动补充' };
  } catch (e) {
    return { text: '', status: '正文提取失败：' + e.message };
  }
}
async function convertDocxToHtml(filePath) {
  // 无 LibreOffice 时的 Word 兜底：用 mammoth 转成 HTML（保留段落、标题、列表、表格、内嵌图片），生成可内嵌预览的页面
  const ext = path.extname(filePath || '').toLowerCase();
  if (ext !== '.docx' || !mammoth) return null;
  try {
    const r = await mammoth.convertToHtml({ path: filePath }, { convertImage: mammoth.images.imgElement(function (image) {
      return image.read('base64').then(function (buf) { return { src: 'data:' + image.contentType + ';base64,' + buf }; });
    }) });
    const body = String(r.value || '').trim();
    if (!body) return null;
    const outDir = path.join(__dirname, 'uploads', 'previews');
    fs.mkdirSync(outDir, { recursive: true });
    const htmlName = path.basename(filePath, ext) + '.html';
    const doc = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'
      + 'html,body{margin:0}body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.85;color:#1d1d1f;background:#fff;padding:32px 40px;max-width:900px;margin:0 auto;word-wrap:break-word}'
      + 'img{max-width:100%;height:auto}table{border-collapse:collapse;width:100%;margin:12px 0}td,th{border:1px solid #ccc;padding:6px 10px}h1,h2,h3{line-height:1.4}p{margin:8px 0}'
      + '</style></head><body>' + body + '</body></html>';
    fs.writeFileSync(path.join(outDir, htmlName), doc, 'utf8');
    return { url: '/uploads/previews/' + htmlName, status: '已生成 Word 网页预览' };
  } catch (e) {
    return null;
  }
}
const SAFE_UPLOAD_EXTS = new Set(['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.csv', '.txt', '.md', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp4', '.mov', '.m4v', '.webm', '.mp3', '.wav', '.m4a']);
const SAFE_MIME_PREFIX = ['image/', 'video/', 'audio/', 'text/'];
const SAFE_MIMES = new Set(['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream']);
function decodeUploadName(name) {
  try { return Buffer.from(String(name || ''), 'latin1').toString('utf8'); } catch (e) { return String(name || ''); }
}
function safeUploadExt(file) {
  return path.extname(decodeUploadName(file.originalname) || file.originalname || '').toLowerCase();
}
function uploadFileFilter(req, file, cb) {
  const ext = safeUploadExt(file);
  const mime = String(file.mimetype || '').toLowerCase();
  const mimeOk = SAFE_MIMES.has(mime) || SAFE_MIME_PREFIX.some(p => mime.startsWith(p));
  if (!SAFE_UPLOAD_EXTS.has(ext) || !mimeOk || isInlineRiskFile('x' + ext)) return cb(new Error('不支持该文件类型，请上传文档、表格、图片、音视频等学习资料'));
  cb(null, true);
}
function quizFileFilter(req, file, cb) {
  const ext = safeUploadExt(file);
  if (!['.xlsx', '.xls', '.csv'].includes(ext)) return cb(new Error('请上传 Excel 或 CSV 试卷文件'));
  cb(null, true);
}
function sheetFileFilter(req, file, cb) {
  const ext = safeUploadExt(file);
  if (!['.xlsx', '.xls', '.csv'].includes(ext)) return cb(new Error('请上传 Excel 或 CSV 表格文件'));
  cb(null, true);
}
const studentSheetUp = multer({ storage: multer.memoryStorage(), fileFilter: sheetFileFilter, limits: { fileSize: 20 * 1024 * 1024 } });
const STUDENT_IMPORT_HEADERS = ['姓名', '工号', '花名', '中心', '部门', '直属上级', '职务', '职级'];
function cellText(v) { return String(v == null ? '' : v).trim(); }
function headerKey(v) { return cellText(v).replace(/\s+/g, '').toLowerCase(); }
function findHeaderIndex(header, keys) {
  const wanted = keys.map(headerKey);
  for (let i = 0; i < header.length; i++) {
    const h = headerKey(header[i]);
    if (wanted.some(k => h === k || (k && h.indexOf(k) >= 0))) return i;
  }
  return -1;
}
function parseStudentWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const rowsOut = [];
  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '', raw: false });
    if (!rows.length) continue;
    let hi = -1;
    for (let i = 0; i < Math.min(rows.length, 12); i++) {
      const row = rows[i] || [];
      if (row.some(c => /姓名|工号|花名|中心|部门|直属|职务|职级|name|job/i.test(cellText(c)))) { hi = i; break; }
    }
    if (hi < 0) hi = 0;
    const H = rows[hi] || [];
    const cols = {
      name: findHeaderIndex(H, ['姓名', '员工姓名', '真实姓名', 'name']),
      jobNo: findHeaderIndex(H, ['工号', '员工工号', 'jobNo', 'job_no', 'jobnumber']),
      nickname: findHeaderIndex(H, ['花名', '昵称', 'nickname']),
      center: findHeaderIndex(H, ['中心', '一级部门', 'center']),
      dept: findHeaderIndex(H, ['部门', '二级部门', '小组', 'dept', 'department']),
      supervisor: findHeaderIndex(H, ['直属上级', '直接上级', '指数上级', '上级', '归属管理员', 'supervisor']),
      career: findHeaderIndex(H, ['职务', '岗位', '职位', 'career', 'position']),
      jobLevel: findHeaderIndex(H, ['职级', '等级', 'jobLevel', 'level'])
    };
    for (let r = hi + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const item = {
        name: cols.name >= 0 ? cellText(row[cols.name]) : '',
        jobNo: cols.jobNo >= 0 ? cellText(row[cols.jobNo]) : '',
        nickname: cols.nickname >= 0 ? cellText(row[cols.nickname]) : '',
        center: cols.center >= 0 ? cellText(row[cols.center]) : '',
        dept: cols.dept >= 0 ? cellText(row[cols.dept]) : '',
        supervisor: cols.supervisor >= 0 ? cellText(row[cols.supervisor]) : '',
        career: cols.career >= 0 ? cellText(row[cols.career]) : '',
        jobLevel: cols.jobLevel >= 0 ? cellText(row[cols.jobLevel]) : '',
        rowNo: r + 1,
        sheetName
      };
      if (Object.values(item).some(v => typeof v === 'string' && v)) rowsOut.push(item);
    }
  }
  return rowsOut;
}
function findSupervisor(db, token) {
  const t = cellText(token);
  if (!t) return null;
  return activeRows(db.users || []).find(u => u.role !== 'student' && [u.jobNo, u.account, u.name, u.nickname, u.phone].some(v => v && cellText(v) === t)) || null;
}
app.get('/api/student-template', auth, staff, (req, res) => {
  const data = [
    STUDENT_IMPORT_HEADERS,
    ['示例学员', 'S009', '示例', '职能', '人资', '示例导师', '培训师', '初级'],
    ['张伟', 'S001', '小城', '运营', '京东', '王老师', '运营专员', 'P1']
  ];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = [{ wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 16 }, { wch: 10 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '学员名单');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename=student-template.xlsx');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});
app.post('/api/import-students', auth, staff, studentSheetUp.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '未收到名单表格文件' });
    const db = store.DB;
    const rows = parseStudentWorkbook(req.file.buffer);
    const imported = [], updated = [], skipped = [];
    const seen = new Set();
    rows.forEach(row => {
      const jobNo = cellText(row.jobNo);
      const name = cellText(row.name);
      if (!jobNo) { skipped.push({ row: row.rowNo, name, reason: '缺少工号' }); return; }
      if (!name) { skipped.push({ row: row.rowNo, jobNo, reason: '缺少姓名' }); return; }
      if (seen.has(jobNo)) { skipped.push({ row: row.rowNo, jobNo, reason: '表格内工号重复' }); return; }
      seen.add(jobNo);
      let adminId = req.user.role === 'admin' ? req.user.id : '';
      if (row.supervisor) {
        const sup = findSupervisor(db, row.supervisor);
        if (!sup) { skipped.push({ row: row.rowNo, jobNo, name, reason: '直属上级未匹配到管理员' }); return; }
        if (req.user.role !== 'super' && sup.id !== req.user.id) { skipped.push({ row: row.rowNo, jobNo, name, reason: '无权导入到其他管理员名下' }); return; }
        adminId = sup.id;
      }
      const existing = activeRows(db.users || []).find(u => u.jobNo === jobNo);
      if (existing && existing.role !== 'student') { skipped.push({ row: row.rowNo, jobNo, name, reason: '该工号已属于管理员账号' }); return; }
      if (existing && req.user.role !== 'super' && existing.adminId && existing.adminId !== req.user.id) {
        skipped.push({ row: row.rowNo, jobNo, name, reason: '该学员不归属当前管理员' });
        return;
      }
      const patch = {
        name,
        jobNo,
        account: jobNo,
        nickname: cellText(row.nickname),
        department: cellText(row.center) || '通用',
        subDepartment: cellText(row.dept),
        warzone: cellText(row.dept),
        career: cellText(row.career),
        jobLevel: cellText(row.jobLevel),
        adminId
      };
      if (existing) {
        Object.assign(existing, patch, { updatedAt: new Date().toISOString() });
        updated.push(existing);
      } else {
        skipped.push({ row: row.rowNo, jobNo, name, reason: '暂不支持通过导入创建账号；请先手动创建并设置密码' });
      }
    });
    store.persist('users');
    audit(req, '导入学员名单', '学员管理', '新增 ' + imported.length + '，更新 ' + updated.length + '，跳过 ' + skipped.length);
    res.json({ imported: imported.map(pub), updated: updated.map(pub), skipped });
  } catch (e) {
    res.status(400).json({ error: e.message || '学员名单导入失败' });
  }
});
function imageFileFilter(req, file, cb) {
  const ext = safeUploadExt(file);
  const mime = String(file.mimetype || '').toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || !mime.startsWith('image/')) return cb(new Error('请上传 PNG/JPG/WebP 截图'));
  cb(null, true);
}
function removeUploaded(file) {
  if (file && file.path) fs.promises.unlink(file.path).catch(() => {});
}
fs.mkdirSync(path.join(__dirname, 'uploads'), { recursive: true });
const storage = multer.diskStorage({
  destination: path.join(__dirname, 'uploads'),
  filename: (req, file, cb) => {
    const ext = safeUploadExt(file) || path.extname(file.originalname || '').toLowerCase();
    cb(null, Date.now() + '-' + Math.random().toString(36).slice(2, 6) + ext);
  }
});
const upload = multer({ storage, fileFilter: uploadFileFilter, limits: { fileSize: 500 * 1024 * 1024 } });
app.post('/api/upload', auth, staff, (req, res, next) => {
  upload.single('file')(req, res, async err => {
    if (err) return res.status(400).json({ error: err.message || '文件上传失败' });
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    try {
      const name = decodeUploadName(req.file.originalname);
      const extracted = await extractTextFromFile(req.file);
      let officePreview = await convertOfficeToPdf(req.file.path);
      let previewKind = officePreview && officePreview.url ? 'pdf' : '';
      // Word 文档在无法转 PDF 时，用 mammoth 生成网页版预览兜底，避免学员端“打不开/不显示”
      if (!previewKind && /\.docx$/i.test(req.file.originalname || req.file.path)) {
        const htmlPreview = await convertDocxToHtml(req.file.path);
        if (htmlPreview && htmlPreview.url) { officePreview = htmlPreview; previewKind = 'html'; }
      }
      const text = cleanText(extracted.text).slice(0, 120000);
      audit(req, '上传文件', '资料库', name);
      return res.json({
        url: '/uploads/' + req.file.filename,
        name,
        mime: req.file.mimetype,
        size: req.file.size,
        previewUrl: officePreview && officePreview.url || '',
        previewKind: previewKind,
        extractedText: text,
        textChars: text.length,
        textStatus: [extracted.status, officePreview && officePreview.status].filter(Boolean).join('；')
      });
    } catch (e) {
      removeUploaded(req.file);
      return res.status(500).json({ error: e.message || '文件处理失败' });
    }
  });
});
app.get('/api/material-preview/:id', auth, (req, res) => {
  const mat = store.DB.materials.find(m => m.id === req.params.id);
  if (!mat || !mat.file || !mat.file.url) return res.status(404).json({ error: '资料文件不存在' });
  if (req.user.role === 'student') {
    const dept = req.user.department || '通用';
    if (mat.published === false || !(mat.board === dept || mat.board === '通用')) return res.status(403).json({ error: '无权查看该资料' });
  }
  const ext = path.extname(mat.file.name || mat.file.url || '').toLowerCase();
  if (!['.xlsx', '.xls', '.csv'].includes(ext)) return res.status(400).json({ error: '该文件不是可预览表格' });
  const filePath = localUploadPathFromUrl(mat.file.url);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: '原文件不存在' });
  try {
    res.json(workbookPreview(filePath, String(req.query.sheet || ''), req.query.offset, req.query.limit));
  } catch (e) {
    res.status(500).json({ error: '表格预览失败：' + e.message });
  }
});
app.post('/api/materials/:id/rebuild-preview', auth, staff, async (req, res) => {
  const db = store.DB;
  const mat = (db.materials || []).find(m => m.id === req.params.id && !m.isDeleted);
  if (!mat || !mat.file || !mat.file.url) return res.status(404).json({ error: '资料文件不存在' });
  const ext = path.extname(mat.file.name || mat.file.url || '').toLowerCase();
  if (!['.doc', '.docx', '.ppt', '.pptx'].includes(ext)) return res.status(400).json({ error: '只有 Word / PPT 文件需要生成 PDF 预览' });
  const filePath = localUploadPathFromUrl(mat.file.url);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: '原文件不存在，无法生成预览' });
  const result = await convertOfficeToPdf(filePath);
  if (result && result.url) {
    mat.file.previewUrl = result.url; mat.file.previewKind = 'pdf';
  } else if (ext === '.docx') {
    const htmlPreview = await convertDocxToHtml(filePath);
    mat.file.previewUrl = htmlPreview && htmlPreview.url || '';
    mat.file.previewKind = mat.file.previewUrl ? 'html' : '';
    if (htmlPreview) result.status = htmlPreview.status;
  } else {
    mat.file.previewUrl = ''; mat.file.previewKind = '';
  }
  mat.textStatus = [mat.textStatus || '', result && result.status].filter(Boolean).join('；');
  mat.updatedAt = new Date().toISOString();
  store.persist('materials');
  audit(req, '生成PDF预览', '资料库', mat.title || mat.id);
  if (!mat.file.previewUrl) return res.status(400).json({ error: (result && result.status) || '生成 PDF 预览失败' });
  res.json(mat);
});
app.post('/api/upload-legacy-disabled', auth, staff, async (req, res) => {
  return res.status(410).json({ error: '该上传入口已停用，请使用新版安全上传接口' });
  if (!req.file) return res.status(400).json({ error: '未收到文件' });
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const extracted = await extractTextFromFile(req.file);
  const text = cleanText(extracted.text).slice(0, 120000);
  audit(req, '上传文件', '资料库', name);
  res.json({
    url: '/uploads/' + req.file.filename,
    name,
    mime: req.file.mimetype,
    size: req.file.size,
    extractedText: text,
    textChars: text.length,
    textStatus: extracted.status
  });
});

/* ---------- 试卷解析（上传 Excel → 题目/答案/解析 → 平均分） ---------- */
const memUp = multer({ storage: multer.memoryStorage(), fileFilter: quizFileFilter, limits: { fileSize: 20 * 1024 * 1024 } });
function findCol(header, keys) { for (let i = 0; i < header.length; i++) { const h = String(header[i] || ''); if (keys.some(k => h.indexOf(k) >= 0)) return i; } return -1; }
function letters2idx(s) { return String(s || '').toUpperCase().replace(/[^A-Z]/g, '').split('').map(c => c.charCodeAt(0) - 65).filter(n => n >= 0 && n < 26); }
function isTrueAnswer(s) { return /^(A|1|TRUE|T|Y|YES|正确|对|是|√|✓)$/i.test(String(s || '').trim()); }
function normType(t){t=String(t||'');
 if(/判断|对错|是非/.test(t))return 'judge';
 if(/多选|多项|不定项/.test(t))return 'multi';
 if(/单选|单项/.test(t))return 'single';
 if(/问答|简答|主观|论述|分析|案例/.test(t))return 'essay';
 if(/填空/.test(t))return 'fill';
 return '';}
function isTF(s){return /^(正确|错误|对|错|是|否|√|×|✓|✗|true|false|t|f|yes|no|y|n)$/i.test(String(s||'').trim());}
function tfIndex(s){return isTrueAnswer(s)?0:1;}
function parseQuiz(buf, title, board) {
  const wb = XLSX.read(buf, { type: 'buffer' });
  const qs = [];
  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
    let hi = -1;
    for (let i = 0; i < rows.length; i++) { if (rows[i].some(c => /题干|题目|问题|题目内容|试题/.test(String(c)))) { hi = i; break; } }
    if (hi < 0) continue;
    const H = rows[hi];
    const cType = findCol(H, ['题型', '类型', '题目类型']);
    const cStem = findCol(H, ['题干', '题目内容', '题目', '问题', '试题', '内容']);
    const cAns = findCol(H, ['答案', '正确答案', '参考答案', '标准答案']);
    const cAna = findCol(H, ['解析', '分析', '说明', '答案解析']);
    if (cStem < 0) continue;
    const optCols = [];
    for (let i = 0; i < H.length; i++) { const h = String(H[i] || ''); if (/^选项|^[A-H]$|选项[A-H1-8]/.test(h)) optCols.push(i); }
    let curType = '';
    for (let r = hi + 1; r < rows.length; r++) {
      const row = rows[r];
      const nonEmpty = row.filter(c => String(c || '').trim()).length;
      const joined = row.map(c => String(c || '')).join(' ').trim();
      // 分节标题行（如“二、多选题（每题3分）”），只声明题型
      if (nonEmpty <= 2) { const st = normType(joined); if (st) { curType = st; continue; } }
      const stem = String(row[cStem] || '').trim(); if (!stem) continue;
      const options = optCols.map(c => String(row[c] || '').trim()).filter(x => x);
      const ansRaw = cAns >= 0 ? String(row[cAns] || '').trim() : '';
      const analysis = cAna >= 0 ? String(row[cAna] || '').trim() : '';
      const letters = letters2idx(ansRaw);
      // 题型优先级：题型列 > 分节标题 > 表名 > 按内容推断
      let typ = (cType >= 0 ? normType(row[cType]) : '') || curType || normType(sheetName);
      if (!typ) {
        if ((options.length === 2 && options.every(isTF)) || (options.length === 0 && isTF(ansRaw))) typ = 'judge';
        else if (options.length === 0) typ = 'essay';
        else if (letters.length > 1) typ = 'multi';
        else typ = 'single';
      }
      const q = { id: store.uid('qq'), stem, analysis };
      if (typ === 'judge') {
        q.type = 'judge';
        q.options = (options.length >= 2) ? options.slice(0, 2) : ['正确', '错误'];
        q.answer = letters.length ? Math.min(1, letters[0]) : tfIndex(ansRaw);
      } else if (typ === 'essay' || typ === 'fill') {
        q.type = 'essay'; q.answer = ansRaw;
      } else if (typ === 'multi') {
        q.type = 'multi'; q.options = options;
        q.answer = letters.length ? letters : options.map((o, i) => ansRaw.indexOf(o) >= 0 ? i : -1).filter(i => i >= 0);
      } else {
        q.type = 'single'; q.options = options;
        q.answer = letters.length ? letters[0] : Math.max(0, options.indexOf(ansRaw));
      }
      qs.push(q);
    }
  }
  if (!qs.length) throw new Error('未解析到题目：请确认表格含“题干/题目”列；按大题分节的也支持（如“一、单选题”）。');
  const per = Math.floor(100 / qs.length);
  qs.forEach((q, i) => { q.points = (i === qs.length - 1) ? (100 - per * (qs.length - 1)) : per; });
  return { id: store.uid('q'), board: board || '通用', title: title || '导入的试卷', questions: qs };
}
app.post('/api/parse-quiz', auth, staff, memUp.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    const quiz = parseQuiz(req.file.buffer, req.body.title, req.body.board);
    audit(req, '解析试卷', '试题库', req.file.originalname || quiz.title);
    res.json(quiz);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// 文化题库导入：复用试卷解析，写入文化题库（带每题答题时间，默认 5 秒）
app.post('/api/culture/import', auth, staff, memUp.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    const db = store.DB;
    const topic = normTopic(db, req.body.topic);
    const quiz = parseQuiz(req.file.buffer, req.body.title || (topic + '题库'), '文化');
    const def = Math.max(3, Math.min(120, Number(req.body.timeSec) || 5));
    db.cultureQuestions = db.cultureQuestions || [];
    const added = quiz.questions.filter(q => q.type !== 'essay').map(q => ({
      id: store.uid('cu'), type: q.type, topic, stem: q.stem, options: q.options || [], answer: q.answer,
      analysis: q.analysis || '', timeSec: def, createdBy: req.user.id
    }));
    added.forEach(q => db.cultureQuestions.push(q));
    store.persist('cultureQuestions');
    audit(req, '导入文化题库', '文化题库', req.file.originalname || quiz.title);
    res.json({ added: added.length, questions: db.cultureQuestions });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// 学习项目·数据表导入学员：上传含 工号/姓名/账号 的表，匹配现有学员，返回命中与未命中
app.post('/api/match-students', auth, staff, memUp.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const tokens = new Set();
    wb.SheetNames.forEach(n => {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' });
      rows.forEach(r => r.forEach(c => { const v = String(c == null ? '' : c).trim(); if (v) tokens.add(v); }));
    });
    const students = scopedStudents(store.DB, req.user);
    const matchedMap = {};
    students.forEach(u => {
      [u.jobNo, u.account, u.name, u.nickname].forEach(k => {
        if (k && tokens.has(String(k).trim())) matchedMap[u.id] = u;
      });
    });
    const matched = Object.values(matchedMap).map(u => ({ id: u.id, name: u.name, jobNo: u.jobNo || '', department: u.department || '' }));
    const matchedTokens = new Set();
    matched.forEach(u => { const f = store.DB.users.find(x => x.id === u.id); [f.jobNo, f.account, f.name, f.nickname].forEach(k => { if (k) matchedTokens.add(String(k).trim()); }); });
    const HEADERS = new Set(['工号', '姓名', '账号', '部门', '序号', '花名', '岗位', 'name', 'account', 'jobno', 'dept', 'department', 'no']);
    const unmatched = Array.from(tokens).filter(t => !matchedTokens.has(t) && !HEADERS.has(t.toLowerCase()) && /[一-龥A-Za-z0-9]/.test(t)).slice(0, 50);
    res.json({ matched, unmatched });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/quiz-template', (req, res) => {
  const data = [
    ['题型', '题干', '选项A', '选项B', '选项C', '选项D', '答案', '解析'],
    ['单选', '京东自营的本质是哪种模式？', 'B2C', 'B2B', 'C2C', 'O2O', 'A', '自营是平台核心零售模式，本质 B2C'],
    ['多选', '以下哪些属于自营爆款打造方法？', '销售评价穿衣', '钩子秒杀', '刷单', '行业活动绑赠', 'A,B,D', '刷单违规不可取'],
    ['判断', '店铺引流渠道投放前需要先确认商品承接能力。', '正确', '错误', '', '', 'A', '投放前需确认转化、库存、客服承接等基础条件'],
    ['问答', '请简述京仓周转天数的计算方法。', '', '', '', '', '周转天数=京仓可订购库存/近N天平均销量', '要点：公式+现货率+滞销处理']
  ];
  const ws = XLSX.utils.aoa_to_sheet(data); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, '试卷');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename=quiz-template.xlsx');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

/* ---------- 训战题导入：截图 AI 识别 / Excel 批量解析 ---------- */
const drillSheetUp = multer({ storage: multer.memoryStorage(), fileFilter: sheetFileFilter, limits: { fileSize: 20 * 1024 * 1024 } });
const drillImageUp = multer({ storage: multer.memoryStorage(), fileFilter: imageFileFilter, limits: { fileSize: 8 * 1024 * 1024 } });
function splitKeyPoints(s) {
  return String(s || '').split(/[\n;；、|]+/).map(x => cleanText(x).trim()).filter(Boolean).slice(0, 12);
}
function normalizeDrill(raw, fallback) {
  raw = raw || {}; fallback = fallback || {};
  const question = cleanText(raw.question || raw.q || raw.customerQuestion || raw['客户问题'] || '').slice(0, 1200);
  const refAnswer = cleanText(raw.refAnswer || raw.answer || raw.standardAnswer || raw['标杆答案'] || raw['参考答案'] || '').slice(0, 4000);
  const keyPoints = Array.isArray(raw.keyPoints) ? raw.keyPoints.map(x => cleanText(x)).filter(Boolean) : splitKeyPoints(raw.keyPoints || raw['关键点'] || raw.analysis || '');
  return {
    id: raw.id || store.uid('dr'),
    board: cleanText(raw.board || raw.department || raw['部门'] || raw['板块'] || fallback.board || '客服').slice(0, 30),
    category: cleanText(raw.category || raw['分类'] || fallback.category || '售前').slice(0, 30),
    product: cleanText(raw.product || raw.scene || raw['产品'] || raw['场景'] || fallback.product || '通用').slice(0, 60),
    question,
    refAnswer,
    keyPoints,
    createdBy: fallback.createdBy || '',
    date: store.nowDate()
  };
}
function parseDrillSheet(buffer, fallback) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const drills = [];
  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
    if (!rows.length) continue;
    let hi = -1;
    for (let i = 0; i < Math.min(rows.length, 12); i++) {
      if (rows[i].some(c => /客户问题|问题|提问|标杆答案|参考答案|标准话术|关键点|部门|板块/.test(String(c)))) { hi = i; break; }
    }
    if (hi < 0) hi = 0;
    const H = rows[hi];
    const cBoard = findCol(H, ['部门', '板块', '题库', '岗位']);
    const cCat = findCol(H, ['分类', '场景', '类型']);
    const cProd = findCol(H, ['产品', '商品', '品类']);
    const cQ = findCol(H, ['客户问题', '问题', '客户提问', '提问', '顾客问题']);
    const cA = findCol(H, ['标杆答案', '参考答案', '标准答案', '标准话术', '客服答案', '答案']);
    const cK = findCol(H, ['关键点', '评分点', '判定点', '要点']);
    if (cQ < 0) continue;
    for (let r = hi + 1; r < rows.length; r++) {
      const row = rows[r];
      const question = String(row[cQ] || '').trim();
      if (!question) continue;
      const d = normalizeDrill({
        board: cBoard >= 0 ? row[cBoard] : '',
        category: cCat >= 0 ? row[cCat] : '',
        product: cProd >= 0 ? row[cProd] : '',
        question,
        refAnswer: cA >= 0 ? row[cA] : '',
        keyPoints: cK >= 0 ? row[cK] : ''
      }, fallback);
      if (d.question) drills.push(d);
    }
  }
  if (!drills.length) throw new Error('未解析到训战题：请确认表格包含“客户问题/问题”列，可选列包括部门、分类、产品、标杆答案、关键点。');
  return drills;
}
app.post('/api/parse-drills', auth, staff, drillSheetUp.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    const fallback = { board: req.body.board || '客服', category: req.body.category || '售前', product: req.body.product || '通用', createdBy: req.user.id };
    const drills = parseDrillSheet(req.file.buffer, fallback);
    audit(req, '解析训战表格', '训战题库', (req.file.originalname || '') + ' · ' + drills.length + '题');
    res.json({ drills, count: drills.length });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/parse-drill-image', auth, staff, drillImageUp.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '未收到截图' });
    const r = await ds.extractDrillsFromImage(req.file.buffer, req.file.mimetype, { provider: req.body.provider });
    if (!r.ai) return res.json(Object.assign({ drills: [], note: r.error || '当前模型暂不支持截图识别' }, r));
    const fallback = { board: req.body.board || '客服', category: req.body.category || '售前', product: req.body.product || '通用', createdBy: req.user.id };
    const drills = (r.drills || []).map(x => normalizeDrill(x, fallback)).filter(x => x.question);
    audit(req, 'AI识别训战截图', '训战题库', drills.length + '题');
    res.json(Object.assign({}, r, { drills, count: drills.length }));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/drill-template', (req, res) => {
  const data = [
    ['部门', '分类', '产品/场景', '客户问题', '标杆答案/标准话术', '关键点'],
    ['客服', '售前', '桌布', '你们这个桌布会缩水吗？我家是圆桌怕尺寸不合适。', '亲，这款是防水材质，正常清洗不容易缩水。您可以先量桌面直径，我帮您推荐垂边更合适的尺寸。', '回应材质；解释缩水；引导量尺寸；给推荐方案'],
    ['运营', '价格', '活动报名', '为什么这个活动价格不能再低一点？', '这个活动主要看毛保和库存承接，价格需要同时满足平台机制和利润底线，建议先核算活动后毛利再决定。', '说明底层逻辑；强调毛保；给下一步动作']
  ];
  const ws = XLSX.utils.aoa_to_sheet(data); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, '训战题库');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename=drill-template.xlsx');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

/* ---------- 电商数据采集中心：合规采集任务 / 表格导入 / 清洗分析 / 转训战与知识库 ---------- */
const marketSheetUp = multer({ storage: multer.memoryStorage(), fileFilter: sheetFileFilter, limits: { fileSize: 30 * 1024 * 1024 } });
const MARKET_PLATFORMS = ['淘宝', '天猫', '京东', '抖音', '拼多多', '其他'];
const MARKET_TYPES = ['comment', 'qa', 'manual', 'sheet', 'public-page'];
const MARKET_CATEGORY_RULES = [
  ['价格', /贵|便宜|优惠|券|活动价|价格|多少钱|降价|保价|差价|划算|性价比/],
  ['质量', /质量|坏|破|裂|掉色|缩水|变形|异味|味道|瑕疵|做工|耐用|结实/],
  ['物流', /快递|物流|发货|到货|配送|延迟|慢|丢件|派送|时效/],
  ['尺寸', /尺寸|大小|尺码|长宽|圆桌|沙发|规格|合适|垂边|不合适/],
  ['材质', /材质|面料|纯棉|棉麻|PVC|皮|布料|防水|防滑|厚度/],
  ['安装', /安装|固定|贴|挂|组装|教程|怎么用|操作/],
  ['售后', /退|换|退款|售后|客服|赔偿|补发|保修|七天|无理由/],
  ['活动', /秒杀|满减|直播|报名|活动|促销|赠品|优惠券/],
  ['真假', /正品|假货|授权|官方|品牌|防伪/],
  ['外观', /颜色|色差|图案|颜值|好看|丑|外观|款式/],
  ['使用体验', /好用|舒服|滑|防滑|清洗|打理|体验|效果|满意/]
];
function normalizePlatform(s) {
  s = cleanText(s);
  if (/tmall|天猫/i.test(s)) return '天猫';
  if (/taobao|淘宝/i.test(s)) return '淘宝';
  if (/jd|jingdong|京东/i.test(s)) return '京东';
  if (/douyin|抖音/i.test(s)) return '抖音';
  if (/pdd|拼多多/i.test(s)) return '拼多多';
  return MARKET_PLATFORMS.includes(s) ? s : '其他';
}
function inferPlatformFromInput(s) {
  s = String(s || '');
  return normalizePlatform(s);
}
function normalizeMarketType(s) {
  s = cleanText(s).toLowerCase();
  if (/问大家|问答|qa|q&a|问题/.test(s)) return 'qa';
  if (/评价|评论|comment|review/.test(s)) return 'comment';
  if (/公开|页面|page/.test(s)) return 'public-page';
  if (/手工|manual/.test(s)) return 'manual';
  return MARKET_TYPES.includes(s) ? s : 'sheet';
}
function splitTags(s) {
  return String(s || '').split(/[,，;；、|\n]+/).map(x => cleanText(x)).filter(Boolean).slice(0, 12);
}
function marketCategory(text) {
  const t = String(text || '');
  for (const [name, re] of MARKET_CATEGORY_RULES) if (re.test(t)) return name;
  return '其他';
}
function marketSentiment(raw, rating) {
  const s = cleanText(raw);
  const n = Number(rating);
  if (Number.isFinite(n) && n > 0) return n >= 4 ? 'positive' : (n <= 2 ? 'negative' : 'neutral');
  if (/差评|失望|垃圾|太差|不好|不满意|投诉|生气|难用|坏了|破了|慢/.test(s)) return 'negative';
  if (/满意|好评|不错|喜欢|好看|好用|推荐|划算|很快|舒服/.test(s)) return 'positive';
  return 'neutral';
}
function marketSentimentName(s) {
  return s === 'positive' ? '正向' : (s === 'negative' ? '负向' : '中性');
}
function extractProductId(input) {
  const s = String(input || '');
  const m = s.match(/[?&](?:id|skuId|itemId|productId|wareId)=([A-Za-z0-9_-]+)/i) || s.match(/\b(\d{6,})\b/);
  return m ? m[1] : '';
}
function safeExternalUrl(raw) {
  if (!raw) return null;
  let u;
  try { u = new URL(String(raw)); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) return null;
  const ip = net.isIP(host);
  if (ip === 4) {
    const p = host.split('.').map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] === 169 && p[1] === 254 || p[0] === 192 && p[1] === 168 || p[0] === 172 && p[1] >= 16 && p[1] <= 31) return null;
  }
  if (ip === 6 && (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80'))) return null;
  return u;
}
function countMap(list, keyFn) {
  const m = {};
  (list || []).forEach(x => { const k = keyFn(x) || '未分类'; m[k] = (m[k] || 0) + 1; });
  return Object.keys(m).sort((a, b) => m[b] - m[a]).map(k => ({ name: k, count: m[k] }));
}
function normalizeMarketItem(raw, fallback) {
  raw = raw || {}; fallback = fallback || {};
  const text = cleanText(raw.content || raw.comment || raw.review || raw.text || raw['评论'] || raw['内容'] || raw['评价'] || '');
  const question = cleanText(raw.question || raw.q || raw['问题'] || raw['问大家问题'] || raw['客户问题'] || '');
  const answer = cleanText(raw.answer || raw.a || raw['答案'] || raw['回答'] || raw['标杆答案'] || '');
  const combined = [question, answer, text].filter(Boolean).join(' ');
  const rating = raw.rating || raw.score || raw['评分'] || '';
  return {
    id: raw.id || store.uid('mi'),
    platform: normalizePlatform(raw.platform || raw['平台'] || fallback.platform || '其他'),
    productId: cleanText(raw.productId || raw.itemId || raw.skuId || raw['商品ID'] || fallback.productId || extractProductId(raw.productUrl || fallback.productUrl || '')),
    productUrl: cleanText(raw.productUrl || raw.url || raw.link || raw['商品链接'] || fallback.productUrl || '').slice(0, 600),
    productName: cleanText(raw.productName || raw.title || raw['商品名'] || raw['商品名称'] || fallback.productName || '').slice(0, 120),
    sourceType: normalizeMarketType(raw.sourceType || raw.type || raw['来源'] || raw['类型'] || fallback.sourceType || (question ? 'qa' : 'comment')),
    content: text.slice(0, 2000),
    question: question.slice(0, 1000),
    answer: answer.slice(0, 2500),
    rating: cleanText(rating).slice(0, 20),
    sentiment: marketSentiment(combined, rating),
    category: cleanText(raw.category || raw['分类'] || fallback.category || marketCategory(combined)).slice(0, 40),
    board: cleanText(raw.board || raw.department || raw['部门'] || raw['板块'] || fallback.board || '客服').slice(0, 30),
    tags: Array.isArray(raw.tags) ? raw.tags.map(cleanText).filter(Boolean).slice(0, 12) : splitTags(raw.tags || raw['标签'] || ''),
    date: cleanText(raw.date || raw['时间'] || raw['日期'] || fallback.date || store.nowDate()).slice(0, 40),
    createdBy: fallback.createdBy || raw.createdBy || '',
    createdAt: raw.createdAt || new Date().toISOString(),
    shared: raw.shared === true || fallback.shared === true,
    rawSource: cleanText(raw.rawSource || fallback.rawSource || '').slice(0, 80)
  };
}
function parseMarketSheet(buffer, fallback) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const items = [];
  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
    if (!rows.length) continue;
    let hi = -1;
    for (let i = 0; i < Math.min(rows.length, 12); i++) {
      if (rows[i].some(c => /平台|商品|评论|评价|问大家|问题|回答|答案|评分|部门|板块|来源|类型/.test(String(c)))) { hi = i; break; }
    }
    if (hi < 0) hi = 0;
    const H = rows[hi];
    const col = keys => findCol(H, keys);
    const cPlatform = col(['平台', '来源平台']);
    const cProductId = col(['商品ID', '商品编号', 'SKU', 'skuId', 'itemId', 'wareId']);
    const cUrl = col(['商品链接', '链接', 'URL', 'url']);
    const cProductName = col(['商品名', '商品名称', '标题', '产品']);
    const cType = col(['来源', '类型', '数据类型']);
    const cContent = col(['评论', '评价', '内容', '买家评价', 'comment', 'review']);
    const cQuestion = col(['问题', '问大家问题', '客户问题', '提问', 'question']);
    const cAnswer = col(['答案', '回答', '商家回答', '标杆答案', '客服答案', 'answer']);
    const cRating = col(['评分', '星级', '分数', 'rating']);
    const cSent = col(['情绪', '正负向', '情感']);
    const cCat = col(['分类', '主题', '场景']);
    const cBoard = col(['部门', '板块', '题库']);
    const cTags = col(['标签', '关键词']);
    const cDate = col(['时间', '日期', 'date']);
    for (let r = hi + 1; r < rows.length; r++) {
      const row = rows[r];
      const raw = {
        platform: cPlatform >= 0 ? row[cPlatform] : '',
        productId: cProductId >= 0 ? row[cProductId] : '',
        productUrl: cUrl >= 0 ? row[cUrl] : '',
        productName: cProductName >= 0 ? row[cProductName] : '',
        sourceType: cType >= 0 ? row[cType] : '',
        content: cContent >= 0 ? row[cContent] : '',
        question: cQuestion >= 0 ? row[cQuestion] : '',
        answer: cAnswer >= 0 ? row[cAnswer] : '',
        rating: cRating >= 0 ? row[cRating] : '',
        sentiment: cSent >= 0 ? row[cSent] : '',
        category: cCat >= 0 ? row[cCat] : '',
        board: cBoard >= 0 ? row[cBoard] : '',
        tags: cTags >= 0 ? row[cTags] : '',
        date: cDate >= 0 ? row[cDate] : ''
      };
      if (raw.sentiment) raw.sentiment = /正|好|positive/i.test(String(raw.sentiment)) ? 'positive' : (/负|差|negative/i.test(String(raw.sentiment)) ? 'negative' : 'neutral');
      const item = normalizeMarketItem(raw, Object.assign({}, fallback, { rawSource: sheetName }));
      if (item.content || item.question || item.answer) items.push(item);
    }
  }
  if (!items.length) throw new Error('未解析到评论/问大家数据：请确认表格包含“评论/内容”或“问题/回答”列。');
  return items;
}
function analyzeMarketItems(items) {
  const list = items || [];
  const negative = list.filter(x => x.sentiment === 'negative');
  const qa = list.filter(x => x.question);
  const comments = list.filter(x => x.content);
  const painPoints = countMap(negative, x => x.category).slice(0, 8).map(x => ({ category: x.name, count: x.count }));
  const hotQuestions = qa.slice(0, 12).map(x => ({
    question: x.question,
    answer: x.answer || '',
    platform: x.platform,
    productName: x.productName,
    category: x.category
  }));
  const keywordPool = list.map(x => [x.question, x.answer, x.content, (x.tags || []).join(' ')].join(' ')).join(' ');
  const keywords = MARKET_CATEGORY_RULES.map(([name, re]) => ({ name, count: (keywordPool.match(new RegExp(re.source, 'g')) || []).length })).filter(x => x.count).sort((a, b) => b.count - a.count).slice(0, 8);
  return {
    total: list.length,
    comments: comments.length,
    qa: qa.length,
    negative: negative.length,
    positive: list.filter(x => x.sentiment === 'positive').length,
    neutral: list.filter(x => x.sentiment === 'neutral').length,
    platforms: countMap(list, x => x.platform),
    categories: countMap(list, x => x.category),
    sentiments: countMap(list, x => marketSentimentName(x.sentiment)),
    painPoints,
    keywords,
    hotQuestions
  };
}
function keyPointsForMarketItem(item) {
  const base = ['先共情并确认客户真实顾虑', '回答必须准确，不夸大承诺', '给出可执行方案或下一步动作'];
  const more = {
    '价格': ['解释价格/活动机制', '给优惠或替代方案', '引导下单或关注活动'],
    '质量': ['解释材质与质量标准', '回应瑕疵/耐用顾虑', '给售后兜底方案'],
    '物流': ['说明发货与配送时效', '主动查询订单节点', '给异常处理方案'],
    '尺寸': ['引导测量关键尺寸', '给尺码/规格建议', '提醒适用场景'],
    '材质': ['说明真实材质', '回应清洗/防水/防滑等特性', '避免绝对化承诺'],
    '安装': ['给出清晰步骤', '提醒注意事项', '提供视频/图文教程'],
    '售后': ['先致歉安抚', '说明规则与可选方案', '推进退换/补发/退款闭环'],
    '活动': ['解释活动门槛', '核算毛利/库存/承接', '给报名或调价建议']
  };
  return base.concat(more[item.category] || ['提炼客户问题背后的购买阻碍', '用专业话术推进成交或解决问题']).slice(0, 8);
}
function marketItemsToDrills(items, fallback) {
  fallback = fallback || {};
  return (items || []).map(item => {
    const q = cleanText(item.question || item.content || '').slice(0, 1000);
    if (!q) return null;
    const answer = cleanText(item.answer || ('亲，关于您提到的“' + q.slice(0, 40) + '”，我先帮您确认具体场景，再结合商品规格、售后规则和当前活动给您一个明确方案。')).slice(0, 2500);
    return normalizeDrill({
      board: fallback.board || item.board || '客服',
      category: fallback.category || item.category || '售前',
      product: fallback.product || item.productName || item.category || '通用',
      question: q,
      refAnswer: answer,
      keyPoints: keyPointsForMarketItem(item)
    }, { createdBy: fallback.createdBy || item.createdBy || '' });
  }).filter(Boolean);
}
function marketItemsToMaterial(items, body) {
  const analysis = analyzeMarketItems(items);
  const title = cleanText(body.title || '').slice(0, 80) || ('电商客户声音沉淀：' + (items[0] && (items[0].productName || items[0].category) || '评论与问大家'));
  const board = cleanText(body.board || (items[0] && items[0].board) || '客服');
  const cat = cleanText(body.cat || '客户声音');
  const hot = (analysis.hotQuestions || []).slice(0, 20).map((x, i) => (i + 1) + '. Q：' + x.question + (x.answer ? '\n   A：' + x.answer : '')).join('\n');
  const pains = (analysis.painPoints || []).map(x => '- ' + x.category + '：' + x.count + '条').join('\n') || '- 暂无明显负向痛点';
  const samples = items.slice(0, 30).map((x, i) => (i + 1) + '. 【' + x.platform + '·' + x.category + '·' + marketSentimentName(x.sentiment) + '】' + (x.question || x.content || '').slice(0, 180)).join('\n');
  return {
    id: store.uid('m'),
    board,
    cat,
    type: '文件',
    title,
    desc: '由电商评论/问大家清洗沉淀，共 ' + items.length + ' 条客户声音',
    content: cleanText('【数据概览】\n总数：' + analysis.total + '条；评论：' + analysis.comments + '条；问大家：' + analysis.qa + '条；负向：' + analysis.negative + '条。\n\n【主要痛点】\n' + pains + '\n\n【高频问答】\n' + (hot || '暂无问答数据') + '\n\n【样本摘录】\n' + samples),
    file: null,
    featured: false,
    published: true,
    source: 'market-items',
    marketItemIds: items.map(x => x.id),
    textChars: 0,
    createdAt: new Date().toISOString()
  };
}
function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const c = Number(n);
      return Number.isFinite(c) ? String.fromCharCode(c) : _;
    });
}
function metaContent(html, name) {
  const re1 = new RegExp('<meta[^>]+(?:name|property)=["\\\']' + name + '["\\\'][^>]+content=["\\\']([^"\\\']*)["\\\'][^>]*>', 'i');
  const re2 = new RegExp('<meta[^>]+content=["\\\']([^"\\\']*)["\\\'][^>]+(?:name|property)=["\\\']' + name + '["\\\'][^>]*>', 'i');
  const m = html.match(re1) || html.match(re2);
  return cleanText(decodeHtmlEntities((m && m[1]) || ''));
}
function extractReadableHtml(html) {
  let body = String(html || '');
  body = body.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');
  body = body.replace(/<(br|p|div|section|article|li|tr|h[1-6])\b[^>]*>/gi, '\n');
  body = body.replace(/<[^>]+>/g, ' ');
  body = decodeHtmlEntities(body);
  body = body.replace(/\r/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n');
  const lines = body.split(/\n+/).map(x => cleanText(x)).filter(x => x.length >= 8);
  const seen = new Set(), out = [];
  for (const line of lines) {
    const k = line.slice(0, 80);
    if (seen.has(k)) continue;
    seen.add(k); out.push(line);
    if (out.join('\n').length > 20000) break;
  }
  return cleanText(out.join('\n'));
}
function sentenceList(text) {
  return cleanText(text).split(/[。！？!?；;\n]+/).map(x => cleanText(x)).filter(x => x.length >= 10).slice(0, 80);
}
function summarizeLinkText(text, title) {
  const sents = sentenceList(text);
  const categories = MARKET_CATEGORY_RULES.map(([name, re]) => ({ name, count: (text.match(new RegExp(re.source, 'g')) || []).length })).filter(x => x.count).sort((a, b) => b.count - a.count);
  return {
    title: cleanText(title || '').slice(0, 120),
    readableChars: cleanText(text).length,
    categories: categories.slice(0, 8),
    highlights: sents.slice(0, 6),
    preview: cleanText(sents.slice(0, 12).join('。')).slice(0, 1200)
  };
}
async function collectPublicPage(url) {
  const u = safeExternalUrl(url);
  if (!u) throw new Error('链接不合法或指向内网地址');
  if (typeof fetch !== 'function') throw new Error('当前 Node 版本不支持公开页面采集，请用表格导入或升级 Node');
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 8000);
  try {
    const r = await fetch(u.toString(), { signal: ac.signal, redirect: 'follow', headers: { 'User-Agent': 'LearningPlatform-Collector/1.0' } });
    const html = (await r.text()).slice(0, 2 * 1024 * 1024);
    const title = cleanText(decodeHtmlEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [,''])[1].replace(/<[^>]+>/g, ''))) || metaContent(html, 'og:title');
    const desc = metaContent(html, 'description') || metaContent(html, 'og:description');
    const readable = extractReadableHtml(html);
    const text = cleanText([title, desc, readable].filter(Boolean).join('\n\n'));
    const blocked = /验证码|安全验证|滑块|登录后查看|访问过于频繁|verify|captcha|login/i.test(text.slice(0, 2000));
    return { status: r.status, title, desc, text, readable, blocked, url: u.toString() };
  } finally {
    clearTimeout(t);
  }
}
function linkFallbackAnswer(item, question) {
  const q = cleanText(question);
  const text = cleanText([item.productName, item.content, item.question, item.answer].filter(Boolean).join('\n'));
  const terms = q.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/).filter(x => x.length >= 2).slice(0, 8);
  const hits = sentenceList(text).filter(s => terms.some(t => s.indexOf(t) >= 0)).slice(0, 5);
  if (hits.length) return '根据当前链接可读取内容，相关信息主要是：\n' + hits.map((x, i) => (i + 1) + '. ' + x).join('\n');
  return '当前链接可读取的正文较少，暂时没有找到直接对应答案。你可以换一个公开页面链接，或上传商家后台导出的评论/问大家表格，让系统读取更完整的数据。';
}
function localLinkDrills(item, count, fallback) {
  const text = cleanText([item.productName, item.content, item.question, item.answer].filter(Boolean).join('\n'));
  const sents = sentenceList(text);
  const title = item.productName || '该商品';
  const topics = (summarizeLinkText(text, title).categories || []).map(x => x.name);
  const qs = [];
  const seed = [
    '我看了这个链接，' + title + ' 到底适不适合我这种情况？',
    '这个商品有什么需要注意的地方？你别只说好处。',
    '如果我下单后发现不合适，你们怎么处理？',
    '和别的同类商品比，它的核心卖点是什么？',
    '我主要担心' + (topics[0] || '质量') + '问题，你能讲清楚吗？'
  ];
  for (let i = 0; i < Math.max(1, Math.min(10, count || 5)); i++) {
    const basis = sents[i % Math.max(1, sents.length)] || '';
    qs.push(normalizeDrill({
      board: fallback.board || item.board || '客服',
      category: fallback.category || item.category || '售前',
      product: fallback.product || title || '链接商品',
      question: seed[i % seed.length],
      refAnswer: basis ? ('亲，您关注的点我帮您说明一下：' + basis.slice(0, 220) + '。如果您能补充使用场景/尺寸/预算，我可以继续帮您判断是否合适。') : '亲，我先帮您确认使用场景，再结合链接里的商品信息，为您说明卖点、注意事项和售后方案。',
      keyPoints: keyPointsForMarketItem(item)
    }, { createdBy: fallback.createdBy || item.createdBy || '' }));
  }
  return qs;
}
function marketItemsVisible(db, user) {
  const list = db.marketItems || [];
  if (user.role === 'super') return list;
  return list.filter(x => x.createdBy === user.id || x.shared === true);
}
app.post('/api/market/link-clean', auth, staff, async (req, res) => {
  try {
    const b = req.body || {};
    const url = cleanText(b.url || b.productUrl || '');
    if (!url) return res.status(400).json({ error: '请先粘贴链接' });
    const platform = normalizePlatform(b.platform || inferPlatformFromInput(url));
    const board = cleanText(b.board || '客服').slice(0, 30);
    const db = store.DB;
    db.marketJobs = db.marketJobs || [];
    db.marketItems = db.marketItems || [];
    const job = {
      id: store.uid('mj'),
      platform,
      productId: extractProductId(url),
      productUrl: url.slice(0, 600),
      board,
      adapter: 'link-cleaner-public-adapter',
      status: 'cleaning',
      note: '正在读取公开页面内容；评论/问大家若需要登录或授权，将不会绕过平台限制。',
      createdBy: req.user.id,
      createdAt: new Date().toISOString()
    };
    db.marketJobs.unshift(job);
    let page, item, summary, note = '';
    try {
      page = await collectPublicPage(url);
      const content = cleanText(page.text || '').slice(0, 30000);
      const productName = cleanText(b.productName || page.title || '').slice(0, 120);
      item = normalizeMarketItem({
        platform,
        productId: job.productId,
        productUrl: url,
        productName,
        sourceType: 'public-page',
        content,
        category: marketCategory(content) || '公开页面'
      }, { board, createdBy: req.user.id, rawSource: 'link-cleaner' });
      db.marketItems.unshift(item);
      summary = summarizeLinkText(content, productName);
      note = page.blocked ? '页面出现登录/验证/访问限制提示，系统只清洗到公开可读部分；评论与问大家建议使用官方授权或表格导入。' : '已完成公开页面清洗。若平台未公开评论/问大家，系统不会强行绕过限制。';
      job.status = item.content ? 'collected' : 'manual_required';
      job.productName = productName;
      job.itemIds = [item.id];
      job.note = note;
    } catch (e) {
      job.status = 'manual_required';
      job.note = '链接读取失败：' + e.message + '。可上传官方导出表格或检查链接是否公开可访问。';
      store.persist(['marketJobs', 'marketItems']);
      audit(req, '链接清洗失败', '采集中心', platform + ' · ' + url.slice(0, 80));
      return res.status(400).json({ error: job.note, job });
    }
    store.persist(['marketJobs', 'marketItems']);
    audit(req, '链接自动清洗', '采集中心', platform + ' · ' + (item.productName || item.productId || url.slice(0, 40)));
    res.json({ job, item, summary, analysis: analyzeMarketItems([item]), note });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/market/link-ask', auth, staff, async (req, res) => {
  try {
    const b = req.body || {};
    const question = cleanText(b.question || '').slice(0, 1000);
    if (!question) return res.status(400).json({ error: '请输入问题' });
    const item = marketItemsVisible(store.DB, req.user).find(x => x.id === b.itemId);
    if (!item) return res.status(404).json({ error: '没有找到该链接清洗内容' });
    const context = cleanText('【链接】' + (item.productUrl || '') + '\n【商品/页面】' + (item.productName || '') + '\n【平台】' + (item.platform || '') + '\n【可读取内容】\n' + (item.content || item.question || item.answer || '')).slice(0, 16000);
    if (ds.hasKey) {
      try {
        const r = await ds.complete([
          { role: 'system', content: '你是电商数据分析与客服训练助手。只能基于给定链接清洗内容回答；如果资料没有覆盖，要明确说明“不确定/当前链接未读取到”。回答要简洁、可落地。' },
          { role: 'user', content: context + '\n\n【问题】' + question }
        ], 0.35, { provider: b.provider });
        return res.json({ answer: cleanText(r.text || '').slice(0, 5000), ai: true, provider: r.providerName });
      } catch (e) {}
    }
    res.json({ answer: linkFallbackAnswer(item, question), ai: false });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/market/link-to-drills', auth, staff, async (req, res) => {
  try {
    const b = req.body || {};
    const item = marketItemsVisible(store.DB, req.user).find(x => x.id === b.itemId);
    if (!item) return res.status(404).json({ error: '没有找到该链接清洗内容' });
    const count = Math.max(1, Math.min(10, Number(b.count) || 5));
    let drills = [];
    if (ds.hasKey) {
      try {
        const ctx = cleanText('【页面标题】' + (item.productName || '') + '\n【平台】' + (item.platform || '') + '\n【公开内容】\n' + (item.content || '')).slice(0, 16000);
        const r = await ds.complete([
          { role: 'system', content: '你是电商客服训战题库设计专家。只输出 JSON 数组，不要解释，不要 Markdown。' },
          { role: 'user', content: '请基于下面链接清洗内容，生成 ' + count + ' 道客服训战题，输出 JSON 数组：[{"category":"售前/售后/价格/质量/物流/尺寸/材质","product":"产品或场景","question":"客户口语化问题","refAnswer":"标杆客服答案","keyPoints":["评分点1","评分点2"]}]。问题要像真实客户，答案要专业可用。\n\n' + ctx }
        ], 0.45, { provider: b.provider });
        const mm = (r.text || '').match(/\[[\s\S]*\]/);
        if (mm) {
          const raw = JSON.parse(mm[0]);
          drills = raw.map(x => normalizeDrill(x, { board: b.board || item.board || '客服', category: b.category || '', product: b.product || item.productName || '', createdBy: req.user.id })).filter(x => x.question);
        }
      } catch (e) {}
    }
    if (!drills.length) drills = localLinkDrills(item, count, { board: b.board || item.board || '客服', category: b.category || item.category || '售前', product: b.product || item.productName || '', createdBy: req.user.id });
    const db = store.DB;
    db.drills = db.drills || [];
    db.drills.unshift(...drills);
    store.persist('drills');
    audit(req, '链接一键生成训战题', '训战题库', (item.productName || item.productUrl || '') + ' · ' + drills.length + '题');
    res.json({ drills, count: drills.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/market/import-sheet', auth, staff, marketSheetUp.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '未收到表格文件' });
    const fallback = {
      platform: req.body.platform || '其他',
      board: req.body.board || '客服',
      productName: req.body.productName || '',
      productId: req.body.productId || '',
      productUrl: req.body.productUrl || '',
      createdBy: req.user.id
    };
    const items = parseMarketSheet(req.file.buffer, fallback);
    const db = store.DB;
    db.marketItems = db.marketItems || [];
    db.marketItems.unshift(...items);
    db.marketItems = db.marketItems.slice(0, 20000);
    store.persist('marketItems');
    audit(req, '导入电商数据', '采集中心', (req.file.originalname || '') + ' · ' + items.length + '条');
    res.json({ items, count: items.length, analysis: analyzeMarketItems(items) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/market/task', auth, staff, async (req, res) => {
  try {
    const b = req.body || {};
    const input = cleanText(b.url || b.productUrl || b.productId || '');
    if (!input) return res.status(400).json({ error: '请输入商品链接或商品 ID' });
    const platform = normalizePlatform(b.platform || inferPlatformFromInput(input));
    const job = {
      id: store.uid('mj'),
      platform,
      productId: cleanText(b.productId || extractProductId(input) || input).slice(0, 80),
      productUrl: /^https?:\/\//i.test(input) ? input.slice(0, 600) : '',
      productName: cleanText(b.productName || '').slice(0, 120),
      board: cleanText(b.board || '客服').slice(0, 30),
      adapter: 'scrapling-style-public-adapter',
      status: 'manual_required',
      note: '已创建合规采集任务。淘宝/京东评论与问大家通常需要官方开放平台、商家后台导出或授权接口；系统不做验证码/登录风控绕过。可先上传导出表格进入清洗与训练。',
      createdBy: req.user.id,
      createdAt: new Date().toISOString()
    };
    const db = store.DB;
    db.marketJobs = db.marketJobs || [];
    db.marketJobs.unshift(job);
    if (process.env.ENABLE_PUBLIC_COLLECTOR === '1' && job.productUrl) {
      try {
        const page = await collectPublicPage(job.productUrl);
        if (page.text) {
          const item = normalizeMarketItem({
            platform,
            productId: job.productId,
            productUrl: job.productUrl,
            productName: job.productName || page.title,
            sourceType: 'public-page',
            content: page.text,
            category: '公开页面'
          }, { board: job.board, createdBy: req.user.id, rawSource: 'public-page' });
          db.marketItems = db.marketItems || [];
          db.marketItems.unshift(item);
          job.status = 'collected';
          job.note = '已采集公开页面可读取摘要；评论/问大家仍建议走官方接口或表格导入。';
          job.itemIds = [item.id];
        }
      } catch (e) {
        job.status = 'manual_required';
        job.note += ' 公开页面尝试失败：' + e.message;
      }
    }
    store.persist(['marketJobs', 'marketItems']);
    audit(req, '创建采集任务', '采集中心', platform + ' · ' + (job.productName || job.productId));
    res.json({ job, items: (job.itemIds || []).map(id => (db.marketItems || []).find(x => x.id === id)).filter(Boolean) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/market/analyze', auth, staff, (req, res) => {
  const db = store.DB, ids = Array.isArray((req.body || {}).ids) ? req.body.ids : [];
  const visible = marketItemsVisible(db, req.user);
  const items = ids.length ? visible.filter(x => ids.includes(x.id)) : visible;
  res.json({ analysis: analyzeMarketItems(items), count: items.length });
});
app.post('/api/market/to-drills', auth, staff, (req, res) => {
  const db = store.DB, b = req.body || {};
  const ids = Array.isArray(b.ids) ? b.ids : [];
  if (!ids.length) return res.status(400).json({ error: '请先选择要转换的数据' });
  const visible = marketItemsVisible(db, req.user);
  const items = visible.filter(x => ids.includes(x.id));
  if (!items.length) return res.status(400).json({ error: '没有可转换的数据' });
  const drills = marketItemsToDrills(items, { board: b.board || '', category: b.category || '', product: b.product || '', createdBy: req.user.id });
  db.drills = db.drills || [];
  db.drills.unshift(...drills);
  store.persist('drills');
  audit(req, '电商数据转训战题', '训战题库', drills.length + '题');
  res.json({ drills, count: drills.length });
});
app.post('/api/market/to-material', auth, staff, (req, res) => {
  const db = store.DB, b = req.body || {};
  const ids = Array.isArray(b.ids) ? b.ids : [];
  if (!ids.length) return res.status(400).json({ error: '请先选择要沉淀的数据' });
  const visible = marketItemsVisible(db, req.user);
  const items = visible.filter(x => ids.includes(x.id));
  if (!items.length) return res.status(400).json({ error: '没有可沉淀的数据' });
  const mat = marketItemsToMaterial(items, b);
  mat.createdBy = req.user.id;
  mat.textChars = (mat.content || '').length;
  if(!mat.createdAt)mat.createdAt=new Date().toISOString();db.materials.unshift(mat);
  store.persist('materials');
  audit(req, '电商数据转知识库', '资料库', mat.title);
  res.json({ material: mat });
});
app.get('/api/market-template', (req, res) => {
  const data = [
    ['平台', '商品ID', '商品链接', '商品名', '来源/类型', '评论/内容', '问题', '回答', '评分', '分类', '部门', '标签', '时间'],
    ['京东', '100012345678', 'https://item.jd.com/100012345678.html', '防水桌布', '评论', '颜色很好看，但是尺寸比想象中小一点。', '', '', '4', '尺寸', '客服', '桌布;尺码', '2026-06-07'],
    ['淘宝', '88888888', 'https://item.taobao.com/item.htm?id=88888888', '沙发垫', '问大家', '', '真皮沙发会不会滑？', '建议选择带防滑底的款式，也可以搭配防滑垫。', '', '材质', '客服', '防滑;真皮沙发', '2026-06-07']
  ];
  const ws = XLSX.utils.aoa_to_sheet(data); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, '电商客户声音');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename=market-template.xlsx');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

/* ---------- 重置演示数据（super 才行） ---------- */
app.post('/api/reset', auth, (req, res) => {
  if (req.user.role !== 'super') return res.status(403).json({ error: '仅一级管理员可重置' });
  // 一键重置会清空所有真实数据回到演示种子，生产环境默认禁用，避免误操作/被入侵后被清库
  if (process.env.ALLOW_RESET !== '1') return res.status(403).json({ error: '为防误删，生产环境已禁用一键重置。如确需，请在 .env 设 ALLOW_RESET=1 并重启服务。' });
  store.reset(); audit(req, '重置演示数据', '系统', '恢复初始数据'); res.json({ ok: true });
});

/* ---------- AI 学习助手（以勾选资料为知识库） ---------- */
function buildContext(materialIds){
  const db=store.DB; const ids=Array.isArray(materialIds)?materialIds:[];
  const picked=db.materials.filter(m=>ids.indexOf(m.id)>=0);
  return picked.map((m,i)=>('【资料'+(i+1)+'：'+m.title+'（'+m.board+'·'+m.type+'）】\n'+(m.desc?m.desc+'\n':'')+(m.content||m.extractedText||'(该资料暂无可读取正文，请在资料正文中补充文字)')).slice(0,6000)).join('\n\n').slice(0,20000) || '(未选择资料)';
}
// 去掉题干里「根据资料1，」「结合材料2中提到，」之类的引用，直接成题
function stripMaterialRefs(s) {
  if (!s) return s;
  let out = String(s).trim();
  // 1) 句首「根据/依据…资料X…，」引用前缀（必须以分隔标点收尾，避免吃掉正文）
  out = out.replace(/^(根据|依据|结合|参考|按照|基于)[^，,。：:？?！!]{0,12}?(资料|材料|文档|文件|课件|正文)[0-9一二三四五六七八九十两]*[^，,。：:？?！!]{0,8}?[，,、：:]\s*/, '');
  // 2) 句中带编号的引用「资料3」「材料二中指出，」
  out = out.replace(/(资料|材料|文档|课件)\s*[0-9一二三四五六七八九十两]+\s*(中|里|内)?\s*(提到|指出|显示|所述)?\s*[，,、：:]?\s*/g, '');
  out = out.replace(/^[\s，,。.、:：]+/, '').trim();
  return out || String(s).trim();
}
function clampQuestions(raw, count) {
  const arr = Array.isArray(raw) ? raw : [];
  const qs = arr.slice(0, Math.max(1, Math.min(50, count || 10))).map(q => {
    const type = ['single', 'multi', 'judge', 'essay'].includes(q.type) ? q.type : 'single';
    const qq = { id: store.uid('qq'), type, stem: stripMaterialRefs(cleanText(q.stem || q.question || '')).slice(0, 600), analysis: cleanText(q.analysis || '').slice(0, 1000) };
    if (type === 'judge') {
      qq.options = ['正确', '错误'];
      qq.answer = q.answer === false || q.answer === 1 || String(q.answer).includes('错') ? 1 : 0;
    } else if (type === 'essay') {
      qq.answer = cleanText(q.answer || q.reference || '').slice(0, 2000);
    } else {
      qq.options = Array.isArray(q.options) ? q.options.map(x => cleanText(x).slice(0, 160)).filter(Boolean).slice(0, 6) : [];
      while (qq.options.length < 2) qq.options.push('待补充选项' + (qq.options.length + 1));
      if (type === 'multi') {
        qq.answer = Array.isArray(q.answer) ? q.answer.map(Number).filter(n => n >= 0 && n < qq.options.length) : letters2idx(q.answer).filter(n => n < qq.options.length);
        if (!qq.answer.length) qq.answer = [0];
      } else {
        const ans = Array.isArray(q.answer) ? Number(q.answer[0]) : (typeof q.answer === 'number' ? q.answer : letters2idx(q.answer)[0]);
        qq.answer = Math.max(0, Math.min(qq.options.length - 1, Number.isFinite(ans) ? ans : 0));
      }
    }
    return qq.stem ? qq : null;
  }).filter(Boolean);
  const per = Math.floor(100 / Math.max(1, qs.length));
  qs.forEach((q, i) => { q.points = (i === qs.length - 1) ? (100 - per * (qs.length - 1)) : per; });
  return qs;
}
function localGenerateQuiz(context, count) {
  const text = cleanText(context.replace(/【资料\d+：[^】]+】/g, ''));
  const sentences = text.split(/[。！？!?；;\n]+/).map(s => cleanText(s)).filter(s => s.length >= 12).slice(0, 30);
  const fallback = sentences.length ? sentences : ['请先在资料正文中补充关键知识点，AI 才能生成更准确的题目'];
  const distractors = ['该说法与资料无关', '资料中没有要求这样处理', '该做法适合所有场景', '只需要记住标题即可'];
  const qs = [];
  const total = Math.max(3, Math.min(20, count || 10));
  for (let i = 0; i < total; i++) {
    const s = fallback[i % fallback.length];
    if (i % 4 === 1) {
      qs.push({ type: 'judge', stem: '以下说法是否正确：“' + s.slice(0, 80) + '”？', answer: 0, analysis: '依据所学内容判断。' });
    } else if (i % 4 === 2) {
      const a = fallback[(i + 1) % fallback.length].slice(0, 42);
      const b = fallback[(i + 2) % fallback.length].slice(0, 42);
      qs.push({ type: 'multi', stem: '以下哪些内容属于学习重点？', options: [s.slice(0, 42), a || '关键流程', b || '关键标准', distractors[i % distractors.length]], answer: [0, 1].filter(n => n < fallback.length), analysis: '系统自动抽取重点，建议管理员保存前再校对。' });
    } else if (i % 4 === 3) {
      qs.push({ type: 'essay', stem: '请说明：“' + s.slice(0, 42) + '”在实际工作中的应用。', answer: s, analysis: '问答题建议用已配置的大模型批阅，未配置 key 时会使用本地模拟评分。' });
    } else {
      qs.push({ type: 'single', stem: '以下哪项说法更准确？', options: [s.slice(0, 70), distractors[(i + 1) % distractors.length], distractors[(i + 2) % distractors.length], distractors[(i + 3) % distractors.length]], answer: 0, analysis: '来自所选资料正文。' });
    }
  }
  return clampQuestions(qs, total);
}
app.post('/api/ai-generate-quiz', auth, staff, async (req, res) => {
  try {
    const { materialIds, title, board, count, provider } = req.body || {};
    if (!materialIds || !materialIds.length) return res.status(400).json({ error: '请先选择用于出题的资料' });
    const context = buildContext(materialIds);
    if (context.length < 80) return res.status(400).json({ error: '资料正文太少，请先上传可提取文字的 PDF/Word/Excel，或手动补充资料正文' });
    const n = Math.max(3, Math.min(20, Number(count) || 10));
    let questions = [];
    let ai = false;
    if (ds.hasKey && ds.generateQuiz) {
      const r = await ds.generateQuiz(context, { count: n, provider });
      questions = clampQuestions(r.questions || [], n);
      ai = !!r.ai;
    }
    if (!questions.length) questions = localGenerateQuiz(context, n);
    audit(req, 'AI自动出题', '试题库', title || 'AI 自动生成试卷');
    res.json({ id: store.uid('q'), board: board || '通用', title: title || 'AI 自动生成试卷', questions, ai });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/ai-chat', auth, async (req,res)=>{
  try{ const {materialIds,question,history,provider}=req.body||{}; if(!question) return res.status(400).json({error:'缺少问题'});
    const ids=Array.isArray(materialIds)?materialIds:[];
    const general=ids.length===0; // 未勾选资料 → 直接走通用大模型
    const r=await ds.chat(general?'':buildContext(ids), history||[], String(question), { provider, general });
    let pushed=false;
    // 勾选了资料、但资料未覆盖的学员提问 → 自动汇成「知识缺口」工单，推给管理员
    if(!general && r && r.covered===false && req.user.role==='student'){
      const db=store.DB; db.questions=db.questions||[];
      db.questions.unshift({ id: store.uid('kq'), userId:req.user.id, userName:req.user.nickname||req.user.name, adminId:req.user.adminId||'',
        question:String(question).slice(0,1000), aiAnswer:String(r.answer||'').slice(0,3000),
        materialIds:ids, status:'pending', date: store.nowDate(), at:new Date().toISOString() });
      db.questions=db.questions.slice(0,3000);
      store.persist(); audit(req,'AI知识缺口','问题反馈',String(question).slice(0,40)); pushed=true;
    }
    res.json(Object.assign({}, r, { pushed }));
  }catch(e){ res.status(500).json({error:e.message}); }
});
function questionsFor(db, user){
  const list=db.questions||[];
  if(user.role==='super') return list;
  if(user.role==='admin'){ const mine=new Set(scopedStudents(db,user).map(u=>u.id)); return list.filter(q=>mine.has(q.userId)); }
  return list.filter(q=>q.userId===user.id);
}
app.get('/api/questions', auth, (req,res)=>{ res.json(questionsFor(store.DB, req.user)); });
app.post('/api/questions/:id/answer', auth, staff, (req,res)=>{
  const db=store.DB, q=(db.questions||[]).find(x=>x.id===req.params.id);
  if(!q) return res.status(404).json({error:'问题不存在'});
  q.answer=String((req.body&&req.body.answer)||'').slice(0,5000); q.status='answered';
  q.answeredBy=req.user.id; q.answerByName=req.user.name; q.answeredAt=new Date().toISOString();
  store.persist(); audit(req,'回答问题反馈','问题反馈',q.id); res.json(q);
});
app.post('/api/questions/:id/ignore', auth, staff, (req,res)=>{
  const db=store.DB, q=(db.questions||[]).find(x=>x.id===req.params.id);
  if(!q) return res.status(404).json({error:'问题不存在'});
  q.status='ignored'; q.answeredBy=req.user.id; q.answeredAt=new Date().toISOString();
  store.persist(); audit(req,'忽略问题反馈','问题反馈',q.id); res.json(q);
});
app.post('/api/questions/:id/to-material', auth, staff, (req,res)=>{
  const db=store.DB, q=(db.questions||[]).find(x=>x.id===req.params.id);
  if(!q) return res.status(404).json({error:'问题不存在'});
  const b=req.body||{};
  const answer=String(b.answer||q.answer||'').slice(0,5000);
  const mat={ id: store.uid('m'), board: b.board||'通用', cat: b.cat||'', type:'文件',
    title: (b.title&&String(b.title).slice(0,80))|| ('问答补充：'+String(q.question).slice(0,28)),
    desc:'由学员提问沉淀的知识点', content:'【常见问题】'+q.question+'\n\n【解答】'+answer, file:null, featured:false, fromQuestion:q.id };
  if(!mat.createdAt)mat.createdAt=new Date().toISOString();db.materials.unshift(mat);
  q.status='answered'; if(answer&&!q.answer)q.answer=answer; q.materialId=mat.id;
  q.answeredBy=req.user.id; q.answerByName=req.user.name; q.answeredAt=new Date().toISOString();
  store.persist(); audit(req,'问题转知识库','资料库',mat.title); res.json({question:q, material:mat});
});
app.post('/api/ai-conflicts', auth, async (req,res)=>{
  try{ const {materialIds,provider}=req.body||{}; if(!materialIds||!materialIds.length) return res.status(400).json({error:'请先勾选资料'});
    const r=await ds.findConflicts(buildContext(materialIds), { provider }); res.json(r);
  }catch(e){ res.status(500).json({error:e.message}); }
});
// 知识输出端口：基于勾选资料生成 思维导图/知识卡片/问答卡片
app.post('/api/ai-studio', auth, async (req,res)=>{
  try{
    const { materialIds, type, count, provider } = req.body || {};
    const ids = Array.isArray(materialIds) ? materialIds : [];
    if(!ids.length) return res.status(400).json({ error:'请先在左侧勾选资料' });
    if(!ds.hasKey) return res.json({ type, data:null, ai:false, note:'未配置大模型 key，配置 DeepSeek/千问/豆包 后即可生成' });
    const ctx = buildContext(ids).slice(0, 18000);
    if(ctx.length < 40) return res.json({ type, data:null, ai:false, note:'所选资料正文太少，请选含可提取文字的资料' });
    const n = Math.max(4, Math.min(20, Number(count) || 8));
    let sys, usr;
    if(type === 'mindmap'){
      sys = '你是知识结构梳理专家。只输出 JSON，不要任何解释或 Markdown 代码块。';
      usr = '请基于下面资料生成一张思维导图，输出 JSON：{"title":"中心主题","children":[{"title":"分支","children":[{"title":"要点"}]}]}。层级不超过4层，分支3-6个，措辞简洁。\n\n【资料】\n' + ctx;
    } else if(type === 'cards'){
      sys = '你是知识卡片提炼专家。只输出 JSON 数组，不要任何解释或 Markdown 代码块。';
      usr = '请基于下面资料提炼 ' + n + ' 张知识卡片，输出 JSON：[{"title":"知识点标题","points":["要点1","要点2"]}]。每张2-4个要点，准确简洁。\n\n【资料】\n' + ctx;
    } else {
      sys = '你是问答卡片设计专家。只输出 JSON 数组，不要任何解释或 Markdown 代码块。';
      usr = '请基于下面资料生成 ' + n + ' 张问答卡片，输出 JSON：[{"q":"问题","a":"答案"}]。问题具体可考核，答案准确简洁。\n\n【资料】\n' + ctx;
    }
    const r = await ds.complete([{ role:'system', content:sys }, { role:'user', content:usr }], 0.3, { provider });
    const txt = r.text || '';
    const mm = txt.match(type === 'mindmap' ? /\{[\s\S]*\}/ : /\[[\s\S]*\]/);
    let data = null; if(mm){ try{ data = JSON.parse(mm[0]); }catch(e){} }
    res.json({ type, data, ai:true, provider: r.providerName });
  }catch(e){
    if(e && e.noKey) return res.json({ type:(req.body||{}).type, data:null, ai:false, note:'未配置大模型 key' });
    res.status(500).json({ error:e.message });
  }
});
app.get('/api/ai-providers', auth, (req, res) => {
  res.json({ providers: ds.providers ? ds.providers() : [], defaultProvider: ds.defaultProvider ? ds.defaultProvider() : 'deepseek', enabled: ds.hasKey });
});

/* ---------- 训战：AI 模拟客户提问 → 学员作答 → AI 专业点评 ---------- */
// 出题：从训战题库随机抽一题（不返回答案/关键点，防止偷看）；题库无匹配时由 AI 现编一个客户问题
app.post('/api/drill-next', auth, async (req, res) => {
  try {
    const db = store.DB, b = req.body || {};
    const board = String(b.board || (req.user.role === 'student' ? (req.user.department || '客服') : '')).trim();
    const dept = String(b.dept || '').trim();
    const category = String(b.category || '').trim();
    const product = String(b.product || '').trim();
    const pool = (db.drills || []).filter(d => (!board || d.board === board || d.board === '通用') && (!dept || dept === '全部' || !d.dept || d.dept === dept) && (!category || d.category === category) && (!product || product === '全部' || d.product === product));
    if (pool.length) {
      const d = pool[Math.floor(Math.random() * pool.length)];
      return res.json({ drillId: d.id, fromBank: true, board: d.board || board, category: d.category, product: d.product, question: d.question, scene: d.scene || '' });
    }
    if (ds.hasKey) {
      try {
        const sys = '你扮演一位真实的网店客户，用口语化中文向客服提出一个有挑战性的问题。只输出客户问的那句话本身，不要任何解释、不要引号。';
        const usr = '你正在咨询【' + (product && product !== '全部' ? product : '家居软装产品') + '】的' + (category || '售前') + '问题，请提出一个真实、具体、略有难度的问题。';
        const r = await ds.complete([{ role: 'system', content: sys }, { role: 'user', content: usr }], 0.85, { provider: b.provider });
        return res.json({ drillId: '', fromBank: false, board: board || '', category: category || '售前', product: product || '', question: (r.text || '').trim() || '你们这个产品质量怎么样？', scene: '' });
      } catch (e) {}
    }
    return res.json({ drillId: '', fromBank: false, board: board || '', category: category || '售前', product: product || '', question: '（该部门/分类暂无训战题目，且未配置大模型 key）请管理员先到「训战题库」上传题目，或配置大模型 key 由 AI 现场出题。', scene: '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 评估：依据题库的参考答案与判定关键点，对学员回答打分并给专业点评；作答后才揭示参考答案
app.post('/api/drill-turn', auth, async (req, res) => {
  try {
    const b = req.body || {};
    const conversation = Array.isArray(b.conversation) ? b.conversation.slice(-10).map(x => ({
      role: x.role === 'student' ? 'student' : 'customer',
      content: cleanText(x.content || '').slice(0, 1200)
    })).filter(x => x.content) : [];
    const studentTurns = conversation.filter(x => x.role === 'student').length;
    if (!conversation.length) return res.status(400).json({ error: '缺少训战对话记录' });
    if (studentTurns >= 3) return res.json({ done: true, reply: '我先了解清楚了，你帮我总结一下最适合我的方案吧。', ai: false });
    if (!ds.hasKey) {
      const local = ['那如果我收到以后觉得不合适，可以怎么处理？', '你说得还可以，但我还是担心售后麻烦，有保障吗？', '如果今天下单，大概什么时候能安排发出？'];
      return res.json({ done: false, reply: local[(studentTurns - 1 + local.length) % local.length], ai: false });
    }
    const transcript = conversation.map(x => (x.role === 'student' ? '学员客服：' : '客户：') + x.content).join('\n');
    const sys = '你正在扮演电商网店客户，进行客服训战多轮对话。只输出客户下一句追问或异议，不要解释，不要给标准答案。追问要自然、真实、有一点挑战，但不要超过60字。';
    const usr = '场景：' + cleanText((b.category || '售前') + ' ' + (b.product || '')).slice(0, 80) + '\n当前对话：\n' + transcript + '\n请继续扮演客户追问一句。';
    const r = await ds.complete([{ role: 'system', content: sys }, { role: 'user', content: usr }], 0.75, { provider: b.provider });
    res.json({ done: false, reply: cleanText(r.text || '').slice(0, 200) || '那你能再帮我确认一下具体怎么选吗？', ai: true, provider: r.providerName });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 查看标杆回复：返回该训战题的标杆聊天截图、客户ID、千牛链接、参考话术（点击“查看标杆回复”时才取）
app.post('/api/drill-benchmark', auth, (req, res) => {
  const db = store.DB, b = req.body || {};
  const d = (db.drills || []).find(x => x.id === b.drillId);
  if (!d) return res.json({ shots: [], customerId: '', qianniuUrl: '', refAnswer: '', keyPoints: [], name: '', note: '本题为 AI 现场出题，暂无标杆截图。' });
  try { store.audit(req.user, '查看标杆回复', '训战', d.name || d.product || d.id); } catch (e) {}
  res.json({ shots: d.shots || [], customerId: d.customerId || '', qianniuUrl: d.qianniuUrl || '', refAnswer: d.refAnswer || '', keyPoints: d.keyPoints || [], name: d.name || '' });
});
app.post('/api/drill-eval', auth, async (req, res) => {
  try {
    const db = store.DB, b = req.body || {};
    const answer = String(b.answer || '').trim();
    if (!answer) return res.status(400).json({ error: '请先作答' });
    const d = (db.drills || []).find(x => x.id === b.drillId);
    const question = d ? d.question : String(b.question || '');
    const refAnswer = d ? (d.refAnswer || '') : '';
    const keyPoints = d ? (d.keyPoints || []) : [];
    const rules = (db.csRules || []).map(r => (r && r.text) || '').filter(Boolean);
    if (!ds.hasKey) {
      return res.json({ ai: false, score: null, hit: [], miss: keyPoints, advice: '未配置大模型 key，配置 DeepSeek/千问/豆包 后即可获得 AI 专业点评。', sample: refAnswer, refAnswer, keyPoints });
    }
    const rulesBlock = rules.length ? ('【客服原则·必须遵守】\n' + rules.map((r, i) => (i + 1) + '. ' + r).join('\n') + '\n（若学员回答违反任一原则，必须在 miss 中明确指出并适当扣分；你给出的参考话术 sample 也绝不能违反这些原则。）\n') : '';
    const sys = '你是资深电商客服培训师，专业、严谨又鼓励人。你必须严格遵守给定的客服原则，绝不在点评或示范话术中建议或鼓励擅自承诺赠送、退款等违规行为。只输出 JSON，不要任何解释或 Markdown 代码块。';
    const usr = rulesBlock
      + '【客户问题】' + question + '\n'
      + (refAnswer ? ('【参考答案】' + refAnswer + '\n') : '')
      + (keyPoints.length ? ('【判定关键点】' + keyPoints.join('；') + '\n') : '')
      + '【学员回答】' + answer + '\n\n'
      + '请评估学员回答，输出 JSON：{"score":0到100的整数,"hit":["命中的关键点/做得好的地方"],"miss":["遗漏或可改进之处（含违反客服原则的地方）"],"advice":"具体的专业建议，指出问题并给出更好的处理方向","sample":"一句更专业、可直接用的参考话术（不得违反客服原则）"}。'
      + (keyPoints.length ? '请重点对照【判定关键点】逐条判断命中情况。' : '没有给定关键点时，请从专业性、共情、准确性、引导成交/解决问题等维度评估。');
    const r = await ds.complete([{ role: 'system', content: sys }, { role: 'user', content: usr }], 0.3, { provider: b.provider });
    const mm = (r.text || '').match(/\{[\s\S]*\}/); let out = {};
    if (mm) { try { out = JSON.parse(mm[0]); } catch (e) {} }
    try { store.audit(req.user, '训战练习', '训战', (d ? d.category + '·' + d.product : 'AI生成') + ' 得分' + (out.score != null ? out.score : '-')); } catch (e) {}
    res.json({
      ai: true,
      score: (typeof out.score === 'number' ? Math.max(0, Math.min(100, Math.round(out.score))) : null),
      hit: Array.isArray(out.hit) ? out.hit : [],
      miss: Array.isArray(out.miss) ? out.miss : [],
      advice: out.advice || '',
      sample: out.sample || refAnswer,
      refAnswer, keyPoints, provider: r.providerName
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(400).json({ error: err && err.message ? err.message : '请求处理失败' });
});

app.get('/healthz', (req, res) => {
  const info = store.info();
  res.json({ ok: true, name: 'learning-platform', storage: info.engine, time: new Date().toISOString() });
});

function startAutoBackup() {
  const hours = Math.max(1, Number(process.env.BACKUP_INTERVAL_HOURS || 24));
  const run = () => {
    try {
      // 自动备份默认只存数据库快照（小、且资料文件是一次性写入不会改），避免每天复制 uploads 撑满磁盘；
      // 如磁盘充足想让自动备份也整包资料，设 BACKUP_INCLUDE_UPLOADS=1
      const r = store.backupNow('auto', { uploads: process.env.BACKUP_INCLUDE_UPLOADS === '1' });
      store.audit({ id: 'system', name: '系统', role: 'system' }, '自动备份', '系统', r.dir);
      console.log('自动备份完成：' + r.dir + (r.uploads ? '（含资料文件）' : '（仅数据，资料文件请单独留存）'));
    } catch (e) { console.error('自动备份失败：', e.message); }
  };
  setInterval(run, hours * 60 * 60 * 1000);
  if (process.env.BACKUP_ON_START === '1') setTimeout(run, 3000);
}

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
// HOST 留空 = 监听所有网卡（直接用 IP:PORT 访问）；设为 127.0.0.1 = 只允许本机/nginx 代理访问，更安全
const HOST = (process.env.HOST || '127.0.0.1').trim();
store.load(); // Fail before listening if first-run configuration is missing or storage cannot be read.
const server = app.listen(PORT, HOST || undefined, () => {
  console.log('学习平台 已启动： http://' + (HOST || 'localhost') + ':' + PORT);
  console.log('大模型服务：' + (ds.hasKey ? '已接入真模型' : '未配置 key，使用本地模拟'));
  const info = store.info();
  console.log('数据存储：' + info.engine + ' · ' + info.file);
  if (info.engine && /json/i.test(info.engine)) {
    console.warn('提示：当前用 JSON 文件存储（多为 Node < 22.5，node:sqlite 不可用）。建议升级到 Node 22 LTS，获得更稳的 SQLite 存储。');
  }
  startAutoBackup();
});
// 优雅退出：systemd stop/restart 会发 SIGTERM。先把内存里待写的数据落盘，再关连接，避免丢最近的改动。
let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return; shuttingDown = true;
  console.log('收到 ' + signal + '，正在安全退出…');
  try { store.flush(); } catch (e) { console.error('退出前落盘失败：', e && e.message); }
  server.close(() => { console.log('已停止服务，数据已保存。'); process.exit(0); });
  // 兜底：5s 内没关完也强制退出（此时数据已落盘）
  setTimeout(() => process.exit(0), 5000).unref();
}
['SIGTERM', 'SIGINT'].forEach(sig => process.on(sig, () => gracefulShutdown(sig)));
// 崩溃兜底：未捕获异常时先把数据落盘再退出，交给 systemd 自动拉起（Restart=always），避免脏死丢数据
process.on('uncaughtException', e => {
  console.error('未捕获异常：', (e && e.stack) || e);
  try { store.flush(); } catch (_) {}
  process.exit(1);
});
process.on('unhandledRejection', e => { console.error('未处理的 Promise 拒绝：', (e && e.stack) || e); });
