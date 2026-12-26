/**
 * AI 文本检测 · 站点服务
 * - 静态页面：/、/index.html、/style.css、/script.js
 * - 登录认证：SIBH ID（OAuth 2.0 授权码模式，服务端换取令牌并签发 HttpOnly 会话 Cookie）
 * - 检测接口：POST /api/detect（需登录），服务端代理调用腾讯朱雀模型
 * - 开放接口：POST /api/v1/detect（API 密钥鉴权），密钥管理 /api/keys（需登录）
 *
 * 零第三方依赖，可直接用 Node.js 20+ 运行：node server.js
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const content = fs.readFileSync(file, 'utf8');
  content.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) return;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  });
}

loadEnvFile(path.join(ROOT, '.env'));

const session = require('./lib/session');
const { detectText, DetectError } = require('./lib/detect');
const reports = require('./lib/reports');
const apikeys = require('./lib/apikeys');

const env = process.env;
const PORT = Number(env.PORT) || 3210;
const HOST = env.HOST || '127.0.0.1';
const MAX_TEXT_LENGTH = 20000;
const MAX_BODY_BYTES = 1024 * 1024;

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  '/script.js': { file: 'script.js', type: 'application/javascript; charset=utf-8' },
  '/report.html': { file: 'report.html', type: 'text/html; charset=utf-8' },
  '/report.js': { file: 'report.js', type: 'application/javascript; charset=utf-8' },
  '/api.html': { file: 'api.html', type: 'text/html; charset=utf-8' },
  '/api.js': { file: 'api.js', type: 'application/javascript; charset=utf-8' },
  '/history': { file: 'history.html', type: 'text/html; charset=utf-8' },
  '/history/': { file: 'history.html', type: 'text/html; charset=utf-8' },
  '/history.html': { file: 'history.html', type: 'text/html; charset=utf-8' },
  '/history.js': { file: 'history.js', type: 'application/javascript; charset=utf-8' },
  '/vendor/qrcode.js': { file: 'vendor/qrcode.js', type: 'application/javascript; charset=utf-8' },
  '/vendor/qrcode-utf8.js': { file: 'vendor/qrcode-utf8.js', type: 'application/javascript; charset=utf-8' },
  '/assets/favicon.svg': { file: 'assets/favicon.svg', type: 'image/svg+xml; charset=utf-8' },
  '/assets/school-lockup-white.svg': { file: 'assets/school-lockup-white.svg', type: 'image/svg+xml; charset=utf-8' },
  '/assets/school-lockup-navy.svg': { file: 'assets/school-lockup-navy.svg', type: 'image/svg+xml; charset=utf-8' },
};

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

function secureCookies() {
  return env.COOKIE_SECURE !== '0';
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...BASE_HEADERS,
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...BASE_HEADERS,
    ...extraHeaders,
  });
  res.end(text);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        reject(Object.assign(new Error('请求内容过大。'), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!size) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('请求格式有误，需要 JSON 请求体。'), { status: 400 }));
      }
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

/* ---------- 登录认证 ---------- */

function handleLogin(req, res, url) {
  const config = session.getOAuthConfig(env);
  const secret = session.getSigningSecret(env);
  if (!secret) {
    return sendJson(res, 500, { ok: false, error: '服务端尚未配置登录签名密钥，请联系站点管理员。' });
  }
  if (!config.clientId || !config.redirectUri) {
    return sendJson(res, 500, { ok: false, error: '服务端尚未完成登录配置，请联系站点管理员。' });
  }

  let authorize;
  try {
    authorize = new URL(config.authorizeUrl);
  } catch {
    return sendJson(res, 500, { ok: false, error: '登录服务地址配置有误，请联系站点管理员。' });
  }

  const state = session.createStateToken({ next: url.searchParams.get('next'), secret });
  const params = new URLSearchParams();
  params.set('response_type', 'code');
  params.set('client_id', config.clientId);
  params.set('redirect_uri', config.redirectUri);
  params.set('scope', config.scope);
  params.set('state', state);
  authorize.search = params.toString().replace(/\+/g, '%20');

  const stateCookie = session.serializeCookie(session.STATE_COOKIE, state, {
    maxAge: session.STATE_TTL,
    path: '/api/auth',
    secure: secureCookies(),
  });

  res.writeHead(302, {
    Location: authorize.toString(),
    'Set-Cookie': stateCookie,
    'Cache-Control': 'no-store',
    ...BASE_HEADERS,
  });
  res.end();
}

async function handleCallback(req, res, url) {
  const config = session.getOAuthConfig(env);
  const secret = session.getSigningSecret(env);
  const cookies = session.parseCookies(req.headers.cookie || '');
  const clearState = session.clearCookie(session.STATE_COOKIE, { path: '/api/auth', secure: secureCookies() });
  const fail = (status, error) => sendJson(res, status, { ok: false, error }, { 'Set-Cookie': clearState });

  if (!secret || !config.clientSecret) {
    return fail(500, '服务端尚未完成登录配置，请联系站点管理员。');
  }

  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    const message = oauthError === 'access_denied' ? '已取消登录授权。' : '登录授权失败，请返回首页重新登录。';
    return fail(400, message);
  }

  const code = url.searchParams.get('code') || '';
  const stateParam = url.searchParams.get('state') || '';
  const stateCookie = cookies[session.STATE_COOKIE] || '';

  if (!stateCookie || !stateParam || stateCookie !== stateParam) {
    return fail(400, '登录请求已失效，请返回首页重新登录。');
  }
  const statePayload = session.verifyStateToken(stateCookie, secret);
  if (!statePayload) {
    return fail(400, '登录请求已过期，请返回首页重新登录。');
  }
  if (!code) {
    return fail(400, '登录未返回授权码，请重新登录。');
  }

  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', code);
  form.set('redirect_uri', config.redirectUri);
  form.set('client_id', config.clientId);
  form.set('client_secret', config.clientSecret);

  let tokenRes;
  try {
    tokenRes = await fetch(config.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    return fail(502, '无法连接统一身份认证服务，请稍后重试。');
  }

  const tokenText = await tokenRes.text();
  let tokenData = null;
  try {
    tokenData = JSON.parse(tokenText);
  } catch {
    tokenData = null;
  }

  if (!tokenRes.ok || !tokenData || typeof tokenData.access_token !== 'string' || !tokenData.access_token) {
    const reason = tokenData && (tokenData.error_description || tokenData.error || tokenData.msg);
    console.error('[auth] token exchange failed:', tokenRes.status, reason || tokenText.slice(0, 200));
    const message =
      tokenData && tokenData.error === 'invalid_grant'
        ? '登录授权已过期或已使用，请重新登录。'
        : '登录验证失败，请重新登录。';
    return fail(502, message);
  }

  let infoRes;
  try {
    infoRes = await fetch(config.userinfoUrl, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    return fail(502, '获取登录用户信息失败，请稍后重试。');
  }

  const infoText = await infoRes.text();
  let infoData = null;
  try {
    infoData = JSON.parse(infoText);
  } catch {
    infoData = null;
  }

  if (!infoRes.ok || !infoData) {
    console.error('[auth] userinfo request failed:', infoRes.status, infoText.slice(0, 200));
    return fail(502, '获取登录用户信息失败，请稍后重试。');
  }

  const user = session.normalizeUser(infoData);
  const sessionToken = session.createSessionToken(user, secret);
  const sessionCookie = session.serializeCookie(session.SESSION_COOKIE, sessionToken, {
    maxAge: session.SESSION_TTL,
    path: '/',
    secure: secureCookies(),
  });

  return sendJson(
    res,
    200,
    { ok: true, user: session.toPublicUser(user), next: statePayload.next },
    { 'Set-Cookie': [clearState, sessionCookie] },
  );
}

function handleMe(req, res) {
  const user = session.readSessionFromRequest(req, env);
  return sendJson(res, 200, {
    ok: true,
    authenticated: !!user,
    user: session.toPublicUser(user),
  });
}

function handleLogout(req, res) {
  const clearSession = session.clearCookie(session.SESSION_COOKIE, { path: '/', secure: secureCookies() });
  return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSession });
}

/* ---------- 文本检测 ---------- */

async function handleDetect(req, res) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: '请使用 POST 提交需要检测的文本。' });
  }

  const user = session.readSessionFromRequest(req, env);
  if (!user) {
    return sendJson(res, 401, { ok: false, error: '请登录后再进行检测。', code: 'UNAUTHENTICATED' });
  }

  const apiKey = env.MAKERS_MODELS_KEY || env.AI_GATEWAY_API_KEY || '';
  if (!apiKey) {
    return sendJson(res, 500, { ok: false, error: '服务端尚未配置模型 API Key，请先设置 MAKERS_MODELS_KEY。' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { ok: false, error: err.message || '请求格式有误。' });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return sendJson(res, 400, { ok: false, error: '请输入需要检测的文本内容。' });
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return sendJson(res, 413, { ok: false, error: `文本过长，请控制在 ${MAX_TEXT_LENGTH} 字以内。` });
  }

  const isMerge = body.is_merge !== false;

  try {
    const data = await detectText({ text, isMerge, apiKey });
    let saved = null;
    try {
      saved = reports.saveReport({
        ownerId: user.id,
        owner: { name: user.name, email: user.email, picture: user.picture },
        text,
        isMerge,
        data,
      });
    } catch (err) {
      console.error('[reports] 保存检测报告失败:', err && err.message);
    }
    return sendJson(res, 200, {
      ok: true,
      data,
      report: saved ? { id: saved.id, createdAt: saved.createdAt } : null,
    });
  } catch (err) {
    const status = err instanceof DetectError ? err.status : 502;
    const message = err && err.message ? err.message : '无法连接模型服务，请检查网络后重试。';
    if (!(err instanceof DetectError)) console.error('[detect] unexpected error:', message);
    return sendJson(res, status, { ok: false, error: message });
  }
}

/* ---------- 检测报告（账号保存 + 链接分享） ---------- */

const REPORTS_PAGE_SIZE = 12;
const REPORTS_MAX_PAGE_SIZE = 50;

function parsePositiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

async function handleReports(req, res, url) {
  const user = session.readSessionFromRequest(req, env);
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!user) return sendJson(res, 401, { ok: false, error: '请登录后查看检测记录。', code: 'UNAUTHENTICATED' });
    const all = reports.listReports(user.id, { name: user.name, email: user.email, picture: user.picture });
    const pageSizeParam = parsePositiveInt(url.searchParams.get('page_size') || url.searchParams.get('pageSize'));
    const pageSize = pageSizeParam ? Math.min(REPORTS_MAX_PAGE_SIZE, pageSizeParam) : REPORTS_PAGE_SIZE;
    const total = all.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const requested = parsePositiveInt(url.searchParams.get('page'));
    const page = Math.min(totalPages, requested || 1);
    const start = (page - 1) * pageSize;
    return sendJson(res, 200, {
      ok: true,
      reports: all.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    });
  }
  return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
}

async function handleReportItem(req, res, id) {
  const user = session.readSessionFromRequest(req, env);
  if (req.method === 'GET' || req.method === 'HEAD') {
    const record = reports.getReport(id);
    if (!record) return sendJson(res, 404, { ok: false, error: '报告不存在或已被删除。' });
    const isOwner = !!(user && user.id === record.ownerId);
    if (isOwner) reports.backfillOwner(record, { name: user.name, email: user.email, picture: user.picture });
    return sendJson(res, 200, {
      ok: true,
      report: {
        id: record.id,
        createdAt: record.createdAt,
        text: record.text,
        isMerge: record.isMerge !== false,
        data: record.data,
        owner: reports.publicOwner(record),
        isOwner,
      },
    });
  }
  if (req.method === 'DELETE') {
    if (!user) return sendJson(res, 401, { ok: false, error: '请登录后再操作。', code: 'UNAUTHENTICATED' });
    const record = reports.getReport(id);
    if (!record) return sendJson(res, 404, { ok: false, error: '报告不存在或已被删除。' });
    if (record.ownerId !== user.id) {
      return sendJson(res, 403, { ok: false, error: '只能删除自己账号中的报告。' });
    }
    reports.deleteReport(user.id, id);
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
}

/* ---------- API 密钥管理（需登录，账号内管理） ---------- */

function ownerOf(user) {
  return { name: user.name, email: user.email, picture: user.picture };
}

async function handleKeys(req, res) {
  const user = session.readSessionFromRequest(req, env);
  if (!user) {
    return sendJson(res, 401, { ok: false, error: '请登录后管理 API 密钥。', code: 'UNAUTHENTICATED' });
  }
  const max = apikeys.getMaxKeys(env);

  if (req.method === 'GET' || req.method === 'HEAD') {
    // 同步最新的昵称、邮箱与头像，供接口生成的报告显示分享者
    apikeys.refreshOwners(user.id, ownerOf(user));
    return sendJson(res, 200, { ok: true, keys: apikeys.listKeys(user.id), max });
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.status || 400, { ok: false, error: err.message || '请求格式有误。' });
    }
    const result = apikeys.createKey(user.id, body.name, ownerOf(user), { max });
    if (!result.ok) return sendJson(res, result.status || 400, { ok: false, error: result.error });
    return sendJson(res, 201, { ok: true, key: result.key, item: result.item, max });
  }

  return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
}

async function handleKeyItem(req, res, id) {
  const user = session.readSessionFromRequest(req, env);
  if (!user) {
    return sendJson(res, 401, { ok: false, error: '请登录后管理 API 密钥。', code: 'UNAUTHENTICATED' });
  }
  if (req.method === 'DELETE') {
    const result = apikeys.deleteKey(user.id, id);
    if (!result.ok) return sendJson(res, result.status || 404, { ok: false, error: result.error });
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
}

/* ---------- 开放检测接口（API 密钥鉴权） ---------- */

const API_ERROR_DEFS = {
  INVALID_REQUEST: '请求格式有误。',
  MISSING_API_KEY: '缺少 API 密钥。',
  INVALID_API_KEY: 'API 密钥无效或已被删除。',
  RATE_LIMITED: '调用过于频繁，请稍后重试。',
  TEXT_TOO_LONG: '文本过长。',
  DETECTION_FAILED: '模型服务返回异常，请稍后重试。',
  DETECTION_TIMEOUT: '模型服务响应超时，请稍后重试。',
};

function sendApiError(res, status, code, message, extraHeaders = {}) {
  return sendJson(
    res,
    status,
    { ok: false, error: { code, message: message || API_ERROR_DEFS[code] || '请求失败。' } },
    extraHeaders,
  );
}

function apiOrigin(req) {
  if (env.PUBLIC_ORIGIN) return String(env.PUBLIC_ORIGIN).replace(/\/+$/, '');
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const local = req.socket && req.socket.encrypted ? 'https' : 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'aigc.sibh.cn')
    .split(',')[0]
    .trim();
  return `${forwarded || local}://${host}`;
}

function extractApiKey(req) {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const matched = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (matched) return matched[1].trim();
  }
  const header = req.headers['x-api-key'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  return '';
}

const apiRateBuckets = new Map();

function checkApiRate(keyId, limit, windowMs) {
  const now = Date.now();
  let bucket = apiRateBuckets.get(keyId);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    apiRateBuckets.set(keyId, bucket);
  }
  bucket.count += 1;
  const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  const headers = {
    'X-RateLimit-Limit': String(limit),
    'X-RateLimit-Remaining': String(Math.max(0, limit - bucket.count)),
  };
  if (bucket.count > limit) {
    return { allowed: false, retryAfter, headers: { ...headers, 'Retry-After': String(retryAfter) } };
  }
  // 桶数量过多时清理过期记录，避免长期运行内存增长
  if (apiRateBuckets.size > 2000) {
    apiRateBuckets.forEach((value, id) => {
      if (!value || value.resetAt <= now) apiRateBuckets.delete(id);
    });
  }
  return { allowed: true, retryAfter, headers };
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/** 把模型原始输出整理为接口文档中约定的 result 结构 */
function buildApiResult(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const summary = reports.summarize(data);
  const labelNames = { 0: '人工创作', 1: 'AI 生成', 2: '疑似 AI' };
  const segments = (Array.isArray(data.segment_labels) ? data.segment_labels : []).map((seg, index) => {
    const rawLabel = Number(seg && seg.label);
    const label = rawLabel === 1 ? 1 : rawLabel === 2 ? 2 : 0;
    const rawOrder = Number(seg && seg.order);
    return {
      order: Number.isFinite(rawOrder) && rawOrder > 0 ? rawOrder : index + 1,
      label,
      label_name: labelNames[label],
      confidence: clamp01(seg && seg.conf),
      text: seg && typeof seg.text === 'string' ? seg.text : '',
    };
  });
  return {
    verdict: summary.title,
    verdict_code: summary.tone,
    risk_index: summary.ratio,
    labels_ratio: { human: summary.human, ai: summary.ai, suspected_ai: summary.sus },
    confidence: summary.softmax,
    tokens: summary.tokens,
    segments,
    raw: data,
  };
}

async function handleApiV1Detect(req, res) {
  if (req.method !== 'POST') {
    return sendApiError(res, 405, 'METHOD_NOT_ALLOWED', '请使用 POST 方法调用本接口。', { Allow: 'POST' });
  }

  const key = extractApiKey(req);
  if (!key) {
    return sendApiError(res, 401, 'MISSING_API_KEY', '缺少 API 密钥，请在请求头中携带 Authorization: Bearer <密钥>。');
  }
  const record = apikeys.verifyKey(key);
  if (!record) {
    return sendApiError(res, 401, 'INVALID_API_KEY', 'API 密钥无效或已被删除。');
  }

  const limit = Math.max(1, Number(env.API_RATE_LIMIT) || 60);
  const windowMs = Math.max(1, Number(env.API_RATE_WINDOW_SECONDS) || 60) * 1000;
  const rate = checkApiRate(record.id, limit, windowMs);
  if (!rate.allowed) {
    return sendApiError(
      res,
      429,
      'RATE_LIMITED',
      `调用过于频繁，单个密钥每分钟最多调用 ${limit} 次，请在 ${rate.retryAfter} 秒后重试。`,
      rate.headers,
    );
  }
  const headers = rate.headers;

  const modelKey = env.MAKERS_MODELS_KEY || env.AI_GATEWAY_API_KEY || '';
  if (!modelKey) {
    return sendApiError(res, 500, 'SERVICE_NOT_CONFIGURED', '服务端尚未配置模型服务，请联系站点管理员。', headers);
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = err.status || 400;
    return sendApiError(res, status, 'INVALID_REQUEST', err.message || '请求格式有误，需要 JSON 请求体。', headers);
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return sendApiError(res, 400, 'INVALID_REQUEST', '缺少需要检测的文本，请在请求体中提供 text 字段。', headers);
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return sendApiError(res, 413, 'TEXT_TOO_LONG', `文本过长，请控制在 ${MAX_TEXT_LENGTH} 字以内。`, headers);
  }

  const isMerge = body.is_merge !== false;
  const shouldSave = body.save !== false;

  try {
    const data = await detectText({ text, isMerge, apiKey: modelKey });
    let saved = null;
    if (shouldSave) {
      try {
        saved = reports.saveReport({
          ownerId: record.ownerId,
          owner: record.owner || { name: 'API 用户' },
          text,
          isMerge,
          data,
        });
      } catch (err) {
        console.error('[reports] 保存接口检测报告失败:', err && err.message);
      }
    }
    const summary = reports.summarize(data);
    try {
      apikeys.recordUsage(record.id, summary.tokens);
    } catch (err) {
      /* 统计失败不影响检测结果 */
    }
    const origin = apiOrigin(req);
    return sendJson(
      res,
      200,
      {
        ok: true,
        result: buildApiResult(data),
        report: saved ? { id: saved.id, url: `${origin}/report/${saved.id}` } : null,
      },
      headers,
    );
  } catch (err) {
    const status = err instanceof DetectError ? err.status : 502;
    const message = err && err.message ? err.message : '模型服务暂时不可用，请稍后重试。';
    if (!(err instanceof DetectError)) console.error('[api/v1] unexpected error:', message);
    const code = status === 504 ? 'DETECTION_TIMEOUT' : 'DETECTION_FAILED';
    return sendApiError(res, status === 504 ? 504 : 502, code, message, headers);
  }
}

/* ---------- 静态资源 ---------- */

function serveStatic(req, res, pathname) {
  const entry = STATIC_FILES[pathname];
  if (!entry) return false;
  const full = path.join(ROOT, entry.file);
  let content;
  try {
    content = fs.readFileSync(full);
  } catch {
    sendText(res, 500, '静态资源读取失败。');
    return true;
  }
  res.writeHead(200, {
    'Content-Type': entry.type,
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
    ...BASE_HEADERS,
  });
  res.end(req.method === 'HEAD' ? undefined : content);
  return true;
}

/* ---------- 服务入口 ---------- */

function createApp() {
  return http.createServer(async (req, res) => {
    const startedAt = Date.now();
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendText(res, 400, '请求地址无效。');
      return;
    }
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      res.on('finish', () => {
        console.log(`${new Date().toISOString()} ${req.method} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
      });
    }

    try {
      if (pathname === '/api/detect') {
        await handleDetect(req, res);
      } else if (pathname === '/api/auth/login') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
        handleLogin(req, res, url);
      } else if (pathname === '/api/auth/callback') {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
        await handleCallback(req, res, url);
      } else if (pathname === '/api/auth/me') {
        if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
        handleMe(req, res);
      } else if (pathname === '/api/auth/logout') {
        if (req.method !== 'POST' && req.method !== 'GET') return sendJson(res, 405, { ok: false, error: '请求方法不支持。' });
        handleLogout(req, res);
      } else if (pathname === '/api/reports') {
        await handleReports(req, res, url);
      } else if (pathname.startsWith('/api/reports/')) {
        let reportId = '';
        try {
          reportId = decodeURIComponent(pathname.slice('/api/reports/'.length));
        } catch {
          reportId = '';
        }
        if (!reportId || reportId.includes('/')) {
          sendJson(res, 404, { ok: false, error: '报告不存在或已被删除。' });
        } else {
          await handleReportItem(req, res, reportId);
        }
      } else if (pathname === '/api/v1/detect') {
        await handleApiV1Detect(req, res);
      } else if (pathname === '/api/keys') {
        await handleKeys(req, res);
      } else if (pathname.startsWith('/api/keys/')) {
        let keyId = '';
        try {
          keyId = decodeURIComponent(pathname.slice('/api/keys/'.length));
        } catch {
          keyId = '';
        }
        if (!keyId || keyId.includes('/')) {
          sendJson(res, 404, { ok: false, error: 'API 密钥不存在或已被删除。' });
        } else {
          await handleKeyItem(req, res, keyId);
        }
      } else if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, error: '接口不存在。' });
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        const isReportPage = /^\/report\/[A-Za-z0-9_-]{4,32}\/?$/.test(pathname);
        if (!serveStatic(req, res, isReportPage ? '/report.html' : pathname)) {
          sendText(res, 404, '页面不存在。');
        }
      } else {
        sendText(res, 405, '请求方法不支持。');
      }
    } catch (err) {
      console.error('[server] unhandled error:', err && err.stack ? err.stack : err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务暂时不可用，请稍后重试。' });
      else res.end();
    }
  });
}

if (require.main === module) {
  const server = createApp();
  server.requestTimeout = 120000;
  server.headersTimeout = 30000;
  server.listen(PORT, HOST, () => {
    console.log(`[ai-detect] listening on http://${HOST}:${PORT}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createApp };
