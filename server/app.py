"""ga-admin-mobile-pwa :: Wave 1-A reverse-proxy + PWA static host.

A standalone FastAPI service that:
  * reverse-proxies every ``/api/*`` request to the upstream ga-admin service
    (default ``http://127.0.0.1:51772``) with zero-buffering SSE streaming;
  * hosts the PWA static assets from ``../web``;
  * exposes an unauthenticated ``/healthz`` that probes the upstream;
  * optionally enforces a mobile access token gate (``GA_MOBILE_TOKEN``).

It NEVER touches / restarts the upstream ga-admin process; it only makes
read/write HTTP calls against it like any client would.

Run directly:  ``python server/app.py [--host H] [--port P] [--upstream U]
                [--token T] [--web-dir D]``
Config is read from CLI args first, then environment variables, then defaults:
  GA_MOBILE_HOST / GA_MOBILE_PORT / GA_UPSTREAM_URL / GA_MOBILE_TOKEN / WEB_DIR
"""
from __future__ import annotations

import argparse
import asyncio
import contextlib
import gzip
import hmac
import ipaddress
import json
import logging
import mimetypes
import os
import time
import typing
from contextlib import asynccontextmanager

import httpx
import uvicorn
import websockets
from websockets.exceptions import ConnectionClosedOK
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    Response,
    StreamingResponse,
)
from starlette.background import BackgroundTask
from starlette.datastructures import MutableHeaders
from urllib.parse import parse_qsl, urlencode, urlsplit

# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #
PROXY_VERSION = "1.0.0"
PROXY_NAME = "ga-admin-mobile-pwa"

DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 51775
DEFAULT_UPSTREAM = "http://127.0.0.1:51772"
# Set GA_RUNTIME_JSON to your ga-admin install's runtime.local.json to
# auto-detect the upstream port; without it the DEFAULT_UPSTREAM is used.
DEFAULT_RUNTIME_JSON = ""

# web dir default: <project>/web  (app.py lives in <project>/server)
_HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_WEB_DIR = os.path.normpath(os.path.join(_HERE, os.pardir, "web"))

# Request headers we forward upstream (everything else hop-by-hop is dropped).
# We forward *all* non-hop-by-hop headers, but these are the ones the spec calls
# out as required; keeping them explicit documents intent.
FORWARD_REQUEST_HEADERS = (
    "x-ga-confirm",
    "authorization",
    "cookie",
    "content-type",
    "accept",
    "last-event-id",
    "range",
    "user-agent",
)

# Hop-by-hop request headers that MUST NOT be forwarded (httpx recomputes the
# ones it owns, e.g. content-length / host).
HOP_BY_HOP_REQUEST = frozenset(
    {
        "host",
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
        "content-length",
    }
)

# Response headers we strip when relaying a normal (non-SSE) response.
HOP_BY_HOP_RESPONSE = frozenset(
    {
        "transfer-encoding",
        "content-encoding",
        "content-length",
        "connection",
    }
)

# Paths that bypass the mobile auth gate entirely.
AUTH_ALLOWLIST_EXACT = frozenset(
    {
        "/healthz",
        "/manifest.webmanifest",
        "/sw.js",
        "/api/mobile-auth/login",
        "/api/mobile-auth/status",
        "/api/mobile-auth/logout",
    }
)
AUTH_ALLOWLIST_PREFIXES = ("/icons/",)

# r12 hardening: WebSocket relay message cap.  ``max_size=None`` previously let
# a malicious client (or a compromised upstream) grow the frame buffer without
# bound; override via GA_WS_MAX_MESSAGE_SIZE.
WS_MAX_MESSAGE_SIZE = int(
    os.environ.get("GA_WS_MAX_MESSAGE_SIZE", str(8 * 1024 * 1024))
)

# r12 hardening: request bodies larger than this are rejected with 413 before
# any buffering happens; override via GA_MAX_REQUEST_BODY_BYTES.
MAX_REQUEST_BODY_BYTES = int(
    os.environ.get("GA_MAX_REQUEST_BODY_BYTES", str(32 * 1024 * 1024))
)

# r22 hardening (R21-P1-1): the UNAUTHENTICATED login endpoint gets a much
# stricter body cap than the generic proxy limit -- a login request is a few
# dozen bytes, so anything beyond 8 KiB is rejected with 413 before it can be
# buffered into memory (single-request OOM / DoS).
MAX_LOGIN_BODY_BYTES = 8 * 1024

# r12 hardening (P0-2): only these extensions may be served as static files;
# anything else 404s instead of falling back to the SPA index.
STATIC_FILE_EXTS = frozenset(
    {
        ".js", ".mjs", ".css", ".map", ".png", ".jpg", ".jpeg", ".webp",
        ".svg", ".ico", ".json", ".webmanifest", ".woff", ".woff2", ".ttf",
        ".html",
    }
)
STATIC_DIR_PREFIXES = ("src/", "styles/", "assets/", "icons/")

PROXY_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]

# Hosts that mean "listen on every interface" -> reachable from the LAN.
INSECURE_HOSTS = frozenset({"0.0.0.0", "::", ""})

SECURITY_WARNING_MESSAGE = (
    "当前服务监听 0.0.0.0 且未设置 GA_MOBILE_TOKEN，"
    "局域网内设备可免鉴权操作，建议配置访问令牌或仅绑定本地/Tailscale 网络"
)

logger = logging.getLogger("ga-admin-mobile-pwa")


# --------------------------------------------------------------------------- #
# Settings
# --------------------------------------------------------------------------- #
def _validate_local_upstream_url(raw: str) -> str | None:
    """Accept only http://127.0.0.1:<port> or http://localhost:<port>, strip trailing '/'."""
    if not isinstance(raw, str):
        return None
    s = raw.strip().rstrip("/")
    if not s:
        return None
    try:
        parts = urlsplit(s)
    except ValueError:
        return None
    if parts.scheme != "http":
        return None
    if parts.username is not None or parts.password is not None:
        return None
    if parts.hostname not in ("127.0.0.1", "localhost"):
        return None
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        return None
    try:
        port = parts.port
    except ValueError:
        return None
    if port is None or not (1 <= port <= 65535):
        return None
    return f"http://{parts.hostname}:{port}"


def _read_runtime_upstream(path: str) -> str | None:
    """Read upstream URL from runtime.local.json; return None if missing/invalid."""
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    url_val = data.get("url")
    if isinstance(url_val, str):
        valid = _validate_local_upstream_url(url_val)
        if valid:
            return valid
    port_val = data.get("port")
    if isinstance(port_val, int) and not isinstance(port_val, bool):
        return _validate_local_upstream_url(f"http://127.0.0.1:{port_val}")
    if isinstance(port_val, str) and port_val.isdigit():
        return _validate_local_upstream_url(f"http://127.0.0.1:{port_val}")
    return None


class Settings:
    """Resolved runtime configuration."""

    __slots__ = (
        "host",
        "port",
        "upstream_url",
        "token",
        "web_dir",
        "auto_upstream",
        "runtime_json_path",
        "_runtime_mtime",
    )

    def __init__(
        self,
        host: str = DEFAULT_HOST,
        port: int = DEFAULT_PORT,
        upstream_url: str = DEFAULT_UPSTREAM,
        token: str = "",
        web_dir: str = DEFAULT_WEB_DIR,
        auto_upstream: bool = False,
        runtime_json_path: str = DEFAULT_RUNTIME_JSON,
    ) -> None:
        self.host = host
        self.port = int(port)
        self.upstream_url = (upstream_url or "").rstrip("/")
        self.token = token or ""
        self.web_dir = web_dir
        self.auto_upstream = bool(auto_upstream)
        self.runtime_json_path = runtime_json_path or DEFAULT_RUNTIME_JSON
        self._runtime_mtime: tuple[int, int] | None = None
        if self.auto_upstream:
            self.resolve_upstream_url(force_reload=True, _log_change=False)

    def resolve_upstream_url(
        self, force_reload: bool = False, *, _log_change: bool = True
    ) -> str:
        """Return active upstream URL; in auto mode hot-reload from runtime.local.json by mtime."""
        if not self.auto_upstream:
            return self.upstream_url
        try:
            st_res = os.stat(self.runtime_json_path)
            mtime_key: tuple[int, int] | None = (st_res.st_mtime_ns, st_res.st_size)
        except OSError:
            mtime_key = None

        if not force_reload and mtime_key == self._runtime_mtime:
            return self.upstream_url

        old_url = self.upstream_url
        self._runtime_mtime = mtime_key
        new_url = (
            _read_runtime_upstream(self.runtime_json_path)
            if mtime_key is not None
            else None
        ) or DEFAULT_UPSTREAM
        self.upstream_url = new_url.rstrip("/")
        if _log_change and self.upstream_url != old_url:
            msg = f"[{PROXY_NAME}] upstream switched: {old_url} -> {self.upstream_url}"
            logger.info(msg)
            print(msg, flush=True)
        return self.upstream_url

    def __repr__(self) -> str:  # pragma: no cover - debug helper
        tok = "<set>" if self.token else "<empty>"
        return (
            f"Settings(host={self.host!r}, port={self.port!r}, "
            f"upstream_url={self.upstream_url!r}, auto_upstream={self.auto_upstream!r}, "
            f"token={tok}, web_dir={self.web_dir!r})"
        )


def _env(name: str, default: str) -> str:
    val = os.environ.get(name)
    return val if val is not None and val != "" else default


def build_settings(argv: typing.Sequence[str] | None = None) -> Settings:
    """Build Settings from CLI args (highest) -> env vars -> defaults."""
    parser = argparse.ArgumentParser(
        prog="ga-admin-mobile-pwa",
        description="Reverse proxy + PWA host for ga-admin mobile access.",
    )
    parser.add_argument("--host", default=_env("GA_MOBILE_HOST", DEFAULT_HOST))
    parser.add_argument(
        "--port", type=int, default=int(_env("GA_MOBILE_PORT", str(DEFAULT_PORT)))
    )
    parser.add_argument("--upstream", default=None)
    parser.add_argument("--token", default=_env("GA_MOBILE_TOKEN", ""))
    parser.add_argument("--web-dir", default=_env("WEB_DIR", DEFAULT_WEB_DIR))
    args = parser.parse_args(argv)
    explicit_upstream = args.upstream if args.upstream else _env("GA_UPSTREAM_URL", "")
    auto_upstream = not bool(explicit_upstream)
    runtime_json_path = _env("GA_RUNTIME_JSON", DEFAULT_RUNTIME_JSON)
    return Settings(
        host=args.host,
        port=args.port,
        upstream_url=explicit_upstream or DEFAULT_UPSTREAM,
        token=args.token,
        web_dir=args.web_dir,
        auto_upstream=auto_upstream,
        runtime_json_path=runtime_json_path,
    )


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _safe_compare(provided: str, expected: str) -> bool:
    """Constant-time string comparison (ASCII-safe via utf-8 bytes)."""
    if provided is None:
        return False
    try:
        return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))
    except Exception:
        return False


def request_has_valid_token(request: Request, token: str) -> bool:
    """Check X-Mobile-Token header, ga_mobile_token cookie, or mobile_token query."""
    if not token:
        return False
    hdr = request.headers.get("x-mobile-token")
    if hdr is not None and _safe_compare(hdr, token):
        return True
    cookie = request.cookies.get("ga_mobile_token")
    if cookie is not None and _safe_compare(cookie, token):
        return True
    query = request.query_params.get("mobile_token")
    if query is not None and _safe_compare(query, token):
        return True
    return False


def is_auth_exempt(path: str) -> bool:
    """True when the path never requires a mobile token."""
    if path in AUTH_ALLOWLIST_EXACT:
        return True
    for prefix in AUTH_ALLOWLIST_PREFIXES:
        if path.startswith(prefix):
            return True
    return False


def _is_https_request(request: Request) -> bool:
    """True when the request arrived over TLS (directly or via a TLS proxy).

    r14 (P1-3): ``X-Forwarded-Proto`` is only honoured when the direct peer is
    a trusted proxy (see :func:`_is_trusted_proxy`).  Otherwise the header is
    ignored and the real transport scheme decides, so a remote client cannot
    forge ``X-Forwarded-Proto: https`` to flip scheme-dependent behaviour
    (e.g. the ``Secure`` flag on the mobile-auth cookie).
    """
    peer = request.client.host if request.client else ""
    if _is_trusted_proxy(peer):
        proto = request.headers.get("x-forwarded-proto")
        if proto:
            return proto.split(",")[0].strip().lower() == "https"
    return request.url.scheme == "https"


def looks_like_sse_path(path: str) -> bool:
    """Path-based SSE heuristic: /stream or /events anywhere in the sub-path."""
    return ("/stream" in path) or ("/events" in path)


def is_event_stream(content_type: str | None) -> bool:
    if not content_type:
        return False
    ct = content_type.lower()
    return (
        "text/event-stream" in ct
        or "application/x-ndjson" in ct
        or "application/ndjson" in ct
    )


# --------------------------------------------------------------------------- #
# P0-A: persistent mobile SSE bridge (/api/mobile/stream/{sid})
# --------------------------------------------------------------------------- #
# The upstream chat stream endpoint is short-lived: it answers 200 with the
# events buffered since ``from=N`` (CRLF-NDJSON, one event per non-empty
# line), or 204 when nothing new is available.  The proxy therefore keeps ONE
# long-lived SSE connection to the phone and re-polls the upstream
# stream/state endpoints on its behalf, forwarding events as they appear.
# Cadence constants live at module level so tests can tighten them.
MOBILE_SSE_HEARTBEAT_SEC = 15.0  # idle gap after which a heartbeat frame goes out
MOBILE_SSE_POLL_SEC = 0.2  # gap between upstream polls while running/idle-wait
MOBILE_SSE_IDLE_GRACE_SEC = 2.5  # keep polling this long after upstream reports idle
MOBILE_SSE_DISCONNECT_POLL_SEC = 0.05  # disconnect-check granularity inside waits


def _valid_mobile_sid(sid: str) -> bool:
    """True when ``sid`` is safe to embed in upstream URLs and SSE id frames."""
    if not sid or len(sid) > 128:
        return False
    return all(c.isalnum() or c in "_.-" for c in sid)


def _sse_frame(event: str, data: str, event_id: str | None = None) -> str:
    """Format one SSE frame (single-line data); the ``id`` line is optional."""
    out = ""
    if event_id is not None:
        out += f"id: {event_id}\n"
    out += f"event: {event}\ndata: {data}\n\n"
    return out


def _lei_cursor(lei: str, sid: str) -> int:
    """Parse a ``Last-Event-ID`` header value into a cursor sequence.

    Accepts ``<sid>:<seq>`` (honoured only when the sid matches) or a bare
    ``<seq>``.  Anything else yields 0.
    """
    if not lei:
        return 0
    if ":" in lei:
        lei_sid, _, lei_tail = lei.partition(":")
        if lei_sid == sid and lei_tail.isdigit():
            return int(lei_tail)
        return 0
    if lei.isdigit():
        return int(lei)
    return 0





# --------------------------------------------------------------------------- #
# Security exposure helpers
# --------------------------------------------------------------------------- #
def is_insecure_exposure(host: str, token: str) -> bool:
    """True when the service binds every interface AND has no auth token.

    In that combination any device on the LAN can reach the proxy without
    credentials, so we surface a loud warning everywhere (log + JSON fields).
    """
    return (not token) and (host in INSECURE_HOSTS)


def security_fields(host: str, token: str) -> dict:
    """JSON fields injected into /healthz and /api/mobile-auth/status."""
    if is_insecure_exposure(host, token):
        return {"security_warning": True, "security_message": SECURITY_WARNING_MESSAGE}
    return {"security_warning": False, "security_message": ""}


# --------------------------------------------------------------------------- #
# WebSocket proxy helpers
# --------------------------------------------------------------------------- #
def websocket_has_valid_token(websocket: WebSocket, token: str) -> bool:
    """Check query param ``token``, cookie ``ga_mobile_token`` or Bearer auth."""
    if not token:
        return False
    qp = websocket.query_params.get("token")
    if qp is not None and _safe_compare(qp, token):
        return True
    cookie = websocket.cookies.get("ga_mobile_token")
    if cookie is not None and _safe_compare(cookie, token):
        return True
    auth = websocket.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        if _safe_compare(auth[7:].strip(), token):
            return True
    return False


def upstream_ws_url(upstream_url: str, sub_path: str, query: str = "") -> str:
    """Map the upstream http(s) base to ws(s) and append /api/{path} + query."""
    base = upstream_url
    if base.startswith("https://"):
        base = "wss://" + base[len("https://") :]
    elif base.startswith("http://"):
        base = "ws://" + base[len("http://") :]
    url = base + sub_path
    if query:
        url = url + "?" + query
    return url


def ws_forward_headers(websocket: WebSocket) -> dict[str, str]:
    """Forward the auth-relevant client headers upstream (hop-by-hop dropped).

    r12 (P1-4): ``x-mobile-token`` is never forwarded and the mobile session
    cookie is stripped from ``Cookie`` (other cookies survive).
    """
    out: dict[str, str] = {}
    for key in ("authorization", "cookie", "user-agent"):
        val = websocket.headers.get(key)
        if val is None:
            continue
        if key == "cookie":
            val = _strip_mobile_cookie(val)
            if not val:
                continue
        out[key] = val
    return out


async def _ws_pump_client_to_upstream(websocket: WebSocket, upstream_ws) -> None:
    """Forward every client frame upstream; close upstream when client leaves."""
    try:
        while True:
            message = await websocket.receive()
            if message.get("text") is not None:
                text = message["text"]
                # r16 (P0-2): enforce the frame cap on the client leg too --
                # oversized frames are rejected with 1009, never forwarded.
                if len(text.encode("utf-8")) > WS_MAX_MESSAGE_SIZE:
                    with contextlib.suppress(Exception):
                        await websocket.close(code=1009, reason="Message too big")
                    return
                await upstream_ws.send(text)
            elif message.get("bytes") is not None:
                data = message["bytes"]
                if len(data) > WS_MAX_MESSAGE_SIZE:
                    with contextlib.suppress(Exception):
                        await websocket.close(code=1009, reason="Message too big")
                    return
                await upstream_ws.send(data)
    except (WebSocketDisconnect, Exception):  # noqa: BLE001 - any end-of-stream
        pass
    finally:
        with contextlib.suppress(Exception):
            await upstream_ws.close()


async def _ws_pump_upstream_to_client(websocket: WebSocket, upstream_ws) -> None:
    """Forward every upstream frame to the client; close client when done.

    r19 (P1-3): the upstream leg connects with ``max_size=None``, so the frame
    cap is enforced HERE on the received frame rather than by the transport.
    An oversized frame is logged and rejected with close code 1009 -- it is
    never forwarded to the client.  Text frames are measured by their UTF-8
    byte length, matching the client->upstream pump.
    """
    closed = False
    upstream_clean = False  # r22 (R21-P1-3): True when the upstream leg
    # ended with a clean shutdown handshake (see finally below).
    try:
        while True:
            message = await upstream_ws.recv()
            if isinstance(message, (bytes, bytearray)):
                size = len(message)
            else:
                size = len(message.encode("utf-8"))
            if size > WS_MAX_MESSAGE_SIZE:
                logger.warning(
                    "upstream ws frame too big (%d bytes > cap %d); closing client",
                    size,
                    WS_MAX_MESSAGE_SIZE,
                )
                with contextlib.suppress(Exception):
                    await websocket.close(code=1009, reason="Message too big")
                closed = True
                return
            if isinstance(message, (bytes, bytearray)):
                await websocket.send_bytes(message)
            else:
                await websocket.send_text(message)
    except ConnectionClosedOK:
        # r22 (R21-P1-3): the upstream completed a CLEAN shutdown handshake --
        # mirror a normal closure (1000) to the client.  Any abnormal end falls
        # through to the generic handler and closes with 1011 in the finally.
        upstream_clean = True
    except Exception:  # noqa: BLE001 - ConnectionClosed / client gone / etc.
        pass
    finally:
        if not closed:
            with contextlib.suppress(Exception):
                if upstream_clean:
                    await websocket.close()
                else:
                    # r22 (R21-P1-3): the relay ended abnormally (upstream died
                    # mid-session, transport error) -- RFC 6455 1011 lets the
                    # client tell an upstream failure from a clean session end.
                    await websocket.close(
                        code=1011, reason="Upstream connection error"
                    )


def _strip_mobile_cookie(cookie_header: str) -> str:
    """Remove the ``ga_mobile_token`` entry from a Cookie header value.

    r12 (P1-4): the mobile session cookie is a proxy-local credential and must
    never be forwarded upstream; every other cookie survives untouched.
    """
    kept = []
    for part in cookie_header.split(";"):
        name = part.split("=", 1)[0].strip().lower()
        if name == "ga_mobile_token":
            continue
        stripped = part.strip()
        if stripped:
            kept.append(stripped)
    return "; ".join(kept)


def _strip_mobile_token_query(query: str, token_enabled: bool) -> str:
    """Remove proxy-local token params from an upstream query string.

    r16 (P0-1): ``token`` / ``mobile_token`` are credentials for the proxy's
    own auth gate; when auth is enabled they must never be forwarded to the
    upstream in a query string.  Every other param survives untouched.
    """
    if not query or not token_enabled:
        return query
    pairs = parse_qsl(query, keep_blank_values=True)
    kept = [
        (k, v) for k, v in pairs if k.lower() not in ("token", "mobile_token")
    ]
    return urlencode(kept, doseq=True)


def forward_request_headers(request: Request) -> dict[str, str]:
    """Copy client headers minus hop-by-hop ones (httpx recomputes those).

    r12 (P1-4): ``x-mobile-token`` is dropped and the mobile session cookie is
    stripped from ``Cookie`` before anything is sent upstream.
    """
    out: dict[str, str] = {}
    for key, value in request.headers.items():
        lk = key.lower()
        if lk in HOP_BY_HOP_REQUEST:
            continue
        if lk == "x-mobile-token":
            continue
        if lk == "cookie":
            value = _strip_mobile_cookie(value)
            if not value:
                continue
        out[key] = value
    return out


def filter_response_headers(headers: httpx.Headers) -> list[tuple[str, str]]:
    """Response headers minus hop-by-hop / encoding / length (recomputed).

    r12 (P1-1): returns an ordered list of ``(name, value)`` pairs instead of
    a dict so repeated headers -- most importantly multiple ``Set-Cookie``
    lines -- survive the proxy untouched.
    """
    out: list[tuple[str, str]] = []
    for key, value in headers.multi_items():
        if key.lower() in HOP_BY_HOP_RESPONSE:
            continue
        out.append((key, value))
    return out


_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def _allowed_origins() -> frozenset[str]:
    """Extra origins allowed for WebSocket handshakes (GA_ALLOWED_ORIGINS)."""
    raw = os.environ.get("GA_ALLOWED_ORIGINS", "")
    return frozenset(o.strip().lower() for o in raw.split(",") if o.strip())


def _origin_host_port(value: str) -> tuple[str, int] | None:
    """Parse an origin/host header into (hostname, port); None if malformed."""
    try:
        parts = urlsplit(value if "://" in value else "//" + value)
    except Exception:  # noqa: BLE001 - malformed header
        return None
    host = (parts.hostname or "").lower()
    if not host:
        return None
    if parts.port is not None:
        port = parts.port
    else:
        port = 443 if parts.scheme == "https" else 80
    return host, port


def _parse_host_header(value: str) -> tuple[str, int, bool]:
    """Parse a ``Host`` / ``X-Forwarded-Host`` value into ``(host, port, explicit)``.

    r14 (P0-1): unlike :func:`_origin_host_port` this does NOT substitute a
    default port -- the third element reports whether the value carried an
    explicit ``:port`` so callers can apply the right matching rule.  Returns
    ``("", -1, False)`` for empty or malformed values.
    """
    value = (value or "").strip()
    if not value:
        return "", -1, False
    if "://" in value:  # defensive: Host/XFH never carry a scheme
        value = value.split("://", 1)[1]
    try:
        parts = urlsplit("//" + value)
        host = (parts.hostname or "").lower()
    except Exception:  # noqa: BLE001 - malformed header
        return "", -1, False
    if not host:
        return "", -1, False
    port = parts.port  # None when no explicit ":port" was present
    return host, (port if port is not None else 80), port is not None


def _hosts_equivalent(a: str, b: str) -> bool:
    """True when two normalised hostnames are the same (loopback aliases count)."""
    if a == b:
        return True
    return a in _LOOPBACK_HOSTS and b in _LOOPBACK_HOSTS


def _origin_matches_host(origin_value: str, host_value: str) -> bool:
    """Match an ``Origin`` against a ``Host``/``X-Forwarded-Host`` value.

    r14 (P0-1) port rules:
      * Host carries an explicit port -> the Origin host must match (loopback
        aliases count) AND the Origin port must equal it exactly;
      * Host carries no port (e.g. a TLS-terminating reverse proxy such as
        ``tailscale serve`` forwarding ``my-pc.tailnet.ts.net``) -> the Origin
        host must match AND the Origin port must be a standard port (80/443),
        so both plain HTTP:80 and TLS HTTPS:443 are accepted.
    """
    parsed_origin = _origin_host_port(origin_value)
    if parsed_origin is None:
        return False
    ohost, oport = parsed_origin
    hhost, hport, explicit = _parse_host_header(host_value)
    if not hhost:
        return False
    if not _hosts_equivalent(ohost, hhost):
        return False
    if explicit:
        return oport == hport
    return oport in (80, 443)


def ws_origin_allowed(websocket: WebSocket) -> bool:
    """Reject cross-origin WebSocket handshakes (CSWSH defence).

    Browsers always send ``Origin`` on WebSocket handshakes.  A handshake is
    accepted when the Origin is same-origin as the ``Host`` header (see
    :func:`_origin_matches_host` for the r14 port rules), or is listed in
    ``GA_ALLOWED_ORIGINS``, or -- when the direct peer is a trusted proxy
    (r14 P0-1) -- same-origin as its ``X-Forwarded-Host``.  A missing Origin
    (non-browser client) is always allowed.
    """
    origin = websocket.headers.get("origin")
    if not origin:
        return True
    if origin.strip().lower() in _allowed_origins():
        return True
    if _origin_matches_host(origin, websocket.headers.get("host") or ""):
        return True
    # r14 (P0-1): a trusted reverse proxy (e.g. ``tailscale serve``) may rewrite
    # Host to its local target while preserving the public name in
    # X-Forwarded-Host.  Honour it only when the direct peer is trusted, so a
    # remote client cannot inject a matching X-Forwarded-Host to bypass CSWSH.
    peer = websocket.client.host if websocket.client else ""
    if _is_trusted_proxy(peer):
        xfh = websocket.headers.get("x-forwarded-host")
        if xfh and _origin_matches_host(origin, xfh):
            return True
    return False


def _media_type_for(pathname: str) -> str:
    """Best-effort media type with PWA-specific overrides."""
    lower = pathname.lower()
    if lower.endswith(".webmanifest"):
        return "application/manifest+json"
    if lower.endswith(".js"):
        return "application/javascript"
    if lower.endswith(".mjs"):
        return "text/javascript"
    guess, _ = mimetypes.guess_type(pathname)
    return guess or "application/octet-stream"


def _resolve_static(web_dir: str, rel_path: str) -> str | None:
    """Resolve rel_path under web_dir.  Returns path or None.

    r12 hardening (P0-2/P1-3):
    * any path segment starting with ``.`` (``.env``, ``.git/``, ``..``) -> None
    * the file extension must be in ``STATIC_FILE_EXTS`` -> anything else -> None
    * the resolved candidate must stay inside ``web_dir`` (normpath check).
    """
    if not rel_path:
        return None
    for seg in rel_path.replace("\\", "/").split("/"):
        if seg.startswith("."):
            return None
    ext = os.path.splitext(rel_path)[1].lower()
    if ext not in STATIC_FILE_EXTS:
        return None
    base = os.path.normpath(web_dir)
    candidate = os.path.normpath(os.path.join(base, rel_path))
    if candidate != base and not candidate.startswith(base + os.sep):
        return None
    if os.path.isfile(candidate):
        return candidate
    return None


# --------------------------------------------------------------------------- #
# Lifespan: shared httpx AsyncClient
# --------------------------------------------------------------------------- #
@asynccontextmanager
async def _lifespan(app: FastAPI):
    st = getattr(app.state, "settings", None)
    if st is not None and is_insecure_exposure(st.host, st.token):
        logger.warning(
            "SECURITY: 服务正在监听 %s 且未设置 GA_MOBILE_TOKEN，"
            "局域网内任何设备都可免鉴权访问本服务！"
            "请设置 GA_MOBILE_TOKEN 环境变量，或改用 --host 127.0.0.1 / Tailscale 地址。",
            st.host,
        )
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=10.0, read=60.0, write=10.0, pool=10.0),
        limits=httpx.Limits(max_connections=200, max_keepalive_connections=40),
        follow_redirects=False,
        # A reverse proxy must talk DIRECTLY to its upstream. With trust_env=True
        # httpx would honour HTTP(S)_PROXY / the Windows system proxy (registry),
        # which silently reroutes loopback upstreams through the proxy and turns a
        # dead upstream into a proxy-generated 502 instead of our own handler.
        trust_env=False,
    )
    app.state.client = client
    try:
        yield
    finally:
        await client.aclose()
        app.state.client = None


# --------------------------------------------------------------------------- #
# Client IP resolution (P2-3)
# --------------------------------------------------------------------------- #
def _trusted_proxy_ips() -> frozenset[str]:
    """Peer IPs whose X-Forwarded-For left hop we may trust (GA_TRUSTED_PROXIES)."""
    raw = os.environ.get("GA_TRUSTED_PROXIES", "")
    return frozenset(p.strip() for p in raw.split(",") if p.strip())


def _is_trusted_proxy(peer_ip: str) -> bool:
    """True when ``peer_ip`` may have its ``X-Forwarded-*`` headers honoured.

    r14 (P1-3 / P0-1): a direct peer is trusted when it is a loopback address
    -- a local reverse proxy such as ``tailscale serve`` connects over loopback
    and must have its forwarded headers honoured -- or when it is explicitly
    listed in ``GA_TRUSTED_PROXIES``.  A remote peer that is not listed cannot
    spoof ``X-Forwarded-Proto`` / ``X-Forwarded-Host``.
    """
    if not peer_ip:
        return False
    try:
        if ipaddress.ip_address(peer_ip).is_loopback:
            return True
    except ValueError:
        pass
    return peer_ip in _trusted_proxy_ips()


def _client_ip(request: Request) -> str:
    """r20 (P1-4): peer IP, or the right-most untrusted XFF hop when trusted.

    r19 (P1-4): walk ``X-Forwarded-For`` from the RIGHT to the left, skipping
    hops that are themselves trusted proxies (loopback, or listed in
    GA_TRUSTED_PROXIES).  The first untrusted hop is the real client -- a
    spoofed left-most value can no longer reach the rate limiter.  If every hop
    is trusted, fall back to the left-most hop (the original client as reported
    by the outermost proxy).  The XFF list is only consulted when the direct
    peer is itself a configured trusted proxy (unchanged r12 gate).
    """
    peer = request.client.host if request.client else "unknown"
    if peer in _trusted_proxy_ips():
        xff = request.headers.get("x-forwarded-for")
        if xff:
            hops = [h.strip() for h in xff.split(",") if h.strip()]
            if hops:
                for hop in reversed(hops):
                    if not _is_trusted_proxy(hop):
                        return hop
                return hops[0]
    return peer


# --------------------------------------------------------------------------- #
# Login failure tracker (P1-4)
# --------------------------------------------------------------------------- #
# r19 (P1-4): bounded login-failure tracking table.  Renamed from
# MAX_TRACKED_LOGIN_IPS; the old name is kept as an alias for compatibility.
MAX_RATE_LIMIT_ENTRIES = 2048
MAX_TRACKED_LOGIN_IPS = MAX_RATE_LIMIT_ENTRIES


def _enforce_login_failures_cap(failures: dict, now: float, keep_ip: str = "") -> None:
    """Keep ``login_failures`` strictly bounded in memory (P1-4).

    Pass 1 drops empty and fully-expired keys (idle >= 60s).  Pass 2 evicts
    least-recently-active IPs while the mapping sits at the cap and the IP we
    are about to record is unknown, so a flood of distinct source IPs can
    never grow ``app.state.login_failures`` without limit.
    """
    for ip in list(failures.keys()):
        stamps = failures[ip]
        if not stamps or now - stamps[-1] >= 60.0:
            failures.pop(ip, None)
    if keep_ip in failures or len(failures) < MAX_RATE_LIMIT_ENTRIES:
        return
    while len(failures) >= MAX_RATE_LIMIT_ENTRIES:
        oldest = min(failures, key=lambda ip: failures[ip][-1] if failures[ip] else 0.0)
        if oldest == keep_ip:
            break  # never evict the IP we are about to record
        failures.pop(oldest, None)


# --------------------------------------------------------------------------- #
# Reverse proxy
# --------------------------------------------------------------------------- #
async def _stream_sse_response(resp: httpx.Response):
    """Build a zero-buffering StreamingResponse over an upstream SSE response.

    The upstream response is closed exactly once via a shared guard, invoked both
    from the generator's ``finally`` (covers client-disconnect cancellation) and
    from a ``BackgroundTask`` (covers normal completion), so no connection leaks.
    """
    closed = {"flag": False}

    async def close_upstream() -> None:
        if closed["flag"]:
            return
        closed["flag"] = True
        try:
            await resp.aclose()
        except Exception:
            pass

    async def event_pump():
        try:
            async for chunk in resp.aiter_raw():
                if chunk:
                    yield chunk
        finally:
            await close_upstream()

    pairs = filter_response_headers(resp.headers)
    # r12 (P1-1): list-of-pairs keeps duplicates (e.g. Set-Cookie); drop any
    # cache-control / x-accel-buffering the upstream sent before re-adding ours.
    headers = MutableHeaders()
    for name, value in pairs:
        if name.lower() in ("cache-control", "x-accel-buffering"):
            continue
        headers.append(name, value)
    headers.append("cache-control", "no-cache")
    headers.append("x-accel-buffering", "no")
    # Ensure a sane content type even if upstream omitted it.
    if "content-type" not in headers:
        headers["content-type"] = "text/event-stream; charset=utf-8"

    return StreamingResponse(
        event_pump(),
        status_code=resp.status_code,
        headers=headers,
        background=BackgroundTask(close_upstream),
    )


# Bodies larger than this are never held in memory by the relay: once the
# pump buffer grows past the limit the response flips to chunked streaming
# (P1-3).  Small bodies below the limit keep the buffered fast path.
PROXY_BUFFER_LIMIT_BYTES = 2 * 1024 * 1024

# Content types streamed by policy even when small (P1-3): binary media never
# benefit from buffering, and attachment downloads are user-triggered.
_STREAM_BINARY_TYPES = frozenset(
    {
        "application/octet-stream",
        "application/zip",
        "application/pdf",
        "application/gzip",
        "application/x-tar",
        "application/vnd.android.package-archive",
    }
)


def _should_stream_relay(resp: httpx.Response) -> bool:
    """True when a non-SSE response must not be buffered in memory (P1-3).

    Streaming is preferred for: declared bodies over ``PROXY_BUFFER_LIMIT_BYTES``,
    attachment downloads, and binary media types.  Everything else keeps the
    buffered fast path; the pump in ``_relay_normal_response`` doubles as a
    safety net for responses that hide their size (chunked, no Content-Length).
    """
    cl = resp.headers.get("content-length")
    if cl is not None:
        try:
            if int(cl) > PROXY_BUFFER_LIMIT_BYTES:
                return True
        except ValueError:
            pass
    if "attachment" in (resp.headers.get("content-disposition") or "").lower():
        return True
    ct = (resp.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    if ct in _STREAM_BINARY_TYPES or ct.startswith("video/") or ct.startswith("audio/"):
        return True
    return False


async def _relay_normal_response(resp: httpx.Response, *, is_head: bool = False):
    """Relay a non-SSE upstream response, streaming large/binary bodies (P1-3).

    The body is pumped through ``aiter_bytes()`` (which decodes content-
    encoding for us).  When the whole body fits under ``PROXY_BUFFER_LIMIT_BYTES``
    and is not an attachment/binary type, it is relayed as a single buffered
    ``Response`` -- byte-identical to the historical ``aread()`` fast path.
    Otherwise it flips to a decoded ``StreamingResponse`` whose pump resumes the
    same iterator, so nothing past the limit is buffered and no connection is
    leaked: the shared ``app.state.client`` is never closed here, only the
    per-request upstream response (guarded against double close).

    r18 (P1-1): ``is_head=True`` marks a HEAD relay.  Per RFC 9110 a HEAD
    response mirrors the GET headers, so the upstream ``Content-Length`` is
    preserved verbatim (unless the payload was content-encoded) and the body
    stream is never read -- only closed.
    """
    if is_head:
        try:
            await resp.aclose()
        except Exception:  # noqa: BLE001 - best-effort cleanup
            pass
        headers = MutableHeaders()
        for name, value in filter_response_headers(resp.headers):
            headers.append(name, value)
        upstream_cl = resp.headers.get("content-length")
        if upstream_cl is not None and "content-encoding" not in resp.headers:
            # filter_response_headers strips Content-Length as hop-by-hop;
            # re-add it so HEAD advertises the same size a GET would.
            headers.append("Content-Length", upstream_cl)
        return Response(content=b"", status_code=resp.status_code, headers=headers)

    limit = PROXY_BUFFER_LIMIT_BYTES
    aiter = resp.aiter_bytes().__aiter__()  # decodes content-encoding for us
    buf = bytearray()
    overflow = False
    try:
        while True:
            try:
                chunk = await aiter.__anext__()
            except StopAsyncIteration:
                break
            if chunk:
                buf.extend(chunk)
                if len(buf) > limit:
                    overflow = True
                    break
    except BaseException:
        try:
            await resp.aclose()
        except Exception:
            pass
        raise

    if not overflow and not _should_stream_relay(resp):
        try:
            await resp.aclose()
        except Exception:
            pass
        # r12 (P1-1): append pairs so repeated headers (Set-Cookie) survive.
        headers = MutableHeaders()
        for name, value in filter_response_headers(resp.headers):
            headers.append(name, value)
        return Response(content=bytes(buf), status_code=resp.status_code, headers=headers)

    # -- streaming path ----------------------------------------------------- #
    closed = {"flag": False}

    async def close_upstream() -> None:
        if closed["flag"]:
            return
        closed["flag"] = True
        try:
            await resp.aclose()
        except Exception:
            pass

    async def decoded_pump():
        try:
            if buf:
                yield bytes(buf)
            async for chunk in aiter:
                if chunk:
                    yield chunk
        finally:
            await close_upstream()

    # The body is decoded here, so the upstream content-encoding/length must
    # not be advertised; hop-by-hop headers are already stripped by the filter.
    # r12 (P1-1): list-of-pairs keeps repeated headers (e.g. Set-Cookie).
    headers = MutableHeaders()
    for name, value in filter_response_headers(resp.headers):
        if name.lower() in ("content-encoding", "content-length"):
            continue
        headers.append(name, value)
    return StreamingResponse(
        decoded_pump(),
        status_code=resp.status_code,
        headers=headers,
        background=BackgroundTask(close_upstream),
    )


def _effective_port(parsed) -> int | None:
    """r18 (P0-1): effective port of a parsed URL.

    Returns the explicit port when given, else the scheme default
    (http=80, https=443), else ``None`` for unknown schemes.  Propagates
    ``ValueError`` for malformed or out-of-range ports; callers guard.
    """
    port = parsed.port
    if port is not None:
        return port
    if parsed.scheme == "https":
        return 443
    if parsed.scheme == "http":
        return 80
    return None


def _rewrite_location(location: str, upstream_url: str) -> str:
    """r18 (P0-1): semantic Location rewrite for upstream redirects.

    An absolute Location is relativized ONLY when its (scheme, host,
    effective port) triple matches the configured upstream exactly -- a
    plain prefix match is not enough (``:517720`` must not match
    ``:51772``), and a malformed/out-of-range port falls back to "leave
    untouched" via ``ValueError``.  When rewriting, a non-empty upstream
    base path is stripped from the location path, the result always starts
    with ``/``, and the original query and fragment are preserved.
    Relative references, external hosts and any mismatch pass through
    byte-identical.
    """
    try:
        loc = urlsplit(location)
        up = urlsplit(upstream_url)
        loc_key = (
            loc.scheme.lower(),
            (loc.hostname or "").lower(),
            _effective_port(loc),
        )
        up_key = (
            up.scheme.lower(),
            (up.hostname or "").lower(),
            _effective_port(up),
        )
    except ValueError:
        # Malformed or out-of-range port -- never rewrite, pass through.
        return location

    if not loc.scheme or not loc.netloc:
        # Already a relative reference -- nothing to rewrite.
        return location
    if loc_key != up_key:
        # Different origin (scheme, host or effective port) -- not ours.
        return location

    base_path = up.path or ""
    path = loc.path
    if base_path and path.startswith(base_path):
        path = path[len(base_path):]
    if not path.startswith("/"):
        path = "/" + path
    if loc.query:
        path += "?" + loc.query
    if loc.fragment:
        path += "#" + loc.fragment
    return path


async def reverse_proxy(request: Request, path: str):
    """Full transparent reverse proxy for /api/{path}."""
    settings: Settings = request.app.state.settings
    client: httpx.AsyncClient = request.app.state.client

    sub_path = path if path.startswith("/") else "/" + path
    upstream_path = "/api" + sub_path
    # r16 (P0-1): never leak the proxy-local mobile token upstream.
    query = _strip_mobile_token_query(request.url.query, bool(settings.token))
    upstream_base = settings.resolve_upstream_url()
    url = upstream_base + upstream_path
    if query:
        url = url + "?" + query

    sse_hint = looks_like_sse_path(sub_path)
    # SSE needs an unbounded read timeout; normal responses get a bounded one.
    if sse_hint:
        timeout = httpx.Timeout(connect=10.0, read=None, write=10.0, pool=10.0)
    else:
        timeout = httpx.Timeout(connect=10.0, read=60.0, write=10.0, pool=10.0)

    headers = forward_request_headers(request)

    # r12 (P1-2): bounded request body.  Content-Length gives a zero-read fast
    # rejection; the streaming loop below is the safety net for chunked bodies.
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > MAX_REQUEST_BODY_BYTES:
                return JSONResponse(
                    {"detail": "Request body too large"}, status_code=413
                )
        except ValueError:
            pass
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_REQUEST_BODY_BYTES:
            return JSONResponse(
                {"detail": "Request body too large"}, status_code=413
            )

    body_bytes = bytes(body) if body else None
    try:
        req = client.build_request(
            request.method,
            url,
            headers=headers,
            content=body_bytes,
            timeout=timeout,
        )
        resp = await client.send(req, stream=True)
    except httpx.ConnectError as exc:
        if settings.auto_upstream:
            new_base = settings.resolve_upstream_url(force_reload=True)
            if new_base != upstream_base:
                upstream_base = new_base
                retry_url = upstream_base + upstream_path
                if query:
                    retry_url = retry_url + "?" + query
                try:
                    req = client.build_request(
                        request.method,
                        retry_url,
                        headers=headers,
                        content=body_bytes,
                        timeout=timeout,
                    )
                    resp = await client.send(req, stream=True)
                except Exception as retry_exc:
                    return JSONResponse(
                        {
                            "error": "upstream_unreachable",
                            "detail": type(retry_exc).__name__,
                        },
                        status_code=502,
                    )
            else:
                return JSONResponse(
                    {"error": "upstream_unreachable", "detail": type(exc).__name__},
                    status_code=502,
                )
        else:
            return JSONResponse(
                {"error": "upstream_unreachable", "detail": type(exc).__name__},
                status_code=502,
            )
    except Exception as exc:  # upstream unreachable / connection / DNS / timeout
        # r16 (P1-5): exception internals can carry the internal upstream URL;
        # disclose only the exception type.
        return JSONResponse(
            {"error": "upstream_unreachable", "detail": type(exc).__name__},
            status_code=502,
        )

    content_type = resp.headers.get("content-type")
    # r18 (P0-2): only 2xx responses may take the SSE streaming path.  A
    # 401/500 on an SSE-looking path is a normal API answer and must keep its
    # real status, Content-Type and cache policy instead of being re-typed as
    # text/event-stream.
    sse_candidate = is_event_stream(content_type) or sse_hint
    # r19 (P0-1): HEAD must never take the SSE streaming pump -- a HEAD on an
    # SSE-looking path mirrors its GET counterpart (fixed Content-Length, empty
    # body) instead of being re-typed as a chunked text/event-stream.
    # P0-A (204 fix): 204/304 carry no body.  They must never enter the
    # SSE pump -- re-typing an empty 204 as text/event-stream made clients
    # treat "no new events" as a stream close.  Return a bare bodyless
    # Response with hop-by-hop / length headers stripped.
    if resp.status_code in (204, 304):
        bare_headers = MutableHeaders()
        for _name, _value in filter_response_headers(resp.headers):
            bare_headers.append(_name, _value)
        response = Response(status_code=resp.status_code, headers=bare_headers)
    elif (
        200 <= resp.status_code < 300
        and sse_candidate
        and request.method.upper() != "HEAD"
    ):
        response = await _stream_sse_response(resp)
    else:
        response = await _relay_normal_response(
            resp, is_head=(request.method == "HEAD")
        )
        # r16 (P1-4): relayed API responses are never cacheable by default;
        # an explicit upstream Cache-Control always wins.
        if "cache-control" not in resp.headers:
            response.headers["Cache-Control"] = "no-store"
    # r18 (P0-1): semantic Location rewrite -- only an absolute Location
    # whose (scheme, host, effective port) exactly matches the configured
    # upstream is relativized; everything else passes through untouched.
    location = response.headers.get("location")
    if location:
        response.headers["location"] = _rewrite_location(
            location, upstream_base
        )
    return response


# --------------------------------------------------------------------------- #
# Static / index helpers
# --------------------------------------------------------------------------- #
def _index_response(web_dir: str):
    """Serve web/index.html, or a friendly placeholder when it is not built yet."""
    idx = os.path.join(web_dir, "index.html")
    if os.path.isfile(idx):
        return FileResponse(
            idx, media_type="text/html", headers={"Cache-Control": "no-cache"}
        )
    html = (
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<title>ga-admin-mobile-pwa</title></head><body>"
        "<h1>ga-admin-mobile-pwa</h1>"
        "<p>The PWA frontend has not been built yet "
        "(<code>web/index.html</code> is missing).</p>"
        "<p>The API reverse proxy and <code>/healthz</code> endpoint are active.</p>"
        "</body></html>"
    )
    return HTMLResponse(html, headers={"Cache-Control": "no-cache"})


# --------------------------------------------------------------------------- #
# Pure-ASGI response middlewares (security headers + SSE-safe gzip)
# --------------------------------------------------------------------------- #
# Baseline hardening headers stamped onto every HTTP response when the
# endpoint did not already provide them.  Applied at the OUTERMOST layer so
# they survive any inner header rewriting (gzip, auth-gate 401s, 502s).
_CSP_HEADER_VALUE = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "connect-src 'self' ws: wss:; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "frame-ancestors 'none'"
)

_SECURITY_HEADERS: tuple[tuple[str, str], ...] = (
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
    ("referrer-policy", "same-origin"),
    ("content-security-policy", _CSP_HEADER_VALUE),
)

# Media types eligible for gzip compression.  Anything NOT listed (images,
# audio/video, wasm, octet-stream, ...) is binary and passed through untouched.
_GZIP_ALLOWED_TYPES = frozenset(
    {
        "application/javascript",
        "application/json",
        "application/manifest+json",
        "application/xml",
        "image/svg+xml",
    }
)

# Bodies smaller than this are relayed verbatim (compression not worth it).
_GZIP_MIN_SIZE = 500

# Bodies larger than this are NEVER buffered for compression (memory guard).
# Oversized responses stream through untouched instead of ballooning RAM;
# a candidate that grows past this mid-stream is flushed uncompressed.
_GZIP_MAX_BYTES = 10 * 1024 * 1024


class SecurityHeadersMiddleware:
    """Stamp baseline security headers onto every HTTP response.

    Pure ASGI: only ``http`` scopes are touched; ``websocket`` and
    ``lifespan`` pass straight through.  Headers already present are kept
    (endpoint/upstream always wins); missing ones are appended.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers") or [])
                present = {name.lower() for name, _value in headers}
                for name, value in _SECURITY_HEADERS:
                    raw_name = name.encode("latin-1")
                    if raw_name not in present:
                        headers.append((raw_name, value.encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


def _header_lookup(headers, name: bytes) -> str:
    """First value of ``name`` (lowercase bytes) in a raw ASGI header list."""
    for key, value in headers:
        if key.lower() == name:
            return value.decode("latin-1")
    return ""


def _is_compressible(content_type: str) -> bool:
    base = content_type.split(";", 1)[0].strip().lower()
    if not base:
        return False
    return base.startswith("text/") or base in _GZIP_ALLOWED_TYPES


def _gzip_start_headers(headers: list, compressed_len: int) -> list:
    """Rewrite a start-message header list for a gzip-compressed body."""
    out: list = []
    vary_seen = False
    for key, value in headers:
        lower_key = key.lower()
        if lower_key in (b"content-encoding", b"content-length"):
            continue  # recomputed for the compressed payload
        if lower_key == b"vary":
            vary_seen = True
            if b"accept-encoding" not in value.lower():
                out.append((key, value + b", Accept-Encoding"))
            continue
        out.append((key, value))
    if not vary_seen:
        out.append((b"vary", b"Accept-Encoding"))
    out.append((b"content-encoding", b"gzip"))
    out.append((b"content-length", str(compressed_len).encode("ascii")))
    return out


def _vary_start_headers(headers: list) -> list:
    """Start headers for a verbatim (uncompressed) body: advertise Vary."""
    out = list(headers)
    for key, value in out:
        if key.lower() == b"vary" and b"accept-encoding" in value.lower():
            return out
    out.append((b"vary", b"Accept-Encoding"))
    return out


class GZipMiddleware:
    """SSE-safe gzip response compression (pure ASGI, never BaseHTTPMiddleware).

    Behaviour:
      * only ``http`` scopes; websocket/lifespan pass through untouched;
      * only when the client advertises ``Accept-Encoding: gzip``;
      * compressible media types (text/*, JS, CSS, JSON, HTML, SVG, manifest,
        XML) whose body reaches 500 bytes are gzipped with
        ``Content-Encoding: gzip``, ``Vary: Accept-Encoding`` and an updated
        ``Content-Length``; smaller bodies relay verbatim (still with Vary);
      * ``text/event-stream`` (or ``x-accel-buffering: no``) responses are
        NEVER buffered or compressed - every chunk relays immediately, so
        SSE stays zero-latency;
      * responses that already carry ``Content-Encoding``, statuses 204/206/304
        (206 = Range: partial bodies must keep their byte-accurate length) and
        binary media types (images, audio/video, octet-stream, ...) are
        skipped entirely.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        req_path = scope.get("path") or ""
        if "/api/chat/stream/" in req_path or "/api/mobile/stream/" in req_path:
            await self.app(scope, receive, send)
            return

        if scope.get("method") == "HEAD":
            # r18 (P1-1): a HEAD response mirrors its GET counterpart --
            # never compress it and never touch Content-Length/Vary.
            await self.app(scope, receive, send)
            return

        accept_encoding = _header_lookup(
            scope.get("headers") or [], b"accept-encoding"
        ).lower()
        if "gzip" not in accept_encoding:
            await self.app(scope, receive, send)
            return

        # mode "hold" = buffering a compression candidate; "passthrough" = relay.
        state = {"mode": "hold", "start": None, "buf": bytearray()}

        async def flush_hold() -> None:
            start = state["start"]
            if start is None:
                return
            state["start"] = None
            body = bytes(state["buf"])
            state["buf"] = bytearray()
            if len(body) >= _GZIP_MIN_SIZE:
                compressed = gzip.compress(body, compresslevel=6)
                headers = _gzip_start_headers(
                    start.get("headers") or [], len(compressed)
                )
            else:
                compressed = body
                headers = _vary_start_headers(start.get("headers") or [])
            await send(
                {
                    "type": "http.response.start",
                    "status": start.get("status", 200),
                    "headers": headers,
                }
            )
            await send({"type": "http.response.body", "body": compressed})

        async def send_gzip(message):
            mtype = message.get("type")
            if mtype == "http.response.start":
                headers = message.get("headers") or []
                content_type = _header_lookup(headers, b"content-type")
                already_encoded = bool(_header_lookup(headers, b"content-encoding"))
                no_buffering = (
                    _header_lookup(headers, b"x-accel-buffering").strip().lower()
                    == "no"
                )
                disposition = _header_lookup(headers, b"content-disposition").lower()
                try:
                    declared_length = int(_header_lookup(headers, b"content-length"))
                except ValueError:
                    declared_length = 0
                if (
                    message.get("status", 200) in (204, 206, 304)
                    or already_encoded
                    or is_event_stream(content_type)
                    or no_buffering
                    or not _is_compressible(content_type)
                    or "attachment" in disposition
                    or declared_length > _GZIP_MAX_BYTES
                ):
                    state["mode"] = "passthrough"
                    if declared_length > _GZIP_MAX_BYTES:
                        # Memory guard refuses compression: relay verbatim but
                        # advertise Vary, same contract as the mid-stream
                        # overflow path below.
                        message = {
                            **message,
                            "headers": _vary_start_headers(headers),
                        }
                    await send(message)
                else:
                    state["mode"] = "hold"
                    state["start"] = message
            elif mtype == "http.response.body":
                if state["mode"] != "hold":
                    await send(message)
                    return
                chunk = message.get("body", b"")
                if len(state["buf"]) + len(chunk) > _GZIP_MAX_BYTES:
                    # Compression candidate grew past the memory guard: abandon
                    # compression mid-stream.  Emit the ORIGINAL start headers
                    # (with Vary, never Content-Encoding), then the bytes
                    # buffered so far plus this chunk, and relay everything
                    # that follows verbatim.  The body stays byte-complete.
                    state["mode"] = "passthrough"
                    start = state["start"]
                    state["start"] = None
                    buffered = bytes(state["buf"])
                    state["buf"] = bytearray()
                    if start is not None:
                        await send(
                            {
                                **start,
                                "headers": _vary_start_headers(
                                    start.get("headers") or []
                                ),
                            }
                        )
                    await send(
                        {
                            "type": "http.response.body",
                            "body": buffered + chunk,
                            "more_body": message.get("more_body", False),
                        }
                    )
                    return
                state["buf"].extend(chunk)
                if not message.get("more_body", False):
                    await flush_hold()
            else:
                # http.response.pathsend or any unexpected message type: a held
                # start can never complete through it; flush verbatim first.
                if state["mode"] == "hold":
                    await flush_hold()
                    state["mode"] = "passthrough"
                await send(message)

        await self.app(scope, receive, send_gzip)

        # Defensive: the app finished without emitting any body message
        # (bodiless response).  Never leave a held start dangling.
        if state["mode"] == "hold" and state["start"] is not None:
            await flush_hold()


# --------------------------------------------------------------------------- #
# App factory
# --------------------------------------------------------------------------- #
def create_app(settings: Settings | None = None, host: str | None = None) -> FastAPI:
    if settings is None:
        settings = build_settings([])
    if host:
        # Explicit bind host wins; otherwise Settings already resolved
        # CLI arg -> GA_MOBILE_HOST env -> DEFAULT_HOST.
        settings.host = host
    bind_host = settings.host
    app = FastAPI(lifespan=_lifespan, title=PROXY_NAME, version=PROXY_VERSION)
    app.state.settings = settings
    app.state.bind_host = bind_host
    # Per-IP login failure tracking (monotonic timestamps, 60s window).
    # Lives on app.state so every create_app() instance is isolated.
    app.state.login_failures: dict = {}
    token = settings.token

    # ---- mobile auth gate (only when a token is configured) ---------------- #
    @app.middleware("http")
    async def auth_gate(request: Request, call_next):
        if token:
            path = request.url.path
            if (
                not is_auth_exempt(path)
                and path.startswith("/api/")
                and not request_has_valid_token(request, token)
            ):
                return JSONResponse({"error": "mobile_auth_required"}, status_code=401)
        return await call_next(request)

    # ---- pure-ASGI response middlewares ------------------------------------ #
    # add_middleware() inserts at position 0, so the LAST registration ends up
    # OUTERMOST.  Resulting chain (outer -> inner):
    #   SecurityHeaders -> GZip -> auth_gate -> router
    # * SecurityHeaders stamps the final wire response (incl. 401/502 bodies),
    #   so hardening headers can never be lost to an inner header rewrite.
    # * GZip buffers compressible bodies and rewrites Content-Length/Encoding;
    #   text/event-stream responses bypass it entirely (zero-latency chunks).
    # Both are pure ASGI (no BaseHTTPMiddleware) so streaming/SSE is untouched.
    app.add_middleware(GZipMiddleware)
    app.add_middleware(SecurityHeadersMiddleware)

    # ---- health ------------------------------------------------------------ #
    # r22 (R21-P1-2): GET+HEAD -- liveness probes (curl -I, uptime checkers)
    # must never see 405 on the health endpoint.
    @app.api_route("/healthz", methods=["GET", "HEAD"], include_in_schema=False)
    async def healthz(request: Request):
        st: Settings = request.app.state.settings
        client: httpx.AsyncClient = request.app.state.client
        upstream_base = st.resolve_upstream_url()
        upstream_ok = False
        try:
            probe = await client.get(
                upstream_base + "/api/health", timeout=httpx.Timeout(3.0)
            )
            upstream_ok = probe.status_code == 200
        except Exception:
            upstream_ok = False
        if not upstream_ok and st.auto_upstream:
            new_base = st.resolve_upstream_url(force_reload=True)
            if new_base != upstream_base:
                upstream_base = new_base
                try:
                    probe = await client.get(
                        upstream_base + "/api/health", timeout=httpx.Timeout(3.0)
                    )
                    upstream_ok = probe.status_code == 200
                except Exception:
                    upstream_ok = False
        payload = {
            "ok": True,
            "proxy": PROXY_NAME,
            "version": PROXY_VERSION,
            "build": "r26",
            "auth_enabled": bool(st.token),
            **security_fields(st.host, st.token),
        }
        # r12 (P2-3): the internal upstream URL is only disclosed when auth is
        # disabled or the caller passed the token; ``upstream_ok`` stays public
        # so monitoring can still poll liveness without seeing topology.
        payload["upstream_ok"] = upstream_ok
        if not st.token or request_has_valid_token(request, st.token):
            payload["upstream"] = upstream_base
        # r18 (P1-6): liveness reflects live upstream state -- never cacheable.
        return JSONResponse(payload, headers={"Cache-Control": "no-store"})

    # ---- mobile auth (registered BEFORE the /api catch proxy) -------------- #
    @app.get("/api/mobile-auth/status", include_in_schema=False)
    async def mobile_status(request: Request):
        st: Settings = request.app.state.settings
        authenticated = (not st.token) or request_has_valid_token(request, st.token)
        return JSONResponse(
            {
                "auth_enabled": bool(st.token),
                "authenticated": authenticated,
                **security_fields(st.host, st.token),
            },
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/mobile-auth/login", include_in_schema=False)
    async def mobile_login(request: Request):
        # r22 (R21-P1-1): fast-path reject oversized Content-Length BEFORE any
        # auth-mode or rate-limit state work so unauthenticated oversized
        # payloads always get 413 immediately (8 KiB cap).
        declared = request.headers.get("content-length")
        if declared is not None:
            try:
                if int(declared) > MAX_LOGIN_BODY_BYTES:
                    return JSONResponse(
                        {"detail": "Request body too large"},
                        status_code=413,
                        headers={"Cache-Control": "no-store"},
                    )
            except ValueError:
                pass  # malformed length header -> the streaming guard decides
        st: Settings = request.app.state.settings
        if not st.token:
            return JSONResponse(
                {"ok": False, "error": "auth_disabled"},
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        # ---- brute-force throttle: 5 failures / 60s per client IP ---------- #
        now = time.monotonic()
        # r12 (P2-3): X-Forwarded-For is honoured ONLY when the direct peer is
        # a configured trusted proxy (GA_TRUSTED_PROXIES); otherwise the peer
        # IP wins and the header is ignored.
        client_ip = _client_ip(request)
        failures: dict = request.app.state.login_failures
        recent = [t for t in failures.get(client_ip, ()) if now - t < 60.0]
        # P1-4: an emptied window must not leave a dangling key behind.
        if recent:
            failures[client_ip] = recent
        else:
            failures.pop(client_ip, None)
        # P1-4: bound the tracker before recording this attempt (least-recently-
        # active IPs are evicted; the current IP is never evicted here).
        _enforce_login_failures_cap(failures, now, keep_ip=client_ip)
        if len(recent) >= 5:
            retry_after = max(1, int(60.0 - (now - recent[0])))
            failures[client_ip] = recent
            return JSONResponse(
                {"error": "too_many_attempts", "retry_after": retry_after},
                status_code=429,
                headers={
                    "Retry-After": str(retry_after),
                    "Cache-Control": "no-store",
                },
            )
        # r22 (R21-P1-1): streaming guard covers chunked bodies and clients
        # that lie about Content-Length; never buffers > 8 KiB.
        chunks: list[bytes] = []
        total = 0
        oversized = False
        async for chunk in request.stream():
            total += len(chunk)
            if total > MAX_LOGIN_BODY_BYTES:
                oversized = True
                break
            chunks.append(chunk)
        if oversized:
            return JSONResponse(
                {"detail": "Request body too large"},
                status_code=413,
                headers={"Cache-Control": "no-store"},
            )
        raw = b"".join(chunks)
        try:
            payload = json.loads(raw) if raw else {}
        except Exception:
            payload = {}
        submitted = payload.get("token", "") if isinstance(payload, dict) else ""
        if submitted and _safe_compare(str(submitted), st.token):
            failures.pop(client_ip, None)  # success resets the counter
            resp = JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})
            resp.set_cookie(
                "ga_mobile_token",
                st.token,
                httponly=True,
                samesite="lax",
                secure=_is_https_request(request),
                path="/",
                max_age=60 * 60 * 24 * 7,
            )
            return resp
        failures.setdefault(client_ip, []).append(now)
        return JSONResponse(
            {"error": "mobile_auth_required"},
            status_code=401,
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/mobile-auth/logout", include_in_schema=False)
    async def mobile_logout(request: Request):
        """Clear the mobile auth cookie.  Always 200; no token required."""
        resp = JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})
        resp.delete_cookie(
            "ga_mobile_token",
            path="/",
            httponly=True,
            samesite="lax",
            secure=_is_https_request(request),
        )
        return resp

    # ---- P0-A: persistent mobile SSE bridge -------------------------------- #
    # Registered BEFORE the /api catch-all proxy so this route wins; the
    # /api/* mobile token gate (auth_gate middleware) covers it automatically.
    @app.get("/api/mobile/stream/{sid}", include_in_schema=False)
    async def mobile_stream(request: Request, sid: str):
        """Persistent SSE bridge for one chat session (P0-A)."""
        settings: Settings = request.app.state.settings
        client: httpx.AsyncClient = request.app.state.client

        # Session ids are embedded into upstream URLs and SSE ``id:`` frames;
        # restrict them to URL/ID-safe characters so nothing can inject path
        # or frame syntax.
        if not _valid_mobile_sid(sid):
            return JSONResponse({"error": "invalid_sid"}, status_code=400)

        # ---- cursor resolution: query ``from`` + ``Last-Event-ID`` ----------
        try:
            from_val = int(request.query_params.get("from", "0") or "0")
        except ValueError:
            from_val = 0
        from_val = max(0, from_val)
        lei_seq = _lei_cursor(request.headers.get("last-event-id", ""), sid)
        cursor = max(from_val, lei_seq)

        hb_ms = int(MOBILE_SSE_HEARTBEAT_SEC * 1000)
        # Shared mutable bridge state for the nested pump generator.
        st = {
            "cursor": cursor,
            "saw_events": False,
            "last_write": time.monotonic(),
            "disconnected": False,
            "error": None,
            "result": None,
        }
        stream_timeout = httpx.Timeout(connect=10.0, read=None, write=10.0, pool=10.0)

        async def pump(url: str) -> typing.AsyncIterator[str]:
            """One upstream /api/chat/stream request; yields msg frames as
            lines arrive (zero buffering).  The outcome travels in
            ``st["result"]`` ('events' | 'empty' | 'error') because async
            generators cannot return values."""
            st["result"] = None
            st["error"] = None
            try:
                async with client.stream(
                    "GET", url, timeout=stream_timeout
                ) as resp:
                    if resp.status_code == 200:
                        new_lines = 0
                        async for line in resp.aiter_lines():
                            if not line.strip():
                                continue
                            if await request.is_disconnected():
                                st["disconnected"] = True
                                return
                            st["cursor"] += 1
                            st["saw_events"] = True
                            new_lines += 1
                            yield _sse_frame(
                                "msg", line, event_id=f"{sid}:{st['cursor']}"
                            )
                            st["last_write"] = time.monotonic()
                        st["result"] = "events" if new_lines else "empty"
                    elif resp.status_code == 204:
                        st["result"] = "empty"
                    else:
                        st["error"] = f"upstream_http_{resp.status_code}"
                        st["result"] = "error"
            except httpx.HTTPError as exc:
                # r16 (P1-5) style: disclose only the exception type.
                st["error"] = f"upstream_error:{type(exc).__name__}"
                st["result"] = "error"

        async def fetch_running(upstream_base: str) -> bool | None:
            """GET /api/chat/state/{sid} -> running flag; None on failure."""
            try:
                r = await client.get(
                    f"{upstream_base}/api/chat/state/{sid}",
                    timeout=httpx.Timeout(5.0, connect=5.0, read=5.0, pool=5.0),
                )
                if r.status_code != 200:
                    return None
                return bool(r.json().get("running"))
            except Exception:
                return None

        async def wait_with_heartbeat(
            deadline: float,
        ) -> typing.AsyncIterator[str]:
            """Sleep until the monotonic ``deadline`` in small steps; emits a
            heartbeat frame when the idle gap exceeds MOBILE_SSE_HEARTBEAT_SEC
            (never advancing the cursor) and stops early on disconnect."""
            while True:
                if await request.is_disconnected():
                    return
                now = time.monotonic()
                if now - st["last_write"] >= MOBILE_SSE_HEARTBEAT_SEC:
                    yield _sse_frame(
                        "heartbeat",
                        json.dumps(
                            {"ts": int(time.time() * 1000), "cursor": st["cursor"]}
                        ),
                    )
                    st["last_write"] = time.monotonic()
                if now >= deadline:
                    return
                await asyncio.sleep(
                    min(MOBILE_SSE_DISCONNECT_POLL_SEC, max(0.0, deadline - now))
                )

        def _error_frame(message: str) -> str:
            return _sse_frame(
                "error", json.dumps({"error": message, "cursor": st["cursor"]})
            )

        async def bridge() -> typing.AsyncIterator[str]:
            started = time.monotonic()
            current = None  # active pump generator; deterministically closed below
            try:
                yield _sse_frame(
                    "ready",
                    json.dumps(
                        {
                            "sid": sid,
                            "cursor": st["cursor"],
                            "heartbeat_ms": hb_ms,
                        }
                    ),
                )
                st["last_write"] = time.monotonic()
                while True:
                    if await request.is_disconnected():
                        return
                    upstream_base = settings.resolve_upstream_url()
                    url = (
                        f"{upstream_base}/api/chat/stream/{sid}"
                        f"?from={st['cursor']}"
                    )
                    current = pump(url)
                    async for frame in current:
                        yield frame
                    if st["disconnected"]:
                        return
                    if st["result"] == "error":
                        yield _error_frame(st["error"] or "upstream_error")
                        return
                    running = await fetch_running(upstream_base)
                    if running is None:
                        yield _error_frame("state_unavailable")
                        return
                    if running:
                        # Still running: short interruptible wait, then re-poll.
                        async for frame in wait_with_heartbeat(
                            time.monotonic() + MOBILE_SSE_POLL_SEC
                        ):
                            yield frame
                        continue
                    # ---- upstream idle: one catch-up pull against tail loss --
                    # NB: rebuild the URL -- the cursor may have advanced during
                    # the pump above; a stale ``from`` would replay duplicates.
                    catchup_url = (
                        f"{upstream_base}/api/chat/stream/{sid}"
                        f"?from={st['cursor']}"
                    )
                    current = pump(catchup_url)
                    async for frame in current:
                        yield frame
                    if st["disconnected"]:
                        return
                    if st["result"] == "error":
                        yield _error_frame(st["error"] or "upstream_error")
                        return
                    if st["result"] == "events":
                        continue  # tail frames recovered; back to the main loop
                    # Catch-up empty: end the stream once the initial grace
                    # period elapsed OR business events were seen at all.
                    if (
                        time.monotonic() - started >= MOBILE_SSE_IDLE_GRACE_SEC
                        or st["saw_events"]
                    ):
                        yield _sse_frame(
                            "done",
                            json.dumps(
                                {
                                    "type": "done",
                                    "cursor": st["cursor"],
                                    "reason": "idle",
                                }
                            ),
                            event_id=f"{sid}:{st['cursor']}",
                        )
                        return
                    # Within the grace window, nothing seen yet: keep polling
                    # until the grace period ends.
                    async for frame in wait_with_heartbeat(
                        time.monotonic() + MOBILE_SSE_POLL_SEC
                    ):
                        yield frame
            except asyncio.CancelledError:
                # Client vanished / server shutdown: the pump's ``async with``
                # plus the explicit aclose below release any held upstream
                # response.  Re-raise so task-cancellation semantics stay intact.
                logger.info("[mobile-stream] %s cancelled (client gone)", sid)
                raise
            finally:
                if current is not None:
                    with contextlib.suppress(RuntimeError):
                        await current.aclose()
                logger.info(
                    "[mobile-stream] %s bridge closed (cursor=%d, saw_events=%s)",
                    sid,
                    st["cursor"],
                    st["saw_events"],
                )

        headers = MutableHeaders()
        headers.append("content-type", "text/event-stream; charset=utf-8")
        headers.append("cache-control", "no-cache, no-transform")
        headers.append("x-accel-buffering", "no")
        headers.append("connection", "keep-alive")
        headers.append("content-encoding", "identity")
        headers.append("x-ga-heartbeat-ms", str(hb_ms))
        return StreamingResponse(bridge(), headers=headers, media_type=None)



    # ---- R25: mobile file diff/edit helper (read + write text files) ------ #
    # The mobile chat UI rebuilds file_patch / file_write diffs from the
    # assistant transcript; these two endpoints let the user open the current
    # file on disk and save an edit back.  Both sit under /api/ and are NOT
    # in AUTH_ALLOWLIST, so the mobile token gate covers them automatically.
    # Allowed roots: GA_MOBILE_FS_ROOTS (os.pathsep separated); when unset,
    # every existing drive root on Windows (or "/" elsewhere).
    MAX_FS_READ_BYTES = 4 * 1024 * 1024
    MAX_FS_WRITE_BYTES = 8 * 1024 * 1024

    def _fs_norm_path(raw) -> str:
        p = str(raw or "").strip().strip('"')
        if not p:
            return ""
        # Collapse accidental doubled separators (agents sometimes double-escape
        # Windows paths, e.g. E:\\\\AI_Project\\\\x -> E:\\AI_Project\\x).
        head = p[:2] if p.startswith("\\\\") else ""
        rest = p[len(head):]
        while "\\\\" in rest:
            rest = rest.replace("\\\\", "\\")
        while "//" in rest:
            rest = rest.replace("//", "/")
        return head + rest

    def _fs_allowed_roots() -> list:
        raw = os.environ.get("GA_MOBILE_FS_ROOTS", "")
        roots = [r.strip() for r in raw.split(os.pathsep) if r.strip()]
        if not roots and os.name == "nt":
            roots = [
                f"{c}:\\"
                for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                if os.path.exists(f"{c}:\\")
            ]
        if not roots:
            roots = [os.path.abspath(os.sep)]
        return [os.path.realpath(r) for r in roots]

    def _fs_key(p: str) -> str:
        p = os.path.realpath(p)
        return p.lower().replace("/", "\\") if os.name == "nt" else p

    def _fs_resolve(raw):
        p = _fs_norm_path(raw)
        if not p:
            return None, "empty_path"
        if not os.path.isabs(p):
            return None, "path_must_be_absolute"
        rp = os.path.realpath(p)
        key = _fs_key(rp)
        for root in _fs_allowed_roots():
            rk = _fs_key(root).rstrip("\\/")
            if key == rk or key.startswith(rk + ("\\" if os.name == "nt" else "/")):
                return rp, ""
        return None, "path_not_allowed"

    def _fs_decode_text(data: bytes):
        if b"\x00" in data[:8192]:
            return None, ""
        for enc in ("utf-8-sig", "gb18030"):
            try:
                return data.decode(enc), ("utf-8" if enc == "utf-8-sig" else enc)
            except UnicodeDecodeError:
                continue
        return None, ""

    @app.get("/api/mobile-fs/read", include_in_schema=False)
    async def mobile_fs_read(request: Request):
        rp, err = _fs_resolve(request.query_params.get("path", ""))
        if err:
            return JSONResponse(
                {"ok": False, "error": err},
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        if not os.path.exists(rp):
            return JSONResponse(
                {"ok": False, "error": "not_found", "path": rp},
                status_code=404,
                headers={"Cache-Control": "no-store"},
            )
        if os.path.isdir(rp):
            return JSONResponse(
                {"ok": False, "error": "is_directory", "path": rp},
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        try:
            st = os.stat(rp)
        except OSError as exc:
            return JSONResponse(
                {"ok": False, "error": "stat_failed", "detail": str(exc)[:200]},
                status_code=500,
                headers={"Cache-Control": "no-store"},
            )
        if st.st_size > MAX_FS_READ_BYTES:
            return JSONResponse(
                {"ok": False, "error": "too_large", "size": st.st_size,
                 "limit": MAX_FS_READ_BYTES},
                status_code=413,
                headers={"Cache-Control": "no-store"},
            )
        try:
            with open(rp, "rb") as fh:
                data = fh.read(MAX_FS_READ_BYTES + 1)
        except OSError as exc:
            return JSONResponse(
                {"ok": False, "error": "read_failed", "detail": str(exc)[:200]},
                status_code=500,
                headers={"Cache-Control": "no-store"},
            )
        text, enc = _fs_decode_text(data)
        if text is None:
            return JSONResponse(
                {"ok": False, "error": "binary_or_unknown_encoding", "path": rp},
                status_code=415,
                headers={"Cache-Control": "no-store"},
            )
        return JSONResponse(
            {
                "ok": True,
                "path": rp,
                "content": text,
                "encoding": enc,
                "size": st.st_size,
                "mtime": st.st_mtime,
            },
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/mobile-fs/write", include_in_schema=False)
    async def mobile_fs_write(request: Request):
        try:
            payload = await request.json()
        except Exception:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        rp, err = _fs_resolve(payload.get("path", ""))
        if err:
            return JSONResponse(
                {"ok": False, "error": err},
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        if os.path.isdir(rp):
            return JSONResponse(
                {"ok": False, "error": "is_directory", "path": rp},
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        content = payload.get("content")
        if not isinstance(content, str):
            return JSONResponse(
                {"ok": False, "error": "content_required"},
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        data = content.encode("utf-8")
        if len(data) > MAX_FS_WRITE_BYTES:
            return JSONResponse(
                {"ok": False, "error": "too_large", "size": len(data),
                 "limit": MAX_FS_WRITE_BYTES},
                status_code=413,
                headers={"Cache-Control": "no-store"},
            )
        force = bool(payload.get("force"))
        base_mtime = payload.get("base_mtime")
        if os.path.exists(rp) and base_mtime is not None and not force:
            try:
                cur = os.stat(rp).st_mtime
                if abs(float(cur) - float(base_mtime)) > 1e-3:
                    return JSONResponse(
                        {"ok": False, "error": "conflict", "mtime": cur},
                        status_code=409,
                        headers={"Cache-Control": "no-store"},
                    )
            except (TypeError, ValueError, OSError):
                pass
        parent = os.path.dirname(rp)
        if parent and not os.path.isdir(parent):
            return JSONResponse(
                {"ok": False, "error": "parent_missing", "detail": parent},
                status_code=400,
                headers={"Cache-Control": "no-store"},
            )
        tmp = f"{rp}.ga-mobile-tmp-{os.getpid()}"
        try:
            with open(tmp, "wb") as fh:
                fh.write(data)
            os.replace(tmp, rp)
            st = os.stat(rp)
        except OSError as exc:
            with contextlib.suppress(OSError):
                if os.path.exists(tmp):
                    os.remove(tmp)
            return JSONResponse(
                {"ok": False, "error": "write_failed", "detail": str(exc)[:200]},
                status_code=500,
                headers={"Cache-Control": "no-store"},
            )
        logger.info("mobile-fs write %s (%d bytes)", rp, len(data))
        return JSONResponse(
            {
                "ok": True,
                "path": rp,
                "size": st.st_size,
                "mtime": st.st_mtime,
                "lines": content.count("\n") + 1 if content else 0,
            },
            headers={"Cache-Control": "no-store"},
        )

    # ---- reverse proxy (catches every other /api/*) ------------------------ #
    @app.api_route(
        "/api/{path:path}", methods=PROXY_METHODS, include_in_schema=False
    )
    async def proxy_endpoint(request: Request, path: str):
        return await reverse_proxy(request, path)

    # ---- WebSocket bidirectional passthrough for /api/* -------------------- #
    @app.websocket("/api/{path:path}")
    async def websocket_proxy(websocket: WebSocket, path: str):
        st: Settings = websocket.app.state.settings

        # r12 (P0-1): origin check BEFORE accept() -- closing before accept
        # makes the server answer the handshake with HTTP 403 and no session.
        if not ws_origin_allowed(websocket):
            await websocket.close(code=1008)
            return

        # Auth gate (the HTTP middleware never sees websocket scopes).
        if st.token and not websocket_has_valid_token(websocket, st.token):
            await websocket.accept()
            await websocket.close(code=4401)
            return

        sub_path = path if path.startswith("/") else "/" + path
        # r16 (P0-1): never leak the proxy-local mobile token upstream.
        ws_query = _strip_mobile_token_query(websocket.url.query, bool(st.token))
        upstream_base = st.resolve_upstream_url()
        url = upstream_ws_url(upstream_base, "/api" + sub_path, ws_query)

        await websocket.accept()
        ws_headers = ws_forward_headers(websocket)
        try:
            try:
                upstream_ws = await websockets.connect(
                    url,
                    additional_headers=ws_headers,
                    # r19 (P1-3): the transport no longer caps frames; the
                    # upstream->client pump enforces WS_MAX_MESSAGE_SIZE itself and
                    # answers an oversized frame with close 1009 (never forwards
                    # it onward).  See _ws_pump_upstream_to_client.
                    max_size=None,
                    open_timeout=10.0,
                    close_timeout=2.0,
                )
            except Exception:
                if not st.auto_upstream:
                    raise
                new_base = st.resolve_upstream_url(force_reload=True)
                if new_base == upstream_base:
                    raise
                upstream_base = new_base
                retry_url = upstream_ws_url(upstream_base, "/api" + sub_path, ws_query)
                upstream_ws = await websockets.connect(
                    retry_url,
                    additional_headers=ws_headers,
                    max_size=None,
                    open_timeout=10.0,
                    close_timeout=2.0,
                )
            async with upstream_ws:
                client_task = asyncio.create_task(
                    _ws_pump_client_to_upstream(websocket, upstream_ws)
                )
                upstream_task = asyncio.create_task(
                    _ws_pump_upstream_to_client(websocket, upstream_ws)
                )
                # When either direction ends, cancel the other so neither pump
                # can hang forever; swallow all exceptions (no log spam).
                _, pending = await asyncio.wait(
                    {client_task, upstream_task},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in pending:
                    task.cancel()
                await asyncio.gather(client_task, upstream_task, return_exceptions=True)
        except Exception:  # noqa: BLE001 - upstream unreachable / handshake fail
            # r22 (R21-P1-3): an upstream connect/handshake failure is a
            # server-side gateway error -- close with 1011 so the client can
            # tell it apart from a clean session end.  The reason never carries
            # the internal upstream URL.
            with contextlib.suppress(Exception):
                await websocket.close(
                    code=1011, reason="Upstream connection error"
                )

    # ---- PWA special assets ------------------------------------------------ #
    # r22 (R21-P1-2): GET+HEAD so PWA/monitoring HEAD probes never see 405.
    @app.api_route(
        "/manifest.webmanifest", methods=["GET", "HEAD"], include_in_schema=False
    )
    async def manifest():
        found = _resolve_static(settings.web_dir, "manifest.webmanifest")
        if found:
            return FileResponse(
                found,
                media_type="application/manifest+json",
                headers={"Cache-Control": "no-cache"},
            )
        return JSONResponse({"error": "not_found"}, status_code=404)

    # r22 (R21-P1-2): GET+HEAD so PWA/monitoring HEAD probes never see 405.
    @app.api_route("/sw.js", methods=["GET", "HEAD"], include_in_schema=False)
    async def service_worker():
        found = _resolve_static(settings.web_dir, "sw.js")
        if found:
            return FileResponse(
                found,
                media_type="application/javascript",
                headers={
                    "Cache-Control": "no-cache",
                    "Service-Worker-Allowed": "/",
                },
            )
        return JSONResponse({"error": "not_found"}, status_code=404)

    # ---- catch-all: real static file, else SPA index fallback (LAST) ------- #
    # r22 (R21-P1-2): GET+HEAD -- HEAD / and HEAD /<asset> mirror the GET
    # status and headers with an empty body (h11 strips the body at protocol
    # level), so uptime probes never see 405 on the SPA/static surface.
    @app.api_route(
        "/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False
    )
    async def catch_all(full_path: str):
        if full_path:
            found = _resolve_static(settings.web_dir, full_path)
            if found:
                return FileResponse(
                    found,
                    media_type=_media_type_for(found),
                    headers={"Cache-Control": "no-cache"},
                )
            # r12 (P0-2): a missing static asset must 404 -- never fall back to
            # the SPA index.  Deep client-side routes (no static extension, not
            # under a static directory) still get the index.
            probe = full_path.replace("\\", "/")
            if probe.startswith(STATIC_DIR_PREFIXES) or (
                os.path.splitext(probe)[1].lower() in STATIC_FILE_EXTS
            ):
                return PlainTextResponse("Not Found", status_code=404)
        return _index_response(settings.web_dir)

    return app


# --------------------------------------------------------------------------- #
# Entry point
# --------------------------------------------------------------------------- #
def main(argv: typing.Sequence[str] | None = None) -> None:
    settings = build_settings(argv)
    app = create_app(settings, host=settings.host)
    tok_state = "enabled" if settings.token else "disabled"
    print(
        f"[{PROXY_NAME}] starting on {settings.host}:{settings.port} "
        f"-> upstream {settings.upstream_url} (auth {tok_state})",
        flush=True,
    )
    if is_insecure_exposure(settings.host, settings.token):
        print(f"WARNING: {SECURITY_WARNING_MESSAGE}", flush=True)
    uvicorn.run(app, host=settings.host, port=settings.port, log_level="info")


if __name__ == "__main__":
    main()