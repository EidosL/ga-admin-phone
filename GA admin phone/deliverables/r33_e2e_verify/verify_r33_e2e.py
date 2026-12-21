# -*- coding: utf-8 -*-
"""r33 E2E 验证：GA admin mobile PWA 流式渲染（真实用户视角，Playwright headless chromium）。

约束（任务要求）：
- 严禁修改 ga-admin-mobile-pwa / android-app 源码；严禁重启 51775 服务
- 必须先新建全新独立会话再发消息，不污染既有对话
- 绝不打印 .mobile_token 明文
- 视口 390x844@2x headless；t=0（点发送）起每 250ms 页内采样 DOM，最长 90s
- 流式中截屏 01_mid_stream.png；结束后 1.5s 截屏 02_final_settled.png（严禁刷新）
"""
import json
import os
import re
import sys
import time
import traceback
from collections import deque
from datetime import datetime

from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:51775/'
OUT_DIR = r'E:\AI_Project\GenericAgent\temp\projects\GA admin phone\deliverables\r33_e2e_verify'
TOKEN_FILE = r'E:\AI_Project\GenericAgent\temp\projects\ga-admin-mobile-pwa\server\.mobile_token'
PROMPT_TEXT = ('请用中文写一段200字左右的短文，主题是「秋天的早晨」。'
               '直接输出正文，不要调用任何工具、不要输出代码。')
MAX_WAIT_S = 90
SAMPLE_INTERVAL_MS = 250
ERR_KEYWORDS = ['发送未成功', '对账失败', '生成出错', '网络错误', '发送失败']

os.makedirs(OUT_DIR, exist_ok=True)


def now_ms():
    return int(time.time() * 1000)


def jdump(name, obj):
    path = os.path.join(OUT_DIR, name)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    return path


SAMPLER_JS = r"""
window.__samples = [];
window.__samplerId = null;
window.__startSampling = function () {
  window.__t0 = Date.now();
  var tick = function () {
    function q(sel) { return document.querySelector(sel); }
    var msgs = q('#cMsgs');
    var streamEl = msgs ? msgs.querySelector('.chat-msg.assistant.streaming') : null;
    var metas = msgs ? Array.prototype.slice.call(msgs.querySelectorAll('.list-meta')) : [];
    var sending = false, failed = false;
    for (var i = 0; i < metas.length; i++) {
      var tx = metas[i].textContent || '';
      if (tx.indexOf('发送中') >= 0) sending = true;
      for (var k = 0; k < window.__ERR_KW.length; k++) {
        if (tx.indexOf(window.__ERR_KW[k]) >= 0) failed = true;
      }
    }
    var toastRoot = q('#toast-root');
    var sse = q('#cSse');
    window.__samples.push({
      t: Date.now() - window.__t0,
      msgCount: msgs ? msgs.querySelectorAll('.chat-msg').length : 0,
      msgsTextLen: msgs ? msgs.innerText.length : 0,
      streamExists: !!streamEl,
      streamTextLen: streamEl ? streamEl.innerText.length : 0,
      caret: !!(streamEl && streamEl.querySelector('.chat-stream-caret')),
      userCount: msgs ? msgs.querySelectorAll('.chat-msg.user').length : 0,
      sending: sending,
      failed: failed,
      sseBadge: sse ? (sse.hidden ? 'hidden' : (String(sse.className).indexOf('connecting') >= 0 ? 'connecting' : 'on')) : '',
      toast: toastRoot ? (toastRoot.innerText || '').trim().slice(0, 200) : ''
    });
  };
  tick();
  window.__samplerId = setInterval(tick, __INTERVAL__);
};
window.__stopSampling = function () {
  if (window.__samplerId) clearInterval(window.__samplerId);
  return window.__samples;
};
"""


def build_report_md(report, samples, net, console_msgs, page_errors, toasts_seen):
    lines = []
    ap = lines.append
    ap('# r33 流式渲染 E2E 验证报告')
    ap('')
    ap(f"- 生成时间: {report.get('generated_at')}")
    ap(f"- 目标: {report.get('base')}#/chat（GA admin mobile PWA, sw cache=ga-mobile-pwa-r33）")
    ap('- 视口: 390x844 @2x, headless chromium (Playwright)')
    ap(f"- 测试消息: {report.get('prompt')}")
    ap(f"- **结论: {report.get('verdict')}**" + (f"（原因: {', '.join(report.get('reasons', []))}）" if report.get('reasons') else ''))
    ap('')
    ap('## 检查项')
    ap('')
    ap('| 检查项 | 结果 |')
    ap('|---|---|')
    for k, v in (report.get('checks') or {}).items():
        ap(f'| {k} | {"✅" if v else "❌"} |')
    ap('')
    ns = report.get('new_session') or {}
    ap('## 登录与新会话')
    ap('')
    ap('- 登录: %s（token 仅内存使用，未打印）' % report.get('login'))
    ap(f"- 新会话 ID: `{ns.get('id')}`（POST /api/chat/session/new → HTTP {ns.get('status')}）")
    ap(f"- 新会话消息数: API={ns.get('msg_count_api')} / DOM={ns.get('msg_count_dom')}（要求 0）")
    ap('')
    ap('## 网络时间线（/api/*）')
    ap('')
    ap('| # | 方法 | 路径 | 状态 | Content-Type | 请求→响应头(ms) | 备注 |')
    ap('|---|---|---|---|---|---|---|')
    for i, r in enumerate(net, 1):
        dt = (r.get('t_hdr') - r.get('t_req')) if (r.get('t_hdr') and r.get('t_req')) else ''
        note = []
        if 'stream_body' in r:
            note.append(str(r['stream_body']))
        if '/api/mobile/stream' in r.get('url', ''):
            note.append('⚠ 持久移动端流（r33 预期不需要，出现=走了 onError 续传降级）')
        ap(f"| {i} | {r.get('method','')} | {r.get('url','')} | {r.get('status','')} | {(r.get('ct') or '')[:40]} | {dt} | {'; '.join(note)} |")
    ap('')
    ap('## 流式响应体（POST /api/chat/{sid}）')
    ap('')
    for si in (report.get('stream_responses') or []):
        ap(f"- {si.get('url')} → HTTP {si.get('status')}, CT={si.get('ct')}")
        if 'body_bytes' in si:
            ap(f"  - body={si['body_bytes']}B, event 行数={si.get('event_lines')}, 完成耗时(自请求)={si.get('t_done')-si.get('t_req') if si.get('t_done') and si.get('t_req') else '?'}ms")
        if 'body_error' in si:
            ap(f"  - body 读取失败: {si['body_error']}")
    ap('')
    m = report.get('metrics') or {}
    ap('## 流式渲染度量')
    ap('')
    ap(f"- 首个流式 token 出现: t+{m.get('first_stream_t_ms')}ms（自点击发送）")
    ap(f"- 流式容器最大文本长度: {m.get('max_stream_len')} 字符")
    ap(f"- DOM 增长事件数（streamTextLen 严格递增次数）: {m.get('growth_events')}（判定增量渲染需 ≥2）")
    ap(f"- 总耗时: {m.get('total_duration_ms')}ms（上限 {MAX_WAIT_S*1000}ms）")
    ms = report.get('mid_stream_shot') or {}
    if ms:
        ap(f"- 中途截屏: 01_mid_stream.png @ t+{ms.get('t_after_send_ms')}ms（当时流式文本 {ms.get('stream_text_len')} 字符）")
    else:
        ap('- 中途截屏: 未截取')
    ap('')
    fi = report.get('final') or {}
    ap('## 最终状态')
    ap('')
    ap(f"- 会话消息总数: {fi.get('totalMsgs')}（用户 {fi.get('userCount')}）")
    ap(f"- 最终助手消息长度: {fi.get('assistantLen')} 字符")
    ap(f"- 助手消息开头: {repr((fi.get('assistantHead') or '')[:200])}")
    ap(f"- DOM/toast 中错误关键词命中: {report.get('error_keywords_in_dom') or '无'}")
    ap('')
    ap('## Toast 序列（去重）')
    ap('')
    for t in toasts_seen:
        ap(f'- {t}')
    if not toasts_seen:
        ap('- （无）')
    ap('')
    ap('## Console / PageError')
    ap('')
    errs = [c for c in console_msgs if c['type'] in ('error', 'warning')]
    ap(f"- console error/warning: {len(errs)} 条；pageerror: {len(page_errors)} 条")
    for c in errs[:20]:
        ap(f"  - [{c['type']}] {c['text'][:200]}")
    for e in page_errors[:10]:
        ap(f"  - [pageerror] {e['text'][:300]}")
    ap('')
    ap('## DOM 增长序列（压缩：仅流式文本变化点 + 每 8 个采样）')
    ap('')
    ap('| t(ms) | msgCount | msgsTextLen | streamExists | streamTextLen | caret | sending | toast |')
    ap('|---|---|---|---|---|---|---|---|')
    prev_len = -1
    for idx, s in enumerate(samples):
        changed = s['streamTextLen'] != prev_len
        if changed or idx % 8 == 0:
            ap(f"| {s['t']} | {s['msgCount']} | {s['msgsTextLen']} | {s['streamExists']} | {s['streamTextLen']} | {s['caret']} | {s['sending']} | {(s['toast'] or '')[:60]} |")
        prev_len = s['streamTextLen']
    ap('')
    ap(f'（完整 {len(samples)} 条采样见 samples.json）')
    ap('')
    if report.get('exception'):
        ap('## 异常')
        ap('')
        ap('```')
        ap(report['exception'][:3000])
        ap('```')
    return '\n'.join(lines)


def main():
    with open(TOKEN_FILE, encoding='utf-8') as f:
        token = f.read().strip()
    if not token:
        print('FATAL: empty token file')
        sys.exit(2)

    report = {
        'generated_at': datetime.now().isoformat(timespec='seconds'),
        'base': BASE,
        'prompt': PROMPT_TEXT,
        'verdict': 'FAIL',
        'reasons': ['脚本异常，未完成验证'],
        'checks': {},
    }
    samples = []
    net = []
    console_msgs = []
    page_errors = []
    stream_resp_pairs = []
    toasts_seen = []
    sid = ''
    check = {}
    dom_count = -1
    max_stream_len = 0
    growth_events = 0
    first_stream_t = None
    mid_shot = False
    settled = False
    timed_out = False
    failed_flag = False
    final_info = {}
    dom_err = []
    t0 = now_ms()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
            page = ctx.new_page()

            def on_request(req):
                if '/api/' in req.url:
                    rec = {'method': req.method, 'url': req.url.split('?')[0], 't_req': now_ms()}
                    net.append(rec)
                    try:
                        req._rec = rec
                    except Exception:
                        pass

            def on_response(resp):
                try:
                    req = resp.request
                    rec = getattr(req, '_rec', None)
                    if rec is None:
                        rec = {'method': req.method, 'url': resp.url.split('?')[0], 't_req': now_ms()}
                        net.append(rec)
                    rec['status'] = resp.status
                    try:
                        rec['ct'] = resp.header_value('content-type')
                    except Exception:
                        rec['ct'] = None
                    rec['t_hdr'] = now_ms()
                    if rec['method'] == 'POST' and re.search(r'/api/chat/[^/]+$', rec['url']) and resp.status == 200:
                        stream_resp_pairs.append((rec, resp))
                except Exception as e:
                    net.append({'err': str(e)[:200], 'url': getattr(resp, 'url', '?')})

            def on_console(msg):
                console_msgs.append({'t': now_ms(), 'type': msg.type, 'text': (msg.text or '')[:400]})

            def on_pageerror(err):
                page_errors.append({'t': now_ms(), 'text': str(err)[:800]})

            page.on('request', on_request)
            page.on('response', on_response)
            page.on('console', on_console)
            page.on('pageerror', on_pageerror)

            # ---- 1. 打开页面 + 登录 ----
            page.goto(BASE + '#/chat', wait_until='domcontentloaded', timeout=30000)
            page.wait_for_selector('#login-token-input, #cInput', timeout=25000)
            if page.query_selector('#login-token-input'):
                page.fill('#login-token-input', token)
                page.click('button[data-act="ok"]')
                page.wait_for_selector('#cInput', timeout=30000)
                report['login'] = 'ok'
            else:
                report['login'] = 'already-authenticated'
            page.wait_for_selector('#cInput', state='visible', timeout=30000)
            report['chat_ready'] = True

            # ---- 2. 新建全新会话（不污染既有对话）----
            page.click('#cDrawerBtn')
            page.wait_for_selector('#cNewSess', timeout=15000)
            with page.expect_response(
                    lambda r: '/api/chat/session/new' in r.url and r.request.method == 'POST',
                    timeout=25000) as ri:
                page.click('#cNewSess')
            resp_new = ri.value
            new_data = resp_new.json()
            sid = new_data.get('id') or new_data.get('session_id') or ''
            report['new_session'] = {'id': sid, 'status': resp_new.status}
            # 服务端侧确认消息数=0（只读 fetch，带同源 cookie）
            check = page.evaluate("""async (sid) => {
                try {
                    const r = await fetch('/api/chat/session/' + encodeURIComponent(sid), {cache: 'no-store'});
                    if (!r.ok) return {ok: false, status: r.status};
                    const j = await r.json();
                    const msgs = j.messages || (j.session && j.session.messages) || [];
                    return {ok: true, status: r.status, count: msgs.length, keys: Object.keys(j).slice(0, 12)};
                } catch (e) { return {ok: false, error: String(e)}; }
            }""", sid)
            dom_count = page.eval_on_selector_all('#cMsgs .chat-msg', 'els => els.length')
            report['new_session']['msg_count_api'] = check
            report['new_session']['msg_count_dom'] = dom_count

            # ---- 3. 注入采样器 → 发送（t=0）----
            page.evaluate('window.__ERR_KW = ' + json.dumps(ERR_KEYWORDS, ensure_ascii=False))
            page.evaluate(SAMPLER_JS.replace('__INTERVAL__', str(SAMPLE_INTERVAL_MS)))
            page.fill('#cInput', PROMPT_TEXT)
            page.wait_for_function("() => { const b = document.querySelector('#cSend'); return b && !b.disabled; }", timeout=10000)
            page.evaluate('window.__startSampling()')
            t0 = now_ms()
            page.click('#cSend')
            report['send'] = {'t0': t0}

            # ---- 轮询采样：中途截屏 / 失败 / 完成 / 超时 ----
            mid_shot_path = os.path.join(OUT_DIR, '01_mid_stream.png')
            final_shot_path = os.path.join(OUT_DIR, '02_final_settled.png')
            prev_stream_len = -1
            hist = deque(maxlen=6)
            deadline = t0 + MAX_WAIT_S * 1000
            while True:
                time.sleep(0.4)
                s = page.evaluate('window.__samples.slice(-1)[0] || null')
                if not s:
                    if now_ms() > deadline:
                        timed_out = True
                        break
                    continue
                if s['toast'] and s['toast'] not in toasts_seen:
                    toasts_seen.append(s['toast'])
                if s['streamTextLen'] > max_stream_len:
                    max_stream_len = s['streamTextLen']
                if prev_stream_len >= 0 and s['streamTextLen'] > prev_stream_len:
                    growth_events += 1
                prev_stream_len = s['streamTextLen']
                if s['streamTextLen'] > 0 and first_stream_t is None:
                    first_stream_t = now_ms()
                if s['failed']:
                    failed_flag = True
                    break
                if (not mid_shot) and first_stream_t and s['streamTextLen'] > 0 and (
                        (max_stream_len >= 30 and now_ms() - first_stream_t >= 800) or
                        (now_ms() - first_stream_t >= 6000)):
                    try:
                        page.screenshot(path=mid_shot_path)
                        mid_shot = True
                        report['mid_stream_shot'] = {'t_after_send_ms': now_ms() - t0,
                                                     'stream_text_len': max_stream_len}
                    except Exception as e:
                        report['mid_stream_shot_error'] = str(e)[:200]
                hist.append((s['msgsTextLen'], s['streamExists'], s['sending']))
                if (not s['streamExists']) and (not s['sending']) and s['msgsTextLen'] > 0 and len(hist) >= 5:
                    last4 = list(hist)[-4:]
                    if all(h[0] == last4[-1][0] and not h[1] and not h[2] for h in last4):
                        settled = True
                        break
                if now_ms() > deadline:
                    timed_out = True
                    break

            # ---- 4. 结束：1.5s 后终态截屏（严禁刷新）+ 采集 ----
            time.sleep(1.5)
            page.screenshot(path=final_shot_path)
            samples = page.evaluate('window.__stopSampling()') or []
            report['samples_count'] = len(samples)
            final_info = page.evaluate("""() => {
                const msgs = document.querySelectorAll('#cMsgs .chat-msg');
                let lastAssistant = null;
                for (let i = msgs.length - 1; i >= 0; i--) {
                    if (msgs[i].classList.contains('assistant')) { lastAssistant = msgs[i]; break; }
                }
                const txt = lastAssistant ? lastAssistant.innerText : '';
                const msgsEl = document.querySelector('#cMsgs');
                return {
                    totalMsgs: msgs.length,
                    assistantLen: txt.length,
                    assistantHead: txt.slice(0, 300),
                    userCount: document.querySelectorAll('#cMsgs .chat-msg.user').length,
                    domTail: msgsEl ? (msgsEl.innerText || '').slice(-300) : ''
                };
            }""")
            report['final'] = final_info
            dom_err = page.evaluate("""(kws) => {
                const el = document.querySelector('#cMsgs');
                const tr = document.querySelector('#toast-root');
                const all = ((el && el.innerText) || '') + '\\n' + ((tr && tr.innerText) || '');
                return kws.filter(k => all.indexOf(k) >= 0);
            }""", ERR_KEYWORDS)
            report['error_keywords_in_dom'] = dom_err

            # 流式响应体事后读取（仅在正常收尾后尝试，避免阻塞）
            stream_body_info = []
            if settled:
                for rec, resp in stream_resp_pairs:
                    info = {'url': rec['url'], 'status': rec.get('status'), 'ct': rec.get('ct'),
                            't_req': rec.get('t_req'), 't_hdr': rec.get('t_hdr')}
                    try:
                        body = resp.body()
                        info['t_done'] = now_ms()
                        info['body_bytes'] = len(body)
                        text = body.decode('utf-8', 'replace')
                        info['event_lines'] = len(re.findall(r'^event:', text, re.M))
                    except Exception as e:
                        info['body_error'] = str(e)[:200]
                    stream_body_info.append(info)
                    rec['stream_body'] = f"body={info.get('body_bytes','?')}B events={info.get('event_lines','?')}"
            report['stream_responses'] = stream_body_info
            report['mobile_stream_requests'] = [r for r in net if '/api/mobile/stream' in r.get('url', '')]

            # ---- 5. 判定 ----
            checks = {}
            reasons = []

            def req(cond, label):
                checks[label] = bool(cond)
                if not cond:
                    reasons.append(label)

            req(report.get('login') in ('ok', 'already-authenticated'), 'login_ok')
            req(bool(sid), 'new_session_id_returned')
            empty_ok = (check.get('count') == 0) if check.get('ok') else (dom_count == 0)
            req(empty_ok, 'new_session_empty(0 msgs)')
            req(not timed_out, 'completed_within_90s')
            req(not failed_flag, 'no_dom_failure_flag')
            req(max_stream_len > 0, 'stream_element_observed')
            req(growth_events >= 2, 'incremental_dom_growth(>=2)')
            req(settled, 'settled_normally')
            req(final_info.get('assistantLen', 0) > 0, 'final_assistant_message')
            req(not dom_err, 'no_error_keywords')
            req(mid_shot, 'mid_stream_screenshot')
            req(os.path.isfile(final_shot_path), 'final_screenshot')
            report['checks'] = checks
            report['verdict'] = 'PASS' if all(checks.values()) else 'FAIL'
            report['reasons'] = reasons
            report['metrics'] = {
                'first_stream_t_ms': (first_stream_t - t0) if first_stream_t else None,
                'max_stream_len': max_stream_len,
                'growth_events': growth_events,
                'total_duration_ms': now_ms() - t0,
                'samples': len(samples),
            }
            browser.close()
    except Exception:
        report['exception'] = traceback.format_exc()

    # ---- 落盘 ----
    jdump('samples.json', samples)
    jdump('network.json', net)
    jdump('console.json', {'console': console_msgs, 'pageerror': page_errors, 'toasts': toasts_seen})
    jdump('report_data.json', report)
    md = build_report_md(report, samples, net, console_msgs, page_errors, toasts_seen)
    with open(os.path.join(OUT_DIR, 'report.md'), 'w', encoding='utf-8') as f:
        f.write(md)
    print('VERDICT:', report.get('verdict'))
    print('REASONS:', report.get('reasons'))
    print('METRICS:', json.dumps(report.get('metrics', {}), ensure_ascii=False))
    print('OUT:', OUT_DIR)


if __name__ == '__main__':
    main()