/**
 * 会话与 OAuth 工具（SIBH ID 统一身份认证）
 * 仅运行于服务端，依赖 Node.js 内置模块。
 */

const crypto = require('node:crypto');

const SESSION_COOKIE = 'eo_session';
const STATE_COOKIE = 'eo_oauth_state';
const SESSION_TTL = 7 * 24 * 3600; // 7 天（秒）
const STATE_TTL = 600; // 10 分钟（秒）

const DEFAULT_CLIENT_ID = '877b705e-1bf0-4cd2-ab92-1f4c5adfb41d';
const DEFAULT_REDIRECT_URI = 'https://aigc.sibh.cn';
const DEFAULT_AUTHORIZE_URL = 'https://id.sibh.cn/session/authorize';
const DEFAULT_TOKEN_URL = 'https://id.sibh.cn/api/v4/session/oauth/token';
const DEFAULT_USERINFO_URL = 'https://id.sibh.cn/api/v4/session/oauth/userinfo';
const DEFAULT_SCOPE = 'openid email profile';

function getOAuthConfig(env = {}) {
  return {
    clientId: env.OAUTH_CLIENT_ID || DEFAULT_CLIENT_ID,
    clientSecret: env.OAUTH_CLIENT_SECRET || '',
    redirectUri: env.OAUTH_REDIRECT_URI || DEFAULT_REDIRECT_URI,
    authorizeUrl: env.OAUTH_AUTHORIZE_URL || DEFAULT_AUTHORIZE_URL,
    tokenUrl: env.OAUTH_TOKEN_URL || DEFAULT_TOKEN_URL,
    userinfoUrl: env.OAUTH_USERINFO_URL || DEFAULT_USERINFO_URL,
    scope: env.OAUTH_SCOPE || DEFAULT_SCOPE,
  };
}

function getSigningSecret(env = {}) {
  return env.SESSION_SECRET || env.OAUTH_CLIENT_SECRET || '';
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  const normalized = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 ? '='.repeat(4 - (normalized.length % 4)) : '';
  return Buffer.from(normalized + pad, 'base64').toString('utf8');
}

function signToken(payload, secret) {
  if (!secret) throw new Error('missing signing secret');
  const body = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function verifyToken(token, secret) {
  if (!token || !secret || token.length > 4096) return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const signature = token.slice(idx + 1);
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(base64UrlDecode(body));
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  String(header)
    .split(';')
    .forEach((part) => {
      const idx = part.indexOf('=');
      if (idx < 0) return;
      const key = part.slice(0, idx).trim();
      if (!key) return;
      let value = part.slice(idx + 1).trim();
      try {
        value = decodeURIComponent(value);
      } catch {
        /* keep raw value */
      }
      out[key] = value;
    });
  return out;
}

function serializeCookie(name, value, { maxAge = 0, path = '/', secure = true } = {}) {
  const parts = [`${name}=${value}`, `Path=${path}`, `Max-Age=${Math.max(0, Math.floor(maxAge))}`, 'HttpOnly', 'SameSite=Lax'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie(name, { path = '/', secure = true } = {}) {
  return serializeCookie(name, '', { maxAge: 0, path, secure });
}

function sanitizeNext(next) {
  if (typeof next !== 'string') return '/';
  const value = next.trim();
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || value.includes('\n') || value.includes('\r')) {
    return '/';
  }
  return value.length > 300 ? '/' : value;
}

function createStateToken({ next = '/', secret }) {
  const now = Math.floor(Date.now() / 1000);
  return signToken(
    {
      n: crypto.randomBytes(16).toString('hex'),
      next: sanitizeNext(next),
      exp: now + STATE_TTL,
    },
    secret,
  );
}

function verifyStateToken(token, secret) {
  const payload = verifyToken(token, secret);
  if (!payload) return null;
  if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
  if (typeof payload.n !== 'string' || payload.n.length < 16) return null;
  return { next: sanitizeNext(payload.next) };
}

function createSessionToken(user, secret) {
  const now = Math.floor(Date.now() / 1000);
  return signToken(
    {
      sub: String(user.id || ''),
      name: String(user.name || ''),
      email: String(user.email || ''),
      picture: String(user.picture || ''),
      iat: now,
      exp: now + SESSION_TTL,
    },
    secret,
  );
}

function readSessionFromRequest(request, env = {}) {
  const secret = getSigningSecret(env);
  if (!secret) return null;
  const cookies = parseCookies(request.headers && request.headers.cookie ? request.headers.cookie : '');
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const payload = verifyToken(token, secret);
  if (!payload || typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
  if (!payload.sub) return null;
  return {
    id: payload.sub,
    name: payload.name || '已登录用户',
    email: payload.email || '',
    picture: payload.picture || '',
  };
}

function toPublicUser(user) {
  if (!user) return null;
  return {
    id: user.id || '',
    name: user.name || '已登录用户',
    email: user.email || '',
    picture: user.picture || '',
  };
}

function normalizeUser(raw) {
  const src = raw && typeof raw === 'object' ? (raw.data && typeof raw.data === 'object' && !raw.sub ? raw.data : raw) : {};
  const sub = src.sub || src.id || src.uid || src.user_id || '';
  const email = typeof src.email === 'string' ? src.email : '';
  const name =
    (typeof src.name === 'string' && src.name.trim()) ||
    (typeof src.preferred_username === 'string' && src.preferred_username.trim()) ||
    (typeof src.nickname === 'string' && src.nickname.trim()) ||
    (typeof src.username === 'string' && src.username.trim()) ||
    email ||
    (sub ? `用户 ${String(sub).slice(0, 6)}` : '已登录用户');
  let picture = '';
  const rawPicture = src.picture || src.avatar || '';
  if (typeof rawPicture === 'string' && /^https?:\/\//i.test(rawPicture)) picture = rawPicture;
  return {
    id: String(sub || email || name),
    name: String(name).slice(0, 80),
    email: String(email).slice(0, 160),
    picture: picture.slice(0, 500),
  };
}

module.exports = {
  SESSION_COOKIE,
  STATE_COOKIE,
  SESSION_TTL,
  STATE_TTL,
  getOAuthConfig,
  getSigningSecret,
  signToken,
  verifyToken,
  parseCookies,
  serializeCookie,
  clearCookie,
  sanitizeNext,
  createStateToken,
  verifyStateToken,
  createSessionToken,
  readSessionFromRequest,
  toPublicUser,
  normalizeUser,
};
