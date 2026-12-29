# Wemux Host Darwin sidecar

Native macOS helper used by the worker Computer host runtime (`apps/worker/src/host/`). It captures the
primary display with ScreenCaptureKit, encodes with VideoToolbox H.264 (Annex-B) with a JPEG fallback,
enumerates read-only window/active-app metadata with CGWindowList/NSWorkspace, and injects normalized
pointer/keyboard/text input with CGEvent under the control-lease input gate.

## Build

```bash
pnpm build:host-native            # host arch, macOS 12.3+ deployment target
node scripts/build-host-native.mjs --arch x64
```

The binary is written to `apps/worker/native/host-darwin/build/wemux-host-darwin`.
The desktop build/pack scripts run `build:host-native` and electron-builder packages the binary under
`Contents/Resources/host-native/`; packaged/dev desktop launches inject `WEMUX_HOST_NATIVE_BINARY` into the
worker start environment. Windows host capture/injection is deferred (P1.4).

## Local IPC

The sidecar reads/writes newline-delimited JSON over stdin/stdout. The worker spawns it with a random
per-process `WEMUX_HOST_NATIVE_TOKEN` environment variable; every command must carry the matching `token`
and unauthorized commands are rejected without side effects. Tokens are never echoed.

- Commands: `hello`, `permissions`, `promptScreenRecording`, `promptAccessibility`, `displays`,
  `windows`, `activeWindow`, `startCapture`, `configure`, `stopCapture`, `input`, `releaseAllInput`, `stop`.
  `windows` accepts optional `includeOffscreen` and returns `{ windows: ComputerWindowInfo[] }`;
  `activeWindow` returns `{ window: ComputerWindowInfo | null, app: { pid, appName, bundleId? } }` for
  read-only `computer.info` / `list_windows` / `active_window` risk checks.
- Events: `captureStatus` (capturing/stopped/error plus permissions/displays) and `frame` (JSON header plus
  base64 payload). Media frames are wrapped in `DesktopMediaFrameHeader` by the worker host tunnel client.
- Input coordinates are normalized `[0, 1]` relative to the target display; the sidecar maps them to
  global CGEvent points. H.264 keyframes include Annex-B SPS/PPS.

## Permissions and P1 limits

- Screen Recording (`CGPreflightScreenCaptureAccess`) gates capture; Accessibility (`AXIsProcessTrusted`)
  gates input injection. Permissions belong to the sidecar binary/process; the desktop shell provides
  settings deep links and status via `GET /api/host/status`.
- Input is fail-closed unless the control plane lease id/epoch matches the worker input gate; `control_lost`
  and lease changes release held keys/buttons immediately.
- Primary display only, no audio, no multi-display switching UI, no clipboard/file transfer, and no secure
  input/UAC-equivalent flows. Text injection uses `CGEvent.keyboardSetUnicodeString` (no clipboard writes).
