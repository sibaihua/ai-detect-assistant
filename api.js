/**
 * API 接口页：API 密钥管理（创建、查看、复制、删除）与文档代码复制。
 * 登录状态来自 script.js 派发的 auth:change 事件，提示条与转义函数也由其提供。
 */

const keysBody = document.getElementById('keysBody');
const keyCount = document.getElementById('keyCount');

let apiUser = null;
let apiKeys = [];
let apiMax = 10;
let keysLoadedFor = '';
let keysBusy = false;
let lastCreatedId = '';

function loginHref() {
  return '/api/auth/login?next=' + encodeURIComponent('/api.html');
}

function formatCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '0';
  return n.toLocaleString('zh-CN');
}

function keyTime(ts) {
  if (!ts) return '尚未使用';
  const d = new Date(ts);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function copyText(text, message) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    showToast(message || '已复制到剪贴板');
  } catch (err) {
    showToast('复制失败，请手动选择文本复制');
  }
}

function renderKeysLoading() {
  if (!keysBody) return;
  if (keyCount) keyCount.textContent = '';
  keysBody.innerHTML = '<p class="api-loading">正在读取账号信息…</p>';
}

function renderGuest() {
  if (!keysBody) return;
  if (keyCount) keyCount.textContent = '';
  keysBody.innerHTML = `
    <div class="api-guest">
      <p>API 密钥与账号绑定，登录后即可创建和管理密钥。</p>
      <a class="secondary-btn api-guest-btn" href="${loginHref()}">登录后管理密钥</a>
    </div>
  `;
}

function renderKeys() {
  if (!keysBody) return;
  if (!apiUser) {
    renderGuest();
    return;
  }
  if (keyCount) keyCount.textContent = `已创建 ${apiKeys.length} / ${apiMax} 个`;

  const listHtml = apiKeys.length
    ? `<div class="api-key-list">${apiKeys
        .map((item) => {
          const fullKey = typeof item.key === 'string' && item.key ? item.key : '';
          const id = escapeHtml(item.id);
          const isNew = item.id === lastCreatedId;
          return `
        <div class="api-key-item${isNew ? ' is-new' : ''}" data-key-id="${id}">
          <div class="api-key-main">
            <div class="api-key-title">
              <strong>${escapeHtml(item.name)}</strong>
              ${isNew ? '<span class="api-key-new-tag">新创建</span>' : ''}
            </div>
            <div class="api-key-secret">
              <code class="api-key-value">${escapeHtml(fullKey || item.masked)}</code>
              ${
                fullKey
                  ? `<button class="secondary-btn api-key-copy" type="button" data-copy-key="${id}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                复制密钥
              </button>`
                  : ''
              }
            </div>
            <span class="api-key-meta">创建于 ${escapeHtml(keyTime(item.createdAt))}，累计调用 ${formatCount(item.calls)} 次，最近使用：${escapeHtml(item.lastUsedAt ? keyTime(item.lastUsedAt) : '尚未使用')}</span>
            ${
              fullKey
                ? ''
                : '<span class="api-key-legacy">此密钥创建于旧版本，无法显示完整内容；如需查看和复制，请删除后重新创建。</span>'
            }
          </div>
          <button class="history-delete api-key-delete" type="button" data-delete-key="${id}" aria-label="删除这个 API 密钥">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>
            删除
          </button>
        </div>
      `;
        })
        .join('')}</div>`
    : '<p class="api-key-empty">尚未创建 API 密钥，填写名称后点击「创建密钥」。</p>';

  keysBody.innerHTML = `
    <div class="api-create">
      <label class="sr-only" for="keyName">密钥名称</label>
      <input id="keyName" type="text" maxlength="40" autocomplete="off" placeholder="密钥名称，例如：论文检测脚本" />
      <button class="primary-btn api-create-btn" id="createKeyBtn" type="button">创建密钥</button>
    </div>
    <p class="api-hint">密钥与账号绑定，创建后可随时在下方查看和复制。请妥善保管，避免写入前端页面、公开仓库或客户端安装包。</p>
    ${listHtml}
  `;

  const createBtn = document.getElementById('createKeyBtn');
  if (createBtn) createBtn.addEventListener('click', createKey);
  const nameInput = document.getElementById('keyName');
  if (nameInput) {
    nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        createKey();
      }
    });
  }
}

async function createKey() {
  if (!apiUser || keysBusy) return;
  const nameInput = document.getElementById('keyName');
  const name = nameInput ? nameInput.value.trim() : '';
  keysBusy = true;
  const btn = document.getElementById('createKeyBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '正在创建…';
  }
  try {
    const res = await fetch('/api/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ name }),
    });
    let payload = null;
    try {
      payload = await res.json();
    } catch (err) {
      payload = null;
    }
    if (res.status === 401) {
      apiUser = null;
      apiKeys = [];
      lastCreatedId = '';
      renderGuest();
      showToast('登录状态已失效，请重新登录');
      return;
    }
    if (!res.ok || !payload || !payload.ok) {
      throw new Error((payload && payload.error) || '创建失败，请稍后重试。');
    }
    lastCreatedId = payload.item.id;
    apiKeys = [payload.item, ...apiKeys.filter((item) => item.id !== payload.item.id)];
    if (payload.max) apiMax = Number(payload.max) || apiMax;
    keysBusy = false;
    renderKeys();
    showToast('API 密钥已创建，可随时在列表中查看和复制');
  } catch (err) {
    keysBusy = false;
    if (btn && btn.isConnected) {
      btn.disabled = false;
      btn.textContent = '创建密钥';
    }
    showToast((err && err.message) || '创建失败，请稍后重试');
  } finally {
    keysBusy = false;
  }
}

async function deleteKey(id) {
  if (!apiUser || !id) return;
  const item = apiKeys.find((entry) => entry.id === id);
  const label = item && item.name ? `「${item.name}」` : '这个';
  const confirmed = window.confirm(`确定删除${label} API 密钥吗？删除后使用该密钥的调用会立即失败，且不可恢复。`);
  if (!confirmed) return;
  try {
    const res = await fetch('/api/keys/' + encodeURIComponent(id), {
      method: 'DELETE',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
    let payload = null;
    try {
      payload = await res.json();
    } catch (err) {
      payload = null;
    }
    if (res.status === 401) {
      apiUser = null;
      apiKeys = [];
      lastCreatedId = '';
      renderGuest();
      showToast('登录状态已失效，请重新登录');
      return;
    }
    if (!res.ok || !payload || !payload.ok) {
      throw new Error((payload && payload.error) || '删除失败，请稍后重试。');
    }
    apiKeys = apiKeys.filter((entry) => entry.id !== id);
    if (lastCreatedId === id) lastCreatedId = '';
    renderKeys();
    showToast('API 密钥已删除');
  } catch (err) {
    showToast((err && err.message) || '删除失败，请稍后重试');
  }
}

async function loadKeys(user) {
  keysLoadedFor = user.id;
  apiKeys = [];
  lastCreatedId = '';
  renderKeysLoading();
  try {
    const res = await fetch('/api/keys', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    let payload = null;
    try {
      payload = await res.json();
    } catch (err) {
      payload = null;
    }
    if (res.status === 401) {
      apiUser = null;
      renderGuest();
      return;
    }
    if (res.ok && payload && payload.ok) {
      apiKeys = Array.isArray(payload.keys) ? payload.keys : [];
      if (payload.max) apiMax = Number(payload.max) || apiMax;
    }
  } catch (err) {
    /* 网络异常时保留空列表 */
  }
  if (apiUser && apiUser.id === user.id) renderKeys();
}

/* ---------- events ---------- */

document.addEventListener('auth:change', (event) => {
  const detail = (event && event.detail) || {};
  const user = detail.user || null;
  const ready = !!detail.ready;
  const busy = !!detail.busy;
  if (!user) {
    apiUser = null;
    lastCreatedId = '';
    if (ready && !busy) {
      keysLoadedFor = '';
      renderGuest();
    } else {
      renderKeysLoading();
    }
    return;
  }
  apiUser = user;
  if (keysLoadedFor !== user.id) loadKeys(user);
});

if (keysBody) {
  keysBody.addEventListener('click', (event) => {
    const target = event.target && event.target.closest ? event.target : null;
    if (!target) return;
    const copyBtn = target.closest('[data-copy-key]');
    if (copyBtn) {
      event.preventDefault();
      const item = apiKeys.find((entry) => entry.id === copyBtn.getAttribute('data-copy-key'));
      if (item && item.key) copyText(item.key, '密钥已复制到剪贴板');
      else showToast('该密钥无法查看完整内容，请删除后重新创建');
      return;
    }
    const delBtn = target.closest('[data-delete-key]');
    if (!delBtn) return;
    event.preventDefault();
    deleteKey(delBtn.getAttribute('data-delete-key'));
  });
}

document.querySelectorAll('[data-copy-target]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = document.getElementById(btn.getAttribute('data-copy-target'));
    if (!target) return;
    copyText(target.textContent, '已复制到剪贴板');
  });
});
