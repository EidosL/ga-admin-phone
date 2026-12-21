/* pages/tasks.js — 定时任务管理（Ops 子页面）
 * 统计摘要 + 任务卡片列表 + 启停开关 + 新建/编辑/删除。
 * 上游写端点强制 X-GA-Confirm，统一走 apiFetch dangerous 确认。
 * 契约：export async function render(container, ctx) -> cleanup()
 */
import { apiFetch } from '../core/api.js';
import { icon } from '../core/icons.js';
import {
  escapeHtml, toast, loadingHtml, emptyHtml, errorHtml, openSheet, fmtTime, fmtBytes,
} from '../core/ui.js';

/* ---------------- Ops 分段切换条（与 services.js 一致） ---------------- */
const OPS_TABS = [
  { label: '服务', path: '/ops/services', ic: 'services' },
  { label: '日志', path: '/ops/logs', ic: 'logs' },
  { label: '目标', path: '/ops/goals', ic: 'goals' },
  { label: '定时任务', path: '/ops/tasks', ic: 'tasks' },
];

function segTabsHtml(activePath) {
  return `<nav class="seg-tabs" role="tablist" aria-label="运维子模块">` +
    OPS_TABS.map((t) => {
      const active = t.path === activePath;
      return `<button type="button" role="tab" class="seg-tab${active ? ' active' : ''}" data-seg="${t.path}" aria-selected="${active}">${icon(t.ic, 14)}<span>${t.label}</span></button>`;
    }).join('') + `</nav>`;
}

/* ---------------- 状态徽章 ---------------- */
function statusBadge(status) {
  const st = String(status || '').toUpperCase();
  let cls = 'badge-muted';
  if (st === 'ERROR' || st === 'FAILED') cls = 'badge-err';
  else if (st === 'OVERDUE') cls = 'badge-warn';
  else if (st === 'DONE' || st === 'OK' || st === 'SUCCESS') cls = 'badge-ok';
  return `<span class="badge ${cls}">${escapeHtml(String(status || '未知'))}</span>`;
}

/* ---------------- 任务卡片 ---------------- */
function taskCard(t) {
  const id = escapeHtml(String(t.id ?? ''));
  /* R20-T3: aria-label 用条目名（多卡片同名按钮需可区分） */
  const label = escapeHtml(String(t.desc || t.id || '(未命名任务)'));
  const lr = t.last_report;
  const lrText = lr
    ? `上次报告：${lr.name || lr.path || ''}${lr.mod_time ? ' · ' + String(fmtTime(lr.mod_time) || '') : ''}`
    : '尚无报告';
  return `<div class="card" style="margin-bottom:10px">
    <div class="row row-between" style="gap:8px">
      <strong class="truncate" style="font-size:13.5px;flex:1">${escapeHtml(String(t.desc || t.id || '(未命名任务)'))}</strong>
      ${statusBadge(t.status)}
    </div>
    <div class="text-muted truncate" style="margin-top:6px;font-size:12px">
      ${escapeHtml(String(t.schedule || '?'))} · ${escapeHtml(String(t.repeat || '?'))}${t.max_delay_hours != null ? ` · 延迟容忍 ${escapeHtml(String(t.max_delay_hours))}h` : ''}
    </div>
    ${t.prompt ? `<div class="text-muted truncate" style="margin-top:4px;font-size:12px">${escapeHtml(String(t.prompt).slice(0, 120))}</div>` : ''}
    <div class="text-muted truncate" style="margin-top:4px;font-size:11.5px">${escapeHtml(lrText)}</div>
    <div class="row row-between" style="margin-top:10px;gap:8px">
      <label class="switch">
        <input type="checkbox" data-act="toggle" data-id="${id}" aria-label="启用或禁用任务：${label}" ${t.enabled ? 'checked' : ''}>
        <span class="slider"></span>
      </label>
      <div class="row" style="gap:6px">
        ${(t.last_report || t.last_output != null || t.last_error != null) ? `<button type="button" class="btn btn-sm" data-act="task-artifact" data-id="${id}" aria-label="查看任务报告：${label}">${icon('logs', 14)} 查看报告</button>` : ''}
        <button type="button" class="btn btn-sm" data-act="edit" data-id="${id}" aria-label="编辑任务：${label}">${icon('edit', 14)} 编辑</button>
        <button type="button" class="btn btn-sm btn-ghost" data-act="delete" data-id="${id}" aria-label="删除任务：${label}">${icon('trash', 14)} 删除</button>
      </div>
    </div>
  </div>`;
}

/* ---------------- 统计摘要 ---------------- */
function statsHtml(d) {
  const items = [
    ['总任务', d.task_count],
    ['启用', d.enabled],
    ['禁用', d.disabled],
    ['逾期', d.overdue],
    ['从未运行', d.never_run],
    ['错误', d.errors],
  ];
  return `<div class="grid-2" style="gap:8px;margin:12px 0">
    ${items.map(([k, v]) => `<div class="kpi-card" style="padding:8px 10px"><div class="kpi-val" style="font-size:18px">${escapeHtml(String(v ?? 0))}</div><div class="kpi-label">${escapeHtml(k)}</div></div>`).join('')}
  </div>`;
}/* ---------------- 新建/编辑任务 Sheet ---------------- */
function openTaskSheet(task, onDone) {
  const isEdit = !!task;
  const v = (k, dft) => { const x = task && task[k]; return x == null ? dft : x; };

  openSheet({
    title: isEdit ? `编辑任务 · ${task.id}` : '新建定时任务',
    html: `<div class="stack" style="gap:14px">
      ${isEdit ? '' : `<div class="field">
        <label class="field-label" for="tsk-id">任务 ID</label>
        <input class="input" id="tsk-id" type="text" placeholder="如 daily_digest" autocomplete="off">
      </div>`}
      <div class="field">
        <label class="field-label" for="tsk-desc">描述</label>
        <input class="input" id="tsk-desc" type="text" value="${escapeHtml(String(v('desc', '')))}" placeholder="可选">
      </div>
      <div class="field">
        <label class="field-label" for="tsk-prompt">提示词</label>
        <textarea class="textarea" id="tsk-prompt" rows="4" placeholder="任务触发时执行的提示词...">${escapeHtml(String(v('prompt', '')))}</textarea>
      </div>
      <div class="grid-2" style="gap:10px">
        <div class="field">
          <label class="field-label" for="tsk-schedule">时间 (HH:MM)</label>
          <input class="input" id="tsk-schedule" type="text" value="${escapeHtml(String(v('schedule', '08:00')))}" placeholder="08:00">
        </div>
        <div class="field">
          <label class="field-label" for="tsk-repeat">重复方式</label>
          <input class="input" id="tsk-repeat" list="tsk-repeat-opts" value="${escapeHtml(String(v('repeat', 'daily')))}" placeholder="daily" autocomplete="off">
          <datalist id="tsk-repeat-opts">
            <option value="daily"></option><option value="weekly"></option>
            <option value="monthly"></option><option value="once"></option>
          </datalist>
        </div>
      </div>
      <div class="grid-2" style="gap:10px">
        <div class="field">
          <label class="field-label" for="tsk-delay">延迟容忍（小时）</label>
          <input class="input" id="tsk-delay" type="number" min="0" step="1" value="${escapeHtml(String(v('max_delay_hours', 6)))}" inputmode="numeric">
        </div>
        <div class="field row" style="align-items:center;gap:10px">
          <span class="field-label" style="margin:0">启用</span>
          <label class="switch"><input type="checkbox" id="tsk-enabled" ${v('enabled', true) ? 'checked' : ''}><span class="slider"></span></label>
        </div>
      </div>
      <button type="button" class="btn btn-primary" id="tsk-save">${icon('save', 16)} ${isEdit ? '保存修改' : '创建任务'}</button>
    </div>`,
    onMount(bodyEl, close) {
      const btn = bodyEl.querySelector('#tsk-save');
      btn.addEventListener('click', async () => {
        const get = (s) => bodyEl.querySelector(s).value.trim();
        const prompt = get('#tsk-prompt');
        const schedule = get('#tsk-schedule');
        const repeat = get('#tsk-repeat') || 'daily';
        const id = isEdit ? task.id : get('#tsk-id');
        if (!prompt) { toast('请填写提示词', 'warn'); return; }
        if (!schedule) { toast('请填写触发时间', 'warn'); return; }
        if (!id) { toast('请填写任务 ID', 'warn'); return; }

        const payload = {
          desc: get('#tsk-desc') || null,
          domain: 'schedule_task',
          enabled: bodyEl.querySelector('#tsk-enabled').checked,
          max_delay_hours: Number(get('#tsk-delay')) || 0,
          prompt,
          schedule,
          repeat,
        };
        btn.disabled = true;
        try {
          if (isEdit) {
            const raw = { ...task, ...payload };
            for (const k of ['status', 'last_report', 'recent_reports', 'path', 'schema_version', 'contract']) delete raw[k];
            await apiFetch('/api/schedule/task', {
              method: 'PUT',
              body: { id: task.id, raw },
              dangerous: true,
              dangerousTitle: `保存任务 ${task.id}`,
              dangerousDesc: '将覆盖现有任务定义，确认执行？',
            });
            toast('任务已更新', 'success');
          } else {
            await apiFetch('/api/schedule/create', {
              method: 'POST',
              body: { ...payload, id },
              dangerous: true,
              dangerousTitle: '创建定时任务',
              dangerousDesc: `将创建任务 ${id}（${schedule} ${repeat}），确认执行？`,
            });
            toast('任务已创建', 'success');
          }
          close();
          onDone();
        } catch (err) {
          if (err && err.cancelled) { /* 用户取消确认 */ }
          else toast(`保存失败：${err?.message || err}`, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    },
  });
}
/* ---------------- 任务报告 Sheet ---------------- */
function openReportSheet(t) {
  const lr = t.last_report;

  /* last_report 为对象时展开元信息行；为字符串时直接展示原文 */
  const rows = [];
  if (lr && typeof lr === 'object') {
    if (lr.name != null) rows.push(['名称', String(lr.name)]);
    if (lr.path != null) rows.push(['路径', String(lr.path)]);
    if (lr.time != null) rows.push(['时间', String(fmtTime(lr.time) || lr.time)]);
    if (lr.mod_time != null) rows.push(['修改时间', String(fmtTime(lr.mod_time) || lr.mod_time)]);
    if (lr.size != null) rows.push(['大小', fmtBytes(lr.size)]);
    if (lr.summary != null) rows.push(['摘要', String(lr.summary)]);
  }
  const lrText = lr == null ? '' : (typeof lr === 'string' ? lr : (rows.length ? '' : (() => { try { return JSON.stringify(lr, null, 2); } catch { return String(lr); } })()));
  const output = t.last_output != null ? String(t.last_output) : '';
  const errText = t.last_error != null ? String(t.last_error) : '';

  openSheet({
    title: `任务报告 · ${t.id}`,
    html: `<div class="stack" style="gap:12px">
      <div class="field">
        <span class="field-label">上次报告</span>
        ${rows.length
          ? `<div class="stack" style="gap:8px;margin-top:6px">${rows.map(([k, v]) => `<div class="row row-between" style="gap:10px;font-size:12.5px"><span class="text-muted" style="flex:none">${escapeHtml(k)}</span><span class="truncate" style="text-align:right">${escapeHtml(v)}</span></div>`).join('')}</div>`
          : (lrText
            ? `<pre class="log-view" style="max-height:200px;font-size:11.5px;overflow:auto;margin-top:6px">${escapeHtml(lrText)}</pre>`
            : '<div class="text-muted" style="font-size:12.5px;margin-top:6px">尚无报告。</div>')}
      </div>
      ${output ? `<div class="field"><span class="field-label">最近输出</span><pre class="log-view" style="max-height:220px;font-size:11.5px;overflow:auto;margin-top:6px">${escapeHtml(output)}</pre></div>` : ''}
      ${errText ? `<div class="field"><span class="field-label">最近错误</span><pre class="log-view" style="max-height:140px;font-size:11.5px;overflow:auto;margin-top:6px">${escapeHtml(errText)}</pre></div>` : ''}
      <div class="field" id="tsk-artifact-field" style="display:none">
        <span class="field-label">报告内容</span>
        <pre class="log-view" id="tsk-artifact-pre" style="max-height:260px;font-size:11.5px;overflow:auto;margin-top:6px;white-space:pre-wrap;word-break:break-word"></pre>
      </div>
    </div>`,
    /* R20-T3: 经 /api/schedule/artifact 拉取报告内容，区分空态（404/空内容）与接口异常态 */
    onMount(bodyEl) {
      const field = bodyEl.querySelector('#tsk-artifact-field');
      const pre = bodyEl.querySelector('#tsk-artifact-pre');
      if (!field || !pre) return;
      const showEmpty = () => { field.style.display = ''; pre.textContent = '(暂无报告内容)'; pre.style.color = 'var(--muted)'; };
      (async () => {
        try {
          const data = await apiFetch(`/api/schedule/artifact?id=${encodeURIComponent(t.id)}`);
          const text = typeof data === 'string'
            ? data
            : (data && (data.content ?? data.output ?? data.text ?? data.artifact)) != null
              ? String(data.content ?? data.output ?? data.text ?? data.artifact)
              : '';
          if (text) { pre.textContent = text; } else { showEmpty(); }
        } catch (err) {
          if (err && err.cancelled) return;
          if (err && err.status === 404) { showEmpty(); return; } /* 空态：报告不存在 */
          /* 异常态：接口/网络错误 */
          field.style.display = '';
          pre.textContent = '报告加载失败：' + (err?.message || err);
          pre.style.color = '';
        }
      })();
    },
  });
}

/* ---------------- 页面渲染 ---------------- */
export async function render(container, ctx) {
  ctx.setHeader({ title: '定时任务', subtitle: 'Schedule' });
  const ac = new AbortController();
  let data = null;

  container.innerHTML = `
    <div class="page-pad">
      ${segTabsHtml('/ops/tasks')}
      <div class="row row-between" style="gap:8px;margin:12px 0">
        <div class="text-muted" id="task-stats" style="font-size:12px"></div>
        <div class="row" style="gap:6px">
          <button type="button" class="btn btn-sm btn-ghost" id="task-refresh">${icon('refresh', 14)} 刷新</button>
          <button type="button" class="btn btn-sm btn-primary" id="task-new">${icon('plus', 14)} 新建</button>
        </div>
      </div>
      <div id="task-list">${loadingHtml('加载任务...')}</div>
    </div>`;

  const listEl = container.querySelector('#task-list');
  const statsEl = container.querySelector('#task-stats');

  function renderList() {
    if (!data) return;
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    statsEl.textContent = `共 ${data.task_count ?? tasks.length} 个任务 · 启用 ${data.enabled ?? 0} · 逾期 ${data.overdue ?? 0}`;
    if (!tasks.length) {
      listEl.innerHTML = emptyHtml('暂无定时任务', '点右上角「新建」创建第一个任务。');
      return;
    }
    listEl.innerHTML = statsHtml(data) + tasks.map(taskCard).join('');
  }

  async function load() {
    try {
      data = await apiFetch('/api/schedule/tasks', { signal: ac.signal });
      renderList();
    } catch (err) {
      if (!err || err.name === 'AbortError' || err.cancelled) return;
      listEl.innerHTML = errorHtml(err?.message || String(err), 'task-retry');
      const rb = listEl.querySelector('#task-retry');
      if (rb) rb.addEventListener('click', () => load());
    }
  }

  container.querySelector('#task-refresh').addEventListener('click', () => load());
  container.querySelector('#task-new').addEventListener('click', () => openTaskSheet(null, () => load()));

  /* 事件委托：卡片操作（change 处理开关，click 处理按钮） */
  listEl.addEventListener('change', async (e) => {
    const cb = e.target.closest('[data-act="toggle"]');
    if (!cb) return;
    const id = cb.dataset.id;
    try {
      await apiFetch('/api/schedule/toggle', {
        method: 'POST',
        body: { id, enabled: cb.checked },
        dangerous: true,
        dangerousTitle: cb.checked ? '启用任务' : '禁用任务',
        dangerousDesc: `${cb.checked ? '启用' : '禁用'}定时任务 ${id}，确认执行？`,
      });
      toast(cb.checked ? '任务已启用' : '任务已禁用', 'success');
      load();
    } catch (err) {
      if (err && err.cancelled) { cb.checked = !cb.checked; return; }
      toast(`操作失败：${err?.message || err}`, 'error');
      cb.checked = !cb.checked;
    }
  });

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.dataset.act === 'toggle') return;
    const id = btn.dataset.id;
    const tasks = (data && Array.isArray(data.tasks)) ? data.tasks : [];
    const act = btn.dataset.act;
    /* R20-T3: data-act 语义化——task-artifact（原 "report"，消除与通用选择器的歧义） */
    if (act === 'task-artifact') {
      const t = tasks.find((x) => String(x.id) === id);
      if (t) openReportSheet(t);
      return;
    }
    if (act === 'edit') {
      const t = tasks.find((x) => String(x.id) === id);
      if (t) openTaskSheet(t, () => load());
      return;
    }
    if (act === 'delete') {
      try {
        await apiFetch('/api/schedule/delete', {
          method: 'POST',
          body: { id },
          dangerous: true,
          dangerousTitle: '删除定时任务',
          dangerousDesc: `将永久删除任务 ${id} 及其历史，不可恢复，确认执行？`,
        });
        toast('任务已删除', 'success');
        load();
      } catch (err) {
        if (err && err.cancelled) return;
        toast(`删除失败：${err?.message || err}`, 'error');
      }
    }
  });

  /* Ops 分段条跳转 */
  container.querySelectorAll('[data-seg]').forEach((el) => {
    el.addEventListener('click', () => ctx.navigate(el.dataset.seg));
  });

  await load();
  return () => { ac.abort(); };
}