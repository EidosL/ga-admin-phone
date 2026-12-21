/* ===================================================================
 * pages/updates.js — 版本与更新（对接 /api/version/info, /api/version/check, /api/ga/git-status）
 * =================================================================== */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import { escapeHtml, toast, loadingHtml, errorHtml } from '../core/ui.js';

export function render(container, ctx) {
  let destroyed = false;
  let loadSeq = 0;                 // loadAll 重入序号：过期响应直接丢弃
  const ctrl = new AbortController(); // 页面销毁时 abort 在途请求
  let gaUpdateOutput = '';         // GenericAgent 更新输出（跨刷新保留）
  let gaUpdating = false;          // 更新按钮防重入

  ctx.setHeader({
    title: '版本与更新',
    subtitle: 'ga-admin & GenericAgent',
    rightHtml: '<button type="button" class="icon-btn" id="upd-refresh" aria-label="刷新">' + icon('refresh', 18) + '</button>',
  });

  container.innerHTML = `
    <div class="page-pad" style="display:flex;flex-direction:column;gap:12px;">
      <div id="upd-body">${loadingHtml('加载版本信息...')}</div>
    </div>
  `;

  const bodyEl = container.querySelector('#upd-body');

  async function loadAll(checkRemote = false) {
    if (destroyed) return;
    const seq = ++loadSeq;
    bodyEl.innerHTML = loadingHtml('加载版本信息...');
    try {
      const [ver, git] = await Promise.all([
        apiFetch('/api/version/info', { signal: ctrl.signal }),
        apiFetch('/api/ga/git-status', { signal: ctrl.signal }),
      ]);
      let latest = null;
      if (checkRemote) {
        try { latest = await apiFetch('/api/version/check', { signal: ctrl.signal }); }
        catch (e) { if (!destroyed && seq === loadSeq) toast('远端检查失败: ' + e.message, 'error'); }
      }
      if (destroyed || seq !== loadSeq) return;

      const latestTag = latest?.latest?.tag_name || '';
      const hasNew = latestTag && latestTag !== ver?.version;

      bodyEl.innerHTML = `
        <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:8px;">
          <div class="row" style="justify-content:space-between;align-items:center;">
            <span style="font-weight:600;font-size:15px;">ga-admin 宿主</span>
            <span class="badge badge-ok">${escapeHtml(ver?.version || 'unknown')}</span>
          </div>
          <div class="muted" style="font-size:12px;line-height:1.6;">
            Commit: <code>${escapeHtml(ver?.commit || '-')}</code> · ${escapeHtml(ver?.runtime || '-')}<br/>
            平台: ${escapeHtml((ver?.goos || '') + '/' + (ver?.goarch || ''))} · 构建: ${escapeHtml(ver?.date || '-')}
          </div>
          ${latest ? `
            <div class="card" style="padding:10px;background:var(--bg-elev);font-size:12.5px;">
              远端最新: <strong>${escapeHtml(latestTag || '-')}</strong>
              ${hasNew ? ' <span class="badge badge-warn">有新版本</span>' : ' <span class="badge badge-ok">已是最新</span>'}
              ${latest?.latest?.html_url ? `<div style="margin-top:4px;"><a href="${escapeHtml(latest.latest.html_url)}" target="_blank" rel="noopener">查看 Release 说明 →</a></div>` : ''}
            </div>
          ` : ''}
          <button type="button" class="btn btn-primary" id="upd-check-btn">检查 GitHub 最新版本</button>
        </div>

        <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:8px;">
          <div class="row" style="justify-content:space-between;align-items:center;">
            <span style="font-weight:600;font-size:15px;">GenericAgent 仓库</span>
            <span class="badge ${git?.dirty ? 'badge-warn' : 'badge-ok'}">${git?.dirty ? '有本地改动' : '工作区干净'}</span>
          </div>
          <div class="muted" style="font-size:12px;line-height:1.6;word-break:break-all;">
            分支: <code>${escapeHtml(git?.branch || '-')}</code> · Commit: <code>${escapeHtml(git?.commit || '-')}</code><br/>
            路径: ${escapeHtml(git?.root || '-')}
          </div>
          ${git?.status ? `<pre style="margin:0;white-space:pre-wrap;word-break:break-word;font-size:11.5px;background:var(--bg-elev);padding:8px;border-radius:8px;max-height:220px;overflow:auto;">${escapeHtml(git.status)}</pre>` : ''}
          ${gaUpdateOutput ? `<pre class="log-view" style="margin:0;white-space:pre-wrap;word-break:break-word;font-size:11.5px;max-height:220px;overflow:auto;">${escapeHtml(gaUpdateOutput)}</pre>` : ''}
          <button type="button" class="btn btn-primary" id="upd-ga-update-btn">${gaUpdating ? '更新中...' : '拉取并更新 GenericAgent'}</button>
        </div>
      `;

      bodyEl.querySelector('#upd-check-btn')?.addEventListener('click', () => loadAll(true));
      bodyEl.querySelector('#upd-ga-update-btn')?.addEventListener('click', onGaUpdate);
    } catch (e) {
      if (!destroyed && seq === loadSeq) {
        bodyEl.innerHTML = errorHtml('获取版本信息失败: ' + (e.message || String(e)), 'upd-retry');
        bodyEl.querySelector('#upd-retry')?.addEventListener('click', () => loadAll(false));
      }
    }
  }

  /* GenericAgent 一键更新：dangerous 确认 + 防重入 + 输出渲染 + 自动刷新 */
  async function onGaUpdate() {
    if (gaUpdating || destroyed) return;
    gaUpdating = true;
    const btn = bodyEl.querySelector('#upd-ga-update-btn');
    if (btn) { btn.disabled = true; btn.textContent = '更新中...'; }
    try {
      const res = await apiFetch('/api/ga/update', {
        method: 'POST',
        dangerous: true,
        dangerousTitle: '更新 GenericAgent',
        dangerousDesc: '将执行 git pull 更新 GenericAgent 仓库代码（若工作区有本地改动可能失败），确认执行？',
        signal: ctrl.signal,
      });
      let out = '';
      if (res == null) out = '';
      else if (typeof res === 'string') out = res;
      else out = res.output ?? res.log ?? res.text ?? res.result ?? res.message
        ?? (() => { try { return JSON.stringify(res, null, 2); } catch { return String(res); } })();
      gaUpdateOutput = out ? String(out) : '(无输出)';
      toast('GenericAgent 更新完成', 'success');
    } catch (err) {
      if (err && err.cancelled) {
        gaUpdating = false;
        if (btn) { btn.disabled = false; btn.textContent = '拉取并更新 GenericAgent'; }
        return;
      }
      gaUpdateOutput = '更新失败：' + (err?.message || String(err));
      toast('更新失败: ' + (err?.message || err), 'error');
    }
    gaUpdating = false;
    if (!destroyed) await loadAll(false);
  }

  function onRefresh() { loadAll(false); }
  const refreshBtn = document.getElementById('upd-refresh');
  refreshBtn?.addEventListener('click', onRefresh);
  loadAll(false);
  return () => {
    destroyed = true;
    ctrl.abort();
    refreshBtn?.removeEventListener('click', onRefresh);
  };
}
