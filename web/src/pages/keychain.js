/* pages/keychain.js — 密钥库管理 (Wave 3-B)
 * 契约：export async function render(container, ctx) -> cleanup()
 * 安全铁律：
 *   - 密钥值默认打码 ••••••，仅用户点按"显示"时临时展示于 DOM
 *   - 绝不向 console 输出任何明文值
 *   - 上游 GET /api/keychain 通常只返回名称（写入型密钥库），无值时诚实提示
 * 接口（防御性兼容）：
 *   GET    /api/keychain        -> { keys:[name|string|object] } | []
 *   POST   /api/keychain        -> 新增/更新（upsert）
 *   PUT    /api/keychain/{name} -> 编辑（404 回退 POST upsert）
 *   DELETE /api/keychain/{name} -> 删除（二次确认；404 回退 DELETE /api/keychain {name}）
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, toast, loadingHtml, emptyHtml, errorHtml,
  openSheet, closeSheet, confirmSheet,
} from '../core/ui.js';

const MASK = '••••••';
const NOT_FOUND = (e) => e && (e.status === 404 || e.status === 405);

/* ---------------- 数据归一化 ---------------- */
function normalizeKeys(data) {
  const arr = Array.isArray(data) ? data
    : Array.isArray(data?.keys) ? data.keys
    : Array.isArray(data?.items) ? data.items
    : [];
  return arr.map((it) => {
    if (typeof it === 'string') {
      return { name: it, value: '', provider: '', updated_at: null, used_by: '' };
    }
    const o = (it && typeof it === 'object') ? it : { name: String(it ?? '') };
    const name = String(o.name ?? o.key ?? o.id ?? '');
    const value = (o.value != null && o.value !== '') ? String(o.value)
      : (o.masked_value != null && o.masked_value !== '') ? String(o.masked_value)
      : '';
    return {
      name,
      value,
      provider: String(o.provider || o.type || ''),
      updated_at: o.updated_at ?? o.mtime ?? null,
      used_by: Array.isArray(o.used_by) ? o.used_by.join(', ') : String(o.used_by ?? o.used_by_models ?? ''),
    };
  }).filter((k) => k.name);
}

/* ---------------- 剪贴板（不落地日志） ---------------- */
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

/* ---------------- 页面 ---------------- */
export async function render(container, ctx) {
  let disposed = false;
  const ctrl = new AbortController();
  const signal = ctrl.signal;
  let keys = [];
  let keyword = '';
  const shown = new Set(); // 用户主动点按"显示"的名称；重新加载后一律重置为打码

  ctx.setHeader({ title: '密钥库', subtitle: '' });
  container.innerHTML = `<div class="page-pad" id="kc-root">
    <div class="row" style="gap:8px;margin-bottom:10px">
      <input class="input" id="kc-search" type="search" placeholder="搜索密钥名称 / 提供商"
        style="flex:1 1 0;min-width:0" aria-label="搜索密钥">
      <button type="button" class="btn btn-primary" id="kc-new" style="flex:0 0 auto;min-height:44px">
        ${icon('plus', 16)} 新增
      </button>
    </div>
    <div id="kc-body">${loadingHtml('正在加载密钥列表...')}</div>
  </div>`;

  const root = container.querySelector('#kc-root');
  const body = root.querySelector('#kc-body');
  const searchEl = root.querySelector('#kc-search');

  /* ---------- 渲染 ---------- */
  function applyFilter() {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return keys;
    return keys.filter((k) =>
      k.name.toLowerCase().includes(kw) || k.provider.toLowerCase().includes(kw));
  }

  function keyCard(k) {
    const hasValue = !!k.value;
    const isShown = shown.has(k.name);
    const sub = [k.provider, k.used_by ? `用于: ${k.used_by}` : ''].filter(Boolean).join(' · ');
    return `<div class="card" data-name="${escapeHtml(k.name)}">
      <div class="row" style="gap:8px;align-items:flex-start">
        <span class="text-muted" style="flex:0 0 auto;margin-top:2px">${icon('lock', 18)}</span>
        <div style="min-width:0;flex:1 1 auto">
          <div class="card-title truncate">${escapeHtml(k.name)}</div>
          ${sub ? `<div class="card-sub truncate">${escapeHtml(sub)}</div>` : ''}
        </div>
      </div>
      <div class="row" style="gap:8px;margin-top:8px;align-items:center">
        <code data-role="value" style="flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px">${hasValue ? (isShown ? escapeHtml(k.value) : MASK) : '<span class="text-muted">接口未返回明文</span>'}</code>
        ${hasValue ? `<button type="button" class="icon-btn" data-act="toggle" aria-label="${isShown ? '隐藏' : '显示'}密钥" style="min-width:44px;min-height:44px">${icon(isShown ? 'lock' : 'search', 16)}</button>` : ''}
      </div>
      ${hasValue ? '' : '<div class="field-hint" style="margin-top:6px">写入型密钥：上游不回传明文，无法查看或复制，仅可更新或删除</div>'}
      <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
        ${hasValue ? `<button type="button" class="btn btn-sm" data-act="copy" style="min-height:44px">${icon('copy', 16)} 复制</button>` : ''}
        <button type="button" class="btn btn-sm" data-act="edit" style="min-height:44px">${icon('edit', 16)} 更新</button>
        <button type="button" class="btn btn-sm btn-danger" data-act="del" style="min-height:44px">${icon('trash', 16)} 删除</button>
      </div>
    </div>`;
  }

  function renderList() {
    if (disposed) return;
    const list = applyFilter();
    if (!keys.length) {
      body.innerHTML = emptyHtml('暂无密钥', '点击「新增」录入第一个密钥');
      return;
    }
    body.innerHTML = list.length
      ? list.map(keyCard).join('')
      : emptyHtml('没有匹配的密钥', '换个关键词试试');
  }

  /* ---------- 加载 ---------- */
  async function load() {
    body.innerHTML = loadingHtml('正在加载密钥列表...');
    shown.clear(); // 安全：任何刷新后全部回到打码态
    try {
      const data = await apiFetch('/api/keychain', { signal });
      keys = normalizeKeys(data);
      renderList();
      ctx.setHeader({ title: '密钥库', subtitle: keys.length ? `${keys.length} 个密钥` : '' });
    } catch (err) {
      if (disposed) return;
      if (err && err.cancelled) return;
      body.innerHTML = errorHtml(err?.message || String(err), 'kc-retry');
      const btn = body.querySelector('#kc-retry');
      if (btn) btn.addEventListener('click', () => { if (!disposed) load(); });
    }
  }

  /* ---------- 显示/隐藏切换（仅用户点按触发） ---------- */
  function toggleValue(k, card) {
    const el = card.querySelector('[data-role="value"]');
    const btn = card.querySelector('[data-act="toggle"]');
    if (!el || !btn) return;
    if (shown.has(k.name)) {
      shown.delete(k.name);
      el.textContent = MASK;
      btn.setAttribute('aria-label', '显示密钥');
      btn.innerHTML = icon('search', 16);
    } else {
      shown.add(k.name);
      el.textContent = k.value; // 仅写入 DOM，不输出控制台
      btn.setAttribute('aria-label', '隐藏密钥');
      btn.innerHTML = icon('lock', 16);
    }
  }

  /* ---------- 复制 ---------- */
  async function copyKey(k) {
    if (!k.value) { toast('接口未返回明文，无法复制', 'warn'); return; }
    const ok = await copyText(k.value);
    toast(ok ? '已复制到剪贴板' : '复制失败，请手动查看', ok ? 'success' : 'error');
  }

  /* ---------- 新增 / 更新 Sheet ---------- */
  function openEditor(k) {
    const isEdit = !!k;
    const html = `
      <div class="field">
        <label class="field-label" for="kce-name">${isEdit ? '密钥名称（不可改）' : '密钥名称'}</label>
        <input class="input" id="kce-name" type="text" value="${escapeHtml(k?.name || '')}" ${isEdit ? 'disabled' : ''} placeholder="如 MYKEY_API_KEY" autocomplete="off" autocapitalize="characters">
        ${isEdit ? '' : '<div class="field-hint">同名提交即覆盖更新（upsert）</div>'}
      </div>
      <div class="field">
        <label class="field-label" for="kce-value">${isEdit ? '新密钥值（留空则不修改）' : '密钥值'}</label>
        <div class="row" style="gap:8px">
          <input class="input" id="kce-value" type="password" value="" style="flex:1 1 0;min-width:0" placeholder="${isEdit ? '留空保持原值' : '粘贴或输入密钥'}" autocomplete="new-password">
          <button type="button" class="icon-btn" id="kce-toggle" aria-label="显示/隐藏" style="flex:0 0 auto;min-width:44px;min-height:44px">${icon('search', 18)}</button>
        </div>
        <div class="field-hint">值默认以密码态展示，点按右侧按钮临时切换</div>
      </div>
      <div class="field">
        <label class="field-label" for="kce-provider">提供商（可选）</label>
        <input class="input" id="kce-provider" type="text" value="${escapeHtml(k?.provider || '')}" placeholder="如 openai / anthropic" autocomplete="off">
      </div>
      <div class="row" style="gap:8px;margin-top:16px">
        <button type="button" class="btn btn-ghost" data-act="cancel" style="flex:1 1 0;min-height:44px">取消</button>
        <button type="button" class="btn btn-primary" data-act="save" style="flex:1 1 0;min-height:44px">${icon('save', 16)} 保存</button>
      </div>`;

    openSheet({
      title: isEdit ? `更新密钥 · ${k.name}` : '新增密钥',
      html,
      onMount(bodyEl, close) {
        const valueEl = bodyEl.querySelector('#kce-value');
        bodyEl.querySelector('#kce-toggle').addEventListener('click', () => {
          valueEl.type = valueEl.type === 'password' ? 'text' : 'password';
        });
        bodyEl.addEventListener('click', async (ev) => {
          const btn = ev.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'cancel') { close(); return; }
          if (act !== 'save') return;
          const name = String(bodyEl.querySelector('#kce-name').value || '').trim();
          const value = valueEl.value;
          const provider = String(bodyEl.querySelector('#kce-provider').value || '').trim() || undefined;
          if (!name) { toast('请填写密钥名称', 'warn'); return; }
          if (!isEdit && !value) { toast('请填写密钥值', 'warn'); return; }
          if (isEdit && !value) { toast('请输入新密钥值（或取消）', 'warn'); return; }
          btn.disabled = true;
          const payload = { name, value, ...(provider ? { provider } : {}) };
          try {
            if (isEdit) {
              try {
                await apiFetch(`/api/keychain/${encodeURIComponent(name)}`, { method: 'PUT', body: payload, signal });
              } catch (e) {
                if (e?.cancelled) throw e;
                if (NOT_FOUND(e)) {
                  await apiFetch('/api/keychain', { method: 'POST', body: payload, signal });
                } else throw e;
              }
            } else {
              await apiFetch('/api/keychain', { method: 'POST', body: payload, signal });
            }
            close();
            toast('已保存', 'success');
            await load();
          } catch (e) {
            btn.disabled = false;
            if (disposed || e?.cancelled) return;
            toast(NOT_FOUND(e) ? `上游暂不支持该写接口 (${e.status})` : (e?.message || '保存失败'), 'error');
          }
        });
      },
    });
  }

  /* R14-B T2: 防双击重复删除（按密钥名加锁） */
  const busyDel = new Set();

  /* ---------- 删除 ---------- */
  async function removeKey(k) {
    const ok = await confirmSheet({
      title: '删除密钥',
      message: `确定永久删除密钥「${k.name}」吗？依赖它的模型/通道将立即失效，且不可撤销。`,
      confirmText: '删除', danger: true,
    });
    if (!ok || disposed) return;
    try {
      await apiFetch(`/api/keychain/${encodeURIComponent(k.name)}`, { method: 'DELETE', signal });
    } catch (e) {
      if (e?.cancelled) return;
      if (NOT_FOUND(e)) {
        try {
          await apiFetch('/api/keychain', { method: 'DELETE', body: { name: k.name }, signal });
        } catch (e2) {
          if (!disposed && !e2?.cancelled) toast(e2?.message || '删除失败', 'error');
          return;
        }
      } else {
        if (!disposed) toast(e?.message || '删除失败', 'error');
        return;
      }
    }
    if (disposed) return;
    shown.delete(k.name);
    toast('已删除', 'success');
    await load();
  }

  /* ---------- 事件绑定 ---------- */
  searchEl.addEventListener('input', () => { keyword = searchEl.value; renderList(); });
  root.querySelector('#kc-new').addEventListener('click', () => openEditor(null));
  container.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn || !root.contains(btn)) return;
    const card = btn.closest('[data-name]');
    if (!card) return;
    const k = keys.find((x) => x.name === card.dataset.name);
    if (!k) return;
    const act = btn.dataset.act;
    if (act === 'toggle') toggleValue(k, card);
    else if (act === 'copy') copyKey(k);
    else if (act === 'edit') openEditor(k);
    else if (act === 'del') {
      if (busyDel.has(k.name)) return; /* R14-B T2: 防双击重复删除 */
      busyDel.add(k.name);
      removeKey(k).finally(() => busyDel.delete(k.name));
    }
  });

  await load();
  return function cleanup() {
    disposed = true;
    ctrl.abort();
    closeSheet();
  };
}

export default { render };