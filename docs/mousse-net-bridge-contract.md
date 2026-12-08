# Mousse Net Phone Bridge Contract

`mousse-client` embeds `mousse-net` using a thin Rust transport crate (`native/mousse-phone-net`) and a two-channel Capacitor bridge:

1. **Control plane (`MousseNetPlugin` via UniFFI):** lifecycle, pairing, identity/trust store, connection status, direct probing, the direct QUIC switch (`directQuic`, `setDirectQuic`), and `MoussePerf` diagnostics. Stable (~19 methods); never changes when desktop adds new RPCs.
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
- `mousse-net-core` and `mousse-net-io` are pinned to tag `v1.4.1` (`59e0f4f9f06e2ec7fc7091f1ad00b17ccc41b54d`, wire protocol `1.4`: Pair with IP, and direct QUIC with its `mousse-punch` engine stream). The phone and the desktop move to a new engine together.
- Pair with IP needs desktop `v0.2.0` or newer; older desktops answer it with `UNSUPPORTED_VERSION`.
- Direct QUIC is built in (cargo feature `quic`, on by default; `--no-default-features` leaves it out) and off at run time until `setDirectQuic({ on: true })`. The switch is saved in the engine's sandbox. Off, the phone makes no UDP socket and its relay dials offer relay version 1 only. A punched path shows as `path: direct` in `CONN_STATE` and `directKind: 'quic'` in `connectionInfo`.
- Android ships the engine. The iOS Xcode project does not link `MoussePhoneNet.xcframework` yet, so iOS builds answer every call with "unavailable" and use Mousse ID.
- Minimum platforms: Android `minSdk 24` (`arm64-v8a`, `x86_64`), iOS `15.0`.
