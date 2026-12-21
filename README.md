# GA Admin Phone

Phone access to a local **GA Admin** service: a PWA (Python reverse-proxy +
web frontend) and a Capacitor 9 Android shell that loads the PWA.

The desktop GA Admin app must already be running on the same machine
(upstream, default `http://127.0.0.1:51772`); this project only fronts it
for phone browsers / the Android app.

## Layout

```
server/        Python reverse proxy + PWA static host (listens on :51775)
web/           PWA frontend served by server/app.py
android-app/   Capacitor 9 shell (build_apk.bat produces the APK)
tutorial/      Step-by-step setup tutorial (index.html) + agent quickstart
```

## Quick start (PWA)

Requirements: Python 3.10+ on `PATH`.

1. Start the desktop GA Admin app.
2. Start the proxy with a token gate:

   ```bat
   server\run_mobile_token.bat
   ```

   This generates `server\.mobile_token` (git-ignored, never committed) and
   starts `server\app.py` listening on `0.0.0.0:51775`, proxying to the
   upstream. Open `http://<PC-LAN-IP>:51775` on your phone and enter the
   token shown in the console / stored in `.mobile_token`.

   To bind a custom port / token: `server\start_mobile.bat [port] [token]`.
   To stop: `server\stop_mobile.bat [port]`.

3. (Optional) Point the proxy at your GA Admin install's runtime file so it
   auto-detects the upstream port:

   ```bat
   set GA_RUNTIME_JSON=D:\path\to\ga-admin\runtime.local.json
   server\run_mobile_token.bat
   ```

   Without it, the default upstream `http://127.0.0.1:51772` is used.

Full walkthrough: [`tutorial/index.html`](tutorial/index.html) — including
Tailscale / Funnel access from outside the LAN. For agents, see
[`tutorial/AGENT_QUICKSTART.md`](tutorial/AGENT_QUICKSTART.md).

## Build the Android APK

Requirements: Node 20+, Android SDK (platform 35 + build-tools 35) and
JDK 17+.

```bat
cd android-app
npm install
build_apk.bat
```

`build_apk.bat` locates the SDK/JDK via `ANDROID_HOME` / `ANDROID_SDK_ROOT`
/ `JAVA_HOME`, or via a sibling `toolchain/` folder next to the repo root
(`toolchain\android-sdk`, `toolchain\jdk-17`). The APK is written to
`android-app\apk\ga-admin-phone-debug.apk`. The app loads the PWA from the
URL configured in `android-app\capacitor.config.json` (default
`http://127.0.0.1:51775/` — change it to your PC's LAN / Tailscale address
before building for a real phone).

## Security

Runtime secrets (`.mobile_token`, `*.token`, `.env*`, logs) are excluded
from this repository by `.gitignore`. Always run the proxy with a token
when it is reachable beyond loopback. See `server\run_mobile_token.bat`.

License: MIT (see `LICENSE`).
