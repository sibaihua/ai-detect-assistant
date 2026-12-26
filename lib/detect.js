/**
 * 腾讯朱雀文本检测（通过 EdgeOne AI Gateway）服务端调用封装。
 * 密钥仅从服务端环境变量读取，不会下发到浏览器。
 */

const GATEWAY_URL = process.env.AI_GATEWAY_URL || 'https://ai-gateway.edgeone.link/v1/providers/zhuque-text/classify';
const MAX_PARAGRAPHS = 12;
const UPSTREAM_TIMEOUT_MS = 60000;

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function splitParagraphs(text) {
  return text
    .split(/\r?\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

class DetectError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'DetectError';
    this.status = status;
  }
}

async function callGateway(text, apiKey) {
  let upstream;
  try {
    upstream = await fetch(GATEWAY_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text, is_merge: true }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    throw new DetectError('模型服务连接超时或不可用，请稍后重试。', 504);
  }

  const raw = await upstream.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }

  if (!upstream.ok || !data) {
    let message = '模型服务返回异常，请稍后重试。';
    if (upstream.status === 401 || upstream.status === 403) {
      message = '模型 API Key 校验失败，请检查服务端密钥配置。';
    } else if (upstream.status === 429) {
      message = '请求过于频繁或本月免费额度已用尽，请稍后再试。';
    } else if (data && typeof data.msg === 'string' && data.msg) {
      message = data.msg;
    } else if (data && typeof data.message === 'string' && data.message) {
      message = data.message;
    }
    throw new DetectError(message, 502);
  }

  if (data.status && data.status !== 'success') {
    throw new DetectError(data.msg || '模型推理失败，请稍后重试。', 502);
  }

  return data;
}

/**
 * 将多个段落分别送检后汇总为一份与模型响应结构一致的结果。
 * 上游在部分情况下不会按段落拆分，因此主动逐段调用，保证段落级分析可用。
 */
function mergeParagraphResults(paragraphs, results) {
  const totalLen = paragraphs.reduce((sum, p) => sum + p.length, 0) || 1;
  const labelSum = { 0: 0, 1: 0, 2: 0 };
  let ratioConfidence = 0;
  let softmaxConfidence = 0;
  let usageTokens = 0;
  let makersTokens = 0;
  let cursor = 0;
  const segments = [];

  results.forEach((data, index) => {
    const paragraph = paragraphs[index];
    const weight = paragraph.length / totalLen;
    const ratio = data.labels_ratio || {};
    labelSum[0] += clamp01(ratio['0']) * weight;
    labelSum[1] += clamp01(ratio['1']) * weight;
    labelSum[2] += clamp01(ratio['2']) * weight;
    ratioConfidence += clamp01(data.ratio_confidence) * weight;
    softmaxConfidence += clamp01(data.softmax_confidence) * weight;
    usageTokens += Number(data.usage && data.usage.total_tokens) || 0;
    makersTokens += Number(data.makers_models_usage && data.makers_models_usage.total_tokens) || 0;

    const segs = Array.isArray(data.segment_labels) ? data.segment_labels : [];
    if (segs.length) {
      segs.forEach((seg) => {
        segments.push({
          text: seg && seg.text ? seg.text : paragraph,
          label: Number(seg && seg.label) || 0,
          conf: clamp01(seg && seg.conf),
          order: segments.length + 1,
          position: [cursor, cursor + paragraph.length],
        });
      });
    } else {
      const aiRatio = clamp01(ratio['1']);
      const susRatio = clamp01(ratio['2']);
      segments.push({
        text: paragraph,
        label: aiRatio >= 0.5 ? 1 : susRatio >= 0.5 ? 2 : 0,
        conf: clamp01(data.softmax_confidence),
        order: segments.length + 1,
        position: [cursor, cursor + paragraph.length],
      });
    }
    cursor += paragraph.length + 1;
  });

  const ratioTotal = labelSum[0] + labelSum[1] + labelSum[2] || 1;

  return {
    status: 'success',
    softmax_confidence: round4(softmaxConfidence),
    ratio_confidence: round4(ratioConfidence),
    labels_ratio: {
      0: round4(labelSum[0] / ratioTotal),
      1: round4(labelSum[1] / ratioTotal),
      2: round4(labelSum[2] / ratioTotal),
    },
    segment_labels: segments,
    usage: { total_tokens: usageTokens },
    msg: '',
    makers_models_usage: { total_tokens: makersTokens },
  };
}

async function detectText({ text, isMerge = true, apiKey }) {
  const paragraphs = isMerge ? [] : splitParagraphs(text);
  if (!isMerge && paragraphs.length > 1 && paragraphs.length <= MAX_PARAGRAPHS) {
    const results = await Promise.all(paragraphs.map((paragraph) => callGateway(paragraph, apiKey)));
    return mergeParagraphResults(paragraphs, results);
  }
  return callGateway(text, apiKey);
}

module.exports = { detectText, DetectError, MAX_PARAGRAPHS };
