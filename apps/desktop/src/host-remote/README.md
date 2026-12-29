# Host Remote Desktop P0 Spike

Dev-only technical validation spike for host-mode remote desktop: a user desktop client captures its
screen, streams outbound through an account/relay WebSocket (no inbound port or NAT), renders on a
viewer, and injects input into the host only while a single viewer holds the control lease.

This directory is isolated from the shipped Electron shell (`src/main.mjs`, `src/preload.cjs`). It is
gated by `WEMUX_HOST_REMOTE_DEV=1` (set by `dev-launcher.mjs`) and is not imported by packaged releases.

## Run

Prerequisites: repo root dependencies installed (`pnpm install`; the dev relay uses root `ws`), desktop
dependencies installed (`pnpm --dir apps/desktop install --frozen-lockfile`), macOS with Swift command line
tools for the CGEvent helper on first run.

```bash
pnpm --dir apps/desktop test:host-remote        # protocol, relay, keymap, Swift helper compile tests
pnpm --dir apps/desktop self-check:host-remote  # Electron capability/permission probe (no screen capture)
pnpm --dir apps/desktop smoke:host-remote       # hidden windows: relay + control-lease UI smoke (no capture)
pnpm --dir apps/desktop dev:host-remote         # opens Host + Viewer windows against a loopback relay
# optional hidden capture->stream->render smoke (requires Screen Recording permission; no input injection):
node apps/desktop/src/host-remote/dev-launcher.mjs --capture-smoke
```

The dev app starts a loopback relay (`127.0.0.1`, ephemeral port, in-memory random tokens) that models the
cloud relay topology: both the Host and Viewer connect **outbound** over WebSocket; the host renderer never
listens on a port. `GET /health` on the printed relay URL reports host/viewer presence and counters.

## What the spike proves

```text
Host window                         Local relay (models cloud)                Viewer window
-----------                         --------------------------                -------------
getDisplayMedia                      outbound WS (role=host, token)            outbound WS (role=viewer, token)
  -> canvas JPEG @ 15 fps            token/session check                       createImageBitmap + canvas render
  -> video.frame binary envelope  -> binary envelope forwarded  ----------->  stats: fps, kbps, encode/render/e2e/RTT
  <- input.event (lease-gated)     <- lease state machine (single controller)  pointer/wheel/keyboard capture
  -> host-preload IPC               (expire, release, revoke, disconnect)     request/release control lease
  -> Swift CGEvent helper (Accessibility)
```

- **Protocol** (`protocol.mjs`): validated binary JPEG frame envelope (4-byte big-endian header length +
  JSON header + payload, size caps), normalized input event validation (pointer move/button, wheel, key
  with modifiers), and a deterministic `HostRemoteLease` state machine (single controller, heartbeat/TTL,
  release, revoke, disconnect/expiry handling).
- **Relay** (`relay-server.mjs`): rejects invalid session/role/token upgrades; forwards frames to viewers
  with a per-viewer buffered-bytes drop guard; rejects input without the lease; rewrites `viewerId` server-side;
  routes latency pings/pongs; expires leases. This is the P0 stand-in for the future server route.
- **Input mapping** (`input-keymap.mjs`): normalized coordinates -> global display points; browser `code` ->
  macOS virtual key codes; modifier flags; unsupported keys are skipped rather than guessed.
- **Native helper** (`host-input.swift`, `native-input.mjs`): lazily compiled Swift CGEvent helper with
  permission probe, accessibility prompt, mouse move/button, pixel wheel, and key down/up with flags. It refuses
  injection when Accessibility is not granted. Only macOS is implemented in this spike.
- **Electron app** (`electron-main.mjs`, `host.html`, `viewer.html`, renderers, preload): dev-gated isolated
  windows on a custom secure scheme (`wemux-host-spike://app`), sandboxed renderers, narrow host preload
  (`__WEMUX_HOST_SPIKE__` with fixed IPC commands), `setDisplayMediaRequestHandler` selecting the primary
  screen, permission handlers restricted to the host window, and `--self-check` probe.

### What is programmatically verified vs. requires owner interaction

Verified by tests/self-check (no screen permission needed):

- `node --test apps/desktop/src/host-remote/*.test.mjs`: frame envelope round-trip/rejection, input validation,
  lease state machine, native key mapping, relay token rejection, outbound frame forwarding, lease-gated input,
  revocation, lease expiry, and macOS Swift helper compile + permission-shape query.
- `self-check:host-remote`: Electron/Chromium versions, secure context, `getDisplayMedia`/WebCodecs/WebRTC/
  WebSocket availability, H.264 Annex B / VP8 / VP9 encoder-decoder and WebRTC H.264 capability flags, plus
  Screen Recording/Accessibility permission status.
- `smoke:host-remote`: hidden Host + Viewer windows connect to the loopback relay and verify session presence,
  request-control grant, and host revoke through the real renderer/preload path (no screen capture).
- `--capture-smoke`: hidden windows click `Start screen capture`, wait for rendered frames, check a sampled canvas
  region is non-blank, and print Host/Viewer counters and latency/bitrate stats; it stops capture afterwards and
  never injects input. Observed in this environment on macOS Electron 44 / Chrome 152: WebCodecs H.264 Annex B,
  VP8 and VP9 encode+decode reported supported, while WebRTC outbound H.264 capability reported `false` (probe
  before choosing WebRTC media transport).

Requires interactive owner verification on a real macOS GUI session:

1. Launch `pnpm --dir apps/desktop dev:host-remote`.
2. **Screen Recording**: in the Host window click `Start screen capture`. If macOS prompts, allow screen
   capture; otherwise open `System Settings > Privacy & Security > Screen & System Audio Recording` (older macOS:
   `Screen Recording`) via the Host window button and enable Electron (or the development Electron app). Fully
   quit (`Cmd+Q`) and relaunch Electron after changing Screen Recording permission, then start capture again.
   Expected: Host shows `capturing` with resolution and FPS; Viewer shows live frames within a second.
3. **Accessibility**: in the Host window click `Prompt Accessibility` (or open Accessibility settings and add
   Electron). Enable it under `System Settings > Privacy & Security > Accessibility`; restart Electron if the
   status stays false. Expected: Host permission row says `granted` and the helper row is `ready`.
4. **Control lease + input**: in the Viewer click `Request control`; badge becomes `you control`. Click/drag in
   the canvas, scroll, and type into a non-destructive target app (for example TextEdit). Move the pointer over
   the target app's window to see focus/position; verify pointer position matches the canvas rectangle. Click
   `Release control` or `Revoke control` in the Host window and confirm further viewer input is ignored.
5. **Safety check**: while holding control, press a key in the Viewer and release the lease or close the Viewer;
   the Host releases any held remote keys and stops injecting.
6. Record the Viewer stats overlay values (FPS, bitrate, dropped frames, p50/p95 encode/render/end-to-end/RTT)
   for the latency validation table below.

Known spike limits: primary display only; JPEG frames only (WebCodecs is probed, not streamed); no audio,
clipboard, multi-monitor, reconnect/resume, packet-loss recovery, persistence, or production auth/TLS; tokens are
ephemeral loopback query parameters; the Swift helper requires `swiftc` and is compiled into Electron's
`userData/host-remote-spike/` cache. End-to-end latency uses same-host wall clocks and is only meaningful for the
loopback spike.

## Technical validation notes

### Existing pieces that can be reused

- **Electron desktop shell**: `apps/desktop/src/main.mjs` already owns `BrowserWindow`, sandboxed preload
  (`contextIsolation`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`), a narrow IPC command
  switch, the custom `wemux-app://` scheme, permission handlers, tray, updater, and deep links.
  `apps/desktop/src/local-worker.mjs` probes/starts the installed local worker across shared console port
  candidates; `apps/desktop/src/dev.mjs` starts server/web/Electron for development. The shipped shell has no
  screen capture, WebRTC, remote input, or control lease yet.
- **Web/native bridge**: `apps/web/src/lib/native-client.ts` is the single renderer bridge
  (`window.__WEMUX_DESKTOP__`, fixed command names, `invokeNativeShell`). Workspace preview/desktop entry points
  live in `apps/web/src/components/workspaces/` (`workspace-preview-panel.tsx`,
  `workspace-desktop-sandbox-panel.tsx`, `use-desktop-sandbox-and-remote-code.ts`); current "desktop sandbox"
  uses noVNC URLs/tunnel previews for cloud/worker sandboxes, not host screen capture.
- **Worker pairing + executor WS**: `apps/worker/src/control-plane/ws-client.ts` dials outbound
  `${wsUrl}?token=<executorToken>`; `/api/control-plane/executors/ws` authenticates via
  `executorRegistry.authenticateExecutorToken`; pairing is `POST /api/control-plane/executors/pair` with a
  one-time pairing code. Message types live in `packages/shared/src/types/executor-messages.ts`; daemon routing is
  in `apps/worker/src/runtime/daemon.ts` and `runtime/message-handler/*` (preview messages in `preview.ts`).
- **Preview tunnel/gateway pattern**: preview sessions issue an opaque hash-stored tunnel token; the worker opens
  an outbound WebSocket to `/api/preview-tunnels/ws?preview_session_id=...&token=...`, sends `preview.bind` with
  executorId, negotiates binary payloads/chunk size (16KB-512KB), and receives `preview.tunnel.open/close` over
  the executor WS. Binary frames use a 4-byte header-length envelope (`encodePreviewTunnelBinaryFrame` in
  `packages/shared/src/types/preview-tunnel.ts`); the server has priority send queues and high-watermark
  buffering (`preview-tunnel-service.ts`), plus cluster gateway relay routes for multi-node deployments.
  This is the right **outbound transport/auth model to reuse**, but preview semantics reverse-proxy HTTP/WS
  requests to a target URL; host remote desktop is a peer host↔viewer stream with a control lease, so it should
  get a dedicated session route/relay (reusing token hashing, outbound WS, binary framing, backpressure and
  cluster-relay patterns) rather than overloading preview sessions.
- **Auth/session plumbing**: server `requireAuth` middleware and `parseTokenUserId`/Bearer handling in
  `apps/server/src/routes/shared.ts`; preview viewer bootstrap uses HMAC-signed short-lived tokens; executor
  tokens are registry-authenticated. Host mode viewer auth should reuse owner session auth (supporting existing
  web/desktop bearer/cookie) and host tunnel tokens should be short-lived, hash-stored and delivered over the
  authenticated executor WS like preview tunnel tokens.

### Chosen macOS approach (P1 target)

- **Capture**: Electron `desktopCapturer` + `navigator.mediaDevices.getDisplayMedia` (via
  `session.setDisplayMediaRequestHandler`) first. It uses Chromium's supported macOS capture path, gives the
  native Screen Recording permission flow, and avoids shipping a separate ScreenCaptureKit helper in P1. Keep
  capture behind a small interface so a native ScreenCaptureKit helper can replace it later for background
  windows/high-FPS/display-specific capture without changing the stream protocol.
- **Encoding/transport**: P0 uses JPEG frames over the outbound WebSocket binary envelope as a verifiable
  fallback. P1 primary target is WebCodecs H.264 (hardware/VideoToolbox on macOS) or VP8/VP9 when H.264 is
  unavailable, with `VideoEncoder`/`VideoDecoder` and keyframe requests, still carried over the outbound relay
  WebSocket first; keep JPEG fallback negotiated from `self-check`/viewer capabilities. Move to WebRTC media
  transport only if measured WAN jitter/loss or latency misses targets; WebRTC needs ICE/TURN/signaling that the
  current preview tunnel does not provide. Control/input stays on the reliable WebSocket channel.
- **Input injection**: native Swift CGEvent helper (`host-input.swift`) gated by Accessibility. Browser input
  events are normalized in the Viewer, validated by the relay and again on the host IPC boundary, mapped in the
  host to primary-display points and macOS virtual key codes, and injected only for the current lease controller.
  Electron `webContents.sendInputEvent` is not usable for OS-level desktop injection. Host releases held remote
  keys when the lease changes/disconnects.
- **Permission onboarding**: two explicit macOS TCC gates: Screen Recording (Electron
  `systemPreferences.getMediaAccessStatus('screen')`, settings deep link, restart guidance because macOS caches
  the grant) and Accessibility (`isTrustedAccessibilityClient` / helper `AXIsProcessTrusted()`, prompt button,
  settings deep link). The Host window shows both statuses and the helper compile/runtime state.
- **Minimal server/client pieces for outbound tunnel connectivity**: P1 server adds authenticated session
  create/close routes (owner session auth, executor/host binding, hashed short-lived host tunnel token delivered
  via `host.remote.open` over executor WS, viewer bootstrap/session auth), a host/viewer WebSocket relay route
  validating host token vs. viewer auth, lease state, frame forwarding and backpressure, and cluster relay
  reuse for multi-node; host dials outbound only (no inbound port/NAT). Desktop promotes this spike's protocol,
  relay-client, capture/render and native-input modules behind the narrow preload IPC bridge, bridging
  worker-daemon signaling to the Electron host agent over an authenticated local channel. Web adds the viewer
  component and lease UI in the existing workspace/desktop panel or chat surface.

### Windows plan (brief)

- **Capture**: DXGI Desktop Duplication (or Windows Graphics Capture where DXGI fails) via a native helper;
  handle display rotation, HDR/DPI scaling and access-lost on mode changes by recreating the duplication object.
  Electron `desktopCapturer` can be the P1 fallback while the native path is validated.
- **Input**: Win32 `SendInput` helper using normalized screen coordinates mapped to the virtual desktop/display;
  keyboard events map `KeyboardEvent.code` to scan codes/virtual keys. No special capture permission is required,
  but **UAC/secure desktop cannot be captured or injected** by a normal-integrity process: Desktop Duplication
  returns access lost / black frames on the secure desktop and SendInput is ignored. Also note UIPI: a
  non-elevated host cannot send input to elevated windows. Show a clear "secure desktop/unavailable" state and
  require the user to physically dismiss UAC; do not attempt elevation bypass.
- Validate on Windows 10/11 (multi-monitor, mixed DPI, RDP session lock/unlock) with explicit tests for lock
  screen/secure desktop graceful failure.

### Latency and quality validation targets

Targets (to be validated in P1; P0 collects loopback baseline in the Viewer stats overlay):

| Metric | P0 loopback baseline target | P1 local/LAN | P1 regional relay |
| --- | --- | --- | --- |
| Capture -> render end-to-end | p50 <= 100 ms, p95 <= 180 ms | p50 <= 80 ms | p50 <= 150 ms, p95 <= 250 ms |
| Encode time (per frame) | p50 <= 25 ms (720p JPEG) | p50 <= 15 ms (1080p H.264) | same |
| Render/decode time | p50 <= 15 ms | p50 <= 12 ms | same |
| Interactive frame rate | 15 fps JPEG target | 24-30 fps | 24 fps, adaptive down to 15 |
| Bitrate | <= 3 Mbps at 1280px JPEG q0.62 | 1.5-4 Mbps 1080p H.264 | adaptive 1-3 Mbps |
| Input latency (pointer visible) | <= 50 ms same-host | <= 50 ms | <= 150 ms |
| Output health | 0 decode errors, >95% rendered | drop < 5% | drop < 5% with recovery |

How to test:

- Use the Viewer overlay (`p50/p95` encode/render/E2E/RTT, FPS, kbps, dropped, decode errors) and Host stats
  (`fps`, encode ms, frame bytes, input injected/failed/skipped).
- `self-check:host-remote` records WebCodecs/WebRTC codec support for the current Electron build.
- For shaped-network tests use macOS Network Link Conditioner or `dnctl`/`pfctl` (`tc netem` on Linux) with
  profiles such as 30 ms RTT + 1% loss + 10 Mbps and 100 ms RTT + 2% loss + 4 Mbps; record p50/p95 and drops.
- For P1 WAN glass-to-glass timing use a visible timestamp pattern or protocol ack/round-trip measurement with
  synchronized clocks (the P0 same-host wall-clock E2E is loopback-only). Add scripted pointer/keyboard round-trip
  tests and a quality check (text legibility/resolution or frame comparison) before closing P1.

### Proposed P1 implementation slice

1. `packages/shared/src/types/host-remote.ts` (+ tests): session DTO, host/viewer WS message union, frame/input
   types, lease state, validation; share frame framing with preview tunnel helpers where possible.
2. `apps/server/src/services/host-remote-session-service.ts` + `host-remote-routes.ts` (+ tests): owner-auth
   create/close, executor/host binding, hashed tunnel token TTL, viewer access, relay handler with single-controller
   lease, backpressure/frame drop, cluster relay path; wire executor message `host.remote.open/close` in shared
   types + `apps/server/src/app.ts`.
3. `apps/worker/src/runtime/message-handler/host-remote.ts` (+ tests): route control-plane open/close to the
   local desktop host agent through an authenticated local channel without exposing executor tokens to the renderer.
4. `apps/desktop`: promote the spike modules; add narrow host IPC commands to `src/main.mjs`/preload behind a
   product flag; WebCodecs H.264/VP9 pipeline + JPEG fallback; signed/bundled Swift helper in
   `electron-builder.config.cjs`; permission onboarding UI; keep Windows helper behind a platform gate.
5. `apps/web`: viewer component + control lease/takeover UI and stats in the existing desktop/workspace or chat
   surface, using the shared protocol with tests for input gating and lease state.

## File map

- `protocol.mjs` / `protocol.test.mjs`: frame envelope, input validation, control lease.
- `input-keymap.mjs`: normalized coordinates and macOS key mapping.
- `relay-server.mjs` / `relay.test.mjs`: loopback outbound relay stand-in and integration tests.
- `host-input.swift` / `native-input.mjs` / `native-input.test.mjs`: macOS CGEvent helper compile/process bridge.
- `electron-main.mjs`, `host-preload.cjs`, `probe.html`/`probe.js`, `dev-launcher.mjs`: dev-gated Electron
  entry, self-check/UI/capture smoke modes, and launcher.
- `host.html`/`host-renderer.js`, `viewer.html`/`viewer-renderer.js`, `spike.css`: capture/stream and
  render/input/lease UI.
