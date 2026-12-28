# apps/desktop - Electron desktop shell (L2)

## Scope

- Owns the Electron main process, sandboxed preload bridge, desktop packaging and desktop development launcher.
- Reuses the renderer from `apps/web`; product UI and business logic stay in the web app.
- Exposes only the narrow `window.__WEMUX_DESKTOP__` bridge. Renderer code must not receive Node.js primitives.
- On launch, probes the local worker console within the current desktop environment's port candidates (shared contract), then starts an installed worker through its existing Windows scheduled task/supervisor/CLI or the repo dev worker entry even when unpaired, so the authenticated web shell can pair it via the standard pairing-code flow (`pair_local_worker` IPC calls the worker loopback `/api/pair`). `worker_daemon_status` reports the port actually found; `worker_daemon_ensure` / `ensure_local_worker` return `reason` (`not_installed` / `not_paired` / `start_failed`) and never start an already-running worker.
- Desktop releases use the root product version and `electron-builder`; this package does not own a separate product version. In macOS development, `src/dev-electron-app.mjs` creates a cached `Wemux.app` bundle with `CFBundleName` / `CFBundleDisplayName` set to `Wemux` and `main.mjs` sets the runtime application name to `Wemux` so the Dock, menu bar, and About panel match production naming.
- `src/host-remote/` is a dev-gated (`WEMUX_HOST_REMOTE_DEV=1`, `dev:host-remote`) P0 prototype for local host screen capture + outbound WebSocket relay + control-lease-gated input injection; it is isolated from the shipped `src/main.mjs` shell and is not packaged into releases.
- `src/computer-host.mjs` owns the narrow `computer_host_*` IPC command handler. It bridges the desktop renderer to the local worker loopback `/api/host/*` endpoints (status/enable/approval code/rotate/unpair/stop/emergency stop/enroll), parses whitelisted host tray state (approval, permissions, control holder; never logs approval codes or tokens), and opens validated OS permission-settings deep links; it degrades safely when the local worker is unavailable. `src/main.mjs` polls host status for the tray host state, approval-code copy/rotate, permission hints, "being controlled" indicator, system notification with stop/emergency-stop actions, and exposes a fixed `computerHost` bridge in `preload.cjs` (`window.__WEMUX_DESKTOP__.computerHost`). No Node primitives are exposed to the renderer. `local-worker.mjs` resolves the macOS host sidecar (`resources/host-native/wemux-host-darwin` when packaged, built repo path in dev) and injects `WEMUX_HOST_NATIVE_BINARY` into the worker start environment; `electron-builder.config.cjs` packages it under `extraResources` when built.
- `src/desktop-updater.mjs` owns desktop update policy around `electron-updater`: startup check after 8s, scheduled checks every 4h, background auto-download with progress, deduplicated check/download requests, exponential retry for offline/check/download failures, and restart gating. Before any automatic or `restart_app`-triggered `quitAndInstall`, it probes the worker again and queries the local worker `/api/status`; running or queued tasks defer restart and poll until idle, and an unreachable/malformed/starting worker is treated as unknown and also defers. A machine with no installed/paired local worker is idle. Native `autoInstallOnAppQuit` is disabled. Quitting during a task or an unresolved status check leaves installation for a later idle check on next launch. Renderer events (`available`/`downloading`/`installed`/`restart-deferred`/`restarting`/`error`/`none`) keep the existing update toast and add waiting/retry copy.

## Security invariants

- Keep `contextIsolation`, renderer sandboxing and `webSecurity` enabled.
- Keep Node integration disabled.
- Validate every IPC command and renderer sender in the main process.
- Open untrusted external URLs through the OS browser, not inside the privileged application window.

[PROTOCOL]: Update this file when the desktop shell contract or ownership changes, then check the root AGENTS.md.
