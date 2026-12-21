/* pages/models.js — 模型配置与连通性测试 (Wave 3-B)
 * 契约：export async function render(container, ctx) -> cleanup()
 * 接口（防御性兼容，上游为透明代理，真实形状可能是 {profiles:[...]}）：
 *   GET    /api/models        -> { models:[] } | { profiles:[] } | []
 *   POST   /api/models        -> 新增
 *   PUT    /api/models/{id}   -> 编辑
 *   DELETE /api/models/{id}   -> 删除（二次确认；404 回退 POST /api/models/delete）
 *   POST   /api/models/{id}/test 或 POST /api/models/test -> 连通性测试
 *   POST   /api/models/{id}/default 或 PUT /api/models/default -> 设为默认
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, toast, loadingHtml, emptyHtml, errorHtml,
  openSheet, closeSheet, confirmSheet,
} from '../core/ui.js';

/* R14-B T2: 防双击/重复提交 — 进行中操作按 id 加锁 */
const busyAct = new Set();
async function runOnce(key, fn) {
  if (busyAct.has(key)) return;
  busyAct.add(key);
  try { await fn(); } finally { busyAct.delete(key); }
}

/* ---------------- 数据归一化 ---------------- */
function normalizeModels(data) {
  const arr = Array.isArray(data) ? data
    : Array.isArray(data?.models) ? data.models
    : Array.isArray(data?.profiles) ? data.profiles
    : [];
  return arr.map((it, idx) => {
    const o = (it && typeof it === 'object') ? it : { name: String(it ?? '') };
    const id = o.id ?? o.var_name ?? o.key ?? o.name ?? `#${idx}`;
    const models = Array.isArray(o.models) ? o.models
      : (o.model ? [o.model] : []);
    return {
      id: String(id),
      raw: o,
      name: String(o.name || o.label || id),
      provider: String(o.provider || o.type || o.kind || 'unknown'),
      base_url: String(o.base_url || o.apibase || o.api_base || o.url || ''),
      api_key_ref: String(o.api_key_ref || o.key_ref || o.keychain || ''),
      models: models.map((m) => (typeof m === 'string' ? m : (m?.name ?? m?.model ?? String(m ?? '')))).filter(Boolean),
      is_default: !!(o.is_default ?? o.default ?? o.isDefault),
      enabled: o.enabled !== false,
      context_length: o.context_length ?? o.ctx ?? null,
      max_tokens: o.max_tokens ?? null,
    };
  });
}

const NOT_FOUND = (e) => e && (e.status === 404 || e.status === 405);

/* ---------------- 页面 ---------------- */
export async function render(container, ctx) {
  let disposed = false;
  const ctrl = new AbortController();
  const signal = ctrl.signal;
  let models = [];
  let keyword = '';

  ctx.setHeader({ title: '模型配置', subtitle: '' });
  container.innerHTML = `<div class="page-pad" id="mdl-root">
    <div class="row" style="gap:8px;margin-bottom:10px">
      <input class="input" id="mdl-search" type="search" placeholder="搜索名称 / 提供商 / 模型"
        style="flex:1 1 0;min-width:0" aria-label="搜索模型">
      <button type="button" class="btn btn-primary" id="mdl-new" style="flex:0 0 auto;min-height:44px">
        ${icon('plus', 16)} 新建
      </button>
    </div>
    <div id="mdl-body">${loadingHtml('正在加载模型列表...')}</div>
  </div>`;

  const root = container.querySelector('#mdl-root');
  const body = root.querySelector('#mdl-body');
  const searchEl = root.querySelector('#mdl-search');

  /* ---------- 列表渲染 ---------- */
  function applyFilter() {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return models;
    return models.filter((m) =>
      m.name.toLowerCase().includes(kw)
      || m.provider.toLowerCase().includes(kw)
      || m.id.toLowerCase().includes(kw)
      || m.models.some((x) => x.toLowerCase().includes(kw)));
  }

  function modelCard(m) {
    const badges = [
      `<span class="badge">${escapeHtml(m.provider)}</span>`,
      m.is_default ? `<span class="badge badge-ok">${icon('pin', 12)} 默认</span>` : '',
      m.enabled ? '' : '<span class="badge badge-err">已停用</span>',
      m.context_length ? `<span class="badge badge-muted">ctx ${escapeHtml(String(m.context_length))}</span>` : '',
      m.max_tokens ? `<span class="badge badge-muted">max ${escapeHtml(String(m.max_tokens))}</span>` : '',
      ...m.models.slice(0, 3).map((x) => `<span class="badge badge-muted truncate" style="max-width:140px">${escapeHtml(x)}</span>`),
      m.models.length > 3 ? `<span class="badge badge-muted">+${m.models.length - 3}</span>` : '',
    ].join('');
    return `<div class="card" data-id="${escapeHtml(m.id)}">
      <div class="row row-between" style="align-items:flex-start;gap:8px">
        <div style="min-width:0;flex:1 1 auto">
          <div class="card-title truncate">${escapeHtml(m.name)}</div>
          <div class="card-sub truncate" title="${escapeHtml(m.base_url)}">${m.base_url ? escapeHtml(m.base_url) : '<span class="text-muted">未配置 base_url</span>'}</div>
        </div>
        <button type="button" class="icon-btn" data-act="more" aria-label="更多操作" style="min-width:44px;min-height:44px">${icon('more', 18)}</button>
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">${badges}</div>
      <div class="row" style="gap:8px;margin-top:10px;align-items:center">
        <button type="button" class="btn btn-sm" data-act="test" style="min-height:44px">${icon('wifi', 16)} 测试</button>
        <span class="text-muted" data-role="test-out" style="min-width:0;flex:1 1 auto;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
      </div>
    </div>`;
  }

  function renderList() {
    if (disposed) return;
    const list = applyFilter();
    if (!models.length) {
      body.innerHTML = emptyHtml('暂无模型', '上游未返回任何模型配置');
      return;
    }
    body.innerHTML = list.length
      ? list.map(modelCard).join('')
      : emptyHtml('没有匹配的模型', '换个关键词试试');
  }

  /* ---------- 数据加载 ---------- */
  async function load() {
    body.innerHTML = loadingHtml('正在加载模型列表...');
    try {
      const data = await apiFetch('/api/models', { signal });
      models = normalizeModels(data);
      renderList();
      ctx.setHeader({ title: '模型配置', subtitle: models.length ? `${models.length} 个配置` : '' });
    } catch (err) {
      if (disposed) return;
      if (err && err.cancelled) return;
      body.innerHTML = errorHtml(err?.message || String(err), 'mdl-retry');
      const btn = body.querySelector('#mdl-retry');
      if (btn) btn.addEventListener('click', () => { if (!disposed) load(); });
    }
  }

  /* ---------- 连通性测试 ---------- */
  async function testModel(m, outEl) {
    outEl.textContent = '测试中...';
    outEl.className = 'text-muted';
    const t0 = performance.now();
    try {
      let res;
      try {
        res = await apiFetch(`/api/models/${encodeURIComponent(m.id)}/test`, { method: 'POST', signal });
      } catch (e) {
        if (NOT_FOUND(e)) {
          res = await apiFetch('/api/models/test', { method: 'POST', body: { id: m.id }, signal });
        } else throw e;
      }
      if (disposed) return;
      const ms = Math.round(performance.now() - t0);
      const ok = res?.ok !== false && !res?.error;
      const msg = String(res?.message || res?.msg || (ok ? '连接正常' : '连接失败'));
      outEl.textContent = `${ok ? '✓' : '✗'} ${ms}ms · ${msg}`;
      outEl.className = ok ? 'text-ok' : 'text-err';
      outEl.style.whiteSpace = 'normal';
      toast(ok ? `测试通过（${ms}ms）` : `测试失败：${msg}`, ok ? 'success' : 'error');
    } catch (e) {
      if (disposed || e?.cancelled) return;
      outEl.textContent = '';
      outEl.className = 'text-muted';
      toast(`测试接口不可用：${e?.message || e}`, 'warn');
    }
  }

  /* ---------- 设为默认 ---------- */
  async function setDefault(m) {
    const attempts = [
      () => apiFetch(`/api/models/${encodeURIComponent(m.id)}/default`, { method: 'POST', signal }),
      () => apiFetch('/api/models/default', { method: 'PUT', body: { id: m.id }, signal }),
      () => apiFetch('/api/models/default', { method: 'POST', body: { id: m.id }, signal }),
    ];
    for (const fn of attempts) {
      try {
        await fn();
        toast(`已将「${m.name}」设为默认`, 'success');
        await load();
        return;
      } catch (e) {
        if (e?.cancelled) return;
        if (!NOT_FOUND(e)) { toast(e?.message || '设置失败', 'error'); return; }
      }
    }
    toast('上游暂不支持设置默认模型接口', 'warn');
  }

  /* ---------- 删除 ---------- */
  async function removeModel(m) {
    const ok = await confirmSheet({
      title: '删除模型',
      message: `确定永久删除模型配置「${m.name}」(${m.id}) 吗？此操作不可撤销。`,
      confirmText: '删除', danger: true,
    });
    if (!ok || disposed) return;
    try {
      await apiFetch(`/api/models/${encodeURIComponent(m.id)}`, { method: 'DELETE', signal });
    } catch (e) {
      if (e?.cancelled) return;
      if (NOT_FOUND(e)) {
        try {
          await apiFetch('/api/models/delete', { method: 'POST', body: { id: m.id }, signal });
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
    toast('已删除', 'success');
    await load();
  }

  /* ---------- 新增 / 编辑 Sheet ---------- */
  function openEditor(m) {
    const isEdit = !!m;
    const o = m?.raw || {};
    const html = `
      <div class="field">
        <label class="field-label" for="mse-id">${isEdit ? '配置 ID（不可改）' : '配置 ID / 变量名'}</label>
        <input class="input" id="mse-id" type="text" value="${escapeHtml(m?.id || '')}" ${isEdit ? 'disabled' : ''} placeholder="如 mykey" autocomplete="off">
        <div class="field-hint">上游以 var_name 作为唯一标识</div>
      </div>
      <div class="field">
        <label class="field-label" for="mse-name">显示名称</label>
        <input class="input" id="mse-name" type="text" value="${escapeHtml(m?.name || '')}" placeholder="可选">
      </div>
      <div class="field">
        <label class="field-label" for="mse-provider">提供商 / 类型</label>
        <input class="input" id="mse-provider" type="text" value="${escapeHtml(m?.provider === 'unknown' ? '' : m?.provider || '')}" placeholder="如 openai / anthropic / mykey">
      </div>
      <div class="field">
        <label class="field-label" for="mse-base">Base URL</label>
        <input class="input" id="mse-base" type="text" value="${escapeHtml(m?.base_url || o.apibase || '')}" placeholder="https://..." inputmode="url" autocomplete="off">
      </div>
      <div class="field">
        <label class="field-label" for="mse-models">模型列表（逗号分隔）</label>
        <input class="input" id="mse-models" type="text" value="${escapeHtml((m?.models || []).join(', '))}" placeholder="gpt-4o, claude-3" autocomplete="off">
      </div>
      <div class="field">
        <label class="field-label" for="mse-keyref">API Key 引用（keychain 名称）</label>
        <input class="input" id="mse-keyref" type="text" value="${escapeHtml(m?.api_key_ref || '')}" placeholder="可选，如 MYKEY_API_KEY" autocomplete="off">
      </div>
      <div class="row" style="gap:8px">
        <div class="field" style="flex:1 1 0;min-width:0">
          <label class="field-label" for="mse-ctx">Context Length</label>
          <input class="input" id="mse-ctx" type="number" inputmode="numeric" value="${escapeHtml(String(m?.context_length ?? ''))}" placeholder="可选">
        </div>
        <div class="field" style="flex:1 1 0;min-width:0">
          <label class="field-label" for="mse-max">Max Tokens</label>
          <input class="input" id="mse-max" type="number" inputmode="numeric" value="${escapeHtml(String(m?.max_tokens ?? ''))}" placeholder="可选">
        </div>
      </div>
      <div class="row row-between" style="align-items:center;margin-top:4px">
        <span class="field-label" style="margin:0">启用</span>
        <label class="switch"><input type="checkbox" id="mse-enabled" ${m ? (m.enabled ? 'checked' : '') : 'checked'}><span class="slider"></span></label>
      </div>
      <div class="row" style="gap:8px;margin-top:16px">
        <button type="button" class="btn btn-ghost" data-act="cancel" style="flex:1 1 0;min-height:44px">取消</button>
        <button type="button" class="btn btn-primary" data-act="save" style="flex:1 1 0;min-height:44px">${icon('save', 16)} 保存</button>
      </div>`;

    openSheet({
      title: isEdit ? `编辑模型 · ${m.name}` : '新建模型',
      html,
      onMount(bodyEl, close) {
        bodyEl.addEventListener('click', async (ev) => {
          const btn = ev.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'cancel') { close(); return; }
          if (act !== 'save') return;
          const id = String(bodyEl.querySelector('#mse-id').value || '').trim();
          if (!id) { toast('请填写配置 ID', 'warn'); return; }
          const payload = {
            id,
            var_name: id,
            name: String(bodyEl.querySelector('#mse-name').value || '').trim() || id,
            provider: String(bodyEl.querySelector('#mse-provider').value || '').trim() || undefined,
            base_url: String(bodyEl.querySelector('#mse-base').value || '').trim() || undefined,
            models: String(bodyEl.querySelector('#mse-models').value || '').split(',').map((s) => s.trim()).filter(Boolean),
            api_key_ref: String(bodyEl.querySelector('#mse-keyref').value || '').trim() || undefined,
            context_length: bodyEl.querySelector('#mse-ctx').value ? Number(bodyEl.querySelector('#mse-ctx').value) : undefined,
            max_tokens: bodyEl.querySelector('#mse-max').value ? Number(bodyEl.querySelector('#mse-max').value) : undefined,
            enabled: !!bodyEl.querySelector('#mse-enabled').checked,
          };
          btn.disabled = true;
          try {
            if (isEdit) {
              await apiFetch(`/api/models/${encodeURIComponent(m.id)}`, { method: 'PUT', body: payload, signal });
            } else {
              await apiFetch('/api/models', { method: 'POST', body: payload, signal });
            }
            close();
            toast(isEdit ? '已保存' : '已新增', 'success');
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

  /* ---------- 更多操作菜单 ---------- */
  function openMore(m) {
    const html = `
      <button type="button" class="list-item" data-act="edit" style="min-height:48px">${icon('edit', 18)} 编辑模型</button>
      <button type="button" class="list-item" data-act="default" style="min-height:48px">${icon('pin', 18)} 设为默认模型</button>
      <button type="button" class="list-item text-err" data-act="del" style="min-height:48px">${icon('trash', 18)} 删除模型</button>`;
    openSheet({
      title: m.name,
      html,
      onMount(bodyEl, close) {
        bodyEl.addEventListener('click', (ev) => {
          const btn = ev.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          close();
          if (act === 'edit') openEditor(m);
          else if (act === 'default') runOnce(`default:${m.id}`, () => setDefault(m));
          else if (act === 'del') runOnce(`del:${m.id}`, () => removeModel(m));
        });
      },
    });
  }

  /* ---------- 事件绑定 ---------- */
  searchEl.addEventListener('input', () => { keyword = searchEl.value; renderList(); });
  root.querySelector('#mdl-new').addEventListener('click', () => openEditor(null));
  container.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn || !root.contains(btn)) return;
    const card = btn.closest('[data-id]');
    if (!card) return;
    const m = models.find((x) => x.id === card.dataset.id);
    if (!m) return;
    const act = btn.dataset.act;
    if (act === 'test') runOnce(`test:${m.id}`, () => testModel(m, card.querySelector('[data-role="test-out"]')));
    else if (act === 'more') openMore(m);
  });

  await load();
  return function cleanup() {
    disposed = true;
    ctrl.abort();
    closeSheet();
  };
}

export default { render };