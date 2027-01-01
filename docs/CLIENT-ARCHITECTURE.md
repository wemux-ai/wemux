# Client Architecture

Wemux uses two maintained native shells:

- Desktop: Electron in `apps/desktop`
- Mobile: React Native + Expo in `apps/mobile`

Both shells reuse the React product renderer in `apps/web`. Platform capabilities are exposed through a small promise-based bridge implemented by `apps/web/src/lib/native-client.ts`:

| Capability | Electron | React Native |
|---|---:|---:|
| Deep links (`wemux://`) | Yes | Yes |
| System notifications | Yes | Yes |
| Automatic updates | electron-updater | Expo Updates |
| Microphone recording | Yes | Yes |
| Tray / global shortcut / launch at login | Yes | Not applicable |
| Local worker daemon probe | Yes | Not applicable |

## Development

```bash
pnpm dev:desktop       # Electron; starts web/server if their ports are not healthy
pnpm dev:mobile        # Expo development server
pnpm mobile:ios        # Open iOS simulator
pnpm mobile:android    # Open Android emulator
```

For a physical mobile device, set `EXPO_PUBLIC_WEMUX_APP_URL` to a LAN-reachable web URL before starting Expo. The defaults target `127.0.0.1:15173` on iOS Simulator and `10.0.2.2:15173` on Android Emulator.

## Builds

```bash
pnpm build:desktop
pnpm build:mobile
```

Desktop packages are produced by Electron Builder. macOS packages require macOS 13.0 and ship architecture-matched `wemux-host-darwin` plus `wemux-meeting-runtime` helpers. Signed release builds use a Developer ID Application identity, Hardened Runtime, and Apple notarization; community builds without certificate secrets stay unsigned. Standalone worker installs do not bundle the macOS Computer Use sidecar: build it with `pnpm build:host-native` or let the desktop app inject the packaged binary. Mobile native projects can be generated with `pnpm mobile:init`; production signing remains owned by the iOS/Android release credentials rather than repository source.

## Mobile self-build

Official mobile installers (TestFlight / App Store, Play Store, signed APK) are not published yet; they are planned once signing credentials and store accounts are in place. Until then, community users can build the mobile app locally.

Prerequisites: Node.js 22, pnpm 10, Xcode 16+ (iOS), Android Studio with its SDK (Android).

```bash
pnpm install
pnpm mobile:init        # generates the gitignored native projects: apps/mobile/ios, apps/mobile/android
```

The mobile shell loads a running Wemux server; point `EXPO_PUBLIC_WEMUX_APP_URL` at your server URL (for example `http://<LAN-IP>:15173`) when building for a physical device. Simulator/emulator defaults already target the local dev server.

Android APK for direct install:

```bash
cd apps/mobile/android
./gradlew assembleDebug           # output: app/build/outputs/apk/debug/app-debug.apk
```

The generated project signs with a debug keystore, which is fine for local testing. For a signed release build, export `WEMUX_ANDROID_KEYSTORE_PATH`, `WEMUX_ANDROID_KEYSTORE_PASSWORD`, `WEMUX_ANDROID_KEY_ALIAS`, and `WEMUX_ANDROID_KEY_PASSWORD` before prebuild: `plugins/with-android-release-signing.cjs` wires them into the generated `android/app/build.gradle` at Gradle configuration time without writing secrets into the repository or generated files. Release builds do not use Firebase or `google-services.json`; leaving all four variables unset falls back to the debug keystore for community builds.

To build a standalone debug APK that embeds the JS bundle and launches without Metro, opt in to the debug bundle config plugin:

```bash
WEMUX_MOBILE_EMBED_DEBUG_BUNDLE=1 EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat \
  pnpm --dir apps/mobile exec expo prebuild --platform android --no-install
cd apps/mobile/android && ./gradlew :app:assembleDebug
```

`pnpm typecheck` at the repo root includes the mobile app; mobile-only checks are available as `pnpm typecheck:mobile` and `pnpm test:mobile`.

GitHub Actions workflow `.github/workflows/mobile-ci.yml` runs mobile typecheck and unit tests, then prebuilds Android and runs `:app:assembleDebug` on Ubuntu with Node.js 22, pnpm 10.24.0, JDK 17, Android SDK 36, build-tools 36.0.0, NDK 27.1.12297006 and CMake 3.22.1. The meeting-listening native module fetches pinned `llama.cpp` and `moss-transcribe.cpp` revisions with CMake `FetchContent`, so the first build needs outbound GitHub access; CI caches Gradle, the CMake/NDK native build, Android SDK native packages and Expo CLI state. The workflow embeds the JS bundle into the debug APK, defaults its URL to `https://wemux.ai/chat` (overridable from `workflow_dispatch`), signs with the generated debug keystore without release secrets, and uploads the APK as a short-lived Actions artifact. It does not publish binaries to any external download site or store.

iOS on device/simulator: open `apps/mobile/ios/Wemux.xcworkspace` in Xcode, select your own development team under Signing & Capabilities, then run the `Wemux` scheme. See `apps/mobile/TESTFLIGHT.md` for the iOS simulator smoke checklist and TestFlight / App Store prerequisites.

```bash
pnpm build:mobile      # expo export: static renderer bundle into apps/mobile/dist
```

### Mobile push notifications

The mobile shell registers its native APNs (iOS) or FCM (Android) device token
through `POST /api/device-tokens` after login and unbinds it on logout. Tokens
are owner-scoped; registering the same token under another account transfers
ownership, and responses never echo raw tokens. `POST /api/device-tokens/unregister`
unbinds by token (idempotent), `DELETE /api/device-tokens/:id` unbinds by row id,
and `POST /api/device-tokens/test` sends a fixed connectivity test through the
configured providers.

`apps/server/src/services/mobile-push-dispatcher.ts` dispatches three
privacy-preserving events fire-and-forget: Bot reply completion
(`/chat?sessionId=<id>`), approval pending — computer tool approvals
(`/computers/<computerId>?approvalId=<approvalId>`) and Drive document/sheet/base
confirmations (`/drive?approvals=1`) — and worker node offline
(`/execution?nodeId=<executorId>`). Payloads use fixed non-sensitive copy plus
only opaque ids and a validated internal route — never message bodies, prompts,
tool args, or credentials. `apps/server/src/services/mobile-push-providers.ts`
implements APNs HTTP/2 (ES256 provider JWT) and FCM HTTP v1 (RS256
service-account OAuth). Server credentials come from `WEMUX_APNS_*` and
`WEMUX_FCM_*` environment variables; when absent, that platform degrades to
`provider-not-configured` without network calls or blocking product flows.
Android builds do not use Firebase or `google-services.json`, and the shared
iOS bundle identifier / Android package is `ai.wemux.app`. Full configuration,
minimal signing credentials, and real-device acceptance checklists are in
`apps/mobile/RELEASE-AND-PUSH-CHECKLIST.md`.
