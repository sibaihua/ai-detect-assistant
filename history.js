/**
 * 检测历史页：分页查看账号中保存的检测报告，支持单条删除。
 * 登录状态来自 script.js 派发的 auth:change 事件，提示条与转义函数也由其提供。
 */

const historyBody = document.getElementById('historyBody');
const historyPanel = document.getElementById('historyPanel');
const PAGE_SIZE = 12;

let historyUser = null;
let historyItems = [];
let historyTotal = 0;
let historyTotalPages = 1;
let historyPage = 1;
let historyLoadedFor = '';
let historyBusy = false;

function loginHref() {
  const next = window.location.pathname + window.location.search;
  return '/api/auth/login?next=' + encodeURIComponent(next);
}

function readPageFromUrl() {
  const raw = new URLSearchParams(window.location.search || '').get('page');
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

function writePageToUrl(page) {
  try {
    const query = page > 1 ? '?page=' + page : '';
    window.history.replaceState(null, '', window.location.pathname + query);
  } catch (err) {
    /* ignore history errors */
  }
}

function formatTime(ts) {
  const d = new Date(ts);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderState(html) {
  if (!historyBody) return;
  historyBody.innerHTML = `<div class="card history-state">${html}</div>`;
}

function renderGuest() {
  renderState(`
    <h2>登录后查看检测历史</h2>
    <p>检测记录保存在账号中，仅本人可见。登录后即可分页查看全部检测报告。</p>
    <a class="secondary-btn history-state-btn" href="${loginHref()}">前往登录</a>
  `);
}

function renderLoading() {
  renderState('<p class="api-loading">正在读取检测记录…</p>');
}

function renderLoadError() {
  renderState(`
    <h2>检测记录读取失败</h2>
    <p>请检查网络连接后重试。</p>
    <button class="secondary-btn history-state-btn" id="historyRetry" type="button">重新加载</button>
  `);
  const retry = document.getElementById('historyRetry');
  if (retry) retry.addEventListener('click', () => loadPage(historyPage));
}

function renderEmpty() {
  renderState(`
    <h2>暂无检测记录</h2>
    <p>完成一次文本检测后，报告会自动保存在您的账号中。</p>
    <a class="secondary-btn history-state-btn" href="/">去检测</a>
  `);
}

function pageNumbers(current, last) {
  const set = new Set([1, last]);
  for (let i = current - 1; i <= current + 1; i += 1) {
    if (i >= 1 && i <= last) set.add(i);
  }
  const sorted = Array.from(set).sort((a, b) => a - b);
  const out = [];
  let prev = 0;
  sorted.forEach((n) => {
    if (prev && n - prev > 1) out.push('gap');
    out.push(n);
    prev = n;
  });
  return out;
}

function buildPager() {
  if (historyTotalPages <= 1) return '';
  const nums = pageNumbers(historyPage, historyTotalPages);
  const pageBtns = nums
    .map((n) => {
      if (n === 'gap') return '<span class="pager-gap" aria-hidden="true">…</span>';
      const current = n === historyPage;
      return `<button class="pager-num${current ? ' is-current' : ''}" type="button" data-page="${n}"${current ? ' aria-current="page"' : ''} aria-label="第 ${n} 页">${n}</button>`;
    })
    .join('');
  return `
    <nav class="pager" aria-label="检测历史分页">
      <button class="pager-btn" type="button" data-page="${historyPage - 1}"${historyPage <= 1 ? ' disabled' : ''}>上一页</button>
      <div class="pager-pages">${pageBtns}</div>
      <button class="pager-btn" type="button" data-page="${historyPage + 1}"${historyPage >= historyTotalPages ? ' disabled' : ''}>下一页</button>
    </nav>
  `;
}

function buildCards() {
  return historyItems
    .map((item) => {
      const s = item.summary || {};
      const tone = s.tone || 'human';
      const excerpt = escapeHtml(String(item.text || '').replace(/\s+/g, ' ').slice(0, 120));
      const score = Math.round(clamp01(s.ratio) * 100);
      return `
        <article class="history-card tone-${escapeHtml(tone)}" data-report-id="${escapeHtml(item.id)}">
          <a class="history-main" href="/report/${encodeURIComponent(item.id)}">
            <span class="history-top">
              <span class="history-verdict">${escapeHtml(s.title || '检测结果')}</span>
              <span class="history-score">${score}%</span>
            </span>
            <p class="history-excerpt">${excerpt}</p>
          </a>
          <div class="history-foot">
            <span class="history-time">${escapeHtml(formatTime(item.createdAt))}，${Number(s.segments) || 0} 段</span>
            <button class="history-delete" type="button" data-delete-id="${escapeHtml(item.id)}" aria-label="删除这份检测记录">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>
              删除
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderContent() {
  if (!historyBody) return;
  if (!historyItems.length) {
    renderEmpty();
    return;
  }
  historyBody.innerHTML = `
    <div class="history-toolbar">
      <span class="history-count">共 ${historyTotal} 份</span>
      <span class="history-pageinfo">第 ${historyPage} / ${historyTotalPages} 页</span>
    </div>
    <div class="history-grid">${buildCards()}</div>
    ${buildPager()}
  `;
}

async function loadPage(target) {
  if (!historyUser || historyBusy) return;
  historyBusy = true;
  if (!historyItems.length) renderLoading();
  try {
    const res = await fetch(`/api/reports?page=${encodeURIComponent(target)}&page_size=${PAGE_SIZE}`, {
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
      historyUser = null;
      historyLoadedFor = '';
      historyItems = [];
      renderGuest();
      return;
    }
    if (!res.ok || !payload || !payload.ok || !Array.isArray(payload.reports)) {
      throw new Error((payload && payload.error) || '读取失败');
    }
    historyItems = payload.reports;
    historyTotal = Number(payload.total) || 0;
    historyTotalPages = Math.max(1, Number(payload.totalPages) || 1);
    historyPage = Math.min(historyTotalPages, Math.max(1, Number(payload.page) || 1));
    writePageToUrl(historyPage);
    if (!historyItems.length && historyTotal > 0 && historyPage > 1) {
      // 当前页记录已被删除，回退到上一页
      historyBusy = false;
      await loadPage(historyPage - 1);
      return;
    }
    renderContent();
  } catch (err) {
    renderLoadError();
  } finally {
    historyBusy = false;
  }
}

async function deleteRecord(id) {
  if (!historyUser || !id) return;
  const confirmed = window.confirm('确定删除这份检测记录吗？删除后分享链接将失效，且不可恢复。');
  if (!confirmed) return;
  try {
    const res = await fetch('/api/reports/' + encodeURIComponent(id), {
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
      historyUser = null;
      historyLoadedFor = '';
      historyItems = [];
      renderGuest();
      showToast('登录状态已失效，请重新登录');
      return;
    }
    if (!res.ok || !payload || !payload.ok) {
      throw new Error((payload && payload.error) || '删除失败，请稍后重试。');
    }
    showToast('检测记录已删除');
    const nextPage = historyItems.length === 1 && historyPage > 1 ? historyPage - 1 : historyPage;
    historyItems = [];
    await loadPage(nextPage);
  } catch (err) {
    showToast(err && err.message ? err.message : '删除失败，请稍后重试');
  }
}

/* ---------- events ---------- */

document.addEventListener('auth:change', (event) => {
  const detail = (event && event.detail) || {};
  const user = detail.user || null;
  const ready = !!detail.ready;
  const busy = !!detail.busy;
  if (!user) {
    historyUser = null;
    historyItems = [];
    if (ready && !busy) {
      historyLoadedFor = '';
      renderGuest();
    } else {
      renderLoading();
    }
    return;
  }
  historyUser = user;
  if (historyLoadedFor !== user.id) {
    historyLoadedFor = user.id;
    historyPage = readPageFromUrl();
    historyItems = [];
    loadPage(historyPage);
  }
});

if (historyBody) {
  historyBody.addEventListener('click', (event) => {
    const target = event.target && event.target.closest ? event.target : null;
    if (!target) return;
    const delBtn = target.closest('[data-delete-id]');
    if (delBtn) {
      event.preventDefault();
      deleteRecord(delBtn.getAttribute('data-delete-id'));
      return;
    }
    const pageBtn = target.closest('[data-page]');
    if (pageBtn) {
      event.preventDefault();
      if (pageBtn.disabled) return;
      const targetPage = Number(pageBtn.getAttribute('data-page'));
      if (!Number.isInteger(targetPage) || targetPage < 1 || targetPage > historyTotalPages || targetPage === historyPage) return;
      historyItems = [];
      loadPage(targetPage).then(() => {
        if (historyPanel && historyPanel.scrollIntoView) {
          historyPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }
  });
}
