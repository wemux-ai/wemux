# iOS TestFlight and App Store Checklist

This document lists what is required to produce a signed iOS build and ship it
to TestFlight / the App Store. It is a release-readiness checklist, not a record
that signing or upload has happened.

> **Status (2026-12-28):** no signed archive or TestFlight upload has been
> performed. The preparation environment had no Xcode / iOS Simulator, no
> Apple Distribution certificate, no provisioning profile, no App Store Connect
> API key, and no EAS credentials. See "Current verification snapshot" and
> "Known gaps" below.
>
> **Identifier update (2027-01-01):** the iOS bundle identifier and Android
> package are `ai.wemux.app`. Android builds do not use Firebase /
> `google-services.json`.

## 1. Current app configuration

Derived from `apps/mobile/app.config.cjs`, `apps/mobile/package.json`,
`apps/mobile/src/*`, and an Expo prebuild generated with
`pnpm exec expo prebuild --platform ios --no-install`:

| Item | Current value | Notes |
| --- | --- | --- |
| Expo SDK / React Native | Expo `~57.0.16` / RN `0.86.2` | `expo` CLI `57.0.18` |
| Display name / slug | `Wemux` / `wemux` | |
| iOS bundle identifier | `ai.wemux.app` | Also Android package |
| URL scheme | `wemux` | Generated `Info.plist` also lists `ai.wemux.app` |
| Marketing version | `0.3.133` | Read from root `package.json` via `app.config.cjs`; generated `CFBundleShortVersionString` is `0.3.133` |
| Build number | `1` | Default from prebuild (`CFBundleVersion=1`, `CURRENT_PROJECT_VERSION=1`). Must increment per upload. |
| Deployment target | iOS `16.4` (Podfile), `LSMinimumSystemVersion=12.0` | `arm64` required |
| Official WebView URL | `https://wemux.ai/chat` (release) | Debug default is `http://127.0.0.1:15173/chat` unless `EXPO_PUBLIC_WEMUX_APP_URL` is set |
| App Transport Security | `NSAllowsArbitraryLoads=false`, `NSAllowsLocalNetworking=true` | HTTPS works; local HTTP is allowed for development |
| Permissions | `NSMicrophoneUsageDescription`, `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription` | Microphone for meeting recording (`expo-audio`); camera/photo strings cover WebView image upload and camera capture; no location/tracking usage strings |
| Entitlements | `aps-environment=development` | Added by `expo-notifications` plugin; required for push capability, must match the distribution profile |
| Remote push | APNs / FCM via `expo-notifications` device token registration | See `RELEASE-AND-PUSH-CHECKLIST.md`; real device tokens require signed builds + server `WEMUX_APNS_*` / `WEMUX_FCM_*` credentials |
| Associated Domains / Universal Links | None | No `com.apple.developer.associated-domains`; `wemux.ai` AASA endpoints return 404 |
| Updates | `expo-updates` installed; `EXUpdatesEnabled=false` | No `updates` config or EAS project ID in repo |
| App icon | Source `assets/icon.png` is `512x512` RGBA; prebuild generates `1024x1024` RGB without alpha | Valid App Store dimensions/alpha; a native `1024x1024` source is recommended for sharpness |
| Signing / EAS config | No `eas.json`, no `extra.eas.projectId`, no `DEVELOPMENT_TEAM` in generated Xcode project | Signing must be configured outside the repo |

Generated native directories (`apps/mobile/ios`, `apps/mobile/android`) are
gitignored by `apps/mobile/.gitignore` and must not be committed.

## 2. iOS Simulator smoke checklist

Run this on a Mac with Xcode 16+ and CocoaPods installed. The debug target
defaults to `http://127.0.0.1:15173/chat`; set `EXPO_PUBLIC_WEMUX_APP_URL` to
test the official URL without a local stack, or use a Release build.

```bash
# Toolchain check
xcodebuild -version
xcrun simctl list devices available

# Install JS dependencies and generate native project (ios/ is gitignored)
pnpm --dir apps/mobile install --frozen-lockfile
cd apps/mobile
EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat pnpm exec expo prebuild --platform ios
cd ios && pod install && cd ..

# Boot a simulator and run
xcrun simctl boot "iPhone 16"   # replace with an available device name/UDID
open -a Simulator
EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat pnpm exec expo run:ios --device "iPhone 16"

# Evidence and logs
xcrun simctl io booted screenshot ios-login.png
xcrun simctl spawn booted log stream --style compact --predicate 'process == "Wemux"'
```

Verify:

- [ ] App launches to the WebView shell without crash/blank screen; `https://wemux.ai/chat` redirects unauthenticated users to `/login` and the login UI renders (email/password, Google sign-in, server selector).
- [ ] No horizontal overflow at iPhone width (390pt) and in landscape; mobile bottom navigation appears after login.
- [ ] After a safe test login: chat shell and input are visible; node/worker management and approval entries are reachable where present; no production writes are made.
- [ ] `NSMicrophoneUsageDescription` prompt appears only when meeting recording starts; no unexpected camera/photo prompt.
- [ ] `xcrun simctl io booted screenshot` captures a non-blank app screen; simulator logs show no WebView crash (`onContentProcessDidTerminate` reloads cleanly).
- [ ] Deep links (see section 5) foreground the app and route correctly.
- [ ] Rotate the device and verify iPad layout only if `supportsTablet` remains `true`.

## 3. App Store Connect app record

- [ ] Enroll in the Apple Developer Program and record the 10-character Team ID (not stored in repo).
- [ ] Register an explicit App ID for `ai.wemux.app` in Certificates, Identifiers & Profiles.
- [ ] Enable the Push Notifications capability on the App ID (`aps-environment` entitlement is kept and required for signing; the server APNs provider needs an APNs auth key configured via `WEMUX_APNS_*`, see `RELEASE-AND-PUSH-CHECKLIST.md`).
- [ ] Enable Associated Domains only if universal links are added (currently absent).
- [ ] Create the App Store Connect app record: platform iOS, bundle ID `ai.wemux.app`, name (check availability; "Wemux" may be taken), primary language, SKU (for example `wemux-ios`), user access.
- [ ] Fill App Information: subtitle, primary category (Productivity or Developer Tools), content rights, age rating.
- [ ] Privacy Policy URL: `https://wemux.ai/privacy` (verified HTTP 200).
- [ ] Support URL: `https://wemux.ai/faq` (verified HTTP 200) or the public issue tracker; support email `support@wemux.ai`.
- [ ] Marketing URL: `https://wemux.ai`.
- [ ] App Privacy nutrition labels: account identity (email/name), user content (chat, tasks, workspaces, meeting recordings), identifiers, usage/diagnostics — align with `https://wemux.ai/privacy` and `docs/TELEMETRY.md`. Confirm whether any website analytics (for example the `gtag` script present in the web HTML) is active inside the WebView; disclose it or disable it for the app shell. Tracking permission (ATT) is not expected unless cross-app/site tracking is added.
- [ ] Export compliance / encryption: the app uses standard HTTPS/OS cryptography only. Prebuild `Info.plist` does not currently set `ITSAppUsesNonExemptEncryption`; confirm the classification with the release owner and add `ios.infoPlist.ITSAppUsesNonExemptEncryption: false` if applicable, otherwise answer the App Store Connect encryption questions for every build.
- [ ] Pricing/availability and agreements, tax, and banking in App Store Connect if distributing.
- [ ] TestFlight beta information, review contact, and external tester groups.
- [ ] App Review demo account note: create a dedicated review account outside the repo, without production secrets or destructive data; include its credentials only in the App Store Connect review notes field (never in git, CI logs, or screenshots). Confirm account creation/deletion flows required by App Review Guideline 5.1.1(v).
- [ ] Screenshots: required iPhone 6.9"/6.7" sizes from the simulator (login, chat, workspaces/nodes, approvals, meeting recording). Because `supportsTablet: true`, either capture required iPad screenshots too or set `supportsTablet: false` before submission.
- [ ] Review Guideline 4.2 risk: the shell is primarily a WebView around `wemux.ai`; in review notes explain the native capabilities (microphone meeting recording, notifications, deep links) or add native functionality before submission.

## 4. Signing, credentials, and build paths

### Credentials

- [ ] Apple Distribution certificate (`.p12`) or EAS-managed distribution certificate.
- [ ] App Store provisioning profile for `ai.wemux.app` (distribution profile includes Push Notifications if the entitlement remains).
- [ ] App Store Connect API key (`.p8`, key ID, issuer ID) for CI upload/automatic signing.
- [ ] APNs auth key (`.p8`, key ID, team ID) for the server push provider (`WEMUX_APNS_PRIVATE_KEY` / `WEMUX_APNS_KEY_ID` / `WEMUX_APNS_TEAM_ID`); never commit or log it.
- [ ] Store all secrets in CI/EAS secret storage: `.p12`, `.mobileprovision`, `.p8`, passwords, `EXPO_TOKEN`. Never commit them, print them in logs, or bake them into the repo. Create a temporary CI keychain and delete it after the job. Rotate any exposed key immediately.

### EAS Build (optional; not configured yet)

The repo has no `eas.json` and no `extra.eas.projectId`. If EAS is chosen:

1. Install/authenticate `eas-cli`; use `EXPO_TOKEN` from CI secrets.
2. Run `eas init` to create the EAS project and add `extra.eas.projectId` (and owner if applicable) to `apps/mobile/app.config.cjs` — only when the release owner confirms the Expo account.
3. Add an `eas.json` similar to:

```json
{
  "cli": { "appVersionSource": "remote" },
  "build": {
    "preview": { "distribution": "internal" },
    "production": { "autoIncrement": true }
  },
  "submit": { "production": {} }
}
```

4. Run `eas credentials` to let EAS manage the distribution certificate, provisioning profile, and push key, or upload credentials owned by the release team.
5. Build and submit:

```bash
eas build -p ios --profile production
eas submit -p ios --latest
```

Keep `EXPO_PUBLIC_WEMUX_APP_URL` unset for production unless a different
official URL is intended; the Release build defaults to `https://wemux.ai/chat`.
A development-client profile would require adding `expo-dev-client`, which is
not currently a dependency.

### Local `xcodebuild` alternative

```bash
pnpm --dir apps/mobile install --frozen-lockfile
cd apps/mobile
EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat pnpm exec expo prebuild --platform ios
cd ios && pod install && cd ..
open ios/Wemux.xcworkspace   # select Team under Signing & Capabilities

xcodebuild -workspace ios/Wemux.xcworkspace -scheme Wemux -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/Wemux.xcarchive archive

xcodebuild -exportArchive -archivePath build/Wemux.xcarchive \
  -exportOptionsPlist ExportOptions.plist -exportPath build/export
```

Use `method: app-store-connect` in `ExportOptions.plist` (Xcode 15.3+ naming;
`app-store` on older Xcode) and upload with Xcode Organizer, Transporter,
`xcrun altool --upload-app`, or `eas submit`. In CI, import the certificate into
a temporary keychain, install the provisioning profile, and pass the App Store
Connect API key file via a secret.

### Version and build number

- Marketing version stays aligned with the root product version: currently
  `0.3.133` (`app.config.cjs` reads root `package.json`). Do not bump it just
  for TestFlight.
- `CFBundleVersion` defaults to `1`; increment it for every TestFlight/App Store
  upload (`ios.buildNumber` in app config, or EAS `autoIncrement` with
  `appVersionSource: "remote"`). App Store Connect rejects duplicate
  version/build pairs.
- `MARKETING_VERSION = 1.0` in the generated Xcode project is overridden by the
  literal `CFBundleShortVersionString` in `Info.plist`; keep using the config
  source of truth rather than editing generated files.

## 5. Deep links, universal links, and WebView permissions

### Deep links

- Scheme `wemux` is registered in generated `Info.plist` and handled by
  `expo-linking` in `App.tsx`, which injects URLs into the WebView via
  `window.__WEMUX_MOBILE_DISPATCH_DEEP_LINK__`.
- Web route mapping in `apps/web/src/lib/native-client.ts`
  (`resolveDeepLinkRoute`): `wemux://chat` → `/chat`,
  `wemux://workspace?workspaceId=<id>` → `/workspace?workspaceId=<id>`,
  `wemux://workspaces` → `/workspaces`, `wemux:///meeting-records` →
  `/meeting-records`.
- Validate on simulator with:

```bash
xcrun simctl openurl booted 'wemux://workspace?workspaceId=test-workspace'
xcrun simctl openurl booted 'wemux:///meeting-records'
xcrun simctl openurl booted 'wemux://chat'
```

- Known limitation: host-style links for routes other than
  `chat`/`workspace`/`workspaces` (for example `wemux://tasks/task-123`) are
  parsed as `/task-123` because the host is dropped. Use triple-slash
  `wemux:///tasks/...` or extend the resolver before relying on them.
- Remote push notifications use the validated internal routes `/chat?sessionId=...`,
  `/computers/<computerId>?approvalId=...`, `/drive?approvals=1`, and `/execution?nodeId=...`; the
  mobile shell registers a notification response listener and routes taps
  through the deep-link queue. Server delivery requires APNs/FCM credentials;
  simulator/emulator token retrieval degrades gracefully to `token_unavailable`.

### Universal links / AASA

- Not configured: no Associated Domains entitlement, no `applinks` config, and
  `https://wemux.ai/.well-known/apple-app-site-association` (and
  `/apple-app-site-association`) return HTTP 404.
- To add them later: enable Associated Domains for `ai.wemux.app`, add
  `ios.associatedDomains: ["applinks:wemux.ai"]` to app config, serve an AASA
  file containing `appIDs: ["<TEAM_ID>.ai.wemux.app"]` with the supported
  paths over HTTPS (no redirects), and test with
  `xcrun simctl openurl booted 'https://wemux.ai/...'`.

### WebView / privacy permissions

- `Info.plist` now declares `NSMicrophoneUsageDescription` (meeting recording
  via `expo-audio`), `NSCameraUsageDescription`, and
  `NSPhotoLibraryUsageDescription` (WebView image upload / camera capture).
- Android declares `POST_NOTIFICATIONS` and `RECORD_AUDIO`, plus package
  visibility `<queries>` for `IMAGE_CAPTURE` and `GET_CONTENT` added by
  `plugins/with-mobile-capture.cjs`. `CAMERA` is intentionally not declared so
  `react-native-webview` can launch the system camera without a runtime grant.
- `sharedCookiesEnabled` / `thirdPartyCookiesEnabled` are enabled for login
  persistence; verify logout clears the WebView session on a device.
- Real-device upload/camera and permission prompt checks are listed in
  `RELEASE-AND-PUSH-CHECKLIST.md`; they still require physical devices.

## 6. Current verification snapshot (2026-12-28; identifier re-verified 2027-01-01)

Performed on a clean worktree based on `origin/main` at `983d6b3`, with the
bundle identifier migration to `ai.wemux.app` re-verified on `dcc534e`:

- `pnpm --dir apps/mobile install --frozen-lockfile` — completed.
- `pnpm --dir apps/mobile typecheck` — passed.
- `EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat pnpm exec expo prebuild --platform ios --no-install` — generated the ignored `ios/` project; `Info.plist` and entitlements pass `plutil -lint`; bundle ID `ai.wemux.app`, scheme `wemux`, version `0.3.133`, build `1` confirmed.
- `EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat pnpm exec expo export --platform ios --output-dir <outside-repo>` — succeeded (681 modules, ~1.7 MB Hermes bytecode bundle).
- Headless Chrome at 390×844 with an injected `window.__WEMUX_MOBILE__` bridge: `https://wemux.ai/chat` redirected to `/login`, login UI and inputs rendered, no horizontal overflow (`scrollWidth == innerWidth == 390`); deep-link dispatch produced history pushes for `/workspace?workspaceId=...`, `/meeting-records`, `/chat`, and `/workspaces` before the auth guard redirected to `/login`. This is a browser fallback, not simulator verification.
- `node scripts/open-core/public-boundary.mjs --tree HEAD` — passed.
- Native simulator build/install/launch was **not** performed: this environment has Xcode Command Line Tools only (`xcode-select -p` → `/Library/Developer/CommandLineTools`; `xcodebuild` reports that Xcode is required; `xcrun simctl` is unavailable; `pod` is not installed).

## 7. Known gaps / blockers before signed archive and TestFlight upload

1. Xcode 16+ / iOS Simulator / CocoaPods are required to generate pods, compile, install, and run the debug build; the current environment cannot do this, so simulator UI, native module linking, and deep-link foreground behavior remain unverified.
2. No Apple Developer Team ID, distribution certificate, provisioning profile, APNs key, or App Store Connect API key is available in this environment; no signing, archive, or upload was attempted.
3. Universal links/AASA are not configured; only the custom `wemux://` scheme is available.
4. `ITSAppUsesNonExemptEncryption` is absent from `Info.plist`; export compliance must be confirmed before upload.
5. `aps-environment=development` is generated by the notifications plugin; the App ID/provisioning profile must include Push Notifications, and distribution builds need the production entitlement/EAS-managed credentials. Remote push code (APNs/FCM providers, registration, tap routing) is implemented and unit-tested, but real-device delivery still requires the APNs/FCM credentials and signed builds.
6. Debug builds default to `http://127.0.0.1:15173/chat`; use `EXPO_PUBLIC_WEMUX_APP_URL=https://wemux.ai/chat` for simulator checks against the official site (Release builds already use the official URL).
7. iPad is enabled via `supportsTablet: true`, but iPad layout/screenshots have not been validated; either test iPad and supply screenshots or disable tablet support before release.
8. File upload / photo or camera flows in WKWebView have not been verified on a physical device; usage descriptions and Android package-visibility queries are now declared. See `RELEASE-AND-PUSH-CHECKLIST.md` for the real-device checklist.
9. Build number is static `1`; configure incrementing before repeated uploads.
10. App Review metadata (demo account, screenshots, privacy answers, account deletion, WebView minimum-functionality explanation) and EAS project configuration (`eas.json`, `projectId`, `EXPO_TOKEN`) remain release-owner tasks.
