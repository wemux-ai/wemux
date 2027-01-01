# apps/mobile - React Native mobile shell (L2)

## Scope

- Owns the Expo/React Native iOS and Android application shell.
- Reuses the product renderer through `react-native-webview` while native screens can migrate incrementally.
- Owns mobile deep links, local and remote push notifications (`src/push-notifications.ts`, APNs/FCM device-token registration, notification click routing), microphone recording and Expo OTA update commands.
- Android also owns the foreground meeting-listening service, GGUF model
  downloads, and the JNI MOSS/MiniCPM5 runtime used for offline transcription.
- Owns WebView entry URL resolution in `src/app-url.ts`, system-browser auth
  start/return via `src/auth-handoff.ts` + `src/system-auth.ts` (opaque
  state/verifier-bound handoff exchange, never UA spoofing or embedded Google
  OAuth), and the opt-in `plugins/with-debug-bundle.cjs` config plugin used by
  CI to embed the JS bundle into standalone internal-test debug APKs.
- Owns `plugins/with-mobile-capture.cjs` (Android package-visibility queries for
  camera/document file inputs; `CAMERA` permission intentionally omitted) and
  `app.config.cjs` photo/camera usage strings and notification channel config.
- Owns the shared app identifier `ai.wemux.app` (iOS `bundleIdentifier`,
  Android `package` / `applicationId`) in `app.config.cjs` and
  `plugins/with-android-release-signing.cjs`, which reads
  `WEMUX_ANDROID_KEYSTORE_PATH` / `_PASSWORD` / `_ALIAS` / `_KEY_PASSWORD` from
  the environment to sign Android release builds without Firebase or
  `google-services.json`; generated native projects and secrets stay untracked.
- Exposes only the message-based `window.__WEMUX_MOBILE__` bridge to the renderer;
  push commands (`push_register`, `push_unregister`, `push_status`) carry the
  signed-in API base/token and return registration status without raw push tokens.

## Boundaries

- Product UI and control-plane API contracts remain in `apps/web` and shared packages.
- Do not add desktop-only behavior such as autostart, tray or local worker probing to mobile.
- The root product version is the source of truth through `app.config.cjs`.

[PROTOCOL]: Update this file when the mobile shell contract or ownership changes, then check the root AGENTS.md.
