// 多模型接入层：DeepSeek / 千问 / 豆包 + 本地模拟兜底
const https = require('https');

const PROVIDERS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    key: process.env.DEEPSEEK_API_KEY || '',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    vision: false,
    host: 'api.deepseek.com',
    path: '/chat/completions'
  },
  {
    id: 'qwen',
    name: '千问',
    key: process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY || '',
    model: process.env.QWEN_MODEL || process.env.DASHSCOPE_MODEL || 'qwen-plus',
    vision: true,
    visionModel: process.env.QWEN_VISION_MODEL || process.env.DASHSCOPE_VISION_MODEL || 'qwen-vl-plus',
    host: 'dashscope.aliyuncs.com',
    path: '/compatible-mode/v1/chat/completions'
  },
  {
    id: 'doubao',
    name: '豆包',
    key: process.env.DOUBAO_API_KEY || process.env.ARK_API_KEY || process.env.VOLCENGINE_API_KEY || '',
    model: process.env.DOUBAO_MODEL || process.env.ARK_MODEL || 'doubao-1-5-pro-32k-250115',
    vision: true,
    visionModel: process.env.DOUBAO_VISION_MODEL || process.env.ARK_VISION_MODEL || 'doubao-1-5-vision-pro-32k-250115',
    host: process.env.DOUBAO_HOST || 'ark.cn-beijing.volces.com',
    path: process.env.DOUBAO_PATH || '/api/v3/chat/completions'
  }
];

function configuredProviders() {
  return PROVIDERS.filter(p => !!p.key);
}
function normalizeProvider(id) {
  const s = String(id || '').toLowerCase();
  if (s === 'dashscope' || s === 'qianwen' || s === 'tongyi') return 'qwen';
  if (s === 'ark' || s === 'volc' || s === 'volcengine') return 'doubao';
  if (s === 'ds') return 'deepseek';
  return s;
}
function providerList() {
  return PROVIDERS.map(p => ({ id: p.id, name: p.name, model: p.model, configured: !!p.key }));
}
function defaultProvider() {
  const first = configuredProviders()[0] || PROVIDERS[0];
  return first.id;
}
function chooseProvider(id) {
  const wanted = normalizeProvider(id);
  const direct = PROVIDERS.find(p => p.id === wanted);
  if (direct && direct.key) return { provider: direct, fallback: false, requested: wanted || direct.id };
  const configured = configuredProviders();
  if (configured.length === 1) return { provider: configured[0], fallback: !!wanted && wanted !== configured[0].id, requested: wanted || configured[0].id };
  if (configured.length > 1) return { provider: configured[0], fallback: !!wanted, requested: wanted || configured[0].id };
  return { provider: direct || PROVIDERS[0], fallback: false, requested: wanted || (direct && direct.id) || PROVIDERS[0].id };
}
function providerLabel(pick) {
  if (pick && pick.providerName) return pick.providerName + (pick.fallback ? '（自动切换）' : '');
  if (!pick || !pick.provider) return 'AI';
  return pick.provider.name + (pick.fallback ? '（自动切换）' : '');
}

function complete(messages, temperature, opts) {
  const pick = chooseProvider(opts && opts.provider);
  if (!pick.provider.key) {
    const err = new Error('未配置可用的大模型 key');
    err.noKey = true;
    throw err;
  }
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: pick.provider.model,
      messages,
      temperature: temperature == null ? 0.3 : temperature
    });
    const req = https.request({
      hostname: pick.provider.host,
      path: pick.provider.path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + pick.provider.key,
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(data || '{}');
          if (res.statusCode >= 400) return reject(new Error((j.error && (j.error.message || j.error.code)) || data || ('HTTP ' + res.statusCode)));
          const text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
          resolve({ text, provider: pick.provider.id, providerName: pick.provider.name, model: pick.provider.model, fallback: pick.fallback });
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function simulateGrade(question, answer) {
  const ref = String(question.answer || '');
  const txt = String(answer || '').trim();
  const max = question.points || 100;
  if (!txt) return { score: 0, max, comment: '〔模拟批阅〕未作答。', suggestion: '请对照参考答案作答：' + ref, ai: false };
  const kws = ref.replace(/[，。；、,.;]/g, ' ').split(/\s+/).filter(w => w.length >= 2);
  const hit = kws.filter(w => txt.indexOf(w) >= 0).length;
  const cover = kws.length ? hit / kws.length : (txt.length > 20 ? 0.6 : 0.3);
  const ratio = Math.max(0, Math.min(1, cover * 0.7 + Math.min(1, txt.length / 40) * 0.3));
  const score = Math.round(max * ratio);
  return { score, max, comment: '〔模拟批阅〕命中要点 ' + hit + '/' + kws.length + '。' + (ratio >= 0.8 ? '要点齐全。' : ratio >= 0.6 ? '基本到位，可补充关键点。' : '要点不足。'), suggestion: ratio < 0.6 ? ('参考：' + ref) : '继续保持。', ai: false };
}
async function gradeEssay(question, answer, opts) {
  const pick = chooseProvider(opts && opts.provider);
  if (!pick.provider.key) return simulateGrade(question, answer);
  try {
    const sys = '你是严谨阅卷老师。只输出 JSON：{"score":数字,"comment":"评语","suggestion":"建议"}。';
    const usr = `题目：${question.stem}\n参考答案：${question.answer || '（无）'}\n满分：${question.points}\n学员作答：${answer || '（空）'}`;
    const r0 = await complete([{ role: 'system', content: sys }, { role: 'user', content: usr }], 0.2, opts);
    const m = r0.text.match(/\{[\s\S]*\}/);
    const r = m ? JSON.parse(m[0]) : {};
    return {
      score: Math.max(0, Math.min(question.points, Math.round(r.score || 0))),
      max: question.points,
      comment: providerLabel(r0) + '：' + (r.comment || ''),
      suggestion: r.suggestion || '',
      ai: true,
      provider: r0.provider,
      providerName: r0.providerName
    };
  } catch (e) {
    const s = simulateGrade(question, answer);
    s.comment = '〔' + providerLabel(pick) + '失败转模拟〕' + s.comment;
    return s;
  }
}

function simCovered(contextText, question) {
  const ctx = String(contextText || '');
  const toks = String(question || '').split(/[\s，。、；：？?！!,.;:]+/).filter(w => w.length >= 2);
  return toks.length ? toks.some(t => ctx.indexOf(t) >= 0) : true;
}
function stripKbMark(text) {
  const s = String(text || '');
  const m = s.match(/\[\[\s*KB\s*:\s*(HIT|MISS)\s*\]\]/i);
  const covered = m ? m[1].toUpperCase() === 'HIT' : true;
  return { answer: s.replace(/\[\[\s*KB\s*:\s*(HIT|MISS)\s*\]\]/ig, '').trim(), covered };
}
async function chat(contextText, history, question, opts) {
  const general = !!(opts && opts.general);
  const pick = chooseProvider(opts && opts.provider);
  if (!pick.provider.key) {
    if (general) {
      return { answer: '〔AI 未配置 key · 模拟回答〕你好呀～收到你的问题：「' + question + '」。配置任一大模型 key 后，我就能直接帮你解答啦。', ai: false, covered: true };
    }
    const covered = simCovered(contextText, question);
    return { answer: '〔AI 未配置 key · 模拟回答〕你好呀～收到你的问题：「' + question + '」。' + (covered ? '（演示：资料中可能涉及，配置 key 后会据资料作答）' : '这点你勾选的资料里暂时没提到～不过根据我的经验，建议你先咨询带教导师确认具体口径。（演示模式）'), ai: false, covered };
  }
  try {
    let msgs;
    if (general) {
      const sys = '你是“学习助手”，一位耐心、热情、有温度的企业助理。请直接、专业、有帮助地回答用户的问题，语气亲切口语化，多称呼“你”，可适当用一点 emoji，但不要浮夸。回答条理清晰、简洁，必要时分点。';
      msgs = [{ role: 'system', content: sys }];
    } else {
      const sys = '你是“学习助手”，一位耐心、热情、有温度的企业带教伙伴，像贴心的老同事一样和新人聊天。请遵循：\n'
        + '1）优先依据【知识库】回答，并自然地点出依据来自哪份资料（如“根据资料1…”）。\n'
        + '2）如果知识库里没有相关内容，绝不要冷冰冰地拒绝或只说“资料未提及”。先温和说明“这点你勾选的资料里暂时没提到～”，然后用“不过根据我的经验 / 通常来说…”继续给出实用、具体、可操作的建议，让对方感到被支持和鼓励。\n'
        + '3）语气亲切、口语化，多称呼“你”，可以适当用一点 emoji，但不要浮夸。\n'
        + '4）遇到公司专属规定（如具体薪资、分红、合伙人条件、内部制度）且资料未提及时，可以给通用性建议，但要温柔提醒“具体以公司正式文件或你的带教导师确认为准哦”。\n'
        + '5）回答条理清晰、简洁，必要时分点。\n'
        + '6）在回答的最末尾，单独另起一行输出一个标记供系统识别（用户看不到、请务必输出）：若你的回答主要依据【知识库】资料得出，输出 [[KB:HIT]]；若知识库未覆盖该问题、你主要依据自身经验作答，输出 [[KB:MISS]]。';
      msgs = [{ role: 'system', content: sys }, { role: 'user', content: '【知识库】\n' + contextText }];
    }
    (history || []).slice(-6).forEach(h => msgs.push({ role: h.role === 'user' ? 'user' : 'assistant', content: h.content }));
    msgs.push({ role: 'user', content: question });
    const raw = await complete(msgs, 0.6, opts);
    if (general) {
      return { answer: String(raw.text || '').trim(), ai: true, covered: true, provider: raw.provider, providerName: raw.providerName, model: raw.model, fallback: raw.fallback };
    }
    const { answer, covered } = stripKbMark(raw.text);
    return { answer, ai: true, covered, provider: raw.provider, providerName: raw.providerName, model: raw.model, fallback: raw.fallback };
  } catch (e) {
    return { answer: '（AI 调用失败：' + e.message + '）', ai: false, covered: true };
  }
}

async function findConflicts(contextText, opts) {
  const pick = chooseProvider(opts && opts.provider);
  if (!pick.provider.key) {
    return { items: [{ point: '（AI 未配置 key · 模拟）', detail: '配置任一大模型 key 后，AI 会自动比对你勾选的资料，标出相互矛盾或表述不一致之处，并对不确定的标注“建议找导师确认”。', sure: false }], ai: false };
  }
  try {
    const sys = '你是资料审校助手。请找出【知识库】中相互矛盾、口径不一致或表述含糊之处。只输出 JSON 数组，每项 {"point":"冲突点简述","detail":"具体说明（引用涉及的资料）","sure":布尔}。不确定则 sure=false 且 detail 末尾写“建议找导师确认”。没有冲突返回 []。';
    const r0 = await complete([{ role: 'system', content: sys }, { role: 'user', content: '【知识库】\n' + contextText }], 0.2, opts);
    const m = r0.text.match(/\[[\s\S]*\]/);
    const arr = m ? JSON.parse(m[0]) : [];
    return { items: arr, ai: true, provider: r0.provider, providerName: r0.providerName };
  } catch (e) {
    return { items: [{ point: '检测失败', detail: e.message, sure: false }], ai: false };
  }
}

async function generateQuiz(contextText, opts) {
  const pick = chooseProvider(opts && opts.provider);
  if (!pick.provider.key) return { questions: [], ai: false };
  const count = Math.max(3, Math.min(20, Number(opts && opts.count) || 10));
  try {
    const sys = '你是企业培训试卷设计专家。请只输出 JSON 数组，不要 Markdown 代码块。题型字段 type 只能是 single(单选)、multi(多选)、judge(判断)、essay(问答) 四选一。single/multi 必须给至少 4 个 options 且 answer 用 0 基下标；multi 的 answer 是数组且至少 2 个正确项；judge 的 options 固定为 ["正确","错误"]、answer 用 true/false；essay 的 answer 是参考答案。题目内容必须来自资料，不要编造资料外内容。\n重要：题干(stem)要像正式考卷一样直接发问，绝对不要出现“根据资料1”“根据材料”“结合上述资料”“资料中提到”等引用字样，直接考查知识点本身。';
    const usr = '请基于下面资料生成 ' + count + ' 道线上试题，必须四种题型都覆盖：single、multi、judge、essay 每种至少 1 道，不要全是单选，剩余按知识点合理分配（多选/判断也要有）。每题包含 type、stem、options、answer、analysis 五个字段。\n\n【资料】\n' + String(contextText || '').slice(0, 20000);
    const r0 = await complete([{ role: 'system', content: sys }, { role: 'user', content: usr }], 0.25, opts);
    const m = r0.text.match(/\[[\s\S]*\]/);
    const questions = m ? JSON.parse(m[0]) : [];
    return { questions, ai: true, provider: r0.provider, providerName: r0.providerName };
  } catch (e) {
    return { questions: [], ai: false, error: e.message };
  }
}

function chooseVisionProvider(id) {
  const wanted = normalizeProvider(id);
  const direct = PROVIDERS.find(p => p.id === wanted);
  if (direct && direct.key && direct.vision) return { provider: direct, fallback: false, requested: wanted || direct.id };
  const configured = configuredProviders().filter(p => p.vision);
  if (configured.length === 1) return { provider: configured[0], fallback: !!wanted && wanted !== configured[0].id, requested: wanted || configured[0].id };
  if (configured.length > 1) return { provider: configured[0], fallback: !!wanted, requested: wanted || configured[0].id };
  return { provider: direct || PROVIDERS[0], fallback: false, requested: wanted || (direct && direct.id) || PROVIDERS[0].id };
}
function completeVision(imageDataUrl, prompt, opts) {
  const pick = chooseVisionProvider(opts && opts.provider);
  if (!pick.provider.key) {
    const err = new Error('未配置支持图片识别的大模型 key，请配置千问视觉或豆包视觉 key');
    err.noKey = true;
    throw err;
  }
  if (!pick.provider.vision) {
    const err = new Error((pick.provider.name || '当前模型') + '暂不支持截图识别，请切换千问或豆包视觉模型');
    err.noVision = true;
    throw err;
  }
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: pick.provider.visionModel || pick.provider.model,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: imageDataUrl } }
        ]
      }],
      temperature: 0.1
    });
    const req = https.request({
      hostname: pick.provider.host,
      path: pick.provider.path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + pick.provider.key,
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(data || '{}');
          if (res.statusCode >= 400) return reject(new Error((j.error && (j.error.message || j.error.code)) || data || ('HTTP ' + res.statusCode)));
          const text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
          resolve({ text, provider: pick.provider.id, providerName: pick.provider.name, model: pick.provider.visionModel || pick.provider.model, fallback: pick.fallback });
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}
async function extractDrillsFromImage(imageBuffer, mime, opts) {
  try {
    const prompt = '请识别这张客服聊天/培训截图，提取客户问题与标杆客服答案，生成训战题。只输出 JSON 数组，不要 Markdown。每项字段：{"board":"部门或板块，没有则空","category":"售前/售后/客诉/物流/价格/产品/其他","product":"产品或场景，没有则通用","question":"客户原话或整理后的客户问题","refAnswer":"标杆客服答案/标准话术","keyPoints":["评分关键点1","评分关键点2"]}。如果截图里是一组连续问答，请拆成多道题；如果只有一组，就输出一项。';
    const dataUrl = 'data:' + (mime || 'image/png') + ';base64,' + Buffer.from(imageBuffer).toString('base64');
    const r0 = await completeVision(dataUrl, prompt, opts);
    const m = (r0.text || '').match(/\[[\s\S]*\]/);
    const drills = m ? JSON.parse(m[0]) : [];
    return { drills, ai: true, provider: r0.provider, providerName: r0.providerName, model: r0.model, fallback: r0.fallback };
  } catch (e) {
    return { drills: [], ai: false, error: e.message, noVision: !!e.noVision, noKey: !!e.noKey };
  }
}

// ---------- 文生图：火山引擎(豆包/Ark) ----------
function imageProvider() {
  const d = PROVIDERS.find(p => p.id === 'doubao');
  return (d && d.key) ? d : null;
}
function pickImageSize(s) {
  const def = process.env.DOUBAO_IMAGE_SIZE || '2048x2048'; // 火山部分文生图模型要求 ≥ 3,686,400 像素(1920x1920)
  const m = String(s || '').match(/^(\d+)x(\d+)$/);
  if (!m) return def;
  if ((+m[1]) * (+m[2]) < 3686400) return def; // 太小自动升到合规默认值
  return s;
}
function genImage(prompt, opts) {
  return new Promise((resolve, reject) => {
    const p = imageProvider();
    if (!p) { const e = new Error('未配置火山引擎/豆包 key，无法生成图片（请在 .env 配置 DOUBAO_API_KEY）'); e.noKey = true; return reject(e); }
    const model = (opts && opts.model) || process.env.DOUBAO_IMAGE_MODEL || process.env.ARK_IMAGE_MODEL || 'doubao-seedream-3-0-t2i-250415';
    const body = JSON.stringify({
      model,
      prompt: String(prompt || '').slice(0, 1000),
      size: pickImageSize(opts && opts.size),
      response_format: 'b64_json',
      watermark: false
    });
    const req = https.request({
      hostname: p.host,
      path: process.env.DOUBAO_IMAGE_PATH || process.env.ARK_IMAGE_PATH || '/api/v3/images/generations',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + p.key, 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(data || '{}');
          if (res.statusCode >= 400) return reject(new Error((j.error && (j.error.message || j.error.code)) || data || ('HTTP ' + res.statusCode)));
          const it = (j.data && j.data[0]) || {};
          resolve({ b64: it.b64_json || '', url: it.url || '', provider: p.id, providerName: p.name, model });
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

module.exports = {
  complete,
  completeVision,
  gradeEssay,
  chat,
  findConflicts,
  generateQuiz,
  extractDrillsFromImage,
  genImage,
  hasImage: !!(PROVIDERS.find(p => p.id === 'doubao' && p.key)),
  hasKey: configuredProviders().length > 0,
  providers: providerList,
  defaultProvider,
  chooseProvider
};
