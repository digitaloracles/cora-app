# Native app development

The Swift package targets macOS 14 and iOS 17. Use the paired space and its device token from the Keychain for live checks. Use a test space and disposable plans for mutations.

On macOS, run `swift test`, build with `scripts/build-app.sh`, and exercise the installed bundle. The CI workflow renders previews and runs `scripts/e2e.mjs` against a Cora checkout. Check the signing identity and bundle version before distributing the signed zip.

## The space on this Mac

Test it from the notarized DMG on a clean Mac, not from a development build on a Mac that already has a space: the VM, the image and the LaunchAgents persist across installs. The `video` CI job does this on `macos-15-intel` with an Italian system language, using the `E2E_DEEPSEEK_API_KEY` secret for the agent's key, and keeps the recording, the driver log and the tails of `cora.log` and the VM log as the `e2e-video` artifact. A run passes when:

- the space answers on `127.0.0.1:4370` and the window shows the panel on **New agent**;
- `claude`, `codex`, `grok`, `dsh` and `hermes` are each found in the space's `harness/bin`, `~/.local/bin` or the login `PATH` and answer `--version` (the driver logs the engines the wizard ticked and where each one ended up);
- right after the wizard, the company brain's `cora-brain-db` container runs in the VM, published on `127.0.0.1` only, the space's settings carry `BRAIN_DATABASE_URL` and `VAPID_KEY`, and the panel's Brain page is connected;
- an agent created in the panel saves its model and key in the Brain tab (checked in the database);
- the agent writes a file with its shell inside its `cora-box` container, opens a page with its browser (`open_url` in its turn), and the panel's Desktop tab shows its desktop;
- with the app quit the space still answers, the brain keeps a page it was given and finds it by search (also after the LaunchAgent restarts a killed server), and the panel's web notifications have their key;
- a space turned back into one made by 0.3.7 (no `BRAIN_DATABASE_URL`, no `VAPID_KEY`, no brain container or volume) gets both back when the app opens, with every earlier setting unchanged (`older.mjs`).

The panel's floating chat button («Chat con Lia» in the Italian run) can cover controls that fall in the window's bottom right corner. In the agent's Brain tab the driver finds each control again once the model chain has redrawn, scrolls it clear with the mouse wheel and clicks it, and checks that the Account list opened (else the focus and the down arrow, then an accessibility press); what the page cannot bring clear, and **Salva** in the save bar, it presses as accessibility actions. The two checks with the app quit run even when the journey stopped, so every run reports an older space's brain. Started by hand (`gh workflow run e2e-video.yml --ref <branch>`), the job replays on the DMG of the run in `scripts/e2e-video/dmg-run`.

Releases follow [`RELEASING.md`](RELEASING.md). For a release, check the downloaded zip: version and build in `Info.plist`, both native architectures of the server's native modules, and that the box hash of the bundled `box/` matches a published `cora-box-<hash>` release with both `cora-box-arm64.tar.gz` and `cora-box-x86_64.tar.gz`.

Not yet covered by an automated run: a Mac restart, an interrupted install, removing the space.

On iOS, generate the project with XcodeGen in `ios/`. Build and test the Cora scheme on an iPhone simulator. The iOS workflow captures localized screenshots, runs UI tests and packages signed development builds for registered devices. Verify pairing, session restoration and the changed screens on the distributed build. Record the tested build, server version and screenshots with release evidence. The `updates` job (`ios/e2e/updates.sh`) installs build N and then N+1 over it against a real space from a cora checkout (`cora_ref`), and checks that the session survives, the panel loads a new server build on resume and an app older than `CORA_MIN_APP_VERSION` asks to be updated. The push environment follows the build configuration: Debug and development exports register with the APNs sandbox (`APS_ENVIRONMENT=development`), Release archives for the App Store with production; `testflight.yml` runs on the `xcode-27` runner (Xcode 27 / iOS 27 SDK), enforces `DTSDKName >= iphoneos27`, archives and signs on pull requests, uploads on `v*` tags on `main` (or manual `workflow_dispatch` with `upload=true`), and verifies the uploaded build status in App Store Connect.

## macOS signing and notarization

CI signs `Cora.app` on every non-pull-request run with the Developer ID Application certificate of team 89J2AG5K92 (SHA-1 `A838170BF5F33922C8545DD1461CD45AC0C30CFB`, valid until 2027-12-27), with hardened runtime and a secure timestamp. The designated requirement is pinned to the bundle identifier and the team, so Keychain access survives updates and certificate renewals. The workflow notarizes and staples the app, builds `Cora.dmg` (app plus an Applications link), signs, notarizes and staples the DMG, and fails unless `spctl` reports `source=Notarized Developer ID`. Tagged releases publish `Cora.dmg` and `Cora.zip`.

Updates read the latest release, so every release must be a `v*` tag whose version is higher than the previous one and whose `Cora.zip` is the stapled, signed app of that same version (`CFBundleShortVersionString` equal to the tag without `v`): the app refuses a download whose version, bundle identifier or team signature differ. The CI step **Update from the release page** makes an older copy of the build (version 0.0.1) find the latest release, install its `Cora.zip` over itself with `--install-update`, and checks the result is that release, valid for `codesign --deep --strict` and accepted by Gatekeeper; the build itself must report up to date. `scripts/menu-shot.sh` opens the app with a fake newer release and records the Cora menu (`menu-cora.png`, `menu-cora.txt`) and the window's update chip.

Secrets: `CORA_APP_DEVELOPER_ID_P12` (base64 PKCS#12 with the certificate, its private key and the Developer ID G2 intermediate) and `CORA_APP_DEVELOPER_ID_P12_PASSWORD`, also stored under the same names in hush on the Mac Pro. Notarization uses the team App Store Connect key in `ASC_KEY_P8`, `ASC_KEY_ID` and `ASC_ISSUER_ID`. A Developer ID certificate can only be created by the Account Holder on developer.apple.com: the API key cannot create it. `CORA_APP_SIGNING_P12` (the self-signed Cora certificate) is no longer used by CI.

## Linux and Windows Desktop (`desktop/`)

Shared Electron desktop app (`desktop/`) for Linux (`.AppImage`, `.deb`) and Windows (`NSIS .exe`), bundling the Cora server inside `resources/server` via `scripts/stage-server.mjs` and `extraResources`.

- **Unit tests** (shared fixtures, SHA-256 verified auto-updater, downgrade rejection, Linux systemd + Windows WSL2 local space): `cd desktop && npm test`
- **Remote + `app_browser` + verified update E2E** (Playwright Electron against a real `digitaloracles/cora` server, IT and EN): `cd desktop && CORA_LOCALE=it xvfb-run -a node test/e2e-electron.mjs ../cora /tmp/cora-e2e-it` (on Windows PowerShell: `$env:CORA_LOCALE="it"; node test/e2e-electron.mjs ..\cora $env:TEMP\cora-e2e-it`)
- **Packaged Linux Local Space E2E** (stages `server-bundle`, builds `dist/linux-unpacked/cora` with bundled `resources/server`, launches the packaged app with no `CORA_SERVER_SRC`, clicks **Create local space** in the UI, verifies `cora-brain-db`, `cora-local.service`, `/healthz` while running and after app close, and older-space upgrade): `cd desktop && node test/e2e-local-linux.mjs ../cora`
- **Packaging**: `cd desktop && npm run build:linux` (`.AppImage` + `.deb` with bundled server) and `cd desktop && npm run build:win` (`Cora-windows-x64.exe` with bundled server).

## Android (`android/`, `space.usecora.android`)

- Build & test locally (JDK 17 + Gradle 8.11.1 + Android SDK 35) or via `.github/workflows/android.yml`:
  - Unit tests: `cd android && gradle testDebugUnitTest`
  - Instrumented UI tests (KVM emulator): `cd android && gradle connectedDebugAndroidTest`
  - Real-server E2E on emulator: `node scripts/android-e2e-real-server.mjs <cora-checkout> <out-dir>` (bridges loopback Cora server with `adb reverse`, pairs via `cora://connect`, verifies tenant isolation and Keystore session restoration across `am force-stop`).
- Release signing and Firebase CI secrets (stored in repository secrets and Mac Pro `hush`): `CORA_ANDROID_KEYSTORE_BASE64`, `CORA_ANDROID_KEYSTORE_PASSWORD`, `CORA_ANDROID_KEY_ALIAS` (`cora-upload`), `CORA_ANDROID_KEY_PASSWORD`, and `CORA_ANDROID_GOOGLE_SERVICES_JSON_BASE64`.
- Upload certificate (`CN=Cora, O=MeaningTech, C=IT`): SHA-1 `B3DF5DC6E1BA8204579FA631675146B8167AE23D`, SHA-256 `3C617A3A90799619D619803C222F9F1D5AB6DCDBD4024B31A9F1FA796D37F860`. CI verifies `apksigner` against that SHA-256, `jarsigner -verify -strict` on the AAB, and compiled Firebase resources (`usecora-auth`, app ID `1:620573513584:android:674fcb42c55d3267a6a1b5`). Server-side FCM HTTP v1 uses service account `cora-fcm@usecora-auth.iam.gserviceaccount.com` (stored in Mac Pro `hush` as `CORA_FCM_SERVICE_ACCOUNT`).
- Distribution targets signed APK on GitHub Releases and signed AAB on Google Play Internal track (`space.usecora.android`, MeaningTech developer account `8251285958681474916`), verified by installing from Google Play on the persistent test emulator before promotion.
