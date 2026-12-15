# Mousse Net Phone Bridge Contract

`mousse-client` embeds `mousse-net` using a thin Rust transport crate (`native/mousse-phone-net`) and a two-channel Capacitor bridge:

1. **Control plane (`MousseNetPlugin` via UniFFI):** lifecycle, pairing, identity/trust store, connection status, direct probing, `MoussePerf` diagnostics, and Mousse Plus sign-in and account trust. Stable; never changes when desktop adds new RPCs.
2. **Data plane (loopback binary WebSocket on `127.0.0.1:<port>/bytes?t=<token>`):** carries all `mousse-net` labeled streams (`mousse.hello`, `mousse.rpc`, `mousse.botrpc`, `mousse.sub`, `mousse.botsub`, `mousse.blob`, `mousse.put`, `mousse.botview`, `mousse.tunnel`) directly between Rust and TypeScript `EngineClient` with zero JSON/base64 overhead.

## Loopback WebSocket Security Rules
- Bind `127.0.0.1:0` only.
- Require `Host` header == `127.0.0.1:<port>`.
- Require `Origin` header == app WebView origin (`https://localhost` on Android, `capacitor://localhost` on iOS).
- Require query parameter `t` matching the 32-byte random hex per-launch token using constant-time comparison.
- Reject anything else with HTTP `403` before WebSocket upgrade.

## Binary Frame Format (v1, big-endian)

Every WebSocket binary message begins with `[u8 version = 1][u8 op]`:

| Op | Hex | Direction | Payload after `[version, op]` |
|---|---|---|---|
| `OPEN_STREAM` | `0x01` | TS → Rust | `[u32 streamId][u8 priority (0=interactive, 1=bulk)][u16 peerLen][peer utf8][u16 labelLen][label utf8]` |
| `STREAM_DATA` | `0x02` | Both | `[u32 streamId][raw bytes...]` |
| `STREAM_FIN` | `0x03` | Both | `[u32 streamId]` |
| `STREAM_RESET` | `0x04` | Both | `[u32 streamId][u16 reasonLen][reason utf8]` |
| `STREAM_OPENED` | `0x05` | Rust → TS | `[u32 streamId][u8 ok (1\|0)][u16 errLen][err utf8]` |
| `CONN_STATE` | `0x06` | Rust → TS | `[u8 state (0=offline,1=connecting,2=connected,3=removed)][u8 path (0=none,1=direct,2=relay)][u16 peerLen][peer utf8][u16 connIdLen][connId utf8]` |
| `PING` | `0x07` | Both | `[u64 seq]` |
| `PONG` | `0x08` | Both | `[u64 seq]` |

## Engine Pin
- `mousse-net-core`, `mousse-net-io` and `mousse-plus-client` are pinned to mousse-net main at `77921e7` (wire protocol `1.4`: Pair with IP and direct QUIC; account trust; one Plus wire; sign-in through the browser; no OS keystore on Android; the CRL host check; capped app-link codes, with what became of each, `Plus::close` and `pending_return_link`). The phone and the desktop move to a new engine together.
- Pair with IP needs desktop `v0.2.0` or newer; older desktops answer it with `UNSUPPORTED_VERSION`.
- Direct QUIC is built in (cargo feature `quic`, on by default) and always on when built in; it is not a user setting. Building with `--no-default-features` leaves it out, and that is the kill switch: the phone then makes no UDP socket and its relay dials offer relay version 1 only. A punched path shows as `path: direct` in `CONN_STATE` and `directKind: 'quic'` in `connectionInfo`.
- Android ships the engine. The iOS Xcode project does not link `MoussePhoneNet.xcframework` yet, so iOS builds answer every call with "unavailable" and can't reach a computer yet (the start screen says so).
- Minimum platforms: Android `minSdk 24` (`arm64-v8a`, `x86_64`), iOS `15.0`.

## Mousse Plus

The engine runs the shared `mousse-plus-client`, so the phone and the desktop helper speak one Plus wire. All calls are optional in `MousseNetPluginInterface` (Android has them; iOS answers unimplemented) and reject with a `PlusErrorCode`: the Plus client's error word (`plus_off`, `not_linked`, `unreachable`, `no_link`, `bad_code`, `code_rejected`, or Plus's own code), or for a local failure its reason code (`plus_key_create`, `plus_key_load`, `state_file`, `account_key`, ...).

- `plusOpen({ url })` picks the Plus URL (`https://api.mousse.work`); the engine keeps it in its sandbox and reopens it on the next start, so a sign-in survives the app being killed while the browser is open. `plusStatus()` reads the cached state: linked, the pending sign-in, `linkedAccount` (the email the sign-in was approved in), plan, and since when Plus has not answered.
- **Sign-in through the browser:** `plusLinkStart()` declares the phone a client app (account kind 0) and asks Plus for a return link to `com.ryspa.mousse:/plus/return` with a fresh verifier. The app opens `browserUrl` (it carries the verifier after `#v=`; never log it). After approval the browser opens `com.ryspa.mousse:/plus/return?code=<code>`; `MousseNetPlugin` takes the code from the intent before the page is ready, hands it to the engine and sends `plusReturn` (`{ accepted, error? }`; `accepted` means the engine queued the code for its sign-in). Any app can fire that link, so the engine takes returned codes like the desktop's loopback listener: queued behind codes already taken and at most two per sign-in (`Plus::link_returned`), so wrong codes can't push the sign-in to a denial. A code past the cap is not taken, and `plusReturn` says so (`code_dropped`); one Plus already refused fails as `code_rejected`. A return link names no Plus URL, so the engine finds the URL whose sign-in waits for the code (each URL's folder records its URL) and opens it if another one is open, unless a sign-in is going on at the open URL (an older Plus's typed code): that one goes on, and the code meets the open URL. Opening another URL closes the old client: its sign-in poll and account worker stop and it writes nothing more. An expired sign-in waits for nothing, so its returned code doesn't switch URLs. Because a returned code can switch the open URL, `plusLinkStart`, `plusLinkCode`, `plusLinkCancel` and `plusUnlink` take the `url` the app means; after a switch they fail as `plus_switched` and change nothing. Known limit: if `plus.json` can't be rewritten, the returned-code count lives only in memory and starts again on restart (as on the desktop). The plugin replaces the activity's intent once it took the code, and ignores a launch from Recents, so an old code is never handed in again. A code pasted from the page's **Show code** goes through `plusLinkCode({ code })`. The result arrives as a `plusChanged` link event (`approved` with `linkedAccount`, `denied`, `expired`, `gone`, `code_rejected`). An older Plus with no return links answers with no `browserUrl`; the person then types `userCode` at `verifyUrl`. `plusLinkCancel()` forgets a pending sign-in.
- **Account trust** (mousse-net `docs/account-trust-design.md`): once linked, the engine posts the phone's member statement (signed by its identity key, with an agreement key kept in its sandbox) and fetches the account's signed device list, checked with mousse-net's `verify_list` against the account key pinned on first use. It fetches on start, sign-in, foreground, network change, every 15 minutes in the foreground and on `accountRefresh()`. `accountStatus()` gives the state (`signed_out`, `unsupported`, `checking`, `active`, `stale`, `key_changed`, `error`); `accountDevices()` the account's other devices (computers and other phones) from the last list that verified. `accountChanged` says to read them again (also when another Plus URL is opened). While the link changes the old account and devices stop showing; a 401 from Plus for this link shows `signed_out`; an `account.json` that can't be read is kept as it is and shows `error` until a new sign-in starts over. The phone enforces nothing; computers grant access. Dialling an account computer is not wired yet.
- `plusUnlink()` unlinks the phone at Plus and clears its account view.
- **State per Plus URL:** each URL has its own folder in the sandbox (`plus/<first 16 bytes of the origin's SHA-256, hex>/`) with its client state, its Plus key, its account state (`account.json`: pin, checkpoint, members) and its agreement key. Opening another URL never touches the first one's pin or checkpoint, and two Plus servers never see the same Plus key. The identity key is the phone's own and is the same for every URL.
- **Keys:** the Plus key (P-256, signing) and the agreement key (P-256, ECDH) are software keys, each in its own owner-only (`0600`) file in the non-backed-up sandbox (`plus-key.json`, `account-key.json`), apart from the identity key, so Plus never learns the identity key. Every copy of a secret read or written is zeroized.
- **Later, keys in the Android Keystore:**
  - The Plus key needs no `minSdk` change: P-256 signing is in the Keystore from API 23. It takes a Kotlin `PlusSigner` behind a UniFFI callback (as the identity key's `PlatformIdentitySigner` does), a Keystore alias per Plus URL for `PlusKeyStore`'s load, create and set-aside, and DER signatures turned into what `mousse-plus-client` signs with.
  - The agreement key is harder. Keystore ECDH (`PURPOSE_AGREE_KEY`) starts at API 31, so either `minSdk` goes from 24 to 31 (dropping Android 7 to 11) or phones below 31 keep the file key, with two code paths. `mousse-net-core`'s `AgreementKey` is also a concrete software key: it would need an ECDH trait in mousse-net that every use (pair secrets for account computers, not wired yet) goes through.
  - Suggested order: the Plus key first; the agreement key on API 31+ with the file below, once dialling account computers brings the ECDH trait.
