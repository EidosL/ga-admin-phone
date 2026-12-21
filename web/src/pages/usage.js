/* pages/usage.js — 用量统计（Token / 会话 / 模型 / 每日趋势）
 * 只读页面：GET /api/usage/overview，无写操作。
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, loadingHtml, emptyHtml, errorHtml, fmtNum, fmtTime,
} from '../core/ui.js';

/* ---------------- 工具 ---------------- */
function kpiHtml(label, val, sub) {
  return `<div class="kpi-card">
    <div class="kpi-val">${escapeHtml(String(val))}</div>
    <div class="kpi-label">${escapeHtml(label)}</div>
    ${sub ? `<div class="text-muted" style="font-size:11px;margin-top:2px">${escapeHtml(sub)}</div>` : ''}
  </div>`;
}

function totalsOf(x) { return (x && typeof x.totals === 'object' && x.totals) ? x.totals : {}; }

function tokLine(t) {
  return `输入 ${fmtNum(t.input_tokens)} · 输出 ${fmtNum(t.output_tokens)} · 总计 ${fmtNum(t.total_tokens)}`;
}

/* 每日趋势：最近 N 天，横向条形图（纯 CSS，无图表库） */
function dailyChartHtml(daily, limit = 14) {
  const rows = (Array.isArray(daily) ? daily : [])
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .slice(-limit);
  if (!rows.length) return emptyHtml('暂无每日数据', '');
  const maxTok = Math.max(1, ...rows.map((r) => Number(totalsOf(r).total_tokens) || 0));
  return `<div class="stack" style="gap:6px">
    ${rows.map((r) => {
      const t = totalsOf(r);
      const pct = Math.max(2, Math.round(((Number(t.total_tokens) || 0) / maxTok) * 100));
      const day = String(r.date || '').slice(5); // MM-DD
      return `<div class="row" style="gap:8px;align-items:center">
        <span class="text-muted" style="font-size:11px;width:40px;flex:none">${escapeHtml(day)}</span>
        <div class="progress" style="flex:1"><div class="progress-bar" style="width:${pct}%"></div></div>
        <span class="text-muted" style="font-size:11px;width:64px;text-align:right;flex:none">${escapeHtml(fmtNum(t.total_tokens))}</span>
      </div>`;
    }).join('')}
    <div class="text-muted" style="font-size:11px;margin-top:2px">条宽 = 当日总 Token 相对峰值；右侧为总 Token 数。</div>
  </div>`;
}

/* 模型列表 */
function modelsHtml(models) {
  const list = Array.isArray(models) ? models : [];
  if (!list.length) return emptyHtml('暂无模型数据', '');
  return `<div class="stack" style="gap:8px">
    ${list.map((m) => `<div class="card" style="padding:10px 12px">
      <div class="row row-between" style="gap:8px">
        <strong class="truncate" style="font-size:13px;flex:1">${escapeHtml(String(m.name || m.id || '(未知模型)'))}</strong>
        <span class="badge badge-muted">${escapeHtml(fmtNum(m.assistant_replies))} 次回复</span>
      </div>
      <div class="text-muted truncate" style="margin-top:4px;font-size:12px">${escapeHtml(tokLine(totalsOf(m)))}</div>
    </div>`).join('')}
  </div>`;
}

/* 会话列表（可折叠 details） */
function sessionsHtml(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (!list.length) return emptyHtml('暂无会话数据', '');
  return `<div class="stack" style="gap:8px">
    ${list.map((s) => {
      const t = totalsOf(s);
      const upd = s.updated_at != null ? String(fmtTime(s.updated_at) || '') : '';
      return `<details class="card" style="padding:10px 12px">
        <summary style="cursor:pointer;font-size:13px;font-weight:600"><span class="usage-sess-row"><span class="truncate" style="flex:1;min-width:0">${escapeHtml(String(s.name || s.id || '(未命名会话)'))}</span><span class="text-muted" style="flex:none;white-space:nowrap;font-weight:400;font-size:11.5px">· ${escapeHtml(fmtNum(s.assistant_replies))} 次回复</span></span></summary>
        <div class="stack" style="gap:4px;margin-top:8px;font-size:12px">
          <div class="text-muted">${escapeHtml(tokLine(t))}</div>
          ${upd ? `<div class="text-muted">更新于 ${escapeHtml(upd)}</div>` : ''}
          <div class="text-muted truncate" style="font-size:11px">ID: ${escapeHtml(String(s.id ?? ''))}</div>
        </div>
      </details>`;
    }).join('')}
  </div>`;
}/* ---------------- 页面渲染 ---------------- */
export async function render(container, ctx) {
  ctx.setHeader({ title: '用量统计', subtitle: 'Usage' });
  const ac = new AbortController();

  container.innerHTML = `
    <div class="page-pad">
      <div class="row row-between" style="gap:8px;margin-bottom:12px">
        <div class="text-muted" style="font-size:12px" id="usage-sub"></div>
        <button type="button" class="btn btn-sm btn-ghost" id="usage-refresh">${icon('refresh', 14)} 刷新</button>
      </div>
      <div id="usage-body">${loadingHtml('加载用量数据...')}</div>
    </div>`;

  const bodyEl = container.querySelector('#usage-body');
  const subEl = container.querySelector('#usage-sub');

  function renderAll(d) {
    const totals = (d && typeof d.totals === 'object' && d.totals) ? d.totals : {};
    const other = (totals.other && typeof totals.other === 'object') ? totals.other : {};
    subEl.textContent = `${fmtNum(d.session_count)} 个会话 · ${fmtNum(d.assistant_replies)} 次回复`;

    const sections = [
      { title: '总体用量', html: `<div class="grid-2" style="gap:8px">
        ${kpiHtml('总 Token', fmtNum(totals.total_tokens))}
        ${kpiHtml('输入 Token', fmtNum(totals.input_tokens))}
        ${kpiHtml('输出 Token', fmtNum(totals.output_tokens))}
        ${kpiHtml('缓存读取', fmtNum(other.cache_read_tokens))}
        ${kpiHtml('会话数', fmtNum(d.session_count), `含用量 ${fmtNum(d.sessions_with_usage)}`)}
        ${kpiHtml('回复次数', fmtNum(d.assistant_replies))}
      </div>` },
      { title: '每日趋势（最近 14 天）', html: dailyChartHtml(d.daily) },
      { title: '按模型', html: modelsHtml(d.models) },
      { title: '会话明细', html: sessionsHtml(d.sessions) },
    ];

    let html = sections.map((s) => `<section class="card" style="margin-bottom:14px">
      <h3 class="section-title">${escapeHtml(s.title)}</h3>
      ${s.html}
    </section>`).join('');

    if (d.skipped_sessions) {
      html += `<div class="text-muted" style="font-size:11.5px">已跳过 ${fmtNum(d.skipped_sessions)} 个无法解析用量的会话。</div>`;
    }
    bodyEl.innerHTML = html;
  }

  async function load() {
    try {
      const d = await apiFetch('/api/usage/overview', { signal: ac.signal });
      renderAll(d);
    } catch (err) {
      if (!err || err.name === 'AbortError' || err.cancelled) return;
      bodyEl.innerHTML = errorHtml(err?.message || String(err), 'usage-retry');
      const rb = bodyEl.querySelector('#usage-retry');
      if (rb) rb.addEventListener('click', () => load());
    }
  }

  container.querySelector('#usage-refresh').addEventListener('click', () => load());

  await load();
  return () => { ac.abort(); };
}