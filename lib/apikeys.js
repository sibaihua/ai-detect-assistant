/**
 * API 密钥存储（按账号管理，JSON 文件，零第三方依赖）
 * - 密钥与账号绑定，创建后可随时在接口页查看与复制；服务端同时保存摘要用于校验
 * - 数据文件：data/apikeys.json（与检测报告同目录，可用 REPORTS_DIR 覆盖）
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = process.env.REPORTS_DIR || path.join(__dirname, '..', 'data');
const FILE = process.env.APIKEYS_FILE || path.join(DATA_DIR, 'apikeys.json');

const KEY_PREFIX = 'sk_aigc_';
const KEY_PATTERN = /^sk_aigc_[A-Za-z0-9_-]{24,64}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{6,32}$/;
const DEFAULT_MAX_KEYS = 10;
const MAX_NAME_LENGTH = 40;
const MAX_KEYS_LIMIT = 50;

let cache = null;

function load() {
  if (cache) return cache;
  let parsed = null;
  try {
    if (fs.existsSync(FILE)) parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    console.error('[apikeys] 读取存储失败:', err && err.message);
  }
  const keys = parsed && parsed.keys && typeof parsed.keys === 'object' ? parsed.keys : {};
  cache = { keys };
  return cache;
}

function persist() {
  if (!cache) return false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
    fs.renameSync(tmp, FILE);
    return true;
  } catch (err) {
    console.error('[apikeys] 保存存储失败:', err && err.message);
    return false;
  }
}

function hashKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

function getMaxKeys(env = process.env) {
  const n = Number(env && env.API_MAX_KEYS);
  if (!Number.isInteger(n) || n < 1) return DEFAULT_MAX_KEYS;
  return Math.min(MAX_KEYS_LIMIT, n);
}

function sanitizeName(name) {
  const value = String(name == null ? '' : name)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return value || '未命名密钥';
}

function sanitizeOwner(owner) {
  if (!owner || typeof owner !== 'object') return null;
  const name = String(owner.name || '').trim().slice(0, 80);
  if (!name) return null;
  const rawPicture = typeof owner.picture === 'string' ? owner.picture.trim() : '';
  const picture = /^https?:\/\//i.test(rawPicture) ? rawPicture.slice(0, 500) : '';
  const email = String(owner.email || '').trim().slice(0, 160);
  return { name, picture, email };
}

function maskedKey(record) {
  return `${KEY_PREFIX}${record.hint}••••••••`;
}

function publicKey(record) {
  const key = typeof record.key === 'string' && KEY_PATTERN.test(record.key) ? record.key : '';
  return {
    id: record.id,
    name: record.name,
    key,
    masked: maskedKey(record),
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt || 0,
    calls: Number(record.calls) || 0,
    tokens: Number(record.tokens) || 0,
  };
}

function listKeys(ownerId) {
  const store = load();
  const owner = String(ownerId || '');
  return Object.values(store.keys)
    .filter((item) => item && item.ownerId === owner)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(publicKey);
}

/**
 * 创建密钥；返回 { ok, key?, item?, error?, status? }
 * 密钥记录同时保存明文与摘要，便于账号本人随时查看
 */
function createKey(ownerId, name, owner, options = {}) {
  const store = load();
  const ownerIdStr = String(ownerId || '');
  if (!ownerIdStr) return { ok: false, status: 400, error: '缺少账号信息。' };
  const max = Number(options.max) || getMaxKeys();
  const mine = Object.values(store.keys).filter((item) => item && item.ownerId === ownerIdStr);
  if (mine.length >= max) {
    return { ok: false, status: 409, error: `每个账号最多可创建 ${max} 个 API 密钥，请先删除不再使用的密钥。` };
  }

  const key = `${KEY_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
  const secretPart = key.slice(KEY_PREFIX.length);
  const record = {
    id: crypto.randomBytes(6).toString('base64url'),
    ownerId: ownerIdStr,
    name: sanitizeName(name),
    hint: secretPart.slice(0, 6),
    key,
    hash: hashKey(key),
    owner: sanitizeOwner(owner),
    createdAt: Date.now(),
    lastUsedAt: 0,
    calls: 0,
    tokens: 0,
  };
  store.keys[record.id] = record;
  persist();
  return { ok: true, key, item: publicKey(record) };
}

function deleteKey(ownerId, id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    return { ok: false, status: 404, error: 'API 密钥不存在或已被删除。' };
  }
  const store = load();
  const record = store.keys[id];
  if (!record) return { ok: false, status: 404, error: 'API 密钥不存在或已被删除。' };
  if (record.ownerId !== String(ownerId || '')) {
    return { ok: false, status: 403, error: '只能删除自己账号中的 API 密钥。' };
  }
  delete store.keys[id];
  persist();
  return { ok: true };
}

/**
 * 校验明文密钥，成功返回记录（含 ownerId、owner 快照），失败返回 null
 */
function verifyKey(key) {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) return null;
  const store = load();
  const target = Buffer.from(hashKey(key), 'hex');
  let matched = null;
  Object.values(store.keys).forEach((record) => {
    if (matched || !record || typeof record.hash !== 'string') return;
    if (record.hash.length !== target.length * 2) return;
    const expected = Buffer.from(record.hash, 'hex');
    if (expected.length === target.length && crypto.timingSafeEqual(expected, target)) matched = record;
  });
  return matched;
}

/** 用最新的账号资料刷新该用户名下所有密钥的分享者快照 */
function refreshOwners(ownerId, owner) {
  const snapshot = sanitizeOwner(owner);
  if (!snapshot) return;
  const store = load();
  const ownerIdStr = String(ownerId || '');
  let changed = false;
  Object.values(store.keys).forEach((record) => {
    if (!record || record.ownerId !== ownerIdStr) return;
    const existing = sanitizeOwner(record.owner);
    if (
      existing &&
      existing.name === snapshot.name &&
      existing.email === snapshot.email &&
      existing.picture === snapshot.picture
    ) {
      return;
    }
    record.owner = snapshot;
    changed = true;
  });
  if (changed) persist();
}

function recordUsage(id, tokens) {
  const store = load();
  const record = store.keys[id];
  if (!record) return;
  record.calls = (Number(record.calls) || 0) + 1;
  record.lastUsedAt = Date.now();
  const add = Number(tokens);
  if (Number.isFinite(add) && add > 0) record.tokens = (Number(record.tokens) || 0) + add;
  persist();
}

module.exports = {
  KEY_PREFIX,
  KEY_PATTERN,
  DEFAULT_MAX_KEYS,
  MAX_NAME_LENGTH,
  getMaxKeys,
  sanitizeName,
  publicKey,
  listKeys,
  createKey,
  deleteKey,
  verifyKey,
  refreshOwners,
  recordUsage,
};
