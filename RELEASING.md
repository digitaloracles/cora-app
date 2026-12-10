# Releasing the Cora apps

How the macOS and iOS apps are versioned, released and updated. This is the single source for the procedure; [`AGENTS.md`](AGENTS.md) and [`APP_DEVELOPER.md`](APP_DEVELOPER.md) point here. The Cora server follows [`RELEASING.md` in digitaloracles/cora](https://github.com/digitaloracles/cora/blob/main/RELEASING.md).

## Version numbers

- Semantic versioning, `MAJOR.MINOR.PATCH`: **patch** = fixes, **minor** = features or changed behaviour, **major** = a change that needs a newer Cora server.
- macOS and iOS share one version and one tag `vX.Y.Z` on this repository.
- macOS: `CFBundleShortVersionString` in `Resources/Info.plist` equals the tag without `v`; `CFBundleVersion` grows with every release.
- iOS: `MARKETING_VERSION` equals the tag without `v`; the build number grows with every upload and is never reused.
- A published tag is never moved or deleted. A mistake is fixed by the next patch release.

## What a release is

1. **One Linear issue per release** (team NOT), listing the issues and pull requests it carries. It stays open until the distributed build is verified.
2. **Release pull request on `main`** that sets the version (and the iOS version) and adds the release notes. Never a release from a branch.
3. **Gate**: `swift test`, the CI build and the iOS workflow pass on the release commit; the QA gate is passed on the candidate build before the tag. The checks in [`APP_DEVELOPER.md`](APP_DEVELOPER.md) are the release evidence.
4. **Tag** `vX.Y.Z` on that `main` commit. CI then publishes:
   - **macOS**: the signed, notarized and stapled `Cora.dmg` and `Cora.zip` as the GitHub Release of the tag (`ci.yml`).
   - **iOS**: an App Store build uploaded to TestFlight and distributed to the internal group (NOT-167; until then only development builds exist).
5. **App Store**: a TestFlight build is submitted for review only with the owner's explicit approval, and released once approved.
6. **Done** only after the distributed build is verified: the release's `Cora.zip` installs over the previous version through the in-app update, and the iOS build is processed in TestFlight and installed from TestFlight on a real device, with sign-in, session restoration and notifications working.

## The server inside the desktop apps

Spaces created by the macOS, Linux, and Windows apps run the Cora server bundled in the app, and update together with it. A tagged app release bundles the exact **tagged server release** pinned in `CORA_SERVER` (resolved and validated against `digitaloracles/cora` tags by `scripts/server-ref.sh` across `ci.yml`, `linux.yml`, `windows.yml`, `android.yml`, and `ios.yml`). Update `CORA_SERVER` in the release pull request before tagging.

## Updates on the device

- **macOS**: the app offers the latest `v*` release of this repository and installs it only when it is `space.usecora.app` of the announced version, signed by team 89J2AG5K92 (see the README's *Updates* section). Never weaken that check.
- **iOS**: updates arrive through TestFlight and the App Store (NOT-167). NOT-168 makes them need no manual step: on the first launch of a new version the app clears the panel web view caches (keeping the session), runs its storage migrations and records the version, and when a space's server changes build the panel loads the new build on resume. The app sends its version (`X-Cora-App-Version`) and reads the space's `server` block from the snapshot (version, panel build, oldest supported app): it shows «Update the Cora app» when it is older than the space accepts and «Update the space» when the space is older than `Compatibility.minimumServer`. `ios/e2e/updates.sh` (job `updates` of the iOS workflow) proves both update paths on the simulator against a real space. Until the TestFlight pipeline uploads (NOT-167), only development builds exist.
- **Compatibility** (NOT-168): the app sends its version to the server, which answers with the minimum app version it supports. A too-old app asks to be updated; a too-old server is reported to the space owner, who updates it from Settings (NOT-169).

## Rolling back

- **macOS**: previous releases stay on the Releases page. A broken release is replaced by a new patch release with a higher version, because the in-app update never installs an older one.
- **iOS**: previous builds stay in TestFlight; a broken App Store version is replaced by a new build with a higher build number.

## Linux and Windows desktop releases (`desktop/`)

- Tagged `v*` releases trigger `.github/workflows/linux.yml`, `.github/workflows/windows.yml`, and `.github/workflows/android.yml` alongside macOS `ci.yml` and iOS `testflight.yml`. Fast jobs stage the tag as `--prerelease --latest=false` if it does not exist yet so auto-updaters never see an incomplete `Latest` release; `ci.yml` uploads notarized `Cora.dmg` + `Cora.zip` and promotes the tag to `Latest`.
- **Linux**: publishes `Cora-linux-x86_64.AppImage`, `Cora-linux-amd64.deb`, and `SHA256SUMS-linux.txt` on the tag's GitHub Release.
- **Windows**: publishes `Cora-windows-x64.exe` (NSIS) and `SHA256SUMS-windows.txt` on the tag's GitHub Release. Authenticode signing integrates into `windows.yml` once Azure Trusted Signing credentials are configured in repository secrets.
- In-app update checks read the latest non-prerelease GitHub Release, reject downgrades, and verify SHA-256 digests against `SHA256SUMS`.

## Android (`space.usecora.android`)

- **Version numbers**: `android/app/build.gradle.kts` sets `versionName` equal to the tag without `v` (`X.Y.Z`, shared with macOS and iOS) and a strictly increasing `versionCode` for every upload (never reused).
- **CI gate & artifacts (`.github/workflows/android.yml`)**: runs on every `android/**` PR, every push to `main`, and every `v*` tag. Executes JVM unit tests against `Tests/CoraKitTests/Fixtures/snapshot.json` and OkHttp `MockWebServer`, builds debug/release APKs and release AAB with `lintVitalRelease` and `SHA256SUMS-android.txt`, runs Compose UI tests (IT and EN) plus a real `digitaloracles/cora` server E2E on a hardware-accelerated KVM Android 16 (API 36) emulator, and inspects screenshots.
- **Release publishing**: on a `vX.Y.Z` tag, `.github/workflows/android.yml` stages the release as prerelease if needed and attaches only the signed release APK, signed AAB, and matching `SHA256SUMS-android.txt` (`--clobber`, excluding the debug APK). CI decodes `CORA_ANDROID_KEYSTORE_BASE64` and `CORA_ANDROID_GOOGLE_SERVICES_JSON_BASE64` (Firebase project `usecora-auth`), verifies `apksigner` (upload SHA-256 `3C617A3A90799619D619803C222F9F1D5AB6DCDBD4024B31A9F1FA796D37F860`) and `jarsigner`, and publishes artifacts ready for Google Play Internal track (`space.usecora.android`, developer account `8251285958681474916`) before production promotion.
- **Updates & rollback**: Android updates arrive through Google Play (or signed GitHub Release APK for direct installs). On the first launch of a new `versionCode`, `CoraApplication` clears the WebView HTTP cache while preserving the Keystore session and cookies. Rolling back requires publishing a higher `versionCode`.
