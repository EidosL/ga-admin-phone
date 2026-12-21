/* ===================================================================
 * pages/settings.js — 系统设置（对接 /api/config, /api/autostart/status, /api/mobile-auth/status）
 * 主题读写统一经 core/theme.js（THEME_KEY = 'ga-mobile-theme' 唯一来源），
 * 已移除本页原有的本地主题键重复实现。
 * =================================================================== */
import { apiFetch, setMobileToken } from '../core/api.js';
import { icon } from '../core/icons.js';
import { escapeHtml, toast, loadingHtml, errorHtml } from '../core/ui.js';
import { getTheme, applyTheme } from '../core/theme.js';

const SECURITY_WARN_DEFAULT = '当前未设访问令牌且监听 0.0.0.0，建议设置 GA_MOBILE_TOKEN 或配合 Tailscale 限制访问。';

/** 橙色安全提示条（.security-warn-banner；样式完全由 app.css 控制暗/亮主题） */
function securityWarnHtml(text) {
  return `<div class="security-warn-banner" role="alert">
    <strong>⚠ 安全提示</strong><br/>${escapeHtml(text || SECURITY_WARN_DEFAULT)}
  </div>`;
}

/** 多实例只读卡片：兼容数组 / 对象字典 / 简单键值三种形态 */
function instancesCardHtml(instances) {
  let list = [];
  if (Array.isArray(instances)) list = instances;
  else if (instances && typeof instances === 'object') {
    list = Object.entries(instances).map(([k, v]) =>
      (v && typeof v === 'object' ? { name: k, ...v } : { name: k, info: v }));
  }
  if (!list.length) return '';
  const rows = list.map((inst) => {
    if (inst && typeof inst === 'object') {
      const name = inst.name ?? inst.id ?? '(未命名)';
      const bits = [];
      if (inst.port != null) bits.push(`端口 ${inst.port}`);
      if (inst.listen != null) bits.push(String(inst.listen));
      if (inst.status != null || inst.state != null) bits.push(String(inst.status ?? inst.state));
      if (inst.running === true) bits.push('运行中');
      if (inst.pid != null) bits.push(`PID ${inst.pid}`);
      if (inst.info != null) bits.push(String(inst.info));
      return `<div class="list-item" style="cursor:default;">
        <div class="li-main" style="min-width:0;flex:1;">
          <div class="li-title truncate">${escapeHtml(String(name))}</div>
          ${bits.length ? `<div class="li-desc truncate">${escapeHtml(bits.join(' · '))}</div>` : ''}
        </div>
      </div>`;
    }
    return `<div class="list-item" style="cursor:default;">
      <div class="li-main" style="min-width:0;flex:1;">
        <div class="li-title truncate">${escapeHtml(String(inst))}</div>
      </div>
    </div>`;
  });
  return `<div class="card" style="padding:14px;display:flex;flex-direction:column;gap:6px;">
    <div style="font-weight:600;font-size:15px;">实例列表 <span class="muted" style="font-size:11px;font-weight:400;">（只读）</span></div>
    ${rows.join('')}
  </div>`;
}

/** 可编辑数值输入框（内联样式兜底，min-height 44px 触控友好） */
function numFieldHtml(id, label, value) {
  return `<label style="display:flex;flex-direction:column;gap:4px;font-size:12.5px;">
    <span class="muted">${escapeHtml(label)}</span>
    <input type="number" id="${id}" min="0" step="1" value="${escapeHtml(String(value ?? ''))}"
      style="min-height:44px;padding:8px 10px;border-radius:10px;border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;font-size:16px;" />
  </label>`;
}

export function render(container, ctx) {
  let destroyed = false;
  /* R21-P1-5: 页面级 AbortController——切页 cleanup 时取消在途读取请求 */
  const ac = new AbortController();

  ctx.setHeader({
    title: '系统设置',
    subtitle: '配置与移动端安全',
    rightHtml: '<button type="button" class="icon-btn" id="set-refresh" aria-label="刷新">' + icon('refresh', 18) + '</button>',
  });

  container.innerHTML = `<div class="page-pad" id="set-body" style="display:flex;flex-direction:column;gap:12px;">${loadingHtml('加载设置...')}</div>`;
  const bodyEl = container.querySelector('#set-body');

  async function loadAll() {
    if (destroyed) return;
    bodyEl.innerHTML = loadingHtml('加载设置...');
    // 并发请求；/api/mobile-auth/status 失败静默降级，不阻塞整页
    const [cfgRes, autoRes, authRes] = await Promise.allSettled([
      apiFetch('/api/config', { signal: ac.signal }),
      apiFetch('/api/autostart/status', { signal: ac.signal }),
      apiFetch('/api/mobile-auth/status', { signal: ac.signal }),
    ]);
    /* R21-P1-5: 切页取消后静默返回——不弹"加载失败"、不写已卸载 DOM */
    if (destroyed || ac.signal.aborted) return;

    const allFailed = cfgRes.status === 'rejected' && autoRes.status === 'rejected' && authRes.status === 'rejected';
    if (allFailed) {
      bodyEl.innerHTML = errorHtml('加载系统设置失败: ' + (cfgRes.reason?.message || String(cfgRes.reason || '')), 'set-retry');
      bodyEl.querySelector('#set-retry')?.addEventListener('click', loadAll);
      return;
    }

    const cfg = cfgRes.status === 'fulfilled' ? (cfgRes.value || {}) : null;
    const autoSt = autoRes.status === 'fulfilled' ? (autoRes.value || {}) : null;
    const authSt = authRes.status === 'fulfilled' ? (authRes.value || {}) : null;
    const curTheme = getTheme();

    // 表单初始值：保存时只提交与初始值不同的字段
    const initialValues = {
      log_tail_lines: cfg?.log_tail_lines,
      buffer_lines: cfg?.buffer_lines,
    };

    bodyEl.innerHTML = `
      ${authSt?.security_warning === true ? securityWarnHtml(authSt.security_message || authSt.security_warning_text || authSt.warning || '') : ''}

      <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:10px;">
        <div style="font-weight:600;font-size:15px;">外观主题</div>
        <div class="row" style="gap:8px;">
          <button type="button" class="btn ${curTheme === 'dark' ? 'btn-primary' : 'btn-ghost'}" data-theme-set="dark" style="flex:1;min-height:44px;">深色模式</button>
          <button type="button" class="btn ${curTheme === 'light' ? 'btn-primary' : 'btn-ghost'}" data-theme-set="light" style="flex:1;min-height:44px;">浅色模式</button>
        </div>
      </div>

      ${cfg
        ? instancesCardHtml(cfg.instances)
        : `<div class="card" style="padding:14px;"><div class="muted" style="font-size:12px;">配置接口不可用：${escapeHtml(String(cfgRes.reason?.message || ''))}</div></div>`}

      <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:6px;">
        <div class="row" style="justify-content:space-between;align-items:center;">
          <span style="font-weight:600;font-size:15px;">移动端访问鉴权</span>
          <span class="badge ${authSt?.auth_enabled ? 'badge-ok' : 'badge-warn'}">${authSt ? (authSt.auth_enabled ? '已开启 Token 保护' : '局域网免密模式') : '状态未知'}</span>
        </div>
        <div class="muted" style="font-size:12px;">
          ${authSt ? `状态: ${authSt.authenticated ? '已认证' : '未认证'} · ` : '鉴权状态接口不可用（已静默降级）。'}如需开启外网鉴权，请设置环境变量 <code>GA_MOBILE_TOKEN</code> 并重启反代。
        </div>
        ${authSt?.auth_enabled ? '<button type="button" class="btn btn-danger" id="set-logout" style="margin-top:6px;min-height:44px;">退出登录</button>' : ''}
      </div>

      <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:6px;">
        <div class="row" style="justify-content:space-between;align-items:center;">
          <span style="font-weight:600;font-size:15px;">Windows 开机自启</span>
          <span class="badge ${autoSt?.enabled ? 'badge-ok' : ''}">${autoSt ? (autoSt.enabled ? '已启用' : '未启用') : '状态未知'}</span>
        </div>
        <div class="muted" style="font-size:12px;word-break:break-all;">
          方式: ${escapeHtml(autoSt?.method || '-')} · 目标: ${escapeHtml(autoSt?.target || '-')}
        </div>
      </div>

      <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:6px;">
        <div style="font-weight:600;font-size:15px;">核心路径与网络</div>
        <div class="muted" style="font-size:12px;line-height:1.7;word-break:break-all;">
          GA 根目录: <code>${escapeHtml(cfg?.ga_root || '-')}</code><br/>
          Python 解释器: <code>${escapeHtml(cfg?.effective_python || cfg?.python_path || '-')}</code><br/>
          数据目录: <code>${escapeHtml(cfg?.chat_data_dir || '-')}</code><br/>
          代理模式: <code>${escapeHtml(cfg?.proxy_mode || 'system')}</code> ${cfg?.http_proxy ? '(' + escapeHtml(cfg.http_proxy) + ')' : ''}
        </div>
      </div>

      ${cfg ? `<div class="card" style="padding:14px;display:flex;flex-direction:column;gap:10px;">
        <div style="font-weight:600;font-size:15px;">日志与缓冲参数</div>
        <div class="muted" style="font-size:12px;">仅提交修改过的数值字段；GA 根目录 / Python 路径等关键配置不在此处修改。</div>
        ${numFieldHtml('cfg-log-tail', 'log_tail_lines（日志尾随行数）', cfg?.log_tail_lines)}
        ${numFieldHtml('cfg-buffer', 'buffer_lines（缓冲行数）', cfg?.buffer_lines)}
        <button type="button" class="btn btn-primary" id="cfg-save" style="min-height:44px;">保存修改</button>
      </div>` : ''}
    `;

    /* 主题切换：统一走 core/theme.js */
    bodyEl.querySelectorAll('[data-theme-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = applyTheme(btn.dataset.themeSet);
        toast('已切换为' + (t === 'dark' ? '深色' : '浅色') + '主题', 'success');
        bodyEl.querySelectorAll('[data-theme-set]').forEach((b) => {
          b.className = `btn ${b.dataset.themeSet === t ? 'btn-primary' : 'btn-ghost'}`;
          b.style.flex = '1';
          b.style.minHeight = '44px';
        });
      });
    });

    /* 配置表单：只提交用户修改过的数值字段 */
    const saveBtn = bodyEl.querySelector('#cfg-save');
    saveBtn?.addEventListener('click', async () => {
      const readNum = (id) => {
        const el = bodyEl.querySelector(id);
        if (!el) return undefined;
        const v = parseInt(el.value, 10);
        return Number.isFinite(v) && v >= 0 ? v : undefined;
      };
      const patch = {};
      const lt = readNum('#cfg-log-tail');
      const bl = readNum('#cfg-buffer');
      if (lt !== undefined && lt !== initialValues.log_tail_lines) patch.log_tail_lines = lt;
      if (bl !== undefined && bl !== initialValues.buffer_lines) patch.buffer_lines = bl;
      if (!Object.keys(patch).length) {
        toast('没有需要保存的修改', 'success');
        return;
      }
      saveBtn.disabled = true;
      try {
        await apiFetch('/api/config', { method: 'PUT', body: patch });
        toast('已保存: ' + Object.keys(patch).map((k) => `${k}=${patch[k]}`).join(', '), 'success');
        Object.assign(initialValues, patch);
      } catch (e) {
        toast('保存失败: ' + (e?.message || e), 'error');
      } finally {
        saveBtn.disabled = false;
      }
    });

    bodyEl.querySelector('#set-logout')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/mobile-auth/logout', { method: 'POST', body: {} });
        // 清除本地令牌；再补一发原生 fetch 兜底，确保服务端清除 HttpOnly ga_mobile_token Cookie（幂等，失败静默）
        setMobileToken('');
        await fetch('/api/mobile-auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
        toast('已退出登录', 'success');
        location.reload();
      } catch (e) {
        toast('退出失败: ' + e.message, 'error');
      }
    });
  }

  document.getElementById('set-refresh')?.addEventListener('click', loadAll);
  loadAll();
  return () => { destroyed = true; ac.abort(); };
}