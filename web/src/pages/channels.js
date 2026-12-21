/* pages/channels.js — 消息通道管理 (Wave 3-B)
 * 契约：export async function render(container, ctx) -> cleanup()
 * 上游真实形状（透明代理）：GET /api/channels ->
 *   { path, exists, profiles:[{ id, name, description, testable,
 *     fields:[{ name, label, value, has_value, placeholder, secret }] }] }
 * 测试为 POST /api/channels/test { profile_id, fields }（无 id 路径变体）。
 * 本页按任务契约实现并做防御性回退：
 *   GET/POST /api/channels · PUT/DELETE /api/channels/{id}
 *   POST /api/channels/{id}/test（404 回退 POST /api/channels/test）
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, toast, loadingHtml, emptyHtml, errorHtml,
  openSheet, closeSheet, confirmSheet,
} from '../core/ui.js';

const NOT_FOUND = (e) => e && (e.status === 404 || e.status === 405);

/* R14-B T2: 防双击/重复提交 — 进行中操作按 id 加锁 */
const busyAct = new Set();
async function runOnce(key, fn) {
  if (busyAct.has(key)) return;
  busyAct.add(key);
  try { await fn(); } finally { busyAct.delete(key); }
}

const TYPE_LABELS = {
  telegram: 'Telegram', feishu: '飞书', wechat: '微信', weixin: '微信',
  discord: 'Discord', qq: 'QQ', webhook: 'Webhook', email: '邮件',
  slack: 'Slack', dingtalk: '钉钉', custom: '自定义',
};

/* ---------------- 数据归一化 ---------------- */
function normalizeChannels(data) {
  const arr = Array.isArray(data) ? data
    : Array.isArray(data?.channels) ? data.channels
    : Array.isArray(data?.profiles) ? data.profiles
    : [];
  return arr.map((it, idx) => {
    const o = (it && typeof it === 'object') ? it : { name: String(it ?? '') };
    const id = String(o.id ?? o.name ?? o.profile_id ?? `#${idx}`);
    let fields;
    if (Array.isArray(o.fields)) {
      fields = o.fields.map((f) => (typeof f === 'string'
        ? { name: f, label: f, value: '', has_value: false, secret: false }
        : {
          name: String(f?.name ?? f?.key ?? ''),
          label: String(f?.label ?? f?.name ?? ''),
          value: f?.value != null ? String(f.value) : '',
          has_value: !!f?.has_value || (f?.value != null && f.value !== ''),
          secret: !!f?.secret,
          placeholder: String(f?.placeholder ?? ''),
        })).filter((f) => f.name);
    } else if (o.config && typeof o.config === 'object' && !Array.isArray(o.config)) {
      fields = Object.entries(o.config).map(([k, v]) => ({
        name: k, label: k, value: v == null ? '' : String(v),
        has_value: v != null && v !== '', secret: /token|key|secret|pass/i.test(k),
        placeholder: '',
      }));
    } else {
      fields = [];
    }
    return {
      id,
      raw: o,
      name: String(o.name || o.label || id),
      type: String(o.type || o.channel_type || o.kind || ''),
      description: String(o.description || ''),
      testable: o.testable !== false,
      enabled: (o.enabled === undefined || o.enabled === null) ? undefined : !!o.enabled,
      fields,
    };
  });
}

function typeBadge(ch) {
  const key = (ch.type || ch.id || '').toLowerCase();
  const label = TYPE_LABELS[key] || ch.type || '通道';
  return `<span class="badge">${escapeHtml(label)}</span>`;
}

/* ---------------- 页面 ---------------- */
export async function render(container, ctx) {
  let disposed = false;
  const ctrl = new AbortController();
  const signal = ctrl.signal;
  let channels = [];
  let keyword = '';

  ctx.setHeader({ title: '通道管理', subtitle: '' });
  container.innerHTML = `<div class="page-pad" id="chn-root">
    <div class="row" style="gap:8px;margin-bottom:10px">
      <input class="input" id="chn-search" type="search" placeholder="搜索通道名称 / 类型"
        style="flex:1 1 0;min-width:0" aria-label="搜索通道">
      <button type="button" class="btn btn-primary" id="chn-new" style="flex:0 0 auto;min-height:44px">
        ${icon('plus', 16)} 新增
      </button>
    </div>
    <div id="chn-body">${loadingHtml('正在加载通道列表...')}</div>
  </div>`;

  const root = container.querySelector('#chn-root');
  const body = root.querySelector('#chn-body');
  const searchEl = root.querySelector('#chn-search');

  /* ---------- 渲染 ---------- */
  function applyFilter() {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return channels;
    return channels.filter((c) =>
      c.name.toLowerCase().includes(kw) || c.id.toLowerCase().includes(kw)
      || c.type.toLowerCase().includes(kw));
  }

  function channelCard(c) {
    const configured = c.fields.filter((f) => f.has_value).length;
    const hasSecret = c.fields.some((f) => f.secret);
    const summary = c.fields.length
      ? `已配置 ${configured}/${c.fields.length} 项${hasSecret ? ' · 含密钥项' : ''}`
      : '暂无字段定义';
    const switchHtml = c.enabled === undefined ? '' : `
      <div class="row row-between" style="align-items:center;margin-top:8px">
        <span class="field-label" style="margin:0">启用</span>
        <label class="switch"><input type="checkbox" data-act="toggle-enabled" ${c.enabled ? 'checked' : ''} aria-label="启用通道"><span class="slider"></span></label>
      </div>`;
    return `<div class="card" data-id="${escapeHtml(c.id)}">
      <div class="row row-between" style="align-items:flex-start;gap:8px">
        <div style="min-width:0;flex:1 1 auto">
          <div class="card-title truncate">${escapeHtml(c.name)} ${typeBadge(c)}</div>
          <div class="card-sub truncate">${c.description ? escapeHtml(c.description) : escapeHtml(c.id)}</div>
        </div>
        <span class="badge ${configured === 0 ? 'badge-err' : (configured === c.fields.length ? 'badge-ok' : 'badge-warn')}">${escapeHtml(summary)}</span>
      </div>
      ${switchHtml}
      <div class="row" style="gap:8px;margin-top:10px;align-items:center;flex-wrap:wrap">
        ${c.testable ? `<button type="button" class="btn btn-sm" data-act="test" style="min-height:44px">${icon('wifi', 16)} 测试</button>` : ''}
        <button type="button" class="btn btn-sm" data-act="edit" style="min-height:44px">${icon('edit', 16)} 配置</button>
        <button type="button" class="btn btn-sm btn-danger" data-act="del" style="min-height:44px">${icon('trash', 16)} 删除</button>
        <span class="text-muted" data-role="test-out" style="min-width:0;flex:1 1 100%;font-size:12px;overflow-wrap:anywhere"></span>
      </div>
    </div>`;
  }

  function renderList() {
    if (disposed) return;
    const list = applyFilter();
    if (!channels.length) {
      body.innerHTML = emptyHtml('暂无通道', '上游未返回任何通道定义');
      return;
    }
    body.innerHTML = list.length
      ? list.map(channelCard).join('')
      : emptyHtml('没有匹配的通道', '换个关键词试试');
  }

  /* ---------- 加载 ---------- */
  async function load() {
    body.innerHTML = loadingHtml('正在加载通道列表...');
    try {
      const data = await apiFetch('/api/channels', { signal });
      channels = normalizeChannels(data);
      renderList();
      ctx.setHeader({ title: '通道管理', subtitle: channels.length ? `${channels.length} 个通道` : '' });
    } catch (err) {
      if (disposed) return;
      if (err && err.cancelled) return;
      body.innerHTML = errorHtml(err?.message || String(err), 'chn-retry');
      const btn = body.querySelector('#chn-retry');
      if (btn) btn.addEventListener('click', () => { if (!disposed) load(); });
    }
  }

  /* ---------- 启用开关 ---------- */
  async function setEnabled(c, on) {
    try {
      try {
        await apiFetch(`/api/channels/${encodeURIComponent(c.id)}`, { method: 'PUT', body: { enabled: on }, signal });
      } catch (e) {
        if (e?.cancelled) throw e;
        if (NOT_FOUND(e)) {
          await apiFetch('/api/channels', { method: 'PUT', body: { id: c.id, enabled: on }, signal });
        } else throw e;
      }
      c.enabled = on;
      toast(on ? `已启用「${c.name}」` : `已停用「${c.name}」`, 'success');
    } catch (e) {
      if (disposed || e?.cancelled) return;
      toast(NOT_FOUND(e) ? `上游暂不支持修改启用状态 (${e.status})` : (e?.message || '操作失败'), 'error');
      // 失败回滚 UI
      const card = body.querySelector(`[data-id="${CSS.escape(c.id)}"]`);
      const input = card?.querySelector('[data-act="toggle-enabled"]');
      if (input) input.checked = !on;
    }
  }

  /* ---------- 测试 ---------- */
  async function testChannel(c, outEl) {
    outEl.textContent = '测试中...';
    outEl.className = 'text-muted';
    const fields = c.fields.map((f) => ({ name: f.name, ...(f.value ? { value: f.value } : {}) }));
    try {
      let res;
      try {
        res = await apiFetch(`/api/channels/${encodeURIComponent(c.id)}/test`, { method: 'POST', body: { fields }, signal });
      } catch (e) {
        if (NOT_FOUND(e)) {
          res = await apiFetch('/api/channels/test', { method: 'POST', body: { profile_id: c.id, fields }, signal });
        } else throw e;
      }
      if (disposed) return;
      const ok = res?.ok !== false && !res?.error;
      const msg = String(res?.message || res?.msg || (ok ? '连接正常' : '连接失败'));
      outEl.textContent = `${ok ? '✓' : '✗'} ${msg}`;
      outEl.className = ok ? 'text-ok' : 'text-err';
      toast(ok ? `「${c.name}」测试通过` : `测试失败：${msg}`, ok ? 'success' : 'error');
    } catch (e) {
      if (disposed || e?.cancelled) return;
      outEl.textContent = '';
      outEl.className = 'text-muted';
      toast(`测试接口不可用：${e?.message || e}`, 'warn');
    }
  }

  /* ---------- 配置（编辑）Sheet ---------- */
  function openConfig(c) {
    const fieldHtml = c.fields.length ? c.fields.map((f) => {
      if (f.secret) {
        return `<div class="field">
          <label class="field-label" for="chf-${escapeHtml(f.name)}">${escapeHtml(f.label || f.name)} ${icon('lock', 12)}</label>
          <div class="row" style="gap:8px">
            <input class="input" id="chf-${escapeHtml(f.name)}" data-field="${escapeHtml(f.name)}" data-secret="1" type="password" value=""
              style="flex:1 1 0;min-width:0" placeholder="${f.has_value ? '已配置 · 留空则保持不变' : escapeHtml(f.placeholder || '未配置')}" autocomplete="new-password">
            <button type="button" class="icon-btn chf-toggle" data-target="chf-${escapeHtml(f.name)}" aria-label="显示/隐藏" style="flex:0 0 auto;min-width:44px;min-height:44px">${icon('search', 16)}</button>
          </div>
        </div>`;
      }
      return `<div class="field">
        <label class="field-label" for="chf-${escapeHtml(f.name)}">${escapeHtml(f.label || f.name)}</label>
        <input class="input" id="chf-${escapeHtml(f.name)}" data-field="${escapeHtml(f.name)}" type="text"
          value="${escapeHtml(f.value)}" placeholder="${escapeHtml(f.placeholder || '')}" autocomplete="off">
        ${f.has_value ? '' : '<div class="field-hint">未配置</div>'}
      </div>`;
    }).join('') : `<div class="field-hint">上游未定义该通道的可编辑字段，可用下方 JSON 编辑器直接提交。</div>`;

    const html = `
      ${fieldHtml}
      <div class="field">
        <label class="field-label" for="ch-json">JSON 编辑（可选，覆盖上方字段）</label>
        <textarea class="textarea" id="ch-json" rows="6" spellcheck="false" style="width:100%;font-family:monospace;font-size:16px" placeholder='{"token": "..."}'></textarea>
        <div class="field-hint">留空则使用上方结构化字段</div>
      </div>
      <div class="row" style="gap:8px;margin-top:16px">
        <button type="button" class="btn btn-ghost" data-act="cancel" style="flex:1 1 0;min-height:44px">取消</button>
        <button type="button" class="btn btn-primary" data-act="save" style="flex:1 1 0;min-height:44px">${icon('save', 16)} 保存</button>
      </div>`;

    openSheet({
      title: `配置 · ${c.name}`,
      html,
      onMount(bodyEl, close) {
        bodyEl.querySelectorAll('.chf-toggle').forEach((btn) => {
          btn.addEventListener('click', () => {
            const el = bodyEl.querySelector(`#${btn.dataset.target}`);
            if (el) el.type = el.type === 'password' ? 'text' : 'password';
          });
        });
        bodyEl.addEventListener('click', async (ev) => {
          const btn = ev.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'cancel') { close(); return; }
          if (act !== 'save') return;

          const jsonRaw = String(bodyEl.querySelector('#ch-json').value || '').trim();
          let payload;
          if (jsonRaw) {
            try {
              payload = JSON.parse(jsonRaw);
            } catch (_) {
              toast('JSON 解析失败，请检查格式', 'warn');
              return;
            }
          } else {
            const fields = [];
            bodyEl.querySelectorAll('[data-field]').forEach((el) => {
              const name = el.dataset.field;
              const v = el.value;
              if (el.dataset.secret) {
                if (v) fields.push({ name, value: v }); // 留空 = 不修改
              } else {
                fields.push({ name, value: v });
              }
            });
            payload = { fields };
          }

          btn.disabled = true;
          try {
            try {
              await apiFetch(`/api/channels/${encodeURIComponent(c.id)}`, { method: 'PUT', body: payload, signal });
            } catch (e) {
              if (e?.cancelled) throw e;
              if (NOT_FOUND(e)) {
                await apiFetch('/api/channels', { method: 'PUT', body: { id: c.id, ...payload }, signal });
              } else throw e;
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

  /* ---------- 新增 Sheet ---------- */
  function openAdd() {
    const typeOptions = Object.entries(TYPE_LABELS)
      .map(([k, v]) => `<option value="${escapeHtml(k)}">${escapeHtml(v)}</option>`).join('');
    const html = `
      <div class="field">
        <label class="field-label" for="chn-type">通道类型</label>
        <select class="input" id="chn-type">${typeOptions}<option value="custom">自定义</option></select>
      </div>
      <div class="field">
        <label class="field-label" for="chn-name">通道 ID / 名称</label>
        <input class="input" id="chn-name" type="text" placeholder="如 telegram-main" autocomplete="off">
      </div>
      <div class="field">
        <label class="field-label" for="chn-config">JSON 配置</label>
        <textarea class="textarea" id="chn-config" rows="7" spellcheck="false" style="width:100%;font-family:monospace;font-size:16px" placeholder='{"bot_token": "...", "allowed_users": ["..."]}'></textarea>
        <div class="field-hint">按所选类型的字段要求填写；提交前会做 JSON 校验</div>
      </div>
      <div class="row" style="gap:8px;margin-top:16px">
        <button type="button" class="btn btn-ghost" data-act="cancel" style="flex:1 1 0;min-height:44px">取消</button>
        <button type="button" class="btn btn-primary" data-act="save" style="flex:1 1 0;min-height:44px">${icon('plus', 16)} 创建</button>
      </div>`;

    openSheet({
      title: '新增通道',
      html,
      onMount(bodyEl, close) {
        bodyEl.addEventListener('click', async (ev) => {
          const btn = ev.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'cancel') { close(); return; }
          if (act !== 'save') return;
          const type = String(bodyEl.querySelector('#chn-type').value || 'custom');
          const name = String(bodyEl.querySelector('#chn-name').value || '').trim();
          const raw = String(bodyEl.querySelector('#chn-config').value || '').trim();
          if (!name) { toast('请填写通道 ID / 名称', 'warn'); return; }
          let config = {};
          if (raw) {
            try { config = JSON.parse(raw); }
            catch (_) { toast('JSON 解析失败，请检查格式', 'warn'); return; }
          }
          const payload = { id: name, name, type, fields: [], config };
          btn.disabled = true;
          try {
            await apiFetch('/api/channels', { method: 'POST', body: payload, signal });
            close();
            toast('已创建', 'success');
            await load();
          } catch (e) {
            btn.disabled = false;
            if (disposed || e?.cancelled) return;
            toast(NOT_FOUND(e) ? `上游暂不支持新增通道 (${e.status})` : (e?.message || '创建失败'), 'error');
          }
        });
      },
    });
  }

  /* ---------- 删除 ---------- */
  async function removeChannel(c) {
    const ok = await confirmSheet({
      title: '删除通道',
      message: `确定删除通道「${c.name}」(${c.id}) 吗？相关消息推送将立即中断。`,
      confirmText: '删除', danger: true,
    });
    if (!ok || disposed) return;
    try {
      await apiFetch(`/api/channels/${encodeURIComponent(c.id)}`, { method: 'DELETE', signal });
      toast('已删除', 'success');
      await load();
    } catch (e) {
      if (disposed || e?.cancelled) return;
      toast(NOT_FOUND(e) ? `上游暂不支持删除通道 (${e.status})` : (e?.message || '删除失败'), 'error');
    }
  }

  /* ---------- 事件绑定 ---------- */
  searchEl.addEventListener('input', () => { keyword = searchEl.value; renderList(); });
  root.querySelector('#chn-new').addEventListener('click', () => openAdd());
  container.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn || !root.contains(btn)) return;
    const card = btn.closest('[data-id]');
    if (!card) return;
    const c = channels.find((x) => x.id === card.dataset.id);
    if (!c) return;
    const act = btn.dataset.act;
    if (act === 'test') runOnce(`test:${c.id}`, () => testChannel(c, card.querySelector('[data-role="test-out"]')));
    else if (act === 'edit') openConfig(c);
    else if (act === 'del') runOnce(`del:${c.id}`, () => removeChannel(c));
  });
  container.addEventListener('change', (ev) => {
    const input = ev.target.closest('[data-act="toggle-enabled"]');
    if (!input) return;
    const card = input.closest('[data-id]');
    if (!card) return;
    const c = channels.find((x) => x.id === card.dataset.id);
    if (c) runOnce(`toggle:${c.id}`, () => setEnabled(c, input.checked));
  });

  await load();
  return function cleanup() {
    disposed = true;
    ctrl.abort();
    closeSheet();
  };
}

export default { render };