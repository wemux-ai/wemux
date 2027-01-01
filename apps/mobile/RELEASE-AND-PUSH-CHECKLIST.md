# Mobile Push, Build & Real-Device Release Checklist

This document covers the mobile push pipeline (APNs / FCM), the minimal
credential list for signed iOS / Android builds, and the real-device acceptance
steps for uploads/camera and the mobile remote desktop / terminal surfaces.

It lists **environment variable names and credential types only** — never store
secret values, keystores, `.p8`/`.p12` files, service-account JSON, or tokens in
this repository or in CI logs.

## 1. Push architecture

| Layer | Responsibility |
| --- | --- |
| `apps/mobile/src/push-notifications.ts` | Requests notification permission, fetches the native device push token via `expo-notifications.getDevicePushTokenAsync()` (APNs on iOS; Android without Firebase degrades to `token_unavailable`), registers/unregisters it through `window.__WEMUX_MOBILE__`, and routes notification clicks through the validated deep-link queue. Raw tokens never leave the native shell. |
| `apps/mobile/App.tsx` | Creates the Android `wemux_events` notification channel, wires notification-response listeners (warm and cold start), and forwards token refresh events. |
| `apps/web/src/lib/mobile-push-client.ts` + `auth-context.tsx` | After login / auth restore, asks the mobile shell to bind the device to the signed-in account; unregisters on logout. No-op in browsers and the Electron desktop shell. |
| `apps/server/src/routes/device-tokens-routes.ts` | `POST /api/device-tokens` (idempotent register), `DELETE /api/device-tokens/:id`, `POST /api/device-tokens/unregister` (by token, idempotent), `GET /api/device-tokens` (metadata only), `POST /api/device-tokens/test` (real channel test). All owner-scoped through the auth middleware. |
| `apps/server/src/storage/postgres/device-tokens-store.ts` | Reuses the existing `device_tokens` table (created by migration `0000`; no new migration needed). Registering an existing token under another account transfers ownership so the previous account stops receiving pushes for that device. |
| `packages/shared/src/mobile-push.ts` | Fixed, non-sensitive copy templates; payload is built only from opaque ids plus the internal route. No message bodies, prompts, tool args, credentials, or error text can enter a push payload. |
| `apps/server/src/services/mobile-push-providers.ts` | Real APNs HTTP/2 provider (ES256 provider JWT from `.p8` key) and optional FCM HTTP v1 provider (RS256 service-account OAuth, dormant unless configured). Missing credentials simply omit the provider; no network request is attempted and errors degrade to `provider-not-configured`. Permanent token failures (APNs 410/`BadDeviceToken`/`Unregistered`, FCM 404/`UNREGISTERED`) prune the device row. |
| `apps/server/src/services/mobile-push-dispatcher.ts` | Dispatches the three product events below fire-and-forget, per-device, best-effort; never throws and logs only short error codes. |

### Events, copy and deep links

| Event | Server hook | Fixed title / body (zh) | Deep link route | Target page |
| --- | --- | --- | --- | --- |
| `bot.completed` | Main-chat reply persisted as complete (`streamMainChatResponse`) | `Bot 已完成` / `Bot 回复已完成，点按查看。` | `/chat?sessionId=<id>` | Bot chat session |
| `approval.pending` (computer) | Computer tool approval created (`computer-approval-service.createApproval`) | `有待确认的操作` / `Bot 请求执行一项需要你确认的操作，点按查看并处理。` | `/computers/<computerId>?approvalId=<approvalId>` | Computer console with pending approval banner |
| `approval.pending` (drive) | Bot document/sheet/base destructive-action confirmation requested (`doc-service`, `sheet-service`, `base-service`) | same fixed copy as above | `/drive?approvals=1` | Drive "待确认" approvals dialog |
| `node.offline` | Executor transitioned offline (`executor-registry.markExecutorOffline`) | `节点已离线` / `有执行节点失去连接，点按查看节点状态。` | `/execution?nodeId=<executorId>` | Node management detail dialog |

Payloads contain only the fixed `aps.alert` / FCM `notification` copy and
`route`, `eventType`, `idempotencyKey` (plus `collapse_id` / `thread-id`).
APNs requests use `apns-push-type: alert`, `apns-priority: 10`; FCM requests
use `android.priority: HIGH` and channel `wemux_events`.

Deep-link routes are validated twice (server builder + mobile parser): only
allow-listed internal paths (`/chat`, `/computers`, `/execution`, `/workspace`,
`/workspaces`, `/dashboard`, `/inbox`, `/drive`) open; anything else falls back
to `/chat`. The web side also accepts `nodeId` on `/execution` (opens the node
detail dialog) and `approvalId` on `/computers/<id>` (prefers that pending
approval in the banner).

### Server environment variables (values supplied outside git)

| Variable | Purpose |
| --- | --- |
| `WEMUX_APNS_TEAM_ID` | Apple Developer Team ID |
| `WEMUX_APNS_KEY_ID` | APNs auth key ID (`.p8`) |
| `WEMUX_APNS_PRIVATE_KEY` | APNs auth key PEM contents (raw PEM, PEM with `\n` escapes, or base64 PEM) |
| `WEMUX_APNS_BUNDLE_ID` | Optional, defaults to `ai.wemux.app` |
| `WEMUX_APNS_ENVIRONMENT` | `production` (default, TestFlight/App Store) or `sandbox` (Xcode debug builds) |
| `WEMUX_FCM_SERVICE_ACCOUNT_JSON` | Firebase service-account JSON string or base64 JSON |
| `WEMUX_FCM_PROJECT_ID` / `WEMUX_FCM_CLIENT_EMAIL` / `WEMUX_FCM_PRIVATE_KEY` | Alternative split form if no JSON blob is stored |
| `WEMUX_FCM_ENDPOINT` | Optional, defaults to `https://fcm.googleapis.com` |

Without these variables the rest of the product is unaffected: push dispatch
returns `provider-not-configured` for that platform and never blocks the chat,
approval, or executor-offline paths.

Android builds and runtime do **not** use Firebase: no `google-services.json` /
`GoogleService-Info.plist` is required or read, and the old
`WEMUX_MOBILE_GOOGLE_SERVICES_FILE` prebuild injection has been removed. The
`WEMUX_FCM_*` server variables are optional and stay dormant unless an Android
client is explicitly configured later to obtain an FCM token.

### Simulator / emulator boundary

- iOS Simulator cannot obtain an APNs device token; `push_register` returns
  `{ registered: false, reason: 'token_unavailable' }` without prompting or
  crashing. Real-device iOS push requires a signed build with the Push
  Notifications capability.
- Android builds run without Firebase / Google Play services configuration:
  `google-services.json` is not required and the app does not register an FCM
  token, so `push_register` returns `{ registered: false, reason:
  'token_unavailable' }` gracefully instead of crashing. Local notification
  channel/click routing still works; remote push on Android needs a
  non-Firebase transport or a later explicit FCM setup.
- Notification click routing, payload construction, provider signing, and
  graceful degradation are covered by unit tests on macOS.

## 2. Minimal production signing credentials

### iOS (App Store / TestFlight)

- [ ] Apple Developer Program membership and Team ID.
- [ ] Explicit App ID `ai.wemux.app` with **Push Notifications** capability
      enabled (entitlement `aps-environment` = production for distribution).
- [ ] Apple Distribution certificate (`.p12`) + password, or EAS-managed
      distribution certificate.
- [ ] App Store provisioning profile for `ai.wemux.app` including Push
      Notifications.
- [ ] App Store Connect API key (`.p8`, Key ID, Issuer ID) for upload /
      automatic signing in CI.
- [ ] APNs auth key (`.p8`, Key ID, Team ID) uploaded only to the server
      environment as `WEMUX_APNS_*` (one key can target both sandbox and
      production hosts; choose the host with `WEMUX_APNS_ENVIRONMENT`).
- [ ] App Store Connect app record, review contact, privacy policy/support URLs,
      screenshots, and export-compliance answer (see `TESTFLIGHT.md`).
- [ ] EAS (optional): Expo account + `EXPO_TOKEN`, project ID in `extra.eas`.
- Note: direct APNs does **not** require Firebase / `GoogleService-Info.plist`.

### Android (Play Store / signed APK or AAB, no Firebase)

- [ ] Android release keystore (`.jks`) with alias, store password, and key
      password — kept in a local secure directory or CI secrets; never
      committed, logged, or baked into generated files.
- [ ] Google Play Console account, app listing for `ai.wemux.app`, and
      Play App Signing enrollment (recommended). Play Console service-account
      JSON is only needed for automated publishing.
- [ ] Firebase is **not required**: no Firebase Android app, no
      `google-services.json`, and no `WEMUX_MOBILE_GOOGLE_SERVICES_FILE`
      injection. The build never reads a Google Services JSON file.
- [ ] Optional, dormant server-side FCM credentials (`WEMUX_FCM_SERVICE_ACCOUNT_JSON`
      or the split variables) only apply if an Android client is later
      configured to obtain an FCM token; they are not part of this signing flow.
- [ ] Release signing is wired by `plugins/with-android-release-signing.cjs`
      from four environment variables read at Gradle configuration time:
      `WEMUX_ANDROID_KEYSTORE_PATH`, `WEMUX_ANDROID_KEYSTORE_PASSWORD`,
      `WEMUX_ANDROID_KEY_ALIAS`, `WEMUX_ANDROID_KEY_PASSWORD`. When all four are
      set, `release` uses that keystore; when all four are unset (community
      builds) it falls back to the generated debug keystore; a partial set
      fails fast naming only the missing variables.
- [ ] AAB upload for Play; signed APK is only for internal direct install.

### Build commands (after `pnpm --dir apps/mobile install --frozen-lockfile`)

```bash
# iOS (signing configured in Xcode or via xcodebuild flags)
EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat \
  pnpm --dir apps/mobile exec expo prebuild --platform ios --no-install
# open apps/mobile/ios/Wemux.xcworkspace -> Signing & Capabilities -> Team
xcodebuild -workspace apps/mobile/ios/Wemux.xcworkspace -scheme Wemux \
  -configuration Release -destination 'generic/platform=iOS' \
  -archivePath build/Wemux.xcarchive archive

# Android signed release (no Firebase / google-services.json)
# Export the four WEMUX_ANDROID_* variables from your secret store in the shell,
# never from files committed to the repository.
export WEMUX_ANDROID_KEYSTORE_PATH=/secure/path/upload.jks
export WEMUX_ANDROID_KEYSTORE_PASSWORD=...   # inject from secret manager
export WEMUX_ANDROID_KEY_ALIAS=...
export WEMUX_ANDROID_KEY_PASSWORD=...        # inject from secret manager
EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat \
  pnpm --dir apps/mobile exec expo prebuild --platform android --no-install
cd apps/mobile/android
./gradlew :app:assembleRelease   # app/build/outputs/apk/release/app-release.apk
./gradlew :app:bundleRelease     # app/build/outputs/bundle/release/app-release.aab
```

The generated Android project (gitignored) does not contain keystore
passwords; Gradle reads `WEMUX_ANDROID_*` from the environment at configuration
time. Leave all four unset for a community build that falls back to the debug
keystore. Generated native projects are never committed.

## 3. Real-device acceptance checklist

### Push notifications (iOS physical device + Android physical device)

- [ ] Install a signed build whose provisioning profile / package name
      matches `ai.wemux.app` (iOS and Android).
- [ ] First login prompts notification permission; denying it leaves the app
      usable and does not crash or retry in a loop.
- [ ] After granting, `GET /api/device-tokens` lists one entry for the account
      (metadata only, no raw token returned) on each device.
- [ ] Background the app and trigger **Bot completion** (send a chat message
      and let the Bot finish): notification title/body match the fixed copy,
      no conversation text is visible.
- [ ] Trigger **computer approval pending** (Bot requests a computer tool
      action): fixed copy only; tapping opens `/computers/<id>` with the
      pending approval banner and approve/reject works.
- [ ] Trigger **drive approval pending** (Bot attempts to delete/overwrite a
      document, sheet, or base): fixed copy only; tapping opens
      `/drive?approvals=1` with the "待确认" dialog listing the request.
- [ ] Disconnect a worker node to trigger **node offline**: fixed copy only;
      tapping opens `/execution?nodeId=<executorId>` with that node's detail
      dialog open (or the node list if it has been deleted).
- [ ] Tapping the Bot-completion notification opens `/chat?sessionId=<id>`
      for that session (warm app and cold start from quit state).
- [ ] Logout unbinds the device: a subsequent event produces no notification
      for the signed-out account; signing in as another account re-binds the
      device to the new account and the old account no longer receives pushes.
- [ ] Temporary network/provider failure does not block chat, approvals, or
      node management in the UI (graceful degradation).

### File upload & photo capture (iOS + Android physical devices)

- [ ] iOS shows camera and photo-library permission prompts with the declared
      usage strings only when those actions are chosen; no crash when picking a
      photo or taking one.
- [ ] Android file input opens the system chooser with both gallery/document
      and camera options (package-visibility `<queries>` for `IMAGE_CAPTURE`
      and `GET_CONTENT`; no declared `CAMERA` permission).
- [ ] Upload a photo from the library in chat and from the camera; both
      complete and the image renders in the thread.
- [ ] Cancel the picker; the attach button returns to idle with no stuck
      loading state.

### Remote desktop (mobile WebView)

- [ ] Opening `/computers/<id>` in portrait shows the canvas plus the touch
      control pad; the control pad scrolls within 55dvh on short screens and
      does not hide the canvas entirely.
- [ ] Trackpad single-finger move, tap-to-click, drag mode, two-finger scroll,
      right click, on-screen arrows (including hold repeat), modifiers
      (Ctrl/Alt/Shift/⌘), Backspace/Enter/Esc/Tab, and soft text input all
      reach the remote host only after acquiring control lease.
- [ ] Lease takeover/release and pending-approval banner buttons work on
      touch; rotating to landscape keeps controls reachable.

### Remote terminal (mobile WebView)

- [ ] Opening `/execution?terminalExecutorId=<id>` or a node terminal on a
      phone connects without automatically popping the soft keyboard; tapping
      the terminal or a shortcut key focuses it and opens the keyboard.
- [ ] Shortcut bar sends Ctrl+C, Tab, Esc, ↑/↓/←/→ and clipboard paste; paste
      failure shows a toast instead of silently doing nothing.
- [ ] Reconnect banner appears and clears after reconnect; Android hardware
      back navigates back instead of exiting the app while the shell has
      history.
