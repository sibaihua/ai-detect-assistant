/**
 * 检测报告存储（按账号保存，JSON 文件，零第三方依赖）
 * - 每份报告包含原始文本、检测模式与模型返回数据
 * - 报告编号为不可猜测的随机短 ID，拿到链接即可查看（对外分享）
 * - 数据文件：data/reports.json（可用 REPORTS_DIR 覆盖）
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = process.env.REPORTS_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'reports.json');
const ID_PATTERN = /^[A-Za-z0-9_-]{8,32}$/;

let cache = null;

function load() {
  if (cache) return cache;
  let parsed = null;
  try {
    if (fs.existsSync(FILE)) parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    console.error('[reports] 读取存储失败:', err && err.message);
  }
  const reports = parsed && parsed.reports && typeof parsed.reports === 'object' ? parsed.reports : {};
  cache = { reports };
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
    console.error('[reports] 保存存储失败:', err && err.message);
    return false;
  }
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function verdictFor(ratio, ai, sus) {
  if (ai >= 0.5 || ratio >= 0.75) return { tone: 'ai', title: '高度疑似 AI 生成' };
  if (ai >= 0.2 || sus >= 0.2 || ratio >= 0.3) return { tone: 'sus', title: '存在 AI 参与痕迹' };
  return { tone: 'human', title: '更可能是人工创作' };
}

function summarize(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const lr = data.labels_ratio && typeof data.labels_ratio === 'object' ? data.labels_ratio : {};
  const human = clamp01(lr['0']);
  const ai = clamp01(lr['1']);
  const sus = clamp01(lr['2']);
  const ratio = clamp01(data.ratio_confidence);
  const softmax = clamp01(data.softmax_confidence);
  const segments = Array.isArray(data.segment_labels) ? data.segment_labels.length : 0;
  const makersTokens = data.makers_models_usage && data.makers_models_usage.total_tokens;
  const usageTokens = data.usage && data.usage.total_tokens;
  const tokens = Number.isFinite(Number(makersTokens)) ? Number(makersTokens) : Number(usageTokens) || 0;
  const verdict = verdictFor(ratio, ai, sus);
  return {
    tone: verdict.tone,
    title: verdict.title,
    ratio,
    human,
    ai,
    sus,
    softmax,
    tokens,
    segments,
  };
}

function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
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

function publicOwner(record) {
  const owner = record && record.owner ? sanitizeOwner(record.owner) : null;
  return owner || null;
}

/** 旧记录没有保存分享者快照或缺少邮箱时，在本人访问时补写并落盘 */
function backfillOwner(record, owner) {
  if (!record || !owner) return false;
  const snapshot = sanitizeOwner(owner);
  if (!snapshot) return false;
  if (!record.owner) {
    record.owner = snapshot;
    persist();
    return true;
  }
  const existing = sanitizeOwner(record.owner);
  if (existing && !existing.email && snapshot.email) {
    record.owner = { ...existing, email: snapshot.email };
    persist();
    return true;
  }
  return false;
}

function saveReport({ ownerId, owner, text, isMerge, data }) {
  const store = load();
  const id = crypto.randomBytes(9).toString('base64url');
  const record = {
    id,
    ownerId: String(ownerId || ''),
    owner: sanitizeOwner(owner),
    createdAt: Date.now(),
    text: String(text || ''),
    isMerge: isMerge !== false,
    data,
    summary: summarize(data),
  };
  store.reports[id] = record;
  persist();
  return { id, createdAt: record.createdAt, summary: record.summary };
}

function listReports(ownerId, owner) {
  const store = load();
  const ownerIdStr = String(ownerId || '');
  return Object.values(store.reports)
    .filter((item) => item && item.ownerId === ownerIdStr)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((item) => {
      backfillOwner(item, owner);
      return {
        id: item.id,
        createdAt: item.createdAt,
        isMerge: item.isMerge !== false,
        text: String(item.text || '').replace(/\s+/g, ' ').slice(0, 160),
        summary: item.summary || summarize(item.data),
      };
    });
}

function getReport(id) {
  if (!isValidId(id)) return null;
  const store = load();
  return Object.prototype.hasOwnProperty.call(store.reports, id) ? store.reports[id] : null;
}

function deleteReport(ownerId, id) {
  if (!isValidId(id)) return false;
  const store = load();
  const record = store.reports[id];
  if (!record || record.ownerId !== String(ownerId || '')) return false;
  delete store.reports[id];
  persist();
  return true;
}

module.exports = {
  isValidId,
  summarize,
  saveReport,
  listReports,
  getReport,
  deleteReport,
  publicOwner,
  backfillOwner,
};
