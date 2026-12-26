const MAX_LEN = 5000;
const DRAFT_KEY = 'ai-detect-assistant-draft-v1';

const input = document.getElementById('textInput');
const charCount = document.getElementById('charCount');
const counterWrap = charCount ? charCount.parentElement : null;
const clearBtn = document.getElementById('clearBtn');
const mergeToggle = document.getElementById('mergeToggle');
const detectBtn = document.getElementById('detectBtn');
const detectLabel = detectBtn ? detectBtn.querySelector('.btn-label') : null;
const reportBadge = document.getElementById('reportBadge');
const reportBody = document.getElementById('reportBody');
const toastEl = document.getElementById('toast');
const authArea = document.getElementById('authArea');
const loginNotice = document.getElementById('loginNotice');

let currentUser = null;
let authReady = false;
let authBusy = false;
let isLoading = false;
let lastResult = null;
let lastText = '';
let lastIsMerge = true;
let lastReportId = '';
let toastTimer = null;

const EMPTY_STATE_HTML = reportBody ? reportBody.innerHTML : '';

/* ---------- helpers ---------- */

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function pct(value, digits = 1) {
  const n = clamp01(value) * 100;
  if (n === 0) return '0%';
  if (n === 100) return '100%';
  const fixed = n.toFixed(digits);
  return fixed.replace(/\.0+$/, '') + '%';
}

function formatTokens(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '0';
  return n.toLocaleString('zh-CN');
}

function labelInfo(label) {
  if (Number(label) === 1) return { name: 'AI 生成', tone: 'ai' };
  if (Number(label) === 2) return { name: '疑似 AI', tone: 'sus' };
  return { name: '人工创作', tone: 'human' };
}

function verdictFor(ratio, ai, sus) {
  if (ai >= 0.5 || ratio >= 0.75) {
    return {
      tone: 'ai',
      title: '高度疑似 AI 生成',
      desc: `模型判断这段文字有 ${pct(ai)} 的部分由 AI 生成，整体 AI 风险指数为 ${pct(ratio)}。建议结合写作过程与上下文进一步核实。`,
    };
  }
  if (ai >= 0.2 || sus >= 0.2 || ratio >= 0.3) {
    return {
      tone: 'sus',
      title: '存在 AI 参与痕迹',
      desc: `文本中检测到疑似 AI 生成的特征，风险指数为 ${pct(ratio)}，可能是人机协作或经过 AI 润色，建议重点查看逐段分析。`,
    };
  }
  return {
    tone: 'human',
    title: '更可能是人工创作',
    desc: `未发现明显的 AI 生成特征，人工创作占比 ${pct(1 - ai - sus)}，AI 风险指数仅 ${pct(ratio)}。`,
  };
}

function normalize(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const lr = data.labels_ratio && typeof data.labels_ratio === 'object' ? data.labels_ratio : {};
  const human = clamp01(lr['0']);
  const ai = clamp01(lr['1']);
  const sus = clamp01(lr['2']);
  const ratio = clamp01(data.ratio_confidence);
  const softmax = clamp01(data.softmax_confidence);
  const segments = Array.isArray(data.segment_labels) ? data.segment_labels : [];
  const makersTokens = data.makers_models_usage && data.makers_models_usage.total_tokens;
  const usageTokens = data.usage && data.usage.total_tokens;
  const tokens = Number.isFinite(Number(makersTokens)) ? Number(makersTokens) : Number(usageTokens) || 0;
  return {
    human,
    ai,
    sus,
    ratio,
    softmax,
    segments,
    tokens,
    raw: data,
  };
}

function setBadge(kind, text) {
  if (!reportBadge) return;
  reportBadge.className = 'report-badge' + (kind ? ' is-' + kind : '');
  reportBadge.innerHTML = '<i></i>' + escapeHtml(text);
}

function updateCharCount() {
  if (!input || !charCount) return;
  const len = input.value.length;
  charCount.textContent = String(len);
  if (counterWrap) {
    counterWrap.classList.toggle('is-near', len >= MAX_LEN * 0.9 && len < MAX_LEN);
    counterWrap.classList.toggle('is-full', len >= MAX_LEN);
  }
}

function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 2200);
}

function updateButton() {
  if (!detectBtn) return;
  detectBtn.disabled = isLoading;
  detectBtn.classList.toggle('is-loading', isLoading);
  if (detectLabel) detectLabel.textContent = isLoading ? '正在分析文本…' : '开始检测';
}

/* ---------- 登录认证 ---------- */

function loginUrl() {
  const path = window.location.pathname || '/';
  const next = path === '/' || path === '/index.html' ? '/' : path;
  return '/api/auth/login?next=' + encodeURIComponent(next);
}

function avatarHtml(user) {
  const name = (user && user.name) || '用户';
  const initial = escapeHtml(Array.from(name)[0] || '用');
  if (user && user.picture && /^https?:\/\//i.test(user.picture)) {
    // 头像服务有防盗链，需按浏览器默认策略携带本站来源；加载失败时移除图片露出首字
    return `<span class="avatar"><span class="avatar-initial" aria-hidden="true">${initial}</span><img src="${escapeHtml(user.picture)}" alt="" referrerpolicy="strict-origin-when-cross-origin" onerror="this.remove()" /></span>`;
  }
  return `<span class="avatar" aria-hidden="true">${initial}</span>`;
}

function closeUserMenu() {
  const panel = document.getElementById('userMenuPanel');
  const btn = document.getElementById('userMenuBtn');
  if (panel) panel.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function renderAuth() {
  if (authArea) {
    if (authBusy) {
      authArea.innerHTML = '<span class="auth-pending">正在验证登录…</span>';
    } else if (currentUser) {
      const name = currentUser.name || '已登录用户';
      const email = currentUser.email || '';
      authArea.innerHTML = `
        <div class="user-menu" id="userMenu">
          <button class="avatar-btn" id="userMenuBtn" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="账号菜单">
            ${avatarHtml(currentUser)}
            <span class="user-name">${escapeHtml(name)}</span>
          </button>
          <div class="user-menu-panel" id="userMenuPanel" role="menu" hidden>
            <div class="user-menu-head">
              <strong class="user-name">${escapeHtml(name)}</strong>
              ${email ? `<span>${escapeHtml(email)}</span>` : ''}
            </div>
            <a class="user-menu-item" href="/history.html" role="menuitem">检测历史</a>
            <a class="user-menu-item" href="/api.html" role="menuitem">API 接口</a>
            <button class="user-menu-item" id="logoutBtn" type="button" role="menuitem">退出登录</button>
          </div>
        </div>
      `;
      const menuBtn = document.getElementById('userMenuBtn');
      if (menuBtn) {
        menuBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          const panel = document.getElementById('userMenuPanel');
          if (!panel) return;
          const willOpen = panel.hidden;
          panel.hidden = !willOpen;
          menuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
      }
      const logoutBtn = document.getElementById('logoutBtn');
      if (logoutBtn) logoutBtn.addEventListener('click', logout);
    } else {
      authArea.innerHTML = `<a class="auth-login" id="loginLink" href="${loginUrl()}">登录</a>`;
    }
  }
  if (loginNotice) loginNotice.hidden = !!currentUser || authBusy;
  const noticeLink = document.getElementById('loginNoticeLink');
  if (noticeLink) noticeLink.setAttribute('href', loginUrl());
  document.dispatchEvent(
    new CustomEvent('auth:change', { detail: { user: currentUser, ready: authReady, busy: authBusy } }),
  );
}

function saveDraft() {
  if (!input) return;
  try {
    if (input.value.trim()) sessionStorage.setItem(DRAFT_KEY, input.value);
  } catch (err) {
    /* ignore storage errors */
  }
}

function restoreDraft() {
  if (!input || !currentUser) return;
  try {
    const draft = sessionStorage.getItem(DRAFT_KEY);
    if (!draft) return;
    sessionStorage.removeItem(DRAFT_KEY);
    if (!input.value.trim()) {
      input.value = draft.slice(0, MAX_LEN);
      updateCharCount();
    }
  } catch (err) {
    /* ignore storage errors */
  }
}

function redirectToLogin() {
  const target = loginUrl();
  setTimeout(() => {
    window.location.href = target;
  }, 450);
}

async function logout() {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch (err) {
    /* 即使请求失败也清除本地状态 */
  }
  currentUser = null;
  lastResult = null;
  lastText = '';
  lastReportId = '';
  setBadge('', '等待检测');
  if (reportBody) reportBody.innerHTML = EMPTY_STATE_HTML;
  renderAuth();
  showToast('已退出登录');
}

async function handleOAuthCallback() {
  const params = new URLSearchParams(window.location.search || '');
  const hasCode = params.has('code');
  const hasError = params.has('error');
  if (!hasCode && !hasError) return false;

  const qs = new URLSearchParams();
  ['code', 'state', 'error', 'error_description'].forEach((key) => {
    if (params.has(key)) qs.set(key, params.get(key) || '');
  });
  try {
    window.history.replaceState(null, '', window.location.pathname + (window.location.hash || ''));
  } catch (err) {
    /* ignore history errors */
  }

  authBusy = true;
  renderAuth();
  try {
    const res = await fetch('/api/auth/callback?' + qs.toString(), { credentials: 'same-origin' });
    let payload = null;
    try {
      payload = await res.json();
    } catch (err) {
      payload = null;
    }
    if (!res.ok || !payload || !payload.ok) {
      throw new Error((payload && payload.error) || '登录验证失败，请重新登录。');
    }
    currentUser = payload.user || null;
    const next = payload && typeof payload.next === 'string' ? payload.next : '';
    if (next && next.startsWith('/') && !next.startsWith('//') && next !== window.location.pathname && next !== window.location.pathname + window.location.search) {
      window.location.replace(next);
      return true;
    }
    if (currentUser) showToast('登录成功：' + (currentUser.name || '已登录'));
  } catch (err) {
    currentUser = null;
    showToast(err && err.message ? err.message : '登录失败，请重新登录');
  } finally {
    authBusy = false;
    authReady = true;
    renderAuth();
    if (currentUser) restoreDraft();
  }
  return true;
}

async function initAuth() {
  const handled = await handleOAuthCallback();
  if (!handled) {
    try {
      const res = await fetch('/api/auth/me', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      const payload = await res.json();
      if (res.ok && payload && payload.authenticated && payload.user) {
        currentUser = payload.user;
      }
    } catch (err) {
      /* 未登录或网络异常时按未登录处理 */
    }
    authReady = true;
    renderAuth();
    if (currentUser) restoreDraft();
  }
}

/* ---------- render states ---------- */

function renderLoading() {
  setBadge('loading', '分析中');
  if (!reportBody) return;
  reportBody.innerHTML = `
    <div class="loading-state" role="status" aria-live="polite">
      <div class="scan-ring" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V5a1 1 0 0 1 1-1h2"/><path d="M17 4h2a1 1 0 0 1 1 1v2"/><path d="M20 17v2a1 1 0 0 1-1 1h-2"/><path d="M7 20H5a1 1 0 0 1-1-1v-2"/><path d="M8 12h8"/><path d="M8 8.5h5"/><path d="M8 15.5h6"/></svg>
      </div>
      <p class="loading-title">朱雀模型正在分析文本</p>
      <p class="loading-sub">正在识别用词习惯、句式节奏与语义特征…</p>
      <div class="skeleton-lines" aria-hidden="true">
        <div class="skeleton s1"></div>
        <div class="skeleton s2"></div>
        <div class="skeleton s3"></div>
        <div class="skeleton s4"></div>
      </div>
    </div>
  `;
}

function renderError(message, options) {
  const opts = options || {};
  setBadge('error', '检测失败');
  if (!reportBody) return;
  const actionHtml = opts.login
    ? `<a class="secondary-btn" href="${loginUrl()}" style="flex:0 0 auto;padding:0 22px;">重新登录</a>`
    : '<button class="secondary-btn" id="retryBtn" type="button" style="flex:0 0 auto;padding:0 22px;">重新检测</button>';
  reportBody.innerHTML = `
    <div class="error-state" role="alert">
      <div class="error-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v5"/><circle cx="12" cy="16.5" r="0.8" fill="currentColor" stroke="none"/><path d="M10.3 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/></svg>
      </div>
      <h3>这次检测没有完成</h3>
      <p>${escapeHtml(message || '模型服务暂时不可用，请稍后重试。')}</p>
      ${actionHtml}
    </div>
  `;
  const retry = document.getElementById('retryBtn');
  if (retry) retry.addEventListener('click', detect);
}

function renderResult(data, meta) {
  const info = meta || {};
  const text = info.text || '';
  const isMerge = info.isMerge !== false;
  const n = normalize(data);
  const verdict = verdictFor(n.ratio, n.ai, n.sus);
  const totalRatio = n.human + n.ai + n.sus;
  const wHuman = totalRatio > 0 ? (n.human / totalRatio) * 100 : 0;
  const wAi = totalRatio > 0 ? (n.ai / totalRatio) * 100 : 0;
  const wSus = totalRatio > 0 ? (n.sus / totalRatio) * 100 : 0;
  const circumference = 2 * Math.PI * 52;
  const offset = circumference * (1 - n.ratio);

  const segmentsHtml = n.segments.length
    ? n.segments
        .map((seg, index) => {
          const li = labelInfo(seg && seg.label);
          const conf = clamp01(seg && seg.conf);
          const order = String(seg && seg.order != null ? seg.order : index + 1).padStart(2, '0');
          const segText = escapeHtml((seg && seg.text) || '（空段落）');
          return `
            <li class="segment tone-${li.tone}">
              <div class="segment-top">
                <span class="segment-order">${order}</span>
                <span class="segment-tag">${li.name}</span>
                <span class="segment-conf">置信度 ${pct(conf, 2)}</span>
              </div>
              <p class="segment-text">${segText}</p>
              <div class="segment-bar"><span style="width:${(conf * 100).toFixed(2)}%"></span></div>
            </li>
          `;
        })
        .join('')
    : '<li class="segment tone-human"><p class="segment-text" style="-webkit-line-clamp:2">模型没有返回分段数据，可尝试关闭「合并段落分析」后重新检测。</p></li>';

  setBadge('active', '检测完成');
  if (!reportBody) return;
  reportBody.innerHTML = `
    <div class="result-state tone-${verdict.tone}">
      <div class="verdict">
        <div class="gauge">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle class="gauge-track" cx="60" cy="60" r="52"></circle>
            <circle class="gauge-value" id="gaugeValue" cx="60" cy="60" r="52"
              style="stroke-dasharray:${circumference.toFixed(2)};stroke-dashoffset:${circumference.toFixed(2)}"></circle>
          </svg>
          <div class="gauge-center">
            <strong>${Math.round(n.ratio * 100)}<span>%</span></strong>
            <small>AI 风险指数</small>
          </div>
        </div>
        <div class="verdict-copy">
          <span class="verdict-tag">综合判定</span>
          <h3>${verdict.title}</h3>
          <p>${verdict.desc}</p>
        </div>
      </div>

      <div class="dist-block">
        <div class="block-label"><h4>内容构成</h4><span>模型判定占比</span></div>
        <div class="dist-bar" aria-label="内容构成占比">
          <span class="dist-seg human" style="width:${wHuman.toFixed(1)}%"></span>
          <span class="dist-seg ai" style="width:${wAi.toFixed(1)}%"></span>
          <span class="dist-seg sus" style="width:${wSus.toFixed(1)}%"></span>
        </div>
        <div class="dist-legend">
          <span class="legend-item human"><i></i>人工创作 <b>${pct(n.human)}</b></span>
          <span class="legend-item ai"><i></i>AI 生成 <b>${pct(n.ai)}</b></span>
          <span class="legend-item sus"><i></i>疑似 AI <b>${pct(n.sus)}</b></span>
        </div>
      </div>

      <div class="stat-grid">
        <div class="stat"><span>综合置信度</span><strong>${pct(n.softmax, 2)}</strong></div>
        <div class="stat"><span>本次消耗额度</span><strong>${formatTokens(n.tokens)}<small> 词元</small></strong></div>
        <div class="stat"><span>分析段落</span><strong>${n.segments.length}<small> 段</small></strong></div>
      </div>

      <div class="segments-block">
        <div class="segments-head">
          <h4>逐段分析</h4>
          <span>${isMerge ? '全文整体分析' : '各段独立分析'}</span>
        </div>
        <ul class="segments">${segmentsHtml}</ul>
      </div>

      <div class="report-actions">
        <button class="secondary-btn" id="copyReportBtn" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          复制检测报告
        </button>
        ${info.reportId ? `<a class="secondary-btn" id="openReportBtn" href="/report/${encodeURIComponent(info.reportId)}">查看报告页</a>` : ''}
        <button class="icon-btn" id="downloadJsonBtn" type="button" title="下载数据报告" aria-label="下载数据报告">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
        </button>
      </div>
    </div>
  `;

  const gauge = document.getElementById('gaugeValue');
  if (gauge) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        gauge.style.strokeDashoffset = offset.toFixed(2);
      });
    });
  }

  const copyBtn = document.getElementById('copyReportBtn');
  if (copyBtn) copyBtn.addEventListener('click', () => copyReport(n, verdict, text));
  const downloadBtn = document.getElementById('downloadJsonBtn');
  if (downloadBtn) downloadBtn.addEventListener('click', () => downloadJson(n, text, isMerge));
}

/* ---------- report actions ---------- */

function buildReportText(n, verdict, text) {
  const lines = [];
  lines.push('AI 文本检测报告');
  lines.push(`综合判定：${verdict.title}`);
  lines.push(`AI 风险指数：${pct(n.ratio)}`);
  lines.push(`内容构成：人工创作 ${pct(n.human)}，AI 生成 ${pct(n.ai)}，疑似 AI ${pct(n.sus)}`);
  lines.push(`综合置信度：${pct(n.softmax, 2)}`);
  lines.push(`本次消耗额度：${formatTokens(n.tokens)} 词元`);
  lines.push(`分析段落：${n.segments.length} 段`);
  lines.push('');
  lines.push('逐段分析：');
  if (n.segments.length) {
    n.segments.forEach((seg, i) => {
      const li = labelInfo(seg && seg.label);
      const conf = clamp01(seg && seg.conf);
      const order = String(seg && seg.order != null ? seg.order : i + 1).padStart(2, '0');
      lines.push(`${order}. [${li.name}，置信度 ${pct(conf, 2)}] ${(seg && seg.text) || ''}`);
    });
  } else {
    lines.push('（无分段数据）');
  }
  lines.push('');
  lines.push('检测文本：');
  lines.push(text);
  lines.push('');
  lines.push('由腾讯朱雀模型提供检测能力，检测结果仅供参考。');
  return lines.join('\n');
}

async function copyReport(n, verdict, text) {
  const content = buildReportText(n, verdict, text);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(content);
    } else {
      const ta = document.createElement('textarea');
      ta.value = content;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    showToast('检测报告已复制到剪贴板');
  } catch (err) {
    showToast('复制失败，请手动选择文本复制');
  }
}

function downloadJson(n, text, isMerge) {
  const payload = {
    generatedAt: new Date().toISOString(),
    request: { text, is_merge: isMerge },
    summary: {
      verdict: verdictFor(n.ratio, n.ai, n.sus).title,
      risk_index: n.ratio,
      labels_ratio: { human: n.human, ai: n.ai, suspected_ai: n.sus },
      softmax_confidence: n.softmax,
      makers_models_usage_tokens: n.tokens,
    },
    response: n.raw,
  };
  try {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ai-detect-report-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('报告数据已开始下载');
  } catch (err) {
    showToast('下载失败，请稍后重试');
  }
}

/* ---------- detection ---------- */

async function detect() {
  if (isLoading) return;
  if (!authReady) {
    showToast('正在确认登录状态，请稍候');
    return;
  }
  if (!currentUser) {
    saveDraft();
    showToast('请先登录后再进行检测');
    redirectToLogin();
    return;
  }
  const text = input ? input.value.trim() : '';
  if (!text) {
    showToast('请先输入需要检测的文本');
    if (input) input.focus();
    return;
  }

  isLoading = true;
  updateButton();
  if (toastEl) toastEl.classList.remove('is-visible');
  renderLoading();
  lastResult = null;

  try {
    const res = await fetch('/api/detect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, is_merge: mergeToggle ? mergeToggle.checked : true }),
    });

    let payload = null;
    try {
      payload = await res.json();
    } catch (err) {
      payload = null;
    }

    if (res.status === 401) {
      currentUser = null;
      authReady = true;
      lastReportId = '';
      renderAuth();
      const authError = new Error((payload && payload.error) || '登录状态已失效，请重新登录后再检测。');
      authError.unauthorized = true;
      throw authError;
    }

    if (!res.ok || !payload || !payload.ok) {
      const message = (payload && payload.error) || `检测服务返回异常（${res.status}），请稍后重试。`;
      throw new Error(message);
    }

    const data = payload.data || {};
    lastResult = data;
    lastText = text;
    lastIsMerge = mergeToggle ? mergeToggle.checked : true;
    lastReportId = payload.report && payload.report.id ? payload.report.id : '';
    renderResult(data, { text, isMerge: lastIsMerge, reportId: lastReportId });
  } catch (err) {
    const message = err && err.message ? err.message : '网络异常，请检查连接后重试。';
    renderError(message, { login: !!(err && err.unauthorized) });
  } finally {
    isLoading = false;
    updateButton();
  }
}

/* ---------- events ---------- */

if (input) {
  input.addEventListener('input', updateCharCount);
  input.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      detect();
    }
  });
}

if (clearBtn) {
  clearBtn.addEventListener('click', () => {
    if (!input) return;
    input.value = '';
    updateCharCount();
    input.focus();
    if (!isLoading) {
      setBadge('', '等待检测');
      if (reportBody) reportBody.innerHTML = EMPTY_STATE_HTML;
      lastResult = null;
    }
  });
}

if (mergeToggle) {
  mergeToggle.addEventListener('change', () => {
    showToast(mergeToggle.checked ? '已开启：全文合并为一个整体分析' : '已关闭：将按段落分别给出置信度');
  });
}

if (detectBtn) detectBtn.addEventListener('click', detect);

document.addEventListener('click', (event) => {
  const target = event.target;
  if (target && target.closest && target.closest('#userMenu')) return;
  closeUserMenu();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeUserMenu();
});

updateCharCount();
updateButton();
renderAuth();
initAuth();
