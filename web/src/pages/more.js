/* pages/more.js — 「更多」功能枢纽
 * 代理健康条（GET /healthz 带耗时）+ 分组入口 + 主题/缓存快捷操作。
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import { escapeHtml, toast } from '../core/ui.js';
import { navigate } from '../core/router.js';
import { getTheme, toggleTheme, PALETTES, getPalette, setPalette } from '../core/theme.js';

/* 入口分组（path 为 router 格式，navigate() 自动补 #） */
const GROUPS = [
  {
    title: 'AI 与配置',
    items: [
      { label: '模型配置', desc: '模型接入与默认模型', path: '/models', ic: 'models' },
      { label: '密钥库', desc: 'API 密钥与凭据', path: '/keychain', ic: 'keychain' },
      { label: '消息通道', desc: '通道连通状态', path: '/channels', ic: 'channels' },
      { label: '记忆库', desc: '记忆文件与 SOP', path: '/memory', ic: 'file' },
    ],
  },
  {
    title: '运维与审计',
    items: [
      { label: '服务管理', desc: '服务启停与状态', path: '/ops/services', ic: 'services' },
      { label: '实时日志', desc: '服务日志流', path: '/ops/logs', ic: 'logs' },
      { label: '目标管理', desc: '目标模式任务', path: '/ops/goals', ic: 'goals' },
      { label: '定时任务', desc: 'Cron 与计划作业', path: '/ops/tasks', ic: 'tasks' },
      { label: '用量统计', desc: 'Token 与会话用量', path: '/usage', ic: 'usage' },
    ],
  },
  {
    title: '系统与扩展',
    items: [
      { label: '插件管理', desc: '安装、启用与卸载插件', path: '/plugins', ic: 'branch' },
      { label: '检查更新', desc: '版本对比与系统更新', path: '/updates', ic: 'download' },
      { label: '系统设置', desc: '主题、安全与上游设置', path: '/settings', ic: 'sliders' },
    ],
  },
];

/* ---------------- 健康条 ---------------- */
function isAbort(err) {
  return !err || err.cancelled === true || err.name === 'AbortError';
}

function dotHtml(ok) {
  const color = ok ? '#22c55e' : '#ef4444';
  return `<span style="width:9px;height:9px;border-radius:50%;background:${color};flex:none;display:inline-block"></span>`;
}

async function loadHealth(box, ac) {
  box.innerHTML = `<div class="row" style="gap:8px;align-items:center">
    <span class="spinner" aria-hidden="true"></span>
    <span class="text-muted" style="font-size:12px">正在探测代理…</span>
  </div>`;
  const t0 = performance.now();
  try {
    const d = await apiFetch('/healthz', { signal: ac.signal });
    const ms = Math.round(performance.now() - t0);
    const okUp = Boolean(d && d.upstream_ok === true);
    const ver = d && (d.version || d.proxy) ? ` · v${d.version || d.proxy}` : '';
    const authBadge = d && d.auth_enabled
      ? '<span class="badge badge-muted" style="margin-left:6px">鉴权开</span>' : '';
    box.innerHTML = `
      <div class="row row-between" style="gap:8px;align-items:center">
        <div class="row" style="gap:8px;align-items:center;min-width:0">
          ${dotHtml(okUp)}
          <strong style="font-size:13px" class="truncate">${escapeHtml(okUp ? '上游已连接' : '上游未连接')}${escapeHtml(ver)}</strong>
          ${authBadge}
        </div>
        <div class="row" style="gap:6px;align-items:center;flex:none">
          <span class="text-muted" style="font-size:11px">${ms} ms</span>
          <button type="button" class="icon-btn" data-act="health-retry" aria-label="重新探测">${icon('refresh', 15)}</button>
        </div>
      </div>`;
  } catch (err) {
    if (isAbort(err)) return;
    const msg = err && err.message ? err.message : String(err);
    box.innerHTML = `
      <div class="row row-between" style="gap:8px;align-items:center">
        <div class="row" style="gap:8px;align-items:center;min-width:0">
          ${dotHtml(false)}
          <strong style="font-size:13px" class="truncate">健康检查失败</strong>
          <span class="text-muted truncate" style="font-size:11px">${escapeHtml(msg)}</span>
        </div>
        <button type="button" class="icon-btn" data-act="health-retry" aria-label="重新探测">${icon('refresh', 15)}</button>
      </div>`;
  }
}

/* ---------------- 分组入口 ---------------- */
function groupHtml(g) {
  return `<div class="section-title">${escapeHtml(g.title)}</div>
    <div class="card" style="padding:0;overflow:hidden;margin-bottom:4px">
      ${g.items.map((it) => `
        <div class="list-item" data-path="${escapeHtml(it.path)}" role="button" tabindex="0" style="cursor:pointer">
          <span class="li-icon">${icon(it.ic, 18)}</span>
          <div class="li-main" style="min-width:0;flex:1">
            <div class="li-title truncate">${escapeHtml(it.label)}</div>
            <div class="li-desc truncate">${escapeHtml(it.desc)}</div>
          </div>
          <span class="li-chevron text-muted">${icon('more', 16)}</span>
        </div>`).join('')}
    </div>`;
}

/* ---------------- 页面渲染 ---------------- */
export async function render(container, ctx) {
  ctx.setHeader({ title: '更多', subtitle: 'More' });
  const ac = new AbortController();

  container.innerHTML = `
    <div class="page-pad">
      <div id="more-security-warn" style="margin-bottom:4px"></div>
      <div class="card" id="more-install" style="display:none;margin-bottom:4px;padding:14px">
        <div class="li-title" style="font-size:14px">安装到主屏幕 (PWA)</div>
        <div class="text-muted" style="font-size:12px;margin-top:4px">将 GA Admin 添加到主屏幕，获得全屏近似原生体验</div>
        <button type="button" class="btn btn-primary" id="more-install-btn" style="margin-top:10px;min-height:44px;width:100%">立即安装</button>
      </div>
      <div class="card" id="more-health" style="margin-bottom:4px">
        <span class="text-muted" style="font-size:12px">加载健康状态...</span>
      </div>
      <div id="more-groups">${GROUPS.map(groupHtml).join('')}</div>
      <div class="section-title">快捷操作</div>
      <div class="card">
        <div class="row row-between" style="gap:8px;align-items:center">
          <div style="min-width:0">
            <div class="li-title" style="font-size:13px">外观主题</div>
            <div class="text-muted" style="font-size:11px" id="more-theme-desc">当前：深色</div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" id="more-theme-toggle" style="flex:none"></button>
        </div>
        <div class="palette-section">
          <div class="row row-between" style="gap:8px;align-items:center;margin-bottom:8px">
            <div class="li-title" style="font-size:13px">配色风格</div>
            <div class="text-muted" style="font-size:11px" id="more-palette-desc"></div>
          </div>
          <div class="palette-grid" id="more-palette-grid" role="radiogroup" aria-label="配色风格">
            ${PALETTES.map((p) => `
              <button type="button" class="palette-card" data-palette-id="${escapeHtml(p.id)}" role="radio" aria-checked="false">
                <div class="palette-card-top">
                  <span class="palette-swatches" aria-hidden="true">
                    ${p.swatches.map((c) => `<span class="palette-dot" style="background:${c}"></span>`).join('')}
                  </span>
                  <span class="palette-check" aria-hidden="true">${icon('check', 12)}</span>
                </div>
                <div class="palette-name">${escapeHtml(p.label)}</div>
                <div class="palette-desc">${escapeHtml(p.desc)}</div>
              </button>`).join('')}
          </div>
        </div>
        <div class="row row-between" style="gap:8px;align-items:center;margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">
          <div style="min-width:0">
            <div class="li-title" style="font-size:13px">离线缓存</div>
            <div class="text-muted" style="font-size:11px">清除 PWA 缓存并强制重新加载</div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" id="more-cache-clear" style="flex:none">${icon('trash', 14)} 清缓存</button>
        </div>
      </div>
      <div class="text-muted" style="font-size:11px;text-align:center;margin-top:14px">GA Admin Mobile · PWA</div>
    </div>`;

  const healthBox = container.querySelector('#more-health');
  loadHealth(healthBox, ac);

  /* 主题切换 + 配色风格选择 */
  const themeBtn = container.querySelector('#more-theme-toggle');
  const themeDesc = container.querySelector('#more-theme-desc');
  const paletteDesc = container.querySelector('#more-palette-desc');
  const paletteGrid = container.querySelector('#more-palette-grid');
  const syncThemeUI = () => {
    const cur = getTheme();
    themeDesc.textContent = `当前：${cur === 'light' ? '浅色' : '深色'}`;
    themeBtn.innerHTML = cur === 'light'
      ? `${icon('moon', 14)} 切换深色`
      : `${icon('sun', 14)} 切换浅色`;
  };
  const syncPaletteUI = () => {
    const curId = getPalette();
    const curMeta = PALETTES.find((p) => p.id === curId) || PALETTES[0];
    if (paletteDesc && curMeta) paletteDesc.textContent = `当前：${curMeta.label}`;
    if (paletteGrid) {
      paletteGrid.querySelectorAll('.palette-card').forEach((btn) => {
        const active = btn.dataset.paletteId === curId;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    }
  };
  syncThemeUI();
  syncPaletteUI();
  const onThemeToggle = () => {
    const next = toggleTheme();
    syncThemeUI();
    toast(`已切换为${next === 'light' ? '浅色' : '深色'}主题`, 'success');
  };
  const onPaletteClick = (e) => {
    const btn = e.target.closest('.palette-card[data-palette-id]');
    if (!btn) return;
    const id = btn.dataset.paletteId;
    const applied = setPalette(id);
    syncPaletteUI();
    const meta = PALETTES.find((p) => p.id === applied);
    if (meta) toast(`已切换配色：${meta.label}`, 'success');
  };
  themeBtn.addEventListener('click', onThemeToggle);
  if (paletteGrid) paletteGrid.addEventListener('click', onPaletteClick);
  window.addEventListener('ga-theme-change', syncThemeUI);
  window.addEventListener('ga-palette-change', syncPaletteUI);

  /* 清缓存并强制刷新 */
  const onCacheClear = async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      toast('离线缓存已清除，正在重新加载...', 'success');
      setTimeout(() => location.reload(), 400);
    } catch (e) {
      toast(`清除缓存失败：${e && e.message ? e.message : e}`, 'error');
    }
  };
  container.querySelector('#more-cache-clear').addEventListener('click', onCacheClear);

  /* 入口跳转 + 健康重探（事件委托） */
  const onClick = (e) => {
    if (e.target.closest('[data-act="health-retry"]')) { loadHealth(healthBox, ac); return; }
    const item = e.target.closest('.list-item[data-path]');
    if (item) navigate(item.dataset.path);
  };
  container.addEventListener('click', onClick);

  /* ---------------- PWA 安装提示卡片 ---------------- */
  const installCard = container.querySelector('#more-install');
  const installBtn = container.querySelector('#more-install-btn');
  const showInstallCard = () => {
    if (window.__gaDeferredInstallPrompt) installCard.style.display = '';
  };
  const onInstallAvailable = () => showInstallCard();
  window.addEventListener('ga-install-available', onInstallAvailable);
  showInstallCard(); // 事件可能早于本页渲染，主动检查一次
  installBtn.addEventListener('click', async () => {
    const dp = window.__gaDeferredInstallPrompt;
    if (!dp) return;
    try {
      dp.prompt();
      const choice = await dp.userChoice;
      toast(choice?.outcome === 'accepted' ? '已开始安装' : '已取消安装', 'success');
    } catch { /* 用户关闭或浏览器不支持，静默 */ }
    window.__gaDeferredInstallPrompt = null; // 完成后清空
    installCard.style.display = 'none';
  });

  /* ---------------- 安全提示条（/api/mobile-auth/status，失败静默） ---------------- */
  const warnBox = container.querySelector('#more-security-warn');
  apiFetch('/api/mobile-auth/status', { signal: ac.signal })
    .then((st) => {
      if (ac.signal.aborted) return;
      if (st && st.security_warning === true) {
        const text = st.security_message || st.security_warning_text || st.warning ||
          '当前未设访问令牌且监听 0.0.0.0，建议设置 GA_MOBILE_TOKEN 或配合 Tailscale 限制访问。';
        warnBox.innerHTML = `<div class="security-warn-banner" role="alert">
          <strong>⚠ 安全提示</strong><br/>${escapeHtml(text)}
        </div>`;
      }
    })
    .catch(() => { /* 静默降级 */ });

  return () => {
    ac.abort();
    container.removeEventListener('click', onClick);
    window.removeEventListener('ga-install-available', onInstallAvailable);
    window.removeEventListener('ga-theme-change', syncThemeUI);
    window.removeEventListener('ga-palette-change', syncPaletteUI);
  };
}