/* ===================================================================
 * pages/memory.js — 记忆库管理（对接真实 /api/files/*?path=memory）
 * 支持浏览 memory/ 目录及子目录、搜索过滤、预览/编辑/保存、新建与删除。
 * =================================================================== */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, fmtBytes, fmtTime,
  toast, openSheet, confirmSheet, loadingHtml, emptyHtml, errorHtml,
} from '../core/ui.js';

export function render(container, ctx) {
  let destroyed = false;
  /* R21-P1-5: 页面级 AbortController——切页 cleanup 时取消在途读取请求 */
  const ac = new AbortController();
  let curDir = 'memory';
  let items = [];
  let query = '';
  let filterKind = 'all'; // all | md | dir

  ctx.setHeader({
    title: '记忆库',
    subtitle: 'memory/',
    rightHtml:
      '<button type="button" class="icon-btn" id="mem-new" aria-label="新建记忆">' + icon('plus', 20) + '</button>' +
      '<button type="button" class="icon-btn" id="mem-refresh" aria-label="刷新">' + icon('refresh', 18) + '</button>',
  });

  container.innerHTML = `
    <div class="page-pad" style="display:flex;flex-direction:column;gap:12px;">
      <div class="row" style="gap:8px;align-items:center;">
        <input id="mem-search" class="input" type="search" placeholder="搜索记忆文件或 SOP..." style="flex:1;" />
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="chip active" data-kind="all">全部</button>
        <button type="button" class="chip" data-kind="md">文档 (.md/.txt)</button>
        <button type="button" class="chip" data-kind="dir">目录</button>
        <button type="button" class="chip" id="mem-up" style="margin-left:auto;display:none;">↑ 返回上级</button>
      </div>
      <div id="mem-crumb" class="muted" style="font-size:12px;word-break:break-all;">当前路径: memory</div>
      <div id="mem-list">${loadingHtml('加载记忆目录...')}</div>
    </div>
  `;

  const listEl = container.querySelector('#mem-list');
  const searchEl = container.querySelector('#mem-search');
  const crumbEl = container.querySelector('#mem-crumb');
  const upBtn = container.querySelector('#mem-up');

  function setSubtitle() {
    crumbEl.textContent = '当前路径: ' + curDir;
    upBtn.style.display = curDir !== 'memory' ? '' : 'none';
  }

  function filteredItems() {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (filterKind === 'dir' && it.kind !== 'dir') return false;
      if (filterKind === 'md' && (it.kind === 'dir' || !/\.(md|txt|json|py)$/i.test(it.name || ''))) return false;
      if (q && !(it.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderList() {
    if (destroyed) return;
    setSubtitle();
    const list = filteredItems();
    if (!list.length) {
      listEl.innerHTML = emptyHtml('暂无匹配的记忆条目', '尝试清空搜索词或切换筛选条件');
      return;
    }
    listEl.innerHTML = list.map((it) => {
      const isDir = it.kind === 'dir';
      const ic = isDir ? 'folder' : 'file';
      const meta = isDir
        ? '目录'
        : [fmtBytes(it.size || 0), it.mod_time ? fmtTime(it.mod_time) : ''].filter(Boolean).join(' · ');
      return `
        <div class="card mem-item" data-path="${escapeHtml(it.path)}" data-kind="${escapeHtml(it.kind || 'file')}"
             style="display:flex;align-items:center;gap:12px;padding:12px 14px;cursor:pointer;">
          <span style="color:var(--accent);flex-shrink:0;">${icon(ic, 20)}</span>
          <div style="min-width:0;flex:1;">
            <div style="font-weight:600;font-size:14px;word-break:break-all;">${escapeHtml(it.name)}</div>
            <div class="muted" style="font-size:12px;margin-top:2px;">${escapeHtml(meta)}</div>
          </div>
          <span class="muted">${icon('chevron-right', 16)}</span>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.mem-item').forEach((el) => {
      el.addEventListener('click', () => {
        const p = el.dataset.path;
        const k = el.dataset.kind;
        if (k === 'dir') {
          curDir = p;
          loadDir();
        } else {
          openEditor(p);
        }
      });
    });
  }

  async function loadDir() {
    if (destroyed) return;
    listEl.innerHTML = loadingHtml('加载记忆目录...');
    try {
      const data = await apiFetch('/api/files/list?path=' + encodeURIComponent(curDir), { signal: ac.signal });
      items = Array.isArray(data?.items) ? data.items : [];
      items.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
      renderList();
    } catch (e) {
      /* R21-P1-5: 切页取消（AbortError）静默返回——不弹错误、不写已卸载 DOM */
      if (destroyed || ac.signal.aborted || e?.name === 'AbortError') return;
      listEl.innerHTML = errorHtml('加载记忆目录失败: ' + (e.message || String(e)), 'mem-retry');
      listEl.querySelector('#mem-retry')?.addEventListener('click', loadDir);
    }
  }

  async function openEditor(filePath) {
    try {
      const data = await apiFetch('/api/files/read?path=' + encodeURIComponent(filePath), { signal: ac.signal });
      const content = data?.content ?? '';
      const sheet = openSheet({
        title: filePath.split('/').pop() || filePath,
        html: `
          <div class="muted" style="font-size:12px;margin-bottom:8px;word-break:break-all;">${escapeHtml(filePath)}</div>
          <textarea id="mem-edit-ta" class="input" rows="14" style="width:100%;font-family:var(--font-mono);font-size:16px;line-height:1.5;">${escapeHtml(content)}</textarea>
          <div class="row" style="gap:8px;margin-top:12px;">
            <button type="button" class="btn btn-primary" id="mem-save-btn" style="flex:1;">保存修改</button>
            <button type="button" class="btn btn-danger" id="mem-del-btn">删除</button>
          </div>
        `,
      });
      sheet.el.querySelector('#mem-save-btn')?.addEventListener('click', async () => {
        const btn = sheet.el.querySelector('#mem-save-btn');
        if (!btn || btn.disabled) return; /* R14-B T2: 防双击重复保存 */
        btn.disabled = true;
        const next = sheet.el.querySelector('#mem-edit-ta')?.value ?? '';
        try {
          await apiFetch('/api/files/write', { method: 'POST', body: { path: filePath, content: next } });
          toast('已保存', 'success');
          sheet.close();
          loadDir();
        } catch (err) {
          btn.disabled = false;
          toast('保存失败: ' + (err.message || err), 'error');
        }
      });
      sheet.el.querySelector('#mem-del-btn')?.addEventListener('click', async () => {
        const btn = sheet.el.querySelector('#mem-del-btn');
        if (!btn || btn.disabled) return; /* R14-B T2: 防双击重复删除 */
        btn.disabled = true;
        const ok = await confirmSheet({ title: '确认删除记忆文件？', message: filePath, danger: true });
        if (!ok) { btn.disabled = false; return; }
        try {
          await apiFetch('/api/files/delete', { method: 'POST', body: { path: filePath } });
          toast('已删除', 'success');
          sheet.close();
          loadDir();
        } catch (err) {
          btn.disabled = false;
          toast('删除失败: ' + (err.message || err), 'error');
        }
      });
    } catch (e) {
      /* R21-P1-5: 切页取消（AbortError）静默返回 */
      if (destroyed || ac.signal.aborted || e?.name === 'AbortError') return;
      toast('读取失败: ' + (e.message || e), 'error');
    }
  }

  function openNewModal() {
    const sheet = openSheet({
      title: '新建记忆文档',
      html: `
        <div style="display:flex;flex-direction:column;gap:10px;">
          <input id="mem-new-name" class="input" placeholder="文件名，例如 note.md" />
          <textarea id="mem-new-body" class="input" rows="8" placeholder="Markdown 内容..."></textarea>
          <button type="button" class="btn btn-primary" id="mem-create-btn">创建并保存</button>
        </div>
      `,
    });
    sheet.el.querySelector('#mem-create-btn')?.addEventListener('click', async () => {
      const btn = sheet.el.querySelector('#mem-create-btn');
      if (!btn || btn.disabled) return; /* R14-B T2: 防双击重复创建 */
      btn.disabled = true;
      const name = (sheet.el.querySelector('#mem-new-name')?.value || '').trim().replace(/^\/+/, '');
      if (!name) { btn.disabled = false; return toast('请输入文件名', 'error'); }
      const body = sheet.el.querySelector('#mem-new-body')?.value || '';
      const target = curDir + '/' + name;
      try {
        await apiFetch('/api/files/write', { method: 'POST', body: { path: target, content: body } });
        toast('已创建: ' + name, 'success');
        sheet.close();
        loadDir();
      } catch (e) {
        btn.disabled = false;
        toast('创建失败: ' + (e.message || e), 'error');
      }
    });
  }

  searchEl.addEventListener('input', () => { query = searchEl.value; renderList(); });
  upBtn.addEventListener('click', () => {
    const parts = curDir.split('/');
    if (parts.length > 1) {
      parts.pop();
      curDir = parts.join('/') || 'memory';
      loadDir();
    }
  });
  container.querySelectorAll('.chip[data-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filterKind = btn.dataset.kind;
      container.querySelectorAll('.chip[data-kind]').forEach((b) => b.classList.toggle('active', b === btn));
      renderList();
    });
  });
  document.getElementById('mem-refresh')?.addEventListener('click', loadDir);
  document.getElementById('mem-new')?.addEventListener('click', openNewModal);

  loadDir();
  return () => { destroyed = true; ac.abort(); };
}
