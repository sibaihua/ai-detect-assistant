/**
 * AI 文本检测报告页
 * 读取 /report/<id>，从 /api/reports/<id> 获取报告并渲染为检测报告；
 * 支持复制分享链接、复制文字报告、打印报告与下载数据文件。
 */

(function () {
  'use strict';

  const root = document.getElementById('reportRoot');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;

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

  function formatNumber(value) {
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
        desc: `综合模型分析结果，该文本由 AI 生成的可能性较高，其中判定为 AI 生成的占比为 ${pct(ai)}，AI 风险指数为 ${pct(ratio)}。建议结合写作过程与相关材料进一步核实。`,
      };
    }
    if (ai >= 0.2 || sus >= 0.2 || ratio >= 0.3) {
      return {
        tone: 'sus',
        title: '存在 AI 参与痕迹',
        desc: `该文本中检出疑似由 AI 生成的内容特征，AI 风险指数为 ${pct(ratio)}。建议重点查看逐段分析，并结合写作过程核实。`,
      };
    }
    return {
      tone: 'human',
      title: '更可能是人工创作',
      desc: `未检出明显的 AI 生成特征，人工创作占比为 ${pct(1 - ai - sus)}，AI 风险指数为 ${pct(ratio)}。`,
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
    return { human, ai, sus, ratio, softmax, segments, tokens, raw: data };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatDateTime(ts) {
    const d = new Date(Number(ts) || Date.now());
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), 2200);
  }

  function reportIdFromLocation() {
    const match = window.location.pathname.match(/^\/report\/([A-Za-z0-9_-]{4,32})\/?$/);
    if (match) return match[1];
    try {
      return new URLSearchParams(window.location.search).get('id') || '';
    } catch (err) {
      return '';
    }
  }

  function ownerOf(report) {
    const owner = report && report.owner && typeof report.owner === 'object' ? report.owner : {};
    const rawName = typeof owner.name === 'string' ? owner.name.trim() : '';
    const name = rawName || '未记录';
    const rawPicture = typeof owner.picture === 'string' ? owner.picture.trim() : '';
    const picture = /^https?:\/\//i.test(rawPicture) ? rawPicture : '';
    const rawEmail = typeof owner.email === 'string' ? owner.email.trim().slice(0, 160) : '';
    const email = /^[^\s@]+@[^\s@]+$/.test(rawEmail) ? rawEmail : '';
    return { name, picture, email };
  }

  function sharerAvatar(owner) {
    const name = owner && owner.name ? owner.name : '用户';
    const initial = escapeHtml(Array.from(name)[0] || '用');
    if (owner && owner.picture) {
      // 头像服务有防盗链，按浏览器默认策略携带本站来源；加载失败时移除图片露出首字
      return `<span class="report-avatar"><span class="report-avatar-initial" aria-hidden="true">${initial}</span><img src="${escapeHtml(owner.picture)}" alt="" referrerpolicy="strict-origin-when-cross-origin" onerror="this.remove()" /></span>`;
    }
    return `<span class="report-avatar" aria-hidden="true">${initial}</span>`;
  }

  function buildShareQr(content) {
    try {
      if (typeof window.qrcode !== 'function') return '';
      const qr = window.qrcode(0, 'M');
      qr.addData(String(content || ''));
      qr.make();
      const count = qr.getModuleCount();
      const quiet = 4;
      const total = count + quiet * 2;
      const cell = 4;
      const dim = total * cell;
      let path = '';
      for (let r = 0; r < count; r += 1) {
        for (let c = 0; c < count; c += 1) {
          if (qr.isDark(r, c)) {
            path += `M${(c + quiet) * cell},${(r + quiet) * cell}h${cell}v${cell}h-${cell}z`;
          }
        }
      }
      return `<svg viewBox="0 0 ${dim} ${dim}" width="108" height="108" role="img" aria-label="本报告分享链接二维码" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${path}" fill="#0e1726"/></svg>`;
    } catch (err) {
      return '';
    }
  }

  /* ---------- 展示状态 ---------- */

  function renderMessage(message, detail, options) {
    if (!root) return;
    const opts = options || {};
    const action = opts.retry
      ? '<button class="secondary-btn" id="retryReportBtn" type="button">重新读取</button>'
      : '<a class="secondary-btn" href="/">返回首页</a>';
    root.innerHTML = `
      <div class="card report-state-card" role="alert">
        <h1>${escapeHtml(message)}</h1>
        <p>${escapeHtml(detail || '')}</p>
        ${action}
      </div>
    `;
    const retry = document.getElementById('retryReportBtn');
    if (retry) retry.addEventListener('click', () => loadReport(reportIdFromLocation()));
  }

  /* ---------- 报告渲染 ---------- */

  function sectionHead(index, title, note) {
    return `
      <div class="report-section-head">
        <h2><span class="report-section-index">${escapeHtml(index)}、</span>${escapeHtml(title)}</h2>
        ${note ? `<span class="report-section-note">${escapeHtml(note)}</span>` : ''}
      </div>
    `;
  }

  function buildSegmentsHtml(segments) {
    if (!segments.length) {
      return '<li class="segment tone-human"><p class="segment-text">模型没有返回分段数据，可关闭「合并段落分析」后重新检测。</p></li>';
    }
    return segments
      .map((seg, index) => {
        const li = labelInfo(seg && seg.label);
        const conf = clamp01(seg && seg.conf);
        const order = String(seg && seg.order != null ? seg.order : index + 1).padStart(2, '0');
        return `
          <li class="segment tone-${li.tone}">
            <div class="segment-top">
              <span class="segment-order">${order}</span>
              <span class="segment-tag">${li.name}</span>
              <span class="segment-conf">置信度 ${pct(conf, 2)}</span>
            </div>
            <p class="segment-text">${escapeHtml((seg && seg.text) || '（空段落）')}</p>
          </li>
        `;
      })
      .join('');
  }

  function renderReport(report) {
    const text = String(report.text || '');
    const isMerge = report.isMerge !== false;
    const n = normalize(report.data);
    const verdict = verdictFor(n.ratio, n.ai, n.sus);
    const circumference = 2 * Math.PI * 52;
    const offset = circumference * (1 - n.ratio);
    const owner = ownerOf(report);
    const createdAt = formatDateTime(report.createdAt);
    const wordCount = formatNumber(text.length);
    const modeLabel = isMerge ? '合并段落分析' : '逐段独立分析';
    const totalRatio = n.human + n.ai + n.sus;
    const wHuman = totalRatio > 0 ? (n.human / totalRatio) * 100 : 0;
    const wAi = totalRatio > 0 ? (n.ai / totalRatio) * 100 : 0;
    const wSus = totalRatio > 0 ? (n.sus / totalRatio) * 100 : 0;
    const shareLink = `${window.location.origin}/report/${encodeURIComponent(report.id)}`;

    document.title = `AI 文本检测报告（${verdict.title}）`;

    root.innerHTML = `
      <div class="report-doc">
        <article class="card report-sheet">
          <header class="report-letterhead">
            <div class="report-org">
              <img class="report-org-logo" src="/assets/school-lockup-navy.svg" alt="Sibaihua University" width="176" height="40" />
              <div class="report-org-name">
                <strong>AI 文本检测</strong>
              </div>
            </div>
            <div class="report-file">
              <span>报告编号</span>
              <strong>${escapeHtml(report.id)}</strong>
            </div>
          </header>
          <div class="report-rule" aria-hidden="true"></div>

          <div class="report-title">
            <h1>AI 文本检测报告</h1>
          </div>

          <dl class="report-facts">
            <div><dt>检测时间</dt><dd>${escapeHtml(createdAt)}</dd></div>
            <div><dt>检测模式</dt><dd>${escapeHtml(modeLabel)}</dd></div>
            <div><dt>检测文本</dt><dd>共 ${wordCount} 字</dd></div>
            <div><dt>分析段落</dt><dd>${n.segments.length} 段</dd></div>
            <div><dt title="模型对本次综合判定结果的把握程度，数值越高代表判定越有把握">综合置信度</dt><dd>${pct(n.softmax, 2)}</dd></div>
            <div><dt>检测引擎</dt><dd>腾讯朱雀模型</dd></div>
          </dl>

          <div class="report-sharer">
            <span class="report-sharer-label">报告分享者：</span>
            ${sharerAvatar(owner)}
            <span class="report-sharer-name">${escapeHtml(owner.name)}</span>
            ${owner.email ? `<span class="report-sharer-email">${escapeHtml(owner.email)}</span>` : ''}
          </div>

          <section class="report-section result-state tone-${verdict.tone}">
            ${sectionHead('一', '检测结论')}
            <div class="report-verdict">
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
                <h3>${verdict.title}</h3>
                <p>${verdict.desc}</p>
              </div>
            </div>
          </section>

          <section class="report-section result-state tone-${verdict.tone}">
            ${sectionHead('二', '内容构成分析')}
            <div class="dist-block">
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
          </section>

          <section class="report-section result-state tone-${verdict.tone}">
            ${sectionHead('三', '逐段分析', isMerge ? '全文整体分析' : '各段独立分析')}
            <ul class="segments">${buildSegmentsHtml(n.segments)}</ul>
          </section>

          <section class="report-section">
            ${sectionHead('四', '检测文本原文')}
            <div class="report-text">${escapeHtml(text)}</div>
          </section>

          <section class="report-section">
            ${sectionHead('五', '报告声明')}
            <ol class="report-statements">
              <li>本报告由 AI 文本检测系统依据腾讯朱雀模型输出自动生成，检测结论仅反映模型对文本特征的分析意见。</li>
              <li>检测结果受文本体裁、篇幅与写作风格影响，存在误判可能，仅供写作与审核参考，不作为学术不端认定、版权判断或法律责任的依据。</li>
              <li>报告所载检测文本由报告分享者提供，文本内容及来源的真实性与合法性由分享者负责。</li>
              <li>报告编号具有唯一性，持有本报告链接的任何人均可查看完整内容。如对报告有异议，请联系 i@sibh.cn。</li>
            </ol>

            <div class="report-signoff">
              <div class="report-issuer">
                <strong>AI 文本检测</strong>
                <span>由 Sibaihua University 提供技术支持</span>
                <span>生成时间：${escapeHtml(createdAt)}</span>
              </div>
              <div class="report-seal">
                <strong>AI 文本检测专用章</strong>
                <span>检测结果仅供参考</span>
              </div>
            </div>

            <div class="report-qr-block">
              <div class="report-qr-code" id="reportQr"></div>
              <div class="report-qr-text">
                <strong>扫描二维码查看本报告</strong>
                <span class="report-qr-link">${escapeHtml(shareLink)}</span>
              </div>
            </div>
            <p class="report-end">报告结束</p>
          </section>
        </article>

        <article class="card report-tools">
          <div class="report-actions report-share-actions">
            <button class="secondary-btn" id="copyShareBtn" type="button">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>
              复制分享链接
            </button>
            <button class="secondary-btn" id="copyReportBtn" type="button">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              复制检测报告
            </button>
            <button class="secondary-btn" id="printReportBtn" type="button">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="6" y="14" width="12" height="7" rx="1"/><path d="M6 18H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/></svg>
              打印报告
            </button>
            <button class="icon-btn" id="downloadJsonBtn" type="button" title="下载数据文件" aria-label="下载数据文件">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
            </button>
          </div>
          <p class="report-share-note">持有本报告链接的任何人均可查看完整内容。报告内容由分享者提供，检测结果仅供参考。</p>
        </article>
      </div>
    `;

    const qrEl = document.getElementById('reportQr');
    if (qrEl) {
      const qrSvg = buildShareQr(shareLink);
      if (qrSvg) {
        qrEl.innerHTML = qrSvg;
      } else {
        const block = qrEl.closest('.report-qr-block');
        if (block) block.hidden = true;
      }
    }

    const gauge = document.getElementById('gaugeValue');
    if (gauge) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          gauge.style.strokeDashoffset = offset.toFixed(2);
        });
      });
    }

    const shareBtn = document.getElementById('copyShareBtn');
    if (shareBtn) {
      shareBtn.addEventListener('click', () => {
        const link = `${window.location.origin}/report/${encodeURIComponent(report.id)}`;
        copyText(link, '分享链接已复制');
      });
    }
    const copyBtn = document.getElementById('copyReportBtn');
    if (copyBtn) copyBtn.addEventListener('click', () => copyText(buildReportText(n, verdict, report), '检测报告已复制到剪贴板'));
    const printBtn = document.getElementById('printReportBtn');
    if (printBtn) printBtn.addEventListener('click', () => window.print());
    const downloadBtn = document.getElementById('downloadJsonBtn');
    if (downloadBtn) downloadBtn.addEventListener('click', () => downloadJson(n, report));
  }

  /* ---------- 操作 ---------- */

  async function copyText(content, okMessage) {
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
      showToast(okMessage);
    } catch (err) {
      showToast('复制失败，请手动选择文本复制');
    }
  }

  function buildReportText(n, verdict, report) {
    const text = String(report.text || '');
    const isMerge = report.isMerge !== false;
    const owner = ownerOf(report);
    const lines = [];
    lines.push('AI 文本检测报告');
    lines.push(`报告编号：${report.id}`);
    lines.push(`检测时间：${formatDateTime(report.createdAt)}`);
    lines.push(`报告分享者：${owner.name}`);
    if (owner.email) lines.push(`分享者邮箱：${owner.email}`);
    lines.push(`检测模式：${isMerge ? '合并段落分析' : '逐段独立分析'}`);
    lines.push('检测引擎：腾讯朱雀模型');
    lines.push('');
    lines.push('一、检测结论');
    lines.push(`综合判定：${verdict.title}`);
    lines.push(`AI 风险指数：${pct(n.ratio)}`);
    lines.push(`综合置信度：${pct(n.softmax, 2)}`);
    lines.push(`检测文本：共 ${formatNumber(text.length)} 字`);
    lines.push(`分析段落：${n.segments.length} 段`);
    lines.push('');
    lines.push('二、内容构成分析');
    lines.push(`人工创作 ${pct(n.human)}，AI 生成 ${pct(n.ai)}，疑似 AI ${pct(n.sus)}`);
    lines.push('');
    lines.push('三、逐段分析');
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
    lines.push('四、检测文本原文');
    lines.push(text);
    lines.push('');
    lines.push('五、报告声明');
    lines.push('本报告由 AI 文本检测系统依据腾讯朱雀模型输出自动生成，检测结论仅反映模型对文本特征的分析意见。');
    lines.push('检测结果受文本体裁、篇幅与写作风格影响，存在误判可能，仅供写作与审核参考，不作为学术不端认定、版权判断或法律责任的依据。');
    lines.push('报告所载检测文本由报告分享者提供，文本内容及来源的真实性与合法性由分享者负责。');
    lines.push('报告编号具有唯一性，持有本报告链接的任何人均可查看完整内容。如对报告有异议，请联系 i@sibh.cn。');
    lines.push('');
    lines.push('AI 文本检测');
    lines.push('由 Sibaihua University 提供技术支持');
    lines.push('检测结果仅供参考');
    return lines.join('\n');
  }

  function downloadJson(n, report) {
    const text = String(report.text || '');
    const isMerge = report.isMerge !== false;
    const payload = {
      generatedAt: new Date().toISOString(),
      report: {
        id: report.id,
        createdAt: report.createdAt,
        owner: ownerOf(report),
      },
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
      a.download = `ai-detect-report-${report.id}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('报告数据已开始下载');
    } catch (err) {
      showToast('下载失败，请稍后重试');
    }
  }

  /* ---------- 加载 ---------- */

  async function loadReport(id) {
    if (!root) return;
    if (!id) {
      renderMessage('未指定检测报告', '请从检测结果中点击「查看报告页」进入完整报告。');
      return;
    }
    try {
      const res = await fetch('/api/reports/' + encodeURIComponent(id), {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      let payload = null;
      try {
        payload = await res.json();
      } catch (err) {
        payload = null;
      }
      if (res.status === 404) {
        renderMessage('报告不存在', (payload && payload.error) || '这份报告可能已被删除，或链接有误。');
        return;
      }
      if (!res.ok || !payload || !payload.ok || !payload.report) {
        throw new Error((payload && payload.error) || '读取报告失败，请稍后重试。');
      }
      renderReport(payload.report);
    } catch (err) {
      renderMessage('读取报告失败', (err && err.message) || '网络异常，请检查连接后重试。', { retry: true });
    }
  }

  loadReport(reportIdFromLocation());

  // 便于自动化测试访问
  window.__reportPage = { loadReport, renderReport };
})();
