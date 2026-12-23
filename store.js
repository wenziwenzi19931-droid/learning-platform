// 学习平台 · 数据层（优先 SQLite，兼容 JSON 回退）
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

let DatabaseSync = null;
try { DatabaseSync = require('node:sqlite').DatabaseSync; } catch (e) { DatabaseSync = null; }

const DB_FILE = path.join(__dirname, 'data.json');
const SQLITE_FILE = path.join(__dirname, 'data.sqlite');
const BACKUP_DIR = path.join(__dirname, 'backups');
const UPLOAD_DIR = path.join(__dirname, 'uploads');

let sqlite = null;
let DB = null;

function nowDate() { return new Date().toISOString().slice(0, 10); }
function nowStamp() { return new Date().toISOString().replace(/[:.]/g, '-'); }
function uid(p) { return (p || 'id') + Math.random().toString(36).slice(2, 8); }
function H(pwd) { return bcrypt.hashSync(pwd, 8); }
function ensureDir(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); }

function seed() {
  // Fresh installations begin without corporate content or demonstration accounts.
  const users = [], materials = [], quizzes = [], packages = [], maps = [];
  const drills = [], projects = [], cultureQuestions = [], csRules = [], learningMaps = [];
  const _orgSeed = [['运营', ['天猫', '京东', '抖音', '拼多多', '其他']], ['客服', ['售前', '售后', '质检', '体验']], ['仓储', ['入库', '拣货', '打包', '盘点']], ['职能', ['财务', '人资', '产品', '行政']], ['通用', ['制度', '文化', '新人入职']]];
  const subDepartments = [];
  _orgSeed.forEach(([board, names]) => names.forEach((name, i) => subDepartments.push({ id: 'sd_' + board + '_' + i, board, name })));
  // 管理员分级权限：一级=super(全部)；二/三/四级可由一级管理员配置可编辑板块
  const rolePerms = [{ id: '__perms',
    t2: ['learning', 'materials', 'quizzes', 'culture', 'drills', 'packages', 'competency', 'maps', 'learnmaps', 'students', 'homework', 'feedback', 'about'],
    t3: ['learning', 'materials', 'quizzes', 'maps', 'students', 'homework'],
    t4: ['learning', 'homework'] }];
  // 组织架构树：一级=中心 / 二级=部门 / 三级=岗位（名称可在后台改）
  const orgUnits = [{ id: '__org_meta', level: 0, l1: '中心', l2: '部门', l3: '岗位' }];
  _orgSeed.forEach(([center, subs], ci) => {
    const cid = 'org_c_' + ci;
    orgUnits.push({ id: cid, level: 1, name: center, parentId: '', order: ci });
    subs.forEach((s, si) => orgUnits.push({ id: 'org_s_' + ci + '_' + si, level: 2, name: s, parentId: cid, order: si }));
  });
  const companyProfile = [{ id: 'company', name: '', intro: '', carousel: [], culture: { vision: '', mission: '', values: '' }, history: [], stories: [], photos: [] }];
  // 勋章库：管理员可在后台「成长成就」新增/编辑/删除（图标、达成条件、绑定经验积分）
  const badgeDefs = [
    { id: 'bd_first_study', icon: '📚', iconUrl: '', name: '初次启程', desc: '完成第一份学习资料', cond: { type: 'studied', value: 1 }, xp: 10, order: 1, enabled: true },
    { id: 'bd_first_boss', icon: '⚔️', iconUrl: '', name: '首胜 Boss', desc: '击败第一个答题 Boss', cond: { type: 'defeated', value: 1 }, xp: 15, order: 2, enabled: true },
    { id: 'bd_high_score', icon: '💯', iconUrl: '', name: '高分达人', desc: '任意试卷达到 90 分', cond: { type: 'bestPct', value: 90 }, xp: 20, order: 3, enabled: true },
    { id: 'bd_streak_3', icon: '🔥', iconUrl: '', name: '连续打卡', desc: '连续学习 3 天', cond: { type: 'streak', value: 3 }, xp: 15, order: 4, enabled: true },
    { id: 'bd_graduate', icon: '🎓', iconUrl: '', name: '结业勋章', desc: '完成一项学习项目', cond: { type: 'completedMaps', value: 1 }, xp: 30, order: 5, enabled: true },
    { id: 'bd_time_2h', icon: '⏱️', iconUrl: '', name: '勤学 2 小时', desc: '累计学习满 2 小时', cond: { type: 'usageHours', value: 2 }, xp: 10, order: 6, enabled: true },
    { id: 'bd_time_5h', icon: '🕔', iconUrl: '', name: '专注 5 小时', desc: '累计学习满 5 小时', cond: { type: 'usageHours', value: 5 }, xp: 20, order: 7, enabled: true },
    { id: 'bd_time_10h', icon: '🏅', iconUrl: '', name: '深耕 10 小时', desc: '累计学习满 10 小时', cond: { type: 'usageHours', value: 10 }, xp: 30, order: 8, enabled: true }
  ];
  // 等级设置：达到 minXp 即升到对应等级（管理员可在后台调整阈值与头衔）
  const levelDefs = [
    { id: 'lv1', level: 1, minXp: 0, title: '见习伙伴' },
    { id: 'lv2', level: 2, minXp: 120, title: '成长新星' },
    { id: 'lv3', level: 3, minXp: 300, title: '进阶达人' },
    { id: 'lv4', level: 4, minXp: 600, title: '通关高手' },
    { id: 'lv5', level: 5, minXp: 1000, title: '学习合伙人' },
    { id: 'lv6', level: 6, minXp: 1600, title: '金牌导师' }
  ];
  // 文化爬塔默认题库主题（文化/制度/产品），未标注主题的旧题归入「文化」
  cultureQuestions.forEach(q => { if (!q.topic) q.topic = '文化'; });
  // 爬塔设置：每日可挑战次数、每层经验积分（管理员可在后台「文化爬塔」调整）
  const towerConfig = [{ id: '__tower', dailyLimit: 3, xpPerFloor: 10, topics: ['文化', '制度', '产品'] }];
  return { users, materials, quizzes, packages, maps, submissions: [], progress: [], checkins: [], wrongs: [], materialProgress: [], notes: [], exams: [], certificates: [], auditLogs: [], questions: [], drills, projects, cultureQuestions, csRules, learningMaps, subDepartments, orgUnits, competencies: [], competencyAssignments: [], companyProfile, feedback: [], homeworkSubmissions: [], rolePerms, marketItems: [], marketJobs: [], taskReports: [], badgeDefs, levelDefs, towerConfig };
}

const COLLS = ['users', 'materials', 'quizzes', 'packages', 'maps', 'submissions', 'progress', 'checkins', 'wrongs', 'materialProgress', 'notes', 'exams', 'certificates', 'auditLogs', 'questions', 'drills', 'projects', 'cultureQuestions', 'csRules', 'learningMaps', 'subDepartments', 'orgUnits', 'competencies', 'competencyAssignments', 'companyProfile', 'feedback', 'homeworkSubmissions', 'rolePerms', 'marketItems', 'marketJobs', 'taskReports', 'badgeDefs', 'levelDefs', 'towerConfig'];
let dirty = new Set();
let flushTimer = null;
const FLUSH_MS = 200;

function openSqlite() {
  if (sqlite || !DatabaseSync) return sqlite;
  sqlite = new DatabaseSync(SQLITE_FILE);
  // 性能优化配置
  sqlite.exec('PRAGMA journal_mode = WAL');           // WAL模式提升并发
  sqlite.exec('PRAGMA synchronous = NORMAL');         // 平衡性能与安全
  sqlite.exec('PRAGMA cache_size = -64000');          // 64MB缓存
  sqlite.exec('PRAGMA temp_store = MEMORY');          // 临时数据用内存
  sqlite.exec('PRAGMA mmap_size = 30000000000');      // 30GB内存映射
  sqlite.exec('PRAGMA page_size = 4096');             // 优化页面大小
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updatedAt TEXT NOT NULL);');
  return sqlite;
}
// 新格式：每个集合一行（key = 'c:<集合名>'）
function readSqlitePerColl() {
  const db = openSqlite();
  if (!db) return null;
  const rows = db.prepare("SELECT key, value FROM app_state WHERE key LIKE 'c:%'").all();
  if (!rows || !rows.length) return null;
  const out = {};
  for (const r of rows) { try { out[r.key.slice(2)] = JSON.parse(r.value); } catch (e) {} }
  return out;
}
// 旧格式：整库一行 key='main'（用于迁移）
function readSqliteMain() {
  const db = openSqlite();
  if (!db) return null;
  const row = db.prepare("SELECT value FROM app_state WHERE key='main'").get();
  return row ? JSON.parse(row.value) : null;
}
// 只写脏集合：分行 + 单个事务
function writeCollsSqlite(cols) {
  const db = openSqlite();
  if (!db) return false;
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const stmt = db.prepare("INSERT OR REPLACE INTO app_state(key, value, updatedAt) VALUES(?,?,?)");
    for (const c of cols) stmt.run('c:' + c, JSON.stringify(DB[c] || []), now);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
  return true;
}

function upgrade(db) {
  let changed = false;
  for (const k of ['users', 'materials', 'quizzes', 'packages', 'maps', 'submissions', 'progress', 'checkins', 'wrongs', 'materialProgress', 'notes', 'exams', 'certificates', 'auditLogs', 'questions', 'drills', 'projects', 'cultureQuestions', 'csRules', 'learningMaps', 'subDepartments', 'orgUnits', 'competencies', 'competencyAssignments', 'companyProfile', 'feedback', 'homeworkSubmissions', 'marketItems', 'marketJobs', 'taskReports', 'badgeDefs', 'levelDefs', 'towerConfig']) {
    if (!Array.isArray(db[k])) { db[k] = []; changed = true; }
  }
  const defaults = seed();
  // 勋章库 / 等级设置：仅首次（集合为空）植入默认；之后后台的增删改都会保留
  if (!db.badgeDefs.length) { db.badgeDefs = defaults.badgeDefs.slice(); changed = true; }
  if (!db.levelDefs.length) { db.levelDefs = defaults.levelDefs.slice(); changed = true; }
  // 文化爬塔：旧题归入「文化」主题；爬塔设置首次植入默认
  for (const q of db.cultureQuestions) { if (!q.topic) { q.topic = '文化'; changed = true; } }
  if (!db.towerConfig.length) { db.towerConfig = defaults.towerConfig.slice(); changed = true; }
  // 子部门：仅首次（集合为空）植入默认值；之后管理员的增删都会保留
  if (!db.subDepartments.length) { db.subDepartments = defaults.subDepartments.slice(); changed = true; }
  // 组织架构：仅首次（集合为空）植入默认树；之后后台的增删改都会保留
  if (!db.orgUnits.length) { db.orgUnits = defaults.orgUnits.slice(); changed = true; }
  // 管理员分级权限：仅首次植入默认；之后一级管理员的配置会保留
  if (!db.rolePerms.length) { db.rolePerms = defaults.rolePerms.slice(); changed = true; }
  // 公司介绍：仅首次（集合为空）植入默认档案；之后后台编辑都会保留
  if (!db.companyProfile.length) { db.companyProfile = defaults.companyProfile.slice(); changed = true; }
  for (const u of db.users) {
    if (u.plainPwd !== undefined) { delete u.plainPwd; changed = true; }
    if (u.usageSeconds === undefined) { u.usageSeconds = 0; changed = true; }
    if (u.cultureFloor === undefined) { u.cultureFloor = 0; changed = true; }
    if (u.mustChangePwd === undefined) {
      u.mustChangePwd = true;
      changed = true;
    }
    if (u.onboardingDone === undefined) {
      u.onboardingDone = u.role !== 'student';
      changed = true;
    }
    if (u.role === 'student' && !u.department) {
      u.department = u.id === 'u_zhang' ? '运营' : '客服';
      changed = true;
    }
    if (u.role === 'student') {
      for (const k of ['nickname', 'career', 'warzone', 'avatarId']) {
        if (u[k] === undefined) { u[k] = ''; changed = true; }
      }
    }
  }
  let ai = 1, si = 1;
  for (const u of db.users) {
    if (u.role === 'admin') {
      if (!u.parentId) { u.parentId = 'u_super'; changed = true; }
      if (!u.jobNo) { u.jobNo = 'A' + String(ai).padStart(3, '0'); changed = true; }
      ai++;
    }
    if (u.role === 'student') {
      if (!u.adminId) { u.adminId = 'u_admin'; changed = true; }
      if (!u.jobNo) { u.jobNo = 'S' + String(si).padStart(3, '0'); changed = true; }
      si++;
    }
  }
  for (const m of db.materials) {
    if (typeof m.content !== 'string') { m.content = ''; changed = true; }
    if (m.content && !m.textChars) { m.textChars = m.content.length; changed = true; }
    if (m.published === undefined) { m.published = true; changed = true; }
    if (!m.version) { m.version = 1; changed = true; }
  }
  for (const k of ['quizzes', 'packages', 'maps', 'projects', 'learningMaps']) {
    for (const item of db[k] || []) {
      if (!item.version) { item.version = 1; changed = true; }
    }
  }
  // 训战题/训练包：补齐标杆截图、客户ID、千牛链接、名称等新字段
  for (const d of (db.drills || [])) {
    if (!Array.isArray(d.shots)) { d.shots = []; changed = true; }
    if (d.customerId === undefined) { d.customerId = ''; changed = true; }
    if (d.qianniuUrl === undefined) { d.qianniuUrl = ''; changed = true; }
    if (d.name === undefined) { d.name = ''; changed = true; }
  }
  for (const k of ['materials', 'quizzes', 'packages', 'maps', 'drills', 'projects', 'cultureQuestions', 'csRules', 'learningMaps']) {
    for (const item of defaults[k]) {
      if (!db[k].some(x => x.id === item.id)) { db[k].push(item); changed = true; }
    }
  }
  return changed;
}

function initialDatabase() {
  const account = String(process.env.BOOTSTRAP_ADMIN_ACCOUNT || '').trim();
  const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || '');
  if (!account || password.length < 12) throw new Error('Set BOOTSTRAP_ADMIN_ACCOUNT and a BOOTSTRAP_ADMIN_PASSWORD of at least 12 characters for first startup.');
  const db = seed();
  db.users.push({ id: 'u_super', account, jobNo: account, name: 'Administrator', role: 'super', pwd: H(password), mustChangePwd: false, onboardingDone: true });
  return db;
}
function loadJsonFile() {
  if (!fs.existsSync(DB_FILE)) return null;
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}
function load() {
  if (DB) return DB;
  try {
    let migrated = false;
    DB = readSqlitePerColl();
    if (!DB) { DB = readSqliteMain(); if (DB) migrated = true; }       // 旧整库格式 → 迁移
    if (!DB) { DB = loadJsonFile(); if (DB && openSqlite()) migrated = true; } // JSON → SQLite
    if (!DB) { DB = initialDatabase(); migrated = true; }
    const changed = upgrade(DB);
    if (migrated || changed) { markDirty(); flushNow(); }
    if (migrated) { try { const db = openSqlite(); if (db) db.exec("DELETE FROM app_state WHERE key='main'"); } catch (e) {} }
    return DB;
  } catch (e) {
    DB = null;
    throw e;
  }
}
function markDirty(coll) {
  if (coll === undefined || coll === null) { COLLS.forEach(c => dirty.add(c)); }
  else if (Array.isArray(coll)) { coll.forEach(c => dirty.add(c)); }
  else dirty.add(coll);
}
function scheduleFlush() { if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flushNow(); }, FLUSH_MS); }
// 标脏 + 合并写入；coll 可为集合名 / 数组 / 不传(=全部)
function persist(coll) { if (!DB) return; markDirty(coll); scheduleFlush(); }
// 真正落盘：只写脏集合，多次修改合并成一次写
function flushNow() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!DB || !dirty.size) return;
  const cols = Array.from(dirty); dirty.clear();
  try {
    if (openSqlite()) { writeCollsSqlite(cols); return; }
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(DB, null, 2));
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('写入数据失败', e.message);
    cols.forEach(c => dirty.add(c)); scheduleFlush(); // 失败重试
  }
}
function reset() { throw new Error('Reset is disabled in this distribution.'); }

function audit(user, action, target, detail) {
  const db = load();
  const row = { id: uid('log'), at: new Date().toISOString(), userId: user && user.id, name: user && user.name, role: user && user.role, action, target: target || '', detail: detail || '' };
  db.auditLogs = db.auditLogs || [];
  db.auditLogs.unshift(row);
  db.auditLogs = db.auditLogs.slice(0, 1000);
  persist('auditLogs');
  return row;
}
function backupNow(label, opts) {
  opts = opts || {};
  const db = load();
  flushNow();
  ensureDir(BACKUP_DIR);
  const dir = path.join(BACKUP_DIR, (label || 'backup') + '-' + nowStamp());
  ensureDir(dir);
  fs.writeFileSync(path.join(dir, 'data-snapshot.json'), JSON.stringify(db, null, 2));
  for (const file of [SQLITE_FILE, SQLITE_FILE + '-wal', SQLITE_FILE + '-shm', DB_FILE]) {
    if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, path.basename(file)));
  }
  // 大文件(资料/视频)默认只在手动备份里整包复制；自动备份默认跳过，避免每天复制一份把磁盘撑爆
  let uploads = false;
  if (opts.uploads !== false && fs.existsSync(UPLOAD_DIR)) {
    const dst = path.join(dir, 'uploads');
    fs.cpSync ? fs.cpSync(UPLOAD_DIR, dst, { recursive: true }) : ensureDir(dst);
    uploads = true;
  }
  pruneBackups(Number(process.env.BACKUP_KEEP) || 14);
  return { dir, at: new Date().toISOString(), engine: info().engine, uploads };
}
// 只保留最近 keep 份备份，按修改时间从新到旧，多余的删掉，防止备份目录无限增长撑满磁盘
function pruneBackups(keep) {
  keep = Math.max(1, keep || 14);
  try {
    if (!fs.existsSync(BACKUP_DIR)) return;
    const dirs = fs.readdirSync(BACKUP_DIR)
      .map(n => path.join(BACKUP_DIR, n))
      .filter(p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } })
      .map(p => { let t = 0; try { t = fs.statSync(p).mtimeMs; } catch (e) {} return { p, t }; })
      .sort((a, b) => b.t - a.t);
    for (const d of dirs.slice(keep)) { try { fs.rmSync(d.p, { recursive: true, force: true }); } catch (e) {} }
  } catch (e) {}
}
function info() {
  const usingSqlite = !!openSqlite();
  return { engine: usingSqlite ? 'SQLite' : 'JSON', file: usingSqlite ? SQLITE_FILE : DB_FILE, backups: BACKUP_DIR };
}

// 进程退出兜底落盘（SIGINT/SIGTERM 的优雅退出统一由 server.js 控制顺序：先 flush 再 close）
process.on('exit', () => { try { flushNow(); } catch (e) {} });

module.exports = { load, persist, reset, seed, audit, backupNow, info, nowDate, uid, flush: flushNow, get DB() { return load(); } };
