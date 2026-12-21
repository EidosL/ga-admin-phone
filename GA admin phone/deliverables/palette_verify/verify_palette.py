# -*- coding: utf-8 -*-
"""palette_verify.py — 51775 移动端双模色板 Playwright 实测（只读，不改源码/不重启服务）。
严禁打印 .mobile_token 明文：token 仅在内存中使用，输出只报长度。
"""
import json
import os
import sys
import time

from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout

BASE = "http://127.0.0.1:51775"
OUT_DIR = r"E:\AI_Project\GenericAgent\temp\projects\GA admin phone\deliverables\palette_verify"
PALETTES = ["parchment", "sage", "oatmeal", "sandstone"]

os.makedirs(OUT_DIR, exist_ok=True)

# ---------- token（内存读取，绝不打印明文） ----------
TOKEN_CANDIDATES = [
    r"E:\AI_Project\GenericAgent\temp\projects\ga-admin-mobile-pwa\server\.mobile_token",
    r"E:\AI_Project\GenericAgent\temp\projects\ga-admin-mobile-pwa\.mobile_token",
]
token = None
token_src = None
for p in TOKEN_CANDIDATES:
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f:
            t = f.read().strip()
        if t:
            token = t
            token_src = p
            break
if not token:
    print("FATAL: .mobile_token not found")
    sys.exit(1)
print(f"[setup] token loaded from {os.path.basename(os.path.dirname(token_src))}/ (len={len(token)}, value REDACTED)")

# ---------- 状态快照 ----------
SNAP_JS = """() => {
    const de = document.documentElement;
    const meta = document.querySelector('meta[name="theme-color"]');
    return {
        palette: de.dataset.palette || null,
        theme: de.dataset.theme || null,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        themeColor: meta ? meta.getAttribute('content') : null,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
        lsPalette: (() => { try { return localStorage.getItem('ga_mobile_palette'); } catch(e) { return null; } })(),
        lsTheme: (() => { try { return localStorage.getItem('ga-mobile-theme'); } catch(e) { return null; } })(),
    };
}"""


def snap(page):
    return page.evaluate(SNAP_JS)


def goto_smart(page, url, timeout_ms=20000):
    """优先 networkidle；若因 SSE/长连接超时则退回 domcontentloaded，如实记录。"""
    try:
        page.goto(url, wait_until="networkidle", timeout=timeout_ms)
        return "networkidle"
    except PWTimeout:
        page.goto(url, wait_until="domcontentloaded", timeout=timeout_ms)
        page.wait_for_load_state("load")
        time.sleep(1.0)
        return "networkidle-TIMEOUT->domcontentloaded(fallback)"


def ensure_theme(page, want):
    for _ in range(3):
        cur = page.evaluate("() => document.documentElement.dataset.theme")
        if cur == want:
            return cur
        page.click("#more-theme-toggle")
        page.wait_for_timeout(350)
    return page.evaluate("() => document.documentElement.dataset.theme")


def click_palette(page, pid):
    page.click(f'.palette-card[data-palette-id="{pid}"]')
    page.wait_for_timeout(450)  # 等 CSS 过渡稳定


def fmt_row(rec):
    return (f"  {rec['palette']:<10} {rec['theme']:<6} bodyBg={str(rec['bodyBg']):<22} "
            f"theme-color={str(rec['themeColor']):<10} noOverflow={rec['noOverflow']} "
            f"(scrollW={rec['scrollWidth']}<=innerW={rec['innerWidth']})")


def main():
    console_errors = []
    page_errors = []
    rows = []  # 8 组实测

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            is_mobile=True,
            has_touch=True,
        )
        page = context.new_page()

        def on_console(m):
            if m.type == "error":
                console_errors.append(m.text)

        page.on("console", on_console)
        page.on("pageerror", lambda e: page_errors.append(str(e)))

        # ---- 1. 自动登录（服务端要求 JSON body） ----
        r = page.request.post(
            BASE + "/api/mobile-auth/login",
            data=json.dumps({"token": token}),
            headers={"Content-Type": "application/json"},
        )
        print(f"[1] login HTTP {r.status}")
        if r.status != 200:
            print("FATAL: login non-200:", r.status, r.text()[:200])
            sys.exit(2)
        print(f"[1] login body ok={r.json().get('ok')}")

        # ---- 2. 首页加载 + 默认状态 ----
        mode = goto_smart(page, BASE + "/")
        print(f"[2] goto mode={mode} url={page.url}")
        page.wait_for_timeout(800)
        s0 = snap(page)
        print(f"[2] default: palette={s0['palette']} theme={s0['theme']} "
              f"theme-color={s0['themeColor']} noOverflow={s0['noOverflow']} "
              f"(scrollW={s0['scrollWidth']} innerW={s0['innerWidth']}) "
              f"consoleErr={len(console_errors)} pageErr={len(page_errors)}")

        # ---- 3. 「更多」页 4 色板 × 浅/暗 ----
        page.click('#bottom-nav .nav-item[data-route="/more"]')
        page.wait_for_selector("#more-palette-grid", state="visible", timeout=15000)
        page.wait_for_timeout(500)
        ids = page.eval_on_selector_all(
            "#more-palette-grid .palette-card", "els => els.map(e => e.dataset.paletteId)")
        vis = {pid: page.locator(f'.palette-card[data-palette-id="{pid}"]').is_visible()
               for pid in PALETTES}
        print(f"[3] more page: palette cards found={ids} visible={vis}")
        assert set(ids) == set(PALETTES), f"palette cards mismatch: {ids}"
        assert all(vis.values()), f"some palette cards not visible: {vis}"

        # -- light 阶段 --
        got = ensure_theme(page, "light")
        print(f"[3] theme -> light (got={got})")
        for pid in PALETTES:
            click_palette(page, pid)
            rec = snap(page)
            rec["phase"] = "light"
            rows.append(rec)
            print("[3-light]", fmt_row(rec))
            if pid == "parchment":
                shot1 = os.path.join(OUT_DIR, "parchment_light_more.png")
                page.screenshot(path=shot1, full_page=True)
                print(f"[3-shot] {shot1}")

        # -- dark 阶段 --
        got = ensure_theme(page, "dark")
        print(f"[3] theme -> dark (got={got})")
        for pid in PALETTES:
            click_palette(page, pid)
            rec = snap(page)
            rec["phase"] = "dark"
            rows.append(rec)
            print("[3-dark]", fmt_row(rec))

        # ---- 4. 刷新持久化（sage + dark） ----
        click_palette(page, "sage")
        s_pre = snap(page)
        print(f"[4] pre-reload: palette={s_pre['palette']} theme={s_pre['theme']} "
              f"lsPalette={s_pre['lsPalette']} lsTheme={s_pre['lsTheme']}")
        mode = goto_smart(page, page.url)
        page.wait_for_timeout(800)
        s1 = snap(page)
        persist = {
            "palette_is_sage": s1["palette"] == "sage",
            "theme_is_dark": s1["theme"] == "dark",
            "ls_ga_mobile_palette_is_sage": s1["lsPalette"] == "sage",
        }
        print(f"[4] reload mode={mode} -> palette={s1['palette']} theme={s1['theme']} "
              f"lsPalette={s1['lsPalette']} lsTheme={s1['lsTheme']} checks={persist}")

        # ---- 5. 聊天 Tab + 截图 ----
        page.click('#bottom-nav .nav-item[data-route="/chat"]')
        page.wait_for_timeout(2500)
        try:
            page.wait_for_load_state("networkidle", timeout=8000)
        except PWTimeout:
            pass
        s2 = snap(page)
        print(f"[5] chat page: url={page.url} palette={s2['palette']} theme={s2['theme']} "
              f"bodyBg={s2['bodyBg']}")
        shot2 = os.path.join(OUT_DIR, "sage_dark_chat.png")
        page.screenshot(path=shot2)
        print(f"[5-shot] {shot2}")

        # ---- 6. 汇总 ----
        print("\n===== SUMMARY TABLE (8 combos) =====")
        for rec in rows:
            print(fmt_row(rec))
        print("\n===== PERSISTENCE =====")
        print(json.dumps(persist, ensure_ascii=False))
        print("\n===== ERRORS =====")
        print(f"console errors: {len(console_errors)}")
        for e in console_errors[:20]:
            print("  C:", e[:300])
        print(f"pageerrors: {len(page_errors)}")
        for e in page_errors[:20]:
            print("  P:", e[:300])
        print("\n===== SCREENSHOTS =====")
        for p in [os.path.join(OUT_DIR, "parchment_light_more.png"), shot2]:
            print(f"  {p} -> {os.path.getsize(p) if os.path.exists(p) else 'MISSING'} bytes")

        browser.close()


if __name__ == "__main__":
    main()