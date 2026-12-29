# Wemux desktop overlays: top dynamic island + left Agent dock

Independent macOS desktop modules for Wemux, built from `wemux-ai/wemux` main `4588019`.
Both overlays are **disabled by default** and only appear after the user enables them from the tray or the host calls `showIsland()` / `showDock()`.
The modules are wired into `apps/desktop/src/main.mjs`, `apps/desktop/src/preload.cjs`, and the local web app (`apps/web/src/lib/desktop-overlay-bridge.ts` + `apps/web/src/components/desktop-overlay-bridge.tsx`). Remote frontends still load without the preload bridge and are rejected by main-process IPC authorization.

## What is in this directory

| File | Role |
| --- | --- |
| `overlay-contract.mjs` | Sanitized snapshot shape, status mapping, strict action allowlist, fixed notices, main-chat target builder. |
| `overlay-geometry.mjs` | Pure notch/work-area/multi-display/zoom bounds for the island and left dock. |
| `overlay-preferences.mjs` | Atomic `desktop-overlays.json` store; both overlays default to `enabled: false`. |
| `overlay-controller.mjs` | Shared Electron-free window lifecycle: reconcile, expand/collapse, click-through, keyboard focus, trusted host delegation. |
| `dynamic-island.mjs` | Top island controller (compact pill + expandable status panel, trusted stop). |
| `agent-dock.mjs` | Left-edge dock controller (collapsed rail + expandable Bot list, no stop/approval). |
| `desktop-overlays.mjs` | Single serial integration entrypoint for `main.mjs`; creates both controllers, registers overlay IPC once, wires display/main-window events, and reports preference changes to the tray. |
| `desktop-overlay-host.mjs` | Main-process host adapter for the local web app: authorizes snapshot/command-result IPC from the trusted local main frame, assigns an opaque display `stopVersion` to each stoppable target, binds stop commands to the clicked version/state and opaque target key with a deadline, forwards `open-chat`/`stop-bot` commands, and resolves results with timeouts. |
| `overlay-preload.cjs` | Sandboxed preload exposing only `window.__WEMUX_OVERLAY__`; buffers latest state/layout/notice. |
| `renderer/island.html`, `island-app.js`, `island.css` | Top island renderer: compact pill, status chips, Bot rows, Open/Stop, close/collapse, keyboard focus trap. |
| `renderer/dock.html`, `dock-app.js`, `dock.css` | Left dock renderer: edge rail, Bot rows, Open main chat, close/collapse, keyboard focus trap. |
| `renderer/overlay.css`, `overlay-dom.js`, `overlay-view-model.js` | Shared tokens, text-only DOM builder, bilingual view model. |
| `*.test.mjs`, `test-dom.mjs`, `fake-electron.mjs` | Offline controller, entrypoint, preload, and fake-DOM interaction tests. |

## Data flow

```mermaid
flowchart LR
  A[Trusted host adapter] -->|raw bot status + stopTargetKey| H[Main host: assign display stopVersion per target]
  H -->|id, name, status, updatedAt, canStop, stopVersion, locale| C[Island / Dock controller]
  C -->|state + layout + fixed notice| D[overlay-preload.cjs]
  D --> E[Sandboxed renderer HTML]
  E -->|open-chat / stop-bot botId+stopVersion+actionId / collapse / dismiss| D
  D -->|whitelisted action fields| C
  C -->|openMainChat botId| A
  C -->|stopBot botId + clicked state + stopVersion| H
  H -->|id/type/botId/expiresAt/expected/stopTargetKey| I[Web resolver: verify expiry, state, key, dedupe]
  I -->|matching session id only after checks| F[Existing trusted stop entry]
```

The renderer never talks to the network, never receives Node primitives, and never sees session ids, messages, prompts, titles, tool arguments, paths, tokens, approval codes, or `stopTargetKey`. The web snapshot carries an opaque `stopTargetKey` fingerprint for main to bind a click; main strips it before forwarding the sanitized snapshot to overlays and adds an opaque numeric `stopVersion` for each stoppable target. The version changes whenever the target key, status, or timestamp changes (even when timestamps collide), is dropped when the Bot is no longer stoppable, and is never reused. The renderer keeps that version on the stop button and adds a fresh opaque `actionId` to every stop click; the preload whitelists `{ type, botId, stopVersion, actionId }`, the controller and main host reject missing or stale versions before issuing a command, so an old click cannot acquire a fresh 5s deadline for a replacement task. The controller consumes each `actionId` once and rejects replay of the same button event with `duplicate_action`, including after a success or failure response; retrying after a failure requires a real new click with a fresh `actionId`, and a new click on an unchanged target remains allowed. The command carries only the fingerprint, never a raw session id or content.

## Snapshot contract

Only this shape reaches the renderer:

```json
{
  "revision": 3,
  "locale": "zh",
  "updatedAt": 1800000000000,
  "bots": [
    { "id": "bot-1", "name": "Wemux Dev", "status": "running", "updatedAt": 1799999999000, "canStop": true, "stopVersion": 1 }
  ]
}
```

- `status` is one of `running`, `waiting`, `completed`, `error`, `idle`.
- Wemux statuses map as: `thinking`/`executing` → `running`; `waiting` → `waiting` (等待批准, covers pending interaction/permission/question); `complete` → `completed`; `error` → `error`; `idle` → `idle`.
- `completed`/`error` older than 15 minutes decay to `idle` so stale results do not linger.
- `canStop` is only kept for `running`/`waiting` and only when the host explicitly passes `true`.
- Bot names are display-only: control/bidi characters are stripped; URLs, emails, credentials, local paths, and token-like strings are redacted; names are truncated to 40 code points.
- Unknown fields are dropped. The island shows active statuses; the dock also lists `idle` Bots.
- The web-to-main snapshot may additionally carry a one-way `stopTargetKey` for an active Bot. Main stores it only for binding stop commands, strips it, and adds its own opaque `stopVersion` (positive integer) only for currently stoppable targets; `stopTargetKey` never reaches an overlay renderer, and a web-supplied `stopVersion` is ignored.

## Action contract

| Action | Payload | Who accepts it | Effect |
| --- | --- | --- | --- |
| `open-chat` | `{ botId }` | Island + dock | Host opens the existing main chat for that Bot (`/chat?agentId=<botId>`). No session id or sub-session UI is requested. |
| `stop-bot` | `{ botId, stopVersion, actionId }` | Island only | Renderer sends the version from the rendered button plus a fresh per-click action id; preload whitelists all three; controller consumes the action id once and rejects replay (`duplicate_action`), while controller and host reject missing or stale versions before issuing a command. Host then binds `expected {status, updatedAt}` and an opaque `stopTargetKey` with `expiresAt` and delegates to an existing trusted stop entry. The web rejects expired, duplicate, changed, or unconfirmed targets before calling the API. |
| `set-expanded` | `{ expanded: boolean }` | Island + dock | Expand/collapse the overlay window. |
| `collapse` | `{}` | Island + dock | Collapse to pill/rail. |
| `dismiss` | `{}` | Island + dock | Close the overlay and persist `enabled: false`. |

`approve`, `reject`, `respond`, permission actions, and arbitrary commands are rejected by the contract, the preload, and the controller. There is no approval button in either renderer.

## Host adapter (wired in `main.mjs`)

`createDesktopOverlays` accepts a narrow host object:

```js
const host = {
  // Optional: push raw snapshots whenever main-chat Bot status changes.
  subscribe(publish) {
    // Return an unsubscribe function.
  },
  // Required for Open: open the existing main chat for this Bot.
  async openMainChat(botId) {
    // Must navigate the existing main window to /chat?agentId=<botId>.
    return { ok: true }
  },
  // Required for Stop: bind the clicked version/state and call an existing trusted stop entry.
  async stopBot(botId, clickedState, stopVersion) {
    // clickedState is { status, updatedAt } from the rendered snapshot;
    // stopVersion is main's opaque display version for the rendered target.
    // Must NOT approve anything and must NOT invent a new stop endpoint.
    return { ok: true }
  },
}
```

### Existing trusted stop entries

The overlay module calls none of these directly. The host adapter must choose the entry that matches the Bot's source:

| Bot source | Existing trusted entry |
| --- | --- |
| Main-chat Bot session (`agentRunningStatus` from `AppState.mainChatSessions`) | `stopMainChatSession(sessionId)` in `apps/web/src/lib/api/methods/chat.ts` → `POST /api/ai/sessions/:sessionId/stop` (`apps/server/src/routes/project-routes.ts`). This is the same entry the chat Stop button uses. |
| Task agent activity | `cancelTaskAgentActivity(taskId, eventId)` in `apps/web/src/lib/api/methods/tasks.ts` → `POST /api/tasks/:taskId/agent-activities/:eventId/cancel`. |
| Computer host | Existing `computer_host_stop` / `computer_host_emergency_stop` IPC in `apps/desktop/src/computer-host.mjs`. |
| Local node | Existing `local_node_stop` IPC in `apps/desktop/src/main.mjs`. |

For the first integration, main-chat Bot sessions should use `stopMainChatSession`. The web app should find the active main-chat session for the Bot, call that existing method, and return `{ ok: true }` only when the call succeeds. It must not call `respondMainChatInteraction` or any approval endpoint.

### `main.mjs` wiring

`main.mjs` creates the host adapter and overlays once during app ready, after `registerIpc()`:

```js
desktopOverlayHost = createDesktopOverlayHost({
  ipcMain,
  getMainWindow: () => mainWindow,
  authorizeSender: (event) => authorizeDesktopIpcEvent(event, 'overlay_bridge').allowed,
  isLocalFrontend: () => windowMode === 'local',
  showMainWindow,
  logger: console,
})
desktopOverlays = createDesktopOverlays({
  app,
  BrowserWindow,
  ipcMain,
  screen,
  getMainWindow: () => mainWindow,
  getFocusedWindow: () => BrowserWindow.getFocusedWindow(),
  host: desktopOverlayHost.host,
  onPreferencesChanged: () => {
    if (tray) updateTrayWorkerStatus()
  },
  logger: console,
})
```

The tray menu has two independent checkbox items, `顶部灵动岛` and `左侧 Bot 停靠`, which call `toggleIsland()` / `toggleDock()` and rebuild the menu from `isEnabled()`. `openMainWindow()` calls `desktopOverlays?.refreshMainWindow()` after replacing the main window. `finalizeQuit()` and the repeat `before-quit` path dispose both the overlays and the host adapter. The host adapter registers `wemux:overlay-snapshot` and `wemux:overlay-command-result` only for the authorized local main frame; remote frontends have no preload bridge and are rejected by `authorizeDesktopIpcEvent` (`remote_ipc_denied`).

### Web-app bridge

`apps/web/src/lib/desktop-overlay-bridge.ts` builds the sanitized snapshot and resolves commands; `apps/web/src/components/desktop-overlay-bridge.tsx` is mounted once inside `AppProvider`:

- Publishes only `id`, `name`, `status`, `updatedAt`, `canStop`, and `locale` for enabled Bots and main-chat sessions, plus the opaque `stopTargetKey` fingerprint consumed and stripped by main. The snapshot effect also depends on `selectedMainChatSessionId`, so switching between multiple active sessions republishes a different target key and invalidates the old rendered version. Messages, prompts, titles, paths, tokens, and raw session ids never leave the web app.
- `open-chat` navigates the existing main chat page to `/chat?agentId=<botId>` through the same deep-link path used by the sidebar.
- `stop-bot` requires a non-expired command with the clicked `expected` state and `stopTargetKey`. It consumes the command id once, checks the Bot's current snapshot state and canStop, then stops only the active session whose key matches exactly; it never falls back to the selected or most recent session. If the target changed, is ambiguous, or cannot be confirmed, it rejects before calling the API. Only then does it call `api.stopMainChatSession(session.id)` and apply the returned state. It never calls `respondMainChatInteraction` or any approval endpoint. Once that API request has been issued, a later timeout, expiry, or duplicate cannot revoke it.
- `findActiveMainChatSessionForBot` only considers main-chat sessions for that Bot and is used when publishing the current target key. It never restores or opens workspace sub-session UI.

The preload bridge is `window.__WEMUX_DESKTOP__.overlay` with only `publishSnapshot(snapshot)` and `onCommand(listener)`. The listener returns `{ ok, error? }`; the preload sends the result back on `wemux:overlay-command-result`. Stop metadata is normalized to `expiresAt`, `expected {status, updatedAt}`, and `stopTargetKey`; unknown fields such as `sessionId` or content are dropped. A command with no listener fails immediately and is never replayed; a repeated command id is rejected as `duplicate_command`.

## Window behavior

- **Top island**: compact pill `236×34` (base CSS px), expanded panel `420` wide; placed top-center of the target display's work area by default. `topEdge: 'screen'` opts into the screen top edge but still pushes below a detected notch.
- **Notch**: explicit `display.notch` override, or known internal MacBook aspect ratios (`1512×982`, `1728×1117`, `1470×956`, `1710×1107`, and 2× variants). External/unknown displays are treated as notch-free.
- **Left dock**: collapsed rail `18×184` flush with `workArea.x`; expanded panel `304` wide, also flush left. A left-side macOS Dock is respected because bounds use `workArea`, not `bounds`.
- **Multi-display**: default policy `main-window` follows the display containing the main window; also supports `primary`, `cursor`, and explicit `displayId`. Removed displays fall back to primary. `refreshMainWindow()` reattaches after the main window is replaced.
- **Zoom**: `0.85–1.25`; window bounds scale and `webContents.setZoomFactor` keeps CSS aligned. Retina `scaleFactor` is handled by Electron DIP coordinates and does not double-scale.
- **Click-through**: collapsed overlays are `setIgnoreMouseEvents(true, { forward: true })` and non-focusable. Pointer movement over the pill/rail/panel sends `setInteractive(true)`; leaving sends `false`. Expanded panels stay interactive and focusable.
- **Keyboard focus**: expanding focuses the first Bot row (or first control when empty); `Tab`/`Shift+Tab` stay inside the panel; `ArrowUp`/`ArrowDown`/`Home`/`End` move between Bot rows; `Escape` collapses; blur collapses; collapsing restores the previously focused window.
- **Closable**: header close button sends `dismiss`; the overlay is destroyed and `enabled: false` is persisted. Re-enable through the host/tray/settings.
- **Security**: transparent frameless non-activating `panel` window, `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`, `devTools: false`, dedicated in-memory `wemux-overlay` partition, CSP `default-src 'none'`, no network, navigation/window-open/webview denied.
- **No permissions**: no accessibility, screen-recording, camera, microphone, or notification permission is requested or enabled.

## Preferences

Stored at `<userData>/desktop-overlays.json` (atomic write, corrupt file falls back to defaults):

```json
{
  "version": 1,
  "island": { "enabled": false, "displayPolicy": "main-window", "displayId": null, "zoom": 1, "topEdge": "work-area" },
  "dock": { "enabled": false, "displayPolicy": "main-window", "displayId": null, "zoom": 1, "offset": 0.5 }
}
```

## Tests

Offline only; no Electron window is opened and no running Wemux copy is touched:

```bash
node --test apps/desktop/src/overlays/*.test.mjs
```

Coverage includes:

- snapshot sanitization, name redaction, terminal TTL, strict action allowlist, main-chat target shape;
- notch detection, work-area clamping, tiny displays, negative-coordinate displays, Retina scale, zoom, multi-display selection;
- preference defaults, clamping, atomic persistence, corrupt-file fallback;
- island/dock controller lifecycle, expand/collapse, blur, click-through, keyboard focus restoration, trusted stop/open-chat delegation, pending dedupe, fixed failure notices, dismiss persistence, display follow, crash/close handling;
- fake-DOM renderer interactions: pill/rail click, Bot rows, stop pending/completion, open chat, keyboard navigation, Tab trap, Escape, pointer click-through signaling, close, English/Chinese labels, empty/overflow states, XSS-as-text;
- entrypoint secure window options, single IPC registration, sender authorization, host subscription, main-window/display reconciliation, dispose/re-create;
- preload buffering, narrow bridge surface, action allowlist, no arbitrary invoke, immediate no-listener failure, duplicate rejection, and bounded stop metadata;
- cross-layer host → preload → web resolver tests for late delivery after timeout, switching targets within the deadline, normal stop, no listener, timestamp collisions, selection changes, and requests already issued before expiry;
- real renderer → overlay-preload → controller → host → web resolver regression for a delayed click after the same Bot's rendered target changed with an identical timestamp, missing/stale version rejection, replaying the same button event after success (`duplicate_action`, no second stop command), and a fresh new click on the unchanged target still working.

## Reference and license note

Design principles were studied from `openbot-hub/openbot` commit `8f0f199` (`src/main/dynamic-island-window.ts`, `src/main/agent-dock-window.ts`): separate overlay windows, pure geometry, injected Electron dependencies, click-through plus on-demand keyboard focus, and display reconciliation. This implementation is independently written for Wemux; no OpenBot source, assets, or non-commercial code was copied.

## Integration status

- **Integrated in this branch**: independent desktop modules, renderers, overlay preload, combined entrypoint, host adapter, preferences, `main.mjs` create/dispose/tray toggles/main-window refresh, `preload.cjs` overlay bridge, web-app snapshot/command bridge, electron-builder resource whitelist, offline tests, and this document.
- **Verified**: offline controller/entrypoint/preload/web-bridge tests; real Electron smoke with isolated temp profile and virtual Bots (tray-equivalent toggles, island/dock expand, open-chat, stop-bot, dismiss persistence, dispose/recreate, remote page without bridge); packaged resource whitelist test.
- **Not covered here**: full packaged `.app` launch with a real signed-in Wemux account and real Bot tasks; macOS accessibility/automation UI clicking of the tray menu itself; notarization/signing; Windows/Linux overlay behavior (macOS-only feature).
