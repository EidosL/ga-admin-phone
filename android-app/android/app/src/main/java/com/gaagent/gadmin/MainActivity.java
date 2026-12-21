package com.gaagent.gadmin;

import android.content.ContentValues;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebView;

import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Collections;
import java.util.Comparator;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "GaAdminHub";
    private static final String LOCAL_HUB_URL = "https://localhost/index.html";
    private static final int PROBE_TIMEOUT_MS = 3000;
    private static final int PROBE_WAIT_SECONDS = 12;
    private static final int PROBE_MAX_URLS = 32;
    private static final int PROBE_MAX_BODY = 65536;
    private static final int PROJ_TIMEOUT_MS = 5000;
    private static final int PROJ_WAIT_SECONDS = 12;
    private static final int PROJ_MAX_PROFILES = 32;
    private static final int PROJ_MAX_BODY = 2097152;

    private final ExecutorService probeControl = Executors.newSingleThreadExecutor();
    private final ExecutorService probePool = Executors.newFixedThreadPool(4);
    private final ExecutorService projControl = Executors.newSingleThreadExecutor();
    private final ExecutorService projPool = Executors.newFixedThreadPool(4);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        setupSystemBars();

        WebView webView = this.bridge != null ? this.bridge.getWebView() : null;
        if (webView != null) {
            webView.addJavascriptInterface(new GAHub(), "GAHub");
            webView.addJavascriptInterface(new GAHealth(), "GAHealth");
            webView.addJavascriptInterface(new GAProjects(), "GAProjects");
            webView.addJavascriptInterface(new GADownload(), "GADownload");
            // 重新加载本地 hub 页，确保注入的 JS 接口对其生效
            webView.loadUrl(LOCAL_HUB_URL);
        }
    }

    @Override
    public void onDestroy() {
        probeControl.shutdownNow();
        probePool.shutdownNow();
        projControl.shutdownNow();
        projPool.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        WebView webView = this.bridge != null ? this.bridge.getWebView() : null;
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }


    /* ---------------- 系统栏 / 刘海 insets：给根容器加 padding，避免页面文字与状态栏重叠 ---------------- */
    private void setupSystemBars() {
        final View root = findViewById(android.R.id.content);
        if (root != null) {
            root.setBackgroundColor(Color.parseColor("#0F172A"));
            ViewCompat.setOnApplyWindowInsetsListener(root, new androidx.core.view.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsetsCompat onApplyWindowInsets(View v, WindowInsetsCompat windowInsets) {
                    Insets insets = windowInsets.getInsets(
                            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                    v.setPadding(insets.left, insets.top, insets.right, insets.bottom);
                    return windowInsets;
                }
            });
            ViewCompat.requestApplyInsets(root);
        }
        WindowInsetsControllerCompat controller =
                new WindowInsetsControllerCompat(getWindow(), getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(false);
        controller.setAppearanceLightNavigationBars(false);
    }

    /**
     * 切回本地 hub 首页（LOCAL_HUB_URL）。
     * 可在任意线程调用：内部经 WebView.post 保证 loadUrl 在 UI 线程执行，并做空指针保护。
     */
    private void openHub() {
        final WebView wv = MainActivity.this.bridge != null ? MainActivity.this.bridge.getWebView() : null;
        if (wv == null) return;
        wv.post(new Runnable() {
            @Override
            public void run() {
                wv.loadUrl(LOCAL_HUB_URL);
            }
        });
    }

    /* ---------------- 原生 JS 接口：GAHub ---------------- */

    public class GAHub {
        /**
         * 进入某台电脑：token 非空时先写 Cookie ga_mobile_token（HttpOnly; Secure; Path=/; SameSite=Lax），
         * 成功后再加载 <url>/。token 为空时直接加载（依赖已有 Cookie 或服务端未开启口令）。
         */
        @JavascriptInterface
        public void open(final String url, final String token) {
            final WebView wv = MainActivity.this.bridge != null ? MainActivity.this.bridge.getWebView() : null;
            if (wv == null) return;
            final String base = normalizeBaseUrl(url);
            if (base == null) {
                Log.w(TAG, "GAHub.open rejected: url must be https:// or private LAN http://");
                return;
            }
            final String tok = token == null ? "" : token.trim();
            if (!tok.isEmpty() && !isSafeToken(tok)) {
                Log.w(TAG, "GAHub.open rejected: unsafe token characters");
                return;
            }
            wv.post(new Runnable() {
                @Override
                public void run() {
                    if (tok.isEmpty()) {
                        wv.loadUrl(base + "/");
                        return;
                    }
                    CookieManager cm = CookieManager.getInstance();
                    cm.setAcceptCookie(true);
                    String cookie = "ga_mobile_token=" + tok + "; Path=/; HttpOnly; SameSite=Lax"
                            + (base.regionMatches(true, 0, "https://", 0, 8) ? "; Secure" : "");
                    cm.setCookie(base + "/", cookie, new ValueCallback<Boolean>() {
                        @Override
                        public void onReceiveValue(Boolean ok) {
                            cm.flush();
                            wv.post(new Runnable() {
                                @Override
                                public void run() {
                                    wv.loadUrl(base + "/");
                                }
                            });
                        }
                    });
                }
            });
        }

        /**
         * 切回本地 hub 首页。
         * @JavascriptInterface 方法默认在 JavaBridge 后台线程被调用，
         * 故用 runOnUiThread 切回 UI 线程后再调用外层 openHub()。
         */
        @JavascriptInterface
        public void openHub() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    MainActivity.this.openHub();
                }
            });
        }

        /** openHub() 的别名，兼容不同前端的调用约定。 */
        @JavascriptInterface
        public void switchHost() {
            openHub();
        }
    }

    /* ---------------- 原生 JS 接口：GAHealth ---------------- */

    public class GAHealth {
        /**
     * 并发探测多个 <url>/healthz；结果通过
     * window.__gaHealthResult("<JSON 字符串>") 回传，形如
     * {"https://a.ts.net":{"status":"online","ms":123},"https://b.ts.net":{"status":"offline","ms":-1}}。
     * ms 为整次 /healthz 请求耗时（毫秒），离线为 -1。仅接受 https:// URL。
     * 一次只处理一批（probeControl 单线程串行），批次之间不会互相覆盖。
     */
        @JavascriptInterface
        public void probeAsync(final String urlsJson) {
            final List<String> targets = new ArrayList<>();
            try {
                JSONArray arr = new JSONArray(urlsJson == null ? "[]" : urlsJson);
                for (int i = 0; i < arr.length() && targets.size() < PROBE_MAX_URLS; i++) {
                    String u = normalizeBaseUrl(arr.optString(i, ""));
                    if (u != null && !targets.contains(u)) targets.add(u);
                }
            } catch (Exception e) {
                Log.w(TAG, "GAHealth.probeAsync bad input: " + e.getMessage());
                return;
            }
            if (targets.isEmpty()) return;

            probeControl.execute(new Runnable() {
                @Override
                public void run() {
                    final JSONObject result = new JSONObject();
                    final CountDownLatch latch = new CountDownLatch(targets.size());
                    for (final String u : targets) {
                        probePool.execute(new Runnable() {
                            @Override
                            public void run() {
                                int ms = probeOne(u);
                                synchronized (result) {
                                    try {
                                        JSONObject item = new JSONObject();
                                        item.put("status", ms >= 0 ? "online" : "offline");
                                        item.put("ms", ms >= 0 ? ms : -1);
                                        result.put(u, item);
                                    } catch (Exception ignored) {
                                    }
                                }
                                latch.countDown();
                            }
                        });
                    }
                    try {
                        latch.await(PROBE_WAIT_SECONDS, TimeUnit.SECONDS);
                    } catch (InterruptedException ignored) {
                    }
                    final String js = "(function(){var s=" + JSONObject.quote(result.toString())
                            + ";if(window.__gaHealthResult){window.__gaHealthResult(s);}})()";
                    WebView wv = MainActivity.this.bridge != null ? MainActivity.this.bridge.getWebView() : null;
                    if (wv != null) {
                        wv.post(new Runnable() {
                            @Override
                            public void run() {
                                wv.evaluateJavascript(js, null);
                            }
                        });
                    }
                }
            });
        }
    }

    /* ---------------- 原生 JS 接口：GAProjects ---------------- */

    public class GAProjects {
        /**
         * 并发获取多台电脑的工作区/项目列表：GET <url>/api/chat/sessions
         * （Header X-Mobile-Token: <token>，token 为空时不加）。
         * 结果经 window.__gaProjectsResult("<JSON 字符串>") 回传，形如
         * {"https://a.ts.net":{"ok":true,"projects":[{"id":"..","name":".."}],"ungrouped":true}}。
         */
        @JavascriptInterface
        public void fetchAsync(final String profilesJson) {
            final List<String> urls = new ArrayList<>();
            final List<String> tokens = new ArrayList<>();
            try {
                JSONArray arr = new JSONArray(profilesJson == null ? "[]" : profilesJson);
                for (int i = 0; i < arr.length() && urls.size() < PROJ_MAX_PROFILES; i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    String u = normalizeBaseUrl(o.optString("url", ""));
                    if (u == null || urls.contains(u)) continue;
                    String tok = o.optString("token", "").trim();
                    if (!tok.isEmpty() && !isSafeToken(tok)) tok = "";
                    urls.add(u);
                    tokens.add(tok);
                }
            } catch (Exception e) {
                Log.w(TAG, "GAProjects.fetchAsync bad input: " + e.getMessage());
                return;
            }
            if (urls.isEmpty()) return;

            projControl.execute(new Runnable() {
                @Override
                public void run() {
                    final JSONObject result = new JSONObject();
                    final CountDownLatch latch = new CountDownLatch(urls.size());
                    for (int i = 0; i < urls.size(); i++) {
                        final String base = urls.get(i);
                        final String tok = tokens.get(i);
                        projPool.execute(new Runnable() {
                            @Override
                            public void run() {
                                JSONObject r = fetchProjectsOne(base, tok);
                                synchronized (result) {
                                    try { result.put(base, r); } catch (Exception ignored) {}
                                }
                                latch.countDown();
                            }
                        });
                    }
                    try {
                        latch.await(PROJ_WAIT_SECONDS, TimeUnit.SECONDS);
                    } catch (InterruptedException ignored) {
                    }
                    synchronized (result) {
                        for (String u : urls) {
                            if (!result.has(u)) {
                                try {
                                    JSONObject t = new JSONObject();
                                    t.put("ok", false);
                                    t.put("error", "timeout");
                                    result.put(u, t);
                                } catch (Exception ignored) {}
                            }
                        }
                    }
                    final String js = "window.__gaProjectsResult && window.__gaProjectsResult("
                            + JSONObject.quote(result.toString()) + ")";
                    WebView wv = MainActivity.this.bridge != null ? MainActivity.this.bridge.getWebView() : null;
                    if (wv != null) {
                        wv.post(new Runnable() {
                            @Override
                            public void run() {
                                wv.evaluateJavascript(js, null);
                            }
                        });
                    }
                }
            });
        }
    }

    /** 获取一台电脑的项目/工作区列表。 */
    private JSONObject fetchProjectsOne(String base, String token) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        try {
            URL u = new URL(base + "/api/chat/sessions");
            conn = (HttpURLConnection) u.openConnection();
            conn.setConnectTimeout(PROJ_TIMEOUT_MS);
            conn.setReadTimeout(PROJ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/json");
            if (token != null && !token.isEmpty()) conn.setRequestProperty("X-Mobile-Token", token);
            int code = conn.getResponseCode();
            if (code != 200) {
                out.put("ok", false);
                out.put("error", "http_" + code);
                return out;
            }
            InputStream in = conn.getInputStream();
            String body;
            try {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                int total = 0;
                while ((n = in.read(buf)) > 0 && total < PROJ_MAX_BODY) {
                    bos.write(buf, 0, n);
                    total += n;
                }
                body = new String(bos.toByteArray(), StandardCharsets.UTF_8);
            } finally {
                try { in.close(); } catch (Exception ignored) {}
            }
            JSONObject root = new JSONObject(body);

            final LinkedHashMap<String, String> idToName = new LinkedHashMap<>();
            JSONArray items = root.optJSONArray("project_items");
            if (items == null) items = root.optJSONArray("projects");
            if (items != null) {
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it == null) continue;
                    String id = it.optString("id", "").trim();
                    String name = it.optString("name", "").trim();
                    if (id.isEmpty() && name.isEmpty()) continue;
                    if (id.isEmpty()) id = name;
                    if (name.isEmpty()) name = id;
                    if (idToName.containsKey(id)) continue;
                    idToName.put(id, name);
                }
            }

            final List<String> order = new ArrayList<>();
            final List<String> orderLower = new ArrayList<>();
            JSONArray orderArr = root.optJSONArray("project_order");
            if (orderArr != null) {
                for (int i = 0; i < orderArr.length(); i++) {
                    String k = orderArr.optString(i, "").trim();
                    if (!k.isEmpty()) {
                        order.add(k);
                        orderLower.add(k.toLowerCase());
                    }
                }
            }
            List<String> ids = new ArrayList<>(idToName.keySet());
            if (!order.isEmpty()) {
                Collections.sort(ids, new Comparator<String>() {
                    @Override
                    public int compare(String a, String b) {
                        return orderIndex(a, order, orderLower) - orderIndex(b, order, orderLower);
                    }
                });
            }
            JSONArray projects = new JSONArray();
            for (String id : ids) {
                JSONObject p = new JSONObject();
                p.put("id", id);
                p.put("name", idToName.get(id));
                projects.put(p);
            }

            boolean ungrouped = false;
            JSONArray sessions = root.optJSONArray("sessions");
            if (sessions != null) {
                for (int i = 0; i < sessions.length(); i++) {
                    JSONObject s = sessions.optJSONObject(i);
                    if (s == null) continue;
                    String pm = s.optString("project_mode", "");
                    if (pm == null || pm.trim().isEmpty()) { ungrouped = true; break; }
                }
            }

            out.put("ok", true);
            out.put("projects", projects);
            out.put("ungrouped", ungrouped);
            return out;
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", "exception");
            } catch (Exception ignored) {}
            return out;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    private static int orderIndex(String id, List<String> order, List<String> orderLower) {
        int i = order.indexOf(id);
        if (i >= 0) return i;
        String l = id == null ? "" : id.toLowerCase();
        i = orderLower.indexOf(l);
        return i >= 0 ? i : Integer.MAX_VALUE;
    }

    /** 探测一台电脑：GET <base>/healthz，HTTP 200 且响应体（去空白后）含 "ok":true 视为在线；返回耗时毫秒，失败返回 -1。 */
    private int probeOne(String base) {
        HttpURLConnection conn = null;
        long t0 = System.nanoTime();
        try {
            URL u = new URL(base + "/healthz");
            conn = (HttpURLConnection) u.openConnection();
            conn.setConnectTimeout(PROBE_TIMEOUT_MS);
            conn.setReadTimeout(PROBE_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/json");
            int code = conn.getResponseCode();
            if (code != 200) return -1;
            InputStream in = conn.getInputStream();
            try {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                int total = 0;
                while ((n = in.read(buf)) > 0 && total < PROBE_MAX_BODY) {
                    bos.write(buf, 0, n);
                    total += n;
                }
                String body = new String(bos.toByteArray(), StandardCharsets.UTF_8);
                String compact = body.replaceAll("\\s+", "");
                if (!compact.contains("\"ok\":true")) return -1;
                long ms = (System.nanoTime() - t0) / 1000000L;
                return ms < 0 ? 0 : (int) ms;
            } finally {
                try { in.close(); } catch (Exception ignored) {}
            }
        } catch (Exception e) {
            return -1;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    /* ---------------- 校验工具 ---------------- */

    /**
     * 统一地址校验：接受任意合法 https:// URL；http:// 仅允许私有局域网主机
     * （RFC1918 IPv4：10/8、172.16/12、192.168/16；或 *.local）。允许端口与路径，去掉尾部斜杠后返回；不合法返回 null。
     */
    static String normalizeBaseUrl(String raw) {
        if (raw == null) return null;
        String v = raw.trim();
        if (v.isEmpty()) return null;
        boolean isHttps = v.regionMatches(true, 0, "https://", 0, 8);
        boolean isHttp = v.regionMatches(true, 0, "http://", 0, 7);
        if (!isHttps && !isHttp) return null;
        while (v.endsWith("/")) v = v.substring(0, v.length() - 1);
        Uri u = Uri.parse(v);
        String scheme = u.getScheme();
        String host = u.getHost();
        if (scheme == null || host == null || host.isEmpty()) return null;
        if (u.getQuery() != null || u.getFragment() != null) return null;
        if (u.getUserInfo() != null) return null;
        if (isHttps) {
            if (!scheme.equalsIgnoreCase("https")) return null;
            return v;
        }
        if (!scheme.equalsIgnoreCase("http")) return null;
        if (!isPrivateLanHost(host)) return null;
        return v;
    }

    /** 私有局域网主机：严格 4 段 IPv4（每段 0..255，无前导零）且落在 RFC1918 网段，或 *.local 主机名。 */
    static boolean isPrivateLanHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.US);
        if (h.endsWith(".local")) {
            String label = h.substring(0, h.length() - 6);
            if (label.isEmpty()) return false;
            String[] labels = label.split("\\.", -1);
            for (String part : labels) {
                if (part.isEmpty() || part.length() > 63) return false;
                if (part.charAt(0) == '-' || part.charAt(part.length() - 1) == '-') return false;
                for (int i = 0; i < part.length(); i++) {
                    char c = part.charAt(i);
                    boolean ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
                    if (!ok) return false;
                }
            }
            return true;
        }
        String[] parts = h.split("\\.", -1);
        if (parts.length != 4) return false;
        int[] o = new int[4];
        for (int i = 0; i < 4; i++) {
            String p = parts[i];
            if (p.isEmpty() || p.length() > 3) return false;
            if (p.length() > 1 && p.charAt(0) == '0') return false;
            for (int j = 0; j < p.length(); j++) {
                char c = p.charAt(j);
                if (c < '0' || c > '9') return false;
            }
            int val = Integer.parseInt(p);
            if (val > 255) return false;
            o[i] = val;
        }
        if (o[0] == 10) return true;
        if (o[0] == 172 && o[1] >= 16 && o[1] <= 31) return true;
        if (o[0] == 192 && o[1] == 168) return true;
        return false;
    }

    /** Cookie 值里不允许 ; 空白或非 ASCII 字符。 */
    static boolean isSafeToken(String tok) {
        for (int i = 0; i < tok.length(); i++) {
            char c = tok.charAt(i);
            if (c <= 0x20 || c >= 0x7f || c == ';' || c == ',') return false;
        }
        return true;
    }

    /**
     * 原生文本文件保存桥（v9 新增）。
     * JS 侧调用 {@code window.GADownload.saveTextFile(filename, mimeType, content)}，
     * 同步返回 JSON 字符串：成功 {"ok":true,"name":...,"location":...}，
     * 失败 {"ok":false,"error":...}。任何异常都不会抛回 JS。
     */
    private class GADownload {

        private static final int MAX_BYTES = 8 * 1024 * 1024; // 8 MiB
        private static final int MAX_NAME_LEN = 120;

        @JavascriptInterface
        public String saveTextFile(String filename, String mimeType, String content) {
            try {
                String safeName = sanitizeFilename(filename);
                String mime = normalizeMime(mimeType);
                String body = content == null ? "" : content;
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > MAX_BYTES) {
                    return errorJson("file_too_large");
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    return saveViaMediaStore(safeName, mime, bytes);
                }
                return saveViaLegacyFile(safeName, bytes);
            } catch (Throwable t) {
                Log.w("GADownload", "saveTextFile failed", t);
                return errorJson(t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            }
        }

        private String errorJson(String msg) {
            try {
                JSONObject o = new JSONObject();
                o.put("ok", false);
                o.put("error", msg);
                return o.toString();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"internal_error\"}";
            }
        }

        /** 取 basename，剔除控制字符与 Windows 非法文件名字符；".." / "." / 空串回退 download.txt；限长 120（保留扩展名）。 */
        private String sanitizeFilename(String name) {
            String base = name == null ? "" : name;
            int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
            if (slash >= 0) base = base.substring(slash + 1);
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < base.length(); i++) {
                char c = base.charAt(i);
                if (c < 0x20 || c == 0x7f) continue;            // 控制字符
                if ("<>:\"/\\|?*".indexOf(c) >= 0) continue;    // 非法文件名字符
                sb.append(c);
            }
            String out = sb.toString().trim();
            if (out.isEmpty() || out.equals(".") || out.equals("..")) out = "download.txt";
            if (out.length() > MAX_NAME_LEN) {
                String ext = "";
                int dot = out.lastIndexOf('.');
                if (dot >= 0 && out.length() - dot <= 12) ext = out.substring(dot);
                out = out.substring(0, MAX_NAME_LEN - ext.length()) + ext;
            }
            return out;
        }

        /** MIME 为空回退 text/plain；含 ';'（如 text/markdown;charset=utf-8）只取主类型并 trim。 */
        private String normalizeMime(String mime) {
            if (mime == null || mime.trim().isEmpty()) return "text/plain";
            String m = mime;
            int semi = m.indexOf(';');
            if (semi >= 0) m = m.substring(0, semi);
            m = m.trim();
            return m.isEmpty() ? "text/plain" : m;
        }

        /** Android 10+：MediaStore.Downloads 写入系统 Downloads，无需运行时权限。 */
        private String saveViaMediaStore(String safeName, String mime, byte[] bytes) {
            Uri uri = null;
            try {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                values.put(MediaStore.Downloads.MIME_TYPE, mime);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return errorJson("insert_failed");
                OutputStream os = getContentResolver().openOutputStream(uri);
                if (os == null) {
                    getContentResolver().delete(uri, null, null);
                    return errorJson("open_output_failed");
                }
                try {
                    os.write(bytes);
                    os.flush();
                } finally {
                    os.close();
                }
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("name", safeName);
                o.put("location", "Downloads/" + safeName);
                return o.toString();
            } catch (Throwable t) {
                if (uri != null) {
                    try {
                        getContentResolver().delete(uri, null, null);
                    } catch (Throwable ignored) {
                        // 清理失败不影响错误上报
                    }
                }
                Log.w("GADownload", "media store save failed", t);
                return errorJson(t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            }
        }

        /** Android 8/9（API 26-28）：应用私有目录回退，避免未申请运行时存储权限崩溃；同名直接覆盖。 */
        private String saveViaLegacyFile(String safeName, byte[] bytes) throws Exception {
            File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) dir = getFilesDir();
            if (!dir.exists()) dir.mkdirs();
            File file = new File(dir, safeName);
            OutputStream os = new FileOutputStream(file);
            try {
                os.write(bytes);
                os.flush();
            } finally {
                os.close();
            }
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("name", file.getName());
            o.put("location", file.getAbsolutePath());
            return o.toString();
        }
    }
}
