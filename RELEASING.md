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
2. **Release pull request on `main`** that sets the version (and the iOS version), sets `CORA_SERVER` to the server tag the macOS app bundles, and adds the release notes. Never a release from a branch.
3. **Gate**: `swift test`, the CI build and the iOS workflow pass on the release commit; the QA gate is passed on the candidate build before the tag. The checks in [`APP_DEVELOPER.md`](APP_DEVELOPER.md) are the release evidence.
4. **Tag** `vX.Y.Z` on that `main` commit. CI then publishes:
   - **macOS**: the signed, notarized and stapled `Cora.dmg` and `Cora.zip` as the GitHub Release of the tag (`ci.yml`).
   - **iOS**: an App Store build uploaded to TestFlight and distributed to the internal group (NOT-167; until then only development builds exist).
5. **App Store**: a TestFlight build is submitted for review only with the owner's explicit approval, and released once approved.
6. **Done** only after the distributed build is verified: the release's `Cora.zip` installs over the previous version through the in-app update, and the iOS build is processed in TestFlight and installed from TestFlight on a real device, with sign-in, session restoration and notifications working.

## The server inside the macOS app

Spaces created by the macOS app run the Cora server bundled in the app, and update together with it. A tagged app release bundles a **tagged server release**: the file `CORA_SERVER` holds that server tag (`vX.Y.Z` of digitaloracles/cora), and on a `v*` tag CI bundles it and builds `cora-box` from it (`scripts/server-ref.sh`). The tag's build fails when `CORA_SERVER` is not a server tag, when that tag does not exist in digitaloracles/cora, or when a manual run asks for another `cora_ref`. Other builds take the `cora_ref` input of a manual run, else the `CORA_REF` variable, else `main`, which is acceptable for development builds only.

## Updates on the device

- **macOS**: the app offers the latest `v*` release of this repository and installs it only when it is `space.usecora.app` of the announced version, signed by team 89J2AG5K92 (see the README's *Updates* section). Never weaken that check.
- **iOS**: updates arrive through TestFlight and the App Store (NOT-167). NOT-168 makes them need no manual step: on the first launch of a new version the app clears the panel web view caches (keeping the session), runs its storage migrations and records the version, and when a space's server changes build the panel loads the new build on resume. Today only development builds exist and nothing is cleared on update.
- **Compatibility** (NOT-168): the app sends its version to the server, which answers with the minimum app version it supports. A too-old app asks to be updated; a too-old server is reported to the space owner, who updates it from Settings (NOT-169).

## Rolling back

- **macOS**: previous releases stay on the Releases page. A broken release is replaced by a new patch release with a higher version, because the in-app update never installs an older one.
- **iOS**: previous builds stay in TestFlight; a broken App Store version is replaced by a new build with a higher build number.
