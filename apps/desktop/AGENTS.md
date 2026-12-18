# apps/desktop - Electron desktop shell (L2)

## Scope

- Owns the Electron main process, sandboxed preload bridge, desktop packaging and desktop development launcher.
- Reuses the renderer from `apps/web`; product UI and business logic stay in the web app.
- Exposes only the narrow `window.__WEMUX_DESKTOP__` bridge. Renderer code must not receive Node.js primitives.
- On launch, probes the local worker console across the environment port candidates (shared contract), then starts an installed and paired worker through its existing Windows scheduled task/supervisor or CLI. `worker_daemon_status` reports the port actually found; `worker_daemon_ensure` / `ensure_local_worker` return `reason` (`not_installed` / `not_paired` / `start_failed`) and never start an already-running worker.
- Desktop releases use the root product version and `electron-builder`; this package does not own a separate product version.
- `src/host-remote/` is a dev-gated (`WEMUX_HOST_REMOTE_DEV=1`, `dev:host-remote`) P0 prototype for local host screen capture + outbound WebSocket relay + control-lease-gated input injection; it is isolated from the shipped `src/main.mjs` shell and is not packaged into releases.

## Security invariants

- Keep `contextIsolation`, renderer sandboxing and `webSecurity` enabled.
- Keep Node integration disabled.
- Validate every IPC command and renderer sender in the main process.
- Open untrusted external URLs through the OS browser, not inside the privileged application window.

[PROTOCOL]: Update this file when the desktop shell contract or ownership changes, then check the root AGENTS.md.
