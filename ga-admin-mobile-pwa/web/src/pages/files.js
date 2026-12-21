/* pages/files.js — 文件浏览（只读）
 * 目录列表 + 面包屑导航 + 文本/图片预览 Sheet + 搜索 + 下载。
 * 上游端点：GET /api/files/list?path= / read / search / image / download
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, toast, loadingHtml, emptyHtml, errorHtml, openSheet, fmtBytes, fmtTime, copyText,
} from '../core/ui.js';

/* ---------------- 工具 ---------------- */
function extOf(name) {
  const i = String(name || '').lastIndexOf('.');
  return i >= 0 ? String(name).slice(i + 1).toLowerCase() : '';
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const TEXT_EXTS = new Set([
  'txt', 'md', 'json', 'js', 'ts', 'py', 'css', 'html', 'xml', 'yml', 'yaml', 'toml',
  'ini', 'cfg', 'log', 'csv', 'sh', 'bat', 'ps1', 'sql', 'env', 'gitignore', 'conf',
]);

function isImage(name) { return IMAGE_EXTS.has(extOf(name)); }
function isText(name) { return TEXT_EXTS.has(extOf(name)); }

function fileIcon(item) {
  if (item.kind === 'dir') return icon('folder', 18);
  if (isImage(item.name)) return icon('image', 18);
  return icon('file', 18);
}

/* 面包屑：path 为相对目录（如 "docs/sub"），空串=根 */
function breadcrumbHtml(path) {
  const parts = path ? String(path).split('/').filter(Boolean) : [];
  const crumbs = [{ label: '根', path: '' }];
  let acc = '';
  for (const p of parts) {
    acc = acc ? `${acc}/${p}` : p;
    crumbs.push({ label: p, path: acc });
  }
  return crumbs.map((c, i) => {
    const last = i === crumbs.length - 1;
    const sep = i > 0 ? ` <span class="text-muted">/</span> ` : '';
    return `${sep}${last
      ? `<strong>${escapeHtml(c.label)}</strong>`
      : `<button type="button" class="btn btn-sm btn-ghost" data-crumb="${escapeHtml(c.path)}" style="padding:2px 6px;font-size:12px">${escapeHtml(c.label)}</button>`}`;
  }).join('');
}

function itemRowHtml(item) {
  const p = escapeHtml(String(item.path ?? item.name ?? ''));
  const size = item.kind === 'file' && item.size != null ? ` · ${escapeHtml(fmtBytes(item.size))}` : '';
  const mt = item.mod_time != null ? String(fmtTime(item.mod_time) || '') : '';
  return `<div class="list-item" data-item="${p}" data-kind="${item.kind === 'dir' ? 'dir' : 'file'}" style="cursor:pointer">
    <span class="li-icon">${fileIcon(item)}</span>
    <div class="li-main">
      <div class="li-title truncate">${escapeHtml(String(item.name || ''))}</div>
      <div class="li-desc truncate text-muted" style="font-size:11.5px">${escapeHtml(String(item.path ?? ''))}${size}${mt ? ' · ' + escapeHtml(mt) : ''}</div>
    </div>
  </div>`;
}

/* ---------------- 查看器 Sheet ---------------- */
function openViewerSheet(item) {
  const path = String(item.path ?? item.name ?? '');
  const name = String(item.name || path);

  if (isImage(name)) {
    const src = `/api/files/image?path=${encodeURIComponent(path)}`;
    openSheet({
      title: name,
      html: `<div class="stack" style="gap:10px">
        <img src="${escapeHtml(src)}" alt="${escapeHtml(name)}" style="max-width:100%;border-radius:8px;background:#0002">
        <div class="row row-between" style="gap:8px">
          <span class="text-muted" style="font-size:11.5px">${item.size != null ? escapeHtml(fmtBytes(item.size)) : ''}</span>
          <a class="btn btn-sm" href="${escapeHtml(src)}" download="${escapeHtml(name)}">${icon('download', 14)} 下载</a>
        </div>
      </div>`,
    });
    return;
  }

  if (isText(name)) {
    openSheet({
      title: name,
      html: `<div id="viewer-body">${loadingHtml('读取文件...')}</div>`,
      onMount(bodyEl) {
        const box = bodyEl.querySelector('#viewer-body');
        apiFetch(`/api/files/read?path=${encodeURIComponent(path)}`)
          .then((d) => {
            const content = String(d && d.content != null ? d.content : '');
            box.innerHTML = `<div class="stack" style="gap:10px">
              <div class="text-muted" style="font-size:11.5px">${escapeHtml(String(d?.path || path))}${d?.size != null ? ' · ' + escapeHtml(fmtBytes(d.size)) : ''}${d?.mod_time != null ? ' · ' + escapeHtml(String(fmtTime(d.mod_time) || '')) : ''}</div>
              <pre class="log-view" style="max-height:60vh;overflow:auto;font-size:11.5px;white-space:pre-wrap;word-break:break-all">${escapeHtml(content)}</pre>
              <div class="row" style="gap:8px">
                <button type="button" class="btn btn-sm" id="viewer-copy">${icon('copy', 14)} 复制内容</button>
                <a class="btn btn-sm" href="/api/files/download?path=${encodeURIComponent(path)}" download="${escapeHtml(name)}">${icon('download', 14)} 下载</a>
              </div>
            </div>`;
            box.querySelector('#viewer-copy').addEventListener('click', async () => {
              const ok = await copyText(content); /* R14-B T1: 统一复制，含 execCommand 回退 */
              if (ok) toast('已复制到剪贴板', 'success');
              else toast('复制失败，请手动选择文本', 'warn');
            });
          })
          .catch((err) => {
            box.innerHTML = errorHtml(err?.message || String(err), 'viewer-retry');
            const rb = box.querySelector('#viewer-retry');
            if (rb) rb.addEventListener('click', () => openViewerSheet(item));
          });
      },
    });
    return;
  }

  /* 其他类型：仅元信息 + 下载 */
  openSheet({
    title: name,
    html: `<div class="stack" style="gap:10px">
      <div class="text-muted" style="font-size:12.5px">此文件类型不支持预览。</div>
      ${item.size != null ? `<div class="text-muted" style="font-size:12px">大小：${escapeHtml(fmtBytes(item.size))}</div>` : ''}
      <a class="btn btn-sm btn-primary" href="/api/files/download?path=${encodeURIComponent(path)}" download="${escapeHtml(name)}">${icon('download', 14)} 下载文件</a>
    </div>`,
  });
}/* ---------------- 页面渲染 ---------------- */
export async function render(container, ctx) {
  ctx.setHeader({ title: '文件', subtitle: 'Files' });
  const ac = new AbortController();
  let curPath = '';

  container.innerHTML = `
    <div class="page-pad">
      <div class="row" style="gap:8px;margin-bottom:10px">
        <div class="field" style="flex:1;position:relative">
          <input class="input" id="file-search-input" type="search" placeholder="搜索文件名/内容..." autocomplete="off" style="padding-left:32px">
          <span style="position:absolute;left:9px;top:50%;transform:translateY(-50%);pointer-events:none;color:var(--text-muted,#888)">${icon('search', 14)}</span>
        </div>
        <button type="button" class="btn btn-sm btn-ghost" id="file-refresh" aria-label="刷新目录" title="刷新目录">${icon('refresh', 14)}</button>
      </div>
      <div class="row row-between" style="gap:8px;margin-bottom:8px;flex-wrap:wrap">
        <div id="file-crumb" class="truncate" style="font-size:12.5px;flex:1"></div>
        <button type="button" class="btn btn-sm btn-ghost" id="file-up" hidden>${icon('branch', 14)} 上级</button>
      </div>
      <div id="file-body">${loadingHtml('加载文件列表...')}</div>
    </div>`;

  const bodyEl = container.querySelector('#file-body');
  const crumbEl = container.querySelector('#file-crumb');
  const upBtn = container.querySelector('#file-up');
  const searchInput = container.querySelector('#file-search-input');

  async function loadDir(path) {
    curPath = path || '';
    upBtn.hidden = !curPath;
    crumbEl.innerHTML = breadcrumbHtml(curPath);
    bodyEl.innerHTML = loadingHtml('加载文件列表...');
    try {
      const qs = curPath ? `?path=${encodeURIComponent(curPath)}` : '';
      const d = await apiFetch(`/api/files/list${qs}`, { signal: ac.signal });
      const items = Array.isArray(d && d.items) ? d.items.slice() : [];
      items.sort((a, b) => {
        const da = a.kind === 'dir' ? 0 : 1;
        const db = b.kind === 'dir' ? 0 : 1;
        if (da !== db) return da - db;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
      if (!items.length) {
        bodyEl.innerHTML = emptyHtml('空目录', '该目录下没有文件。');
        return;
      }
      bodyEl.innerHTML = `<div class="card" style="padding:4px 0">${items.map(itemRowHtml).join('')}</div>`;
    } catch (err) {
      if (!err || err.name === 'AbortError' || err.cancelled) return;
      bodyEl.innerHTML = errorHtml(err?.message || String(err), 'file-retry');
      const rb = bodyEl.querySelector('#file-retry');
      if (rb) rb.addEventListener('click', () => loadDir(curPath));
    }
  }

  async function runSearch(q) {
    bodyEl.innerHTML = loadingHtml('搜索中...');
    try {
      const qs = `q=${encodeURIComponent(q)}${curPath ? `&path=${encodeURIComponent(curPath)}` : ''}`;
      const d = await apiFetch(`/api/files/search?${qs}`, { signal: ac.signal });
      const hits = Array.isArray(d && d.hits) ? d.hits : [];
      if (!hits.length) {
        bodyEl.innerHTML = emptyHtml('无搜索结果', `没有找到与「${q}」匹配的内容。`);
        return;
      }
      bodyEl.innerHTML = `<div class="stack" style="gap:8px">
        ${hits.slice(0, 100).map((h) => `<div class="card" style="padding:8px 12px">
          <div class="truncate" style="font-size:12px;font-weight:600">${escapeHtml(String(h.path || ''))}${h.line != null ? ` <span class="text-muted" style="font-weight:400">:${escapeHtml(String(h.line))}</span>` : ''}</div>
          <div class="text-muted truncate" style="font-size:11.5px;margin-top:2px">${escapeHtml(String(h.preview || ''))}</div>
        </div>`).join('')}
        ${hits.length > 100 ? `<div class="text-muted" style="font-size:11.5px">仅显示前 100 条（共 ${hits.length} 条）。</div>` : ''}
      </div>`;
    } catch (err) {
      if (!err || err.name === 'AbortError' || err.cancelled) return;
      bodyEl.innerHTML = errorHtml(err?.message || String(err), 'file-retry');
      const rb = bodyEl.querySelector('#file-retry');
      if (rb) rb.addEventListener('click', () => runSearch(q));
    }
  }

  /* 面包屑 + 上级 */
  crumbEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-crumb]');
    if (!btn) return;
    loadDir(btn.dataset.crumb);
  });
  upBtn.addEventListener('click', () => {
    const parts = curPath.split('/').filter(Boolean);
    parts.pop();
    loadDir(parts.join('/'));
  });
  container.querySelector('#file-refresh').addEventListener('click', () => loadDir(curPath));

  /* 搜索（防抖） */
  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    searchTimer = setTimeout(() => {
      if (q.length >= 2) runSearch(q);
      else loadDir(curPath);
    }, 400);
  });

  /* 列表点击：目录→进入，文件→查看 */
  bodyEl.addEventListener('click', (e) => {
    const row = e.target.closest('[data-item]');
    if (!row) return;
    const path = row.dataset.item;
    if (row.dataset.kind === 'dir') {
      loadDir(path);
    } else {
      openViewerSheet({ path, name: path.split('/').pop() });
    }
  });

  await loadDir('');
  return () => { ac.abort(); clearTimeout(searchTimer); };
}