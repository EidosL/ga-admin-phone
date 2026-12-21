# GA Admin phone

Phone access to the local GA Admin service: a PWA (Python server + web frontend),
a Capacitor 9 Android shell, research notes, and deliverables.

Layout:

- `GA admin phone/` — workspace notes (`AGENTS.md`, `CONTEXT.md`, `research/`,
  `deliverables/`, `_tools/`) and the `android-app/` Capacitor shell source.
- `ga-admin-mobile-pwa/` — `server/` (Python) and `web/` (frontend) for the PWA.

Runtime secrets (`.mobile_token`, `*.token`, `.env*`, logs) are excluded from
this repository. See `ga-admin-mobile-pwa/README.md` for setup details.

License: MIT (see `LICENSE`).
