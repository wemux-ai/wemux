# Wemux Host Darwin sidecar

Native macOS helper used by the worker Computer host runtime (`apps/worker/src/host/`). It captures the
primary display with ScreenCaptureKit, encodes with VideoToolbox H.264 (Annex-B) with a JPEG fallback,
enumerates read-only window/active-app metadata with CGWindowList/NSWorkspace, and injects normalized
pointer/keyboard/text input with CGEvent under the control-lease input gate.

## Build

```bash
pnpm build:host-native                 # host arch, macOS 13.0+ deployment target
pnpm build:host-native -- --all-arch   # thin arm64 and x64 slices for desktop packaging
node scripts/build-host-native.mjs --arch x64
```

Per-arch binaries are written to `apps/worker/native/host-darwin/build/<arch>/wemux-host-darwin`.
A host-arch convenience copy remains at `apps/worker/native/host-darwin/build/wemux-host-darwin`.
The desktop build/pack scripts compile both slices. electron-builder `beforePack`/`afterPack` then copies
**only** the matching thin binary into `Contents/Resources/host-native/` for that package architecture.
An arm64 sidecar is never placed in an x64 app, and the reverse is also rejected. Packaged/dev desktop
launches inject `WEMUX_HOST_NATIVE_BINARY` into the worker start environment.

macOS desktop packages require macOS 13.0, matching Electron 44, this sidecar, and `wemux-meeting-runtime`.
Signed builds (`CSC_LINK` / `MACOS_CERTIFICATE` / `CSC_NAME`) sign the nested sidecar with the same
Developer ID Application identity, Hardened Runtime, and timestamp, then notarize the app. Community
builds without those secrets stay unsigned and still package the sidecar. Windows host capture/injection
is deferred (P1.4).

## Standalone worker boundary

The npm/installer worker does **not** bundle `wemux-host-darwin` and does **not** compile it at runtime.
On macOS, Computer Use stays fail-closed until one of these is true:

1. The desktop app starts the worker and injects the packaged sidecar path.
2. A source checkout has run `pnpm build:host-native`.
3. `WEMUX_HOST_NATIVE_BINARY` or `WEMUX_HOST_NATIVE_DIR` points at an existing binary.
4. The binary is placed at `~/.wemux/node/cache/host-native/wemux-host-darwin` (or the `-dev` home).

If none of those resolve, host status and tool calls report that the sidecar is missing instead of
silently falling back to a fake driver.

## Local IPC

The sidecar reads/writes newline-delimited JSON over stdin/stdout. The worker spawns it with a random
per-process `WEMUX_HOST_NATIVE_TOKEN` environment variable; every command must carry the matching `token`
and unauthorized commands are rejected without side effects. Tokens are never echoed.

- Commands: `hello`, `permissions`, `promptScreenRecording`, `promptAccessibility`, `displays`,
  `windows`, `activeWindow`, `readWindowAX`, `actWindowAX`, `startCapture`, `configure`, `stopCapture`, `input`, `releaseAllInput`, `stop`.
  `windows` accepts optional `includeOffscreen` and returns `{ windows: ComputerWindowInfo[] }`;
  `activeWindow` returns `{ window: ComputerWindowInfo | null, app: { pid, appName, bundleId? } }` for
  read-only `computer.info` / `list_windows` / `active_window` risk checks.
- Window-scoped Accessibility commands (used by `computer.read_window` / `computer.act_window`):
  - `readWindowAX { windowId, maxDepth?, maxElements? }` resolves the on-screen window by CGWindowID,
    walks its `AXUIElement` tree (bounded to 12 levels / 400 nodes, values capped to 400 chars) and
    returns `{ window, snapshotId, elements, elementCount, truncated, limits }`. Secure input fields
    are recognized by **either** `role == "AXSecureTextField"` or `subrole == "AXSecureTextField"`:
    their value is omitted and their children are not traversed. It sends no input, does not move
    the pointer, and never activates the app.
  - `actWindowAX { windowId, snapshotId, ref, action: "press" | "set_text", text? }` consumes the
    snapshot before any check (one action per snapshot, 15 s TTL, at most 24 cached snapshots),
    re-reads the live window and element identity (including live `role` and `subrole`)/enabled
    state, then performs exactly one `AXPress` or one `AXValue` write for a writable, non-secure text
    field. A normal field that became `AXSecureTextField` after the snapshot stops with
    `target_changed`; secure fields are rejected with `element_action_unsupported` before any write.
    `press` never carries `text`. The command waits 120 ms, re-reads the same window and returns
    `{ before: { elements }, after: { elements }, executed: true, ... }`; the worker computes the
    text-free diff. It never falls back to CGEvent, global taps, pointer warps or app activation.
  - Fail-closed errors: `accessibility_not_trusted` (permission revoked; snapshots dropped),
    `window_not_found`, `target_changed` (window closed, moved, resized, or app changed), `stale_snapshot`
    (missing, expired, already consumed, wrong window or unknown ref), `element_action_unsupported`
    (no `AXPress`, disabled, or not a writable text field). An error with `executed: true` means the
    single action was already delivered and the app state is uncertain; callers must re-read, not retry.
  - `releaseAllInput` and `stop` clear every cached window snapshot in addition to releasing held inputs.
- Events: `captureStatus` (capturing/stopped/error plus permissions/displays) and `frame` (JSON header plus
  base64 payload). Media frames are wrapped in `DesktopMediaFrameHeader` by the worker host tunnel client.
- Input coordinates are normalized `[0, 1]` relative to the target display; the sidecar maps them to
  global CGEvent points. H.264 keyframes include Annex-B SPS/PPS.

## Permissions and limits

- The window-scoped AX commands target one window's accessibility elements. The older `input`
  command (global `CGEvent` taps) is foreground desktop control for explicitly leased remote control;
  it is not background window control and is not used by `readWindowAX` / `actWindowAX`.

- Screen Recording (`CGPreflightScreenCaptureAccess`) gates capture; Accessibility (`AXIsProcessTrusted`)
  gates input injection. Permissions belong to the sidecar binary/process; the desktop shell provides
  settings deep links and status via `GET /api/host/status`.
- Input is fail-closed unless the control plane lease id/epoch matches the worker input gate; `control_lost`
  and lease changes release held keys/buttons immediately.
- Primary display only, no audio, no multi-display switching UI, no clipboard/file transfer, and no secure
  input/UAC-equivalent flows. Text injection uses `CGEvent.keyboardSetUnicodeString` (no clipboard writes).
