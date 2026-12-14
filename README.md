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

Both apps embed the Rust mousse-net engine (`native/mousse-phone-net`), built before the native build and not checked in. For Android, `bash scripts/build-rust-android.sh` writes the `.so` files and Kotlin bindings under `android/app/build/rust`. Without them the APK still builds, and the engine answers "unavailable". For iOS (macOS with Xcode), `npm run ios:engine` (`scripts/build-rust-ios.sh`) writes `ios/App/MousseNet/MoussePhoneNet.xcframework` and the Swift bindings in `ios/App/MousseNet/Generated`. The Xcode project links them, so build the engine first; `npm run cap:ios` does it. CI builds both: `.github/workflows/ci.yml` for Android and `.github/workflows/ios.yml` for the iOS simulator.

For a no-account local UI check, run `node scripts/mock-mms.mjs`, then connect to `http://127.0.0.1:28478`. Plain HTTP is deliberately accepted only for loopback URLs; real remote connections require trusted HTTPS.

## Connection and security

Implementation follows `mousse/docs/CLIENT_CONNECTION_SPEC.md` protocol 1.0:

- discovers both well-known metadata documents and checks protocol major 1;
- dynamically registers the public installed client with `com.ryspa.mousse:/oauth/callback`;
- uses the system browser, Authorization Code flow, 256-bit `state`, S256 PKCE, exact issuer validation, and no client secret;
- stores refresh/access token material in Keychain/Keystore through `@aparajita/capacitor-secure-storage` on native platforms. The browser development fallback is Capacitor Preferences and must not be treated as secure production credential storage;
- sends bearer tokens only in headers; mutations get a fresh UUID `Idempotency-Key`;
- rotates refresh tokens and reconnects SSE with `Last-Event-ID`, backoff, reset reloads, visibility/background suspension, and resume snapshots.

The app never logs tokens, sends them in URLs, disables TLS validation, or exposes a certificate-ignore option.

## Feature parity

See [FEATURE_PARITY.md](FEATURE_PARITY.md). Server capabilities are authoritative: a method absent from a particular MMS capability response is presented as unavailable/error rather than emulated locally.

## Tests

`npm test` runs unit coverage for URL/PKCE, RPC bearer/idempotency behaviour, SSE reset parsing, and the protocol integration mock. `npm run test:integration` runs just the mock-server integration test.

`npm run screens` walks the key screens against the fake connection (`VITE_FAKE_CONNECTION=1`) and saves light and dark PNGs at phone width to `screens/` (gitignored); pass `--out <dir>` to write elsewhere and `--only <name>` to pick screens. Run `npx playwright install chromium` once first. Pull requests and pushes to `main` run `.github/workflows/ci.yml`.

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
