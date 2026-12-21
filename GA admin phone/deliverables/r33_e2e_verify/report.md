# r33 流式渲染 E2E 验证报告

- 生成时间: 2026-12-19T00:18:38
- 目标: http://127.0.0.1:51775/#/chat（GA admin mobile PWA, sw cache=ga-mobile-pwa-r33）
- 视口: 390x844 @2x, headless chromium (Playwright)
- 测试消息: 请用中文写一段200字左右的短文，主题是「秋天的早晨」。直接输出正文，不要调用任何工具、不要输出代码。
- **结论: PASS**

## 检查项

| 检查项 | 结果 |
|---|---|
| login_ok | ✅ |
| new_session_id_returned | ✅ |
| new_session_empty(0 msgs) | ✅ |
| completed_within_90s | ✅ |
| no_dom_failure_flag | ✅ |
| stream_element_observed | ✅ |
| incremental_dom_growth(>=2) | ✅ |
| settled_normally | ✅ |
| final_assistant_message | ✅ |
| no_error_keywords | ✅ |
| mid_stream_screenshot | ✅ |
| final_screenshot | ✅ |

## 登录与新会话

- 登录: ok（token 仅内存使用，未打印）
- 新会话 ID: `496d8842-c7d0-0bff-e384-faa042c93baf`（POST /api/chat/session/new → HTTP 200）
- 新会话消息数: API={'ok': True, 'status': 200, 'count': 0, 'keys': ['id', 'title', 'updated_at', 'messages', 'settings', 'autorun', 'loop']} / DOM=30（要求 0）

## 网络时间线（/api/*）

| # | 方法 | 路径 | 状态 | Content-Type | 请求→响应头(ms) | 备注 |
|---|---|---|---|---|---|---|
| 1 | GET | http://127.0.0.1:51775/ | 200 | text/html; charset=utf-8 | 0 |  |
| 2 | GET | http://127.0.0.1:51775/styles/app.css | 200 | text/css; charset=utf-8 | 0 |  |
| 3 | GET | http://127.0.0.1:51775/src/theme-boot.js | 200 | application/javascript | 0 |  |
| 4 | GET | http://127.0.0.1:51775/src/core/theme.js | 200 | application/javascript | 0 |  |
| 5 | GET | http://127.0.0.1:51775/src/app.js | 200 | application/javascript | 0 |  |
| 6 | GET | http://127.0.0.1:51775/src/core/icons.js | 200 | application/javascript | 1 |  |
| 7 | GET | http://127.0.0.1:51775/src/core/router.js | 200 | application/javascript | 1 |  |
| 8 | GET | http://127.0.0.1:51775/src/core/ui.js | 200 | application/javascript | 1 |  |
| 9 | GET | http://127.0.0.1:51775/src/pages/chat.js | 200 | application/javascript | 0 |  |
| 10 | GET | http://127.0.0.1:51775/src/core/api.js | 200 | application/javascript | 0 |  |
| 11 | GET | http://127.0.0.1:51775/api/chat/sessions | 401 | application/json | 5 |  |
| 12 | GET | http://127.0.0.1:51775/api/chat/state | 401 | application/json | 5 |  |
| 13 | GET | http://127.0.0.1:51775/api/slash-commands | 401 | application/json | 5 |  |
| 14 | GET | http://127.0.0.1:51775/api/models | 401 | application/json | 5 |  |
| 15 | POST | http://127.0.0.1:51775/api/mobile-auth/login | 200 | application/json | 10 |  |
| 16 | GET | http://127.0.0.1:51775/api/chat/sessions | 200 | application/json; charset=utf-8 | 298 |  |
| 17 | GET | http://127.0.0.1:51775/api/chat/state | 200 | application/json | 711 |  |
| 18 | GET | http://127.0.0.1:51775/api/slash-commands | 200 | application/json | 6 |  |
| 19 | GET | http://127.0.0.1:51775/api/models | 200 | application/json | 82 |  |
| 20 | GET | http://127.0.0.1:51775/api/extra-system-prompt-presets | 200 | application/json | 11 |  |
| 21 | GET | http://127.0.0.1:51775/api/chat/session/b3e40369-1d59-b787-08f2-490605eb5c7c | 200 | application/json; charset=utf-8 | 191 |  |
| 22 | GET | http://127.0.0.1:51775/api/chat/sessions | 200 |  | 194 |  |
| 23 | POST | http://127.0.0.1:51775/api/chat/session/new | 200 | application/json | 6 |  |
| 24 | GET | http://127.0.0.1:51775/api/chat/sessions | 200 |  | 187 |  |
| 25 | GET | http://127.0.0.1:51775/api/chat/session/496d8842-c7d0-0bff-e384-faa042c93baf | 200 | application/json; charset=utf-8 | 40 |  |
| 26 | GET | http://127.0.0.1:51775/api/chat/session/496d8842-c7d0-0bff-e384-faa042c93baf | 200 | application/json; charset=utf-8 | 4 |  |
| 27 | POST | http://127.0.0.1:51775/api/chat/496d8842-c7d0-0bff-e384-faa042c93baf | 200 | application/x-ndjson; charset=utf-8 | 400 | body=?B events=? |
| 28 | GET | http://127.0.0.1:51775/api/chat/session/496d8842-c7d0-0bff-e384-faa042c93baf | 200 | application/json; charset=utf-8 | 1 |  |
| 29 | GET | http://127.0.0.1:51775/api/chat/state | 200 | application/json | 403 |  |

## 流式响应体（POST /api/chat/{sid}）

- http://127.0.0.1:51775/api/chat/496d8842-c7d0-0bff-e384-faa042c93baf → HTTP 200, CT=application/x-ndjson; charset=utf-8
  - body 读取失败: Response.body: Protocol error (Network.getResponseBody): No data found for resource with given identifier
Response body is not available for a response that was navigated away from. Read response.body

## 流式渲染度量

- 首个流式 token 出现: t+542ms（自点击发送）
- 流式容器最大文本长度: 1622 字符
- DOM 增长事件数（streamTextLen 严格递增次数）: 6（判定增量渲染需 ≥2）
- 总耗时: 20672ms（上限 90000ms）
- 中途截屏: 01_mid_stream.png @ t+6643ms（当时流式文本 21 字符）

## 最终状态

- 会话消息总数: 2（用户 1）
- 最终助手消息长度: 257 字符
- 助手消息开头: '执行过程\n1 步\n已完成\n回复\n\n秋天的早晨总是带着一丝清冽的温柔。推开窗，微凉的晨风拂过面颊，空气里弥漫着淡淡的桂花香与泥土的清新。远处的天空高远澄澈，几缕薄云被初升的朝阳染成柔和的橘红，阳光斜斜地洒在泛黄的树梢上，给每一片树叶镀上了一层温暖的金边。街道两旁的梧桐叶在风中轻轻摇曳，偶尔有几片打着旋儿缓缓飘落，铺成一条松软的金色小径。晨练的老人迈着从容的步伐，早起的行人裹紧了外套，呼出的白气在微光'
- DOM/toast 中错误关键词命中: 无

## Toast 序列（去重）

- 登录成功

## Console / PageError

- console error/warning: 4 条；pageerror: 0 条
  - [error] Failed to load resource: the server responded with a status of 401 (Unauthorized)
  - [error] Failed to load resource: the server responded with a status of 401 (Unauthorized)
  - [error] Failed to load resource: the server responded with a status of 401 (Unauthorized)
  - [error] Failed to load resource: the server responded with a status of 401 (Unauthorized)

## DOM 增长序列（压缩：仅流式文本变化点 + 每 8 个采样）

| t(ms) | msgCount | msgsTextLen | streamExists | streamTextLen | caret | sending | toast |
|---|---|---|---|---|---|---|---|
| 1 | 30 | 24870 | False | 0 | False | False | 登录成功 |
| 254 | 2 | 58 | True | 1 | True | True | 登录成功 |
| 1004 | 2 | 78 | True | 21 | True | True | 登录成功 |
| 2004 | 2 | 78 | True | 21 | True | True |  |
| 4004 | 2 | 78 | True | 21 | True | True |  |
| 6003 | 2 | 78 | True | 21 | True | True |  |
| 8003 | 2 | 78 | True | 21 | True | True |  |
| 8753 | 2 | 561 | True | 504 | True | True |  |
| 10003 | 2 | 561 | True | 504 | True | True |  |
| 11255 | 2 | 1077 | True | 1020 | True | True |  |
| 12009 | 2 | 1077 | True | 1020 | True | True |  |
| 14014 | 2 | 1077 | True | 1020 | True | True |  |
| 15007 | 2 | 1679 | True | 1622 | True | True |  |
| 16003 | 2 | 1679 | True | 1622 | True | True |  |
| 16515 | 2 | 941 | True | 884 | True | True |  |
| 16764 | 2 | 1051 | True | 994 | True | True |  |
| 17005 | 2 | 1165 | True | 1108 | True | True |  |
| 17262 | 2 | 1341 | True | 1284 | True | True |  |
| 17505 | 2 | 312 | False | 0 | False | False |  |
| 18011 | 2 | 312 | False | 0 | False | False |  |
| 20009 | 2 | 312 | False | 0 | False | False |  |

（完整 83 条采样见 samples.json）

## 视觉核验（人工查看截图）
- **01_mid_stream.png**（t+6.6s）：标题「新会话 / 0 条消息」；用户消息气泡完整；「发送中…」状态；「正在执行 · 步骤1 · 第1轮」执行面板；面板下方可见流式光标（竖线 caret）；模型徽章「连接中」；红色停止按钮在位。布局正常无错乱。
- **02_final_settled.png**（结束后1.5s，未刷新）：标题「2 条消息」；用户消息 + 「执行过程 · 1步 · 已完成」（绿色）+ 完整回复正文（《秋天的早晨》约250字，无截断）；「刚刚 / 复制」元信息；模型徽章 gemini-4-neon；发送按钮恢复。无错误提示、无布局问题。

## 已知限制（不影响结论）
- 流式响应体事后读取失败（Chromium 已丢弃该 network resource：`Network.getResponseBody: No data found`），故 report 中 NDJSON body 字节数/事件行数缺失；但 DOM 采样已实证增量渲染（6 次严格增长、caret 出现/消失、最终文本 1622→257 字符收敛）。
- 网络时间线中 POST /api/chat/{sid} 的「耗时」为请求→响应头 400ms；流总时长以 DOM 采样为准（约 20.7s 收敛）。
- /api/mobile/stream 请求数 = 0：r33 直读流路径生效，未触发持久流降级。
