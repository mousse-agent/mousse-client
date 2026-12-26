# Mousse Mobile

The official responsive Capacitor client for a user's Mousse Main Service (MMS). It is a separate repository: it does not use Electron IPC, named pipes, the Mousse home directory, or provider secrets.

## Run

```bash
npm install
npm run dev
npm test
npm run build
```

Use `npm run cap:sync` to copy a production build into the Android and iOS projects, then `npm run cap:android` or `npm run cap:ios` to open the platform project. The app ID is `com.ryspa.mousse.client`.

## Groups preview

Groups are hidden until their first release. A build has no Groups tab, no way in from the first screen and no Groups lines in its changelog, and it asks the phone's Groups for nothing. Everything already saved for them stays on the phone and is there again in a build that shows them.

To show them, for the team and the test bench, set `VITE_MOUSSE_GROUPS_PREVIEW=1` when the web bundle is built. Only `1` counts. It is fixed at build time, so build and sync again after changing it:

```bash
VITE_MOUSSE_GROUPS_PREVIEW=1 npm run dev        # in the browser
VITE_MOUSSE_GROUPS_PREVIEW=1 npm run cap:sync   # then build the Android or iOS app
```

For a signed test APK, run the Release workflow with publish off and `groups` on: `gh workflow run release.yml --ref <branch> -f version=0.4.9-rc.3 -f publish=false -f groups=true`. A published release ignores `groups`. The desktop app uses the same variable.

## Connection and security

The app reaches the user's computers through the embedded mousse-net engine (`native/mousse-phone-net`, Android for now), behind the native `MousseNet` plugin (`docs/mousse-net-bridge-contract.md`):

- **Pairing:** a computer is paired with a QR code, a link or its IP address and a code. This is how the phone reaches a computer today.
- **Mousse ID sign-in:** the sign-in page opens in the system browser and comes back to the app link `com.ryspa.mousse:/plus/return`; the engine keeps the Plus key and link state in its own sandbox. It links the phone to the account; opening the account's computers without pairing comes later.
- App traffic rides a loopback socket to the engine; the engine does the encryption and the relay or direct path.

On macOS with Xcode and Rust installed, run `bash scripts/build-rust-ios.sh` before building the iOS app. It creates the required XCFramework and Swift bindings for ARM64 devices and simulators.

## Feature parity

See [FEATURE_PARITY.md](FEATURE_PARITY.md). A method a computer doesn't offer shows as unavailable rather than emulated locally.

## Tests

`npm test` runs the unit and screen tests.

`npm run screens` walks the key screens against the fake connection (`VITE_FAKE_CONNECTION=1`) and saves light and dark PNGs at phone width to `screens/` (gitignored); pass `--out <dir>` to write elsewhere and `--only <name>` to pick screens. The Groups screen is walked only with `VITE_MOUSSE_GROUPS_PREVIEW=1`. Run `npx playwright install chromium` once first. Pull requests and pushes to `main` run `.github/workflows/ci.yml`.

## Accessibility and mobile behavior

The UI uses semantic buttons, labels, focus-visible states, live message updates, labelled icon buttons, color-independent connection text, reduced-density mobile navigation, and `viewport-fit=cover` with safe-area insets. On a compact viewport the workspace sidebar becomes an accessible drawer and the main areas use a bottom navigation bar.

## Releases

`.github/workflows/release.yml` publishes a GitHub release with the web bundle (`mousse-client-web-<version>.zip`), a signed Android APK (`mousse-client-<version>.apk`), a signed Android App Bundle for Play (`mousse-client-<version>.aab`) and `SHA256SUMS.txt`. It typechecks and runs the tests first.

1. Set `version` in `package.json` (and `package-lock.json`) to the new version and merge it.
2. Push a matching tag, `git tag v0.2.0 && git push origin v0.2.0`, or run the Release workflow from the Actions tab.

A version with a suffix such as `0.3.0-beta.1` becomes a pre-release. The APK and AAB share one version name and code, both from that version: `(major*1000000 + minor*1000 + patch) * 100` plus 99 for a stable release, N for `-alpha.N` (1–29), 30 + N for `-beta.N` (1–29) or 60 + N for `-rc.N` (1–38), so `1.2.3` is `100200399` and `1.2.3-beta.4` is `100200334`. Other pre-release suffixes are refused.

The APK is signed with the release key in the repository's Actions secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and optionally `ANDROID_KEY_PASSWORD` (defaults to the keystore password). Keep a copy of that key: Android installs updates only when they are signed with the same key. A local `assembleRelease` signs the same way when `MOUSSE_KEYSTORE_FILE` and the other `MOUSSE_KEY*` variables are set.

A test build that installs over the released app and keeps its data: run the Release workflow on a branch with publish off, `gh workflow run release.yml --ref <branch> -f version=0.4.9-rc.3 -f publish=false`. It signs with the release key and the release app ID and uploads the APK and AAB as a workflow artifact, with no GitHub release. Its version may differ from `package.json`.

### Changelog

`CHANGELOG.md` is what people read: Settings, About, Changelog lists every version newest first, and the first launch after an update shows "What's new": up to 8 lines of every version since the one last used on this phone, with "See all changes" opening the full list. Both work offline: the build bundles the list (`scripts/changelog.mjs`, called from `vite.config.ts`).

- **Adding a line.** A pull request with a change people will notice adds one line under `## Unreleased`: plain words, one short line, no jargon, no em dashes. Nobody moves lines at release time.
- **Which version a line belongs to.** The build files each Unreleased line under the oldest release tag that contains the commit that added it (git blame), or under the version being built when no tag has it yet. A line under a `## <version> (<yyyy-mm-dd>)` heading stays there; use one to fix where a line landed. Rewording or moving an Unreleased line counts as adding it again, so a line already released is first moved under its version heading, then reworded. A release's date is its tagged commit's day. Pre-release builds list every version; stable builds list stable versions only, with the pre-releases' lines folded into the stable version they led to.
- **Release builds need the history.** The release workflow checks out with `fetch-depth: 0` and sets `MOUSSE_CHANGELOG_STRICT=1`, so a checkout without history or tags fails the build instead of filing every line under the new version.
- **When "What's new" shows.** Only when this phone runs a newer version than the one whose changes it last showed (`mousse.whatsNew.seen.v1` in the app's saved settings, which an update keeps), and only when some version in between has lines. It never shows on a fresh install, on the same version, or after a downgrade. The first version with this feature has no record yet: when the phone has settings from an earlier version, it shows the changes since the last stable release. Closing it records the version; leaving the app without closing it shows it again next launch. A development build never shows it (`VITE_WHATS_NEW_IN_DEV=1` turns it on to check it).

## License

[MIT](LICENSE)
