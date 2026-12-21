/* ===================================================================
 * pages/plugins.js — 插件与技能清单（对接真实 /api/files/list?path=plugins + /api/ga/health）
 * =================================================================== */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, fmtTime, toast, openSheet, loadingHtml, emptyHtml, errorHtml,
} from '../core/ui.js';

export function render(container, ctx) {
  let destroyed = false;
  /* R21-P1-5: 页面级 AbortController——切页 cleanup 时取消在途读取请求 */
  const ac = new AbortController();
  let plugins = [];
  let checks = {};
  let query = '';

  ctx.setHeader({
    title: '插件与扩展',
    subtitle: 'plugins/',
    rightHtml: '<button type="button" class="icon-btn" id="plg-refresh" aria-label="刷新">' + icon('refresh', 18) + '</button>',
  });

  container.innerHTML = `
    <div class="page-pad" style="display:flex;flex-direction:column;gap:12px;">
      <input id="plg-search" class="input" type="search" placeholder="筛选插件或技能..." />
      <div id="plg-health" class="card" style="padding:12px 14px;">
        <div style="font-weight:600;font-size:13px;margin-bottom:8px;">GA 核心模块自检</div>
        <div id="plg-checks" class="row" style="gap:6px;flex-wrap:wrap;"></div>
      </div>
      <div id="plg-list">${loadingHtml('加载插件列表...')}</div>
    </div>
  `;

  const searchEl = container.querySelector('#plg-search');
  const checksEl = container.querySelector('#plg-checks');
  const listEl = container.querySelector('#plg-list');

  function renderChecks() {
    const entries = Object.entries(checks || {});
    if (!entries.length) {
      checksEl.innerHTML = '<span class="muted" style="font-size:12px;">暂无自检数据</span>';
      return;
    }
    checksEl.innerHTML = entries.map(([k, v]) => {
      const ok = String(v).toLowerCase() === 'ok';
      return `<span class="badge ${ok ? 'badge-ok' : 'badge-warn'}">${escapeHtml(k)}: ${escapeHtml(String(v))}</span>`;
    }).join('');
  }

  function renderList() {
    if (destroyed) return;
    const q = query.trim().toLowerCase();
    const list = plugins.filter((p) => !q || (p.name || '').toLowerCase().includes(q));
    if (!list.length) {
      listEl.innerHTML = emptyHtml('未找到匹配的插件', '可检查 GenericAgent/plugins 目录');
      return;
    }
    listEl.innerHTML = list.map((p) => `
      <div class="card plg-card" data-path="${escapeHtml(p.path)}" data-name="${escapeHtml(p.name)}"
           style="display:flex;align-items:center;gap:12px;padding:12px 14px;cursor:pointer;">
        <span style="color:var(--accent);flex-shrink:0;">${icon('plugins', 20)}</span>
        <div style="min-width:0;flex:1;">
          <div style="font-weight:600;font-size:14px;word-break:break-all;">${escapeHtml(p.name)}</div>
          <div class="muted" style="font-size:12px;margin-top:2px;">
            ${escapeHtml(p.kind === 'dir' ? '插件目录' : '插件文件')}${p.mod_time ? ' · ' + escapeHtml(fmtTime(p.mod_time)) : ''}
          </div>
        </div>
        <span class="muted">${icon('chevron-right', 16)}</span>
      </div>
    `).join('');

    listEl.querySelectorAll('.plg-card').forEach((el) => {
      el.addEventListener('click', () => inspectPlugin(el.dataset.name, el.dataset.path));
    });
  }

  async function inspectPlugin(name, dirPath) {
    try {
      const res = await apiFetch('/api/files/list?path=' + encodeURIComponent(dirPath), { signal: ac.signal });
      const files = Array.isArray(res?.items) ? res.items : [];
      const docFile = files.find((f) => /^(skill|readme)\.md$/i.test(f.name || ''));
      let docPreview = '';
      if (docFile) {
        try {
          const rd = await apiFetch('/api/files/read?path=' + encodeURIComponent(docFile.path), { signal: ac.signal });
          docPreview = (rd?.content || '').slice(0, 2000);
        } catch (_) {}
      }
      openSheet({
        title: name,
        html: `
          <div class="muted" style="font-size:12px;margin-bottom:8px;">路径: ${escapeHtml(dirPath)} · 共 ${files.length} 项</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
            ${files.slice(0, 20).map((f) => `<span class="badge">${escapeHtml(f.name)}</span>`).join('')}
          </div>
          ${docPreview
            ? `<pre style="white-space:pre-wrap;word-break:break-word;font-size:12px;background:var(--bg-elev);padding:10px;border-radius:8px;max-height:45vh;overflow:auto;">${escapeHtml(docPreview)}</pre>`
            : '<div class="muted" style="font-size:12px;">该目录无 README.md / SKILL.md</div>'}
        `,
      });
    } catch (e) {
      /* R21-P1-5: 切页取消（AbortError）静默返回 */
      if (destroyed || ac.signal.aborted || e?.name === 'AbortError') return;
      toast('读取插件详情失败: ' + (e.message || e), 'error');
    }
  }

  async function loadAll() {
    if (destroyed) return;
    listEl.innerHTML = loadingHtml('加载插件列表...');
    try {
      const [plgRes, healthRes] = await Promise.all([
        apiFetch('/api/files/list?path=plugins', { signal: ac.signal }),
        apiFetch('/api/ga/health', { signal: ac.signal }),
      ]);
      plugins = Array.isArray(plgRes?.items) ? plgRes.items : [];
      checks = healthRes?.checks || {};
      renderChecks();
      renderList();
    } catch (e) {
      /* R21-P1-5: 切页取消（AbortError）静默返回——不弹错误、不写已卸载 DOM */
      if (destroyed || ac.signal.aborted || e?.name === 'AbortError') return;
      listEl.innerHTML = errorHtml('加载插件列表失败: ' + (e.message || String(e)), 'plg-retry');
      listEl.querySelector('#plg-retry')?.addEventListener('click', loadAll);
    }
  }

  searchEl.addEventListener('input', () => { query = searchEl.value; renderList(); });
  document.getElementById('plg-refresh')?.addEventListener('click', loadAll);

  loadAll();
  return () => { destroyed = true; ac.abort(); };
}
