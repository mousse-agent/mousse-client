# Embedded Spaces on the phone

`PhoneSpacesProfile` is a UniFFI object for an already enrolled device. It runs
the public client in the phone process, independently of computer pairing,
the byte pipe and account sign-in. The app still needs platform provisioning,
keystore callbacks and a Capacitor adapter before it can advertise this capability.

## Prepare the sources

From the repository root, use Node 22 and Git with SHA-256 repository support.

```sh
node scripts/prepare-spaces.mjs
cd native/mousse-phone-net
cargo test --locked spaces::tests
```

The Android and iOS build scripts run the same preparation step before Cargo.
The script pins both commits and checks their object formats. The SHA-256
Spaces workspace and its SHA-1 Net sibling live under the ignored
`native/spaces-sources/` directory. The computer transport keeps its separate
Cargo Git revision. Use the embedded client's signature types for Spaces.

A second run verifies the existing checkouts offline. If either checkout is
incomplete, modified or at an old pin, move it aside and rerun preparation.
Keep build output outside both checkouts. When updating pins, review both
workspaces, regenerate the phone lockfile and check the locked build.

## Native callers

Construct one profile per active enrollment set from trusted platform state.
Keep these inputs outside the WebView.

- Use an existing absolute private directory dedicated to this profile and
  excluded from backup. On Unix, give it mode `0700`. The client holds an
  exclusive SQLite database for read positions and pending sends.
- Supply a stable 16-byte profile ID and one to sixteen unique enrollments.
  Each has a 16-byte Group ID and its enrolled device public key.
- The pinned client accepts a numeric loopback socket address with a nonzero
  port. Supply a DER trust anchor, the 32-byte SHA-256 digest of the server
  certificate's SPKI and the server signing public key. Both server and
  device signing keys use 65-byte uncompressed P-256 SEC1 public points.
  A pinned remote address is accepted as well as a loopback one.
- Bind `PlatformSpacesSigner` to the profile's protected keys. Match the
  Group and expected device public key before signing. Sign the canonical
  `Open` or `Message` record once with ECDSA P-256 and SHA-256, returning
  a DER signature. Fail on a missing or changed key. Keep private keys in
  platform storage. Never log signing inputs or expose the callback to JS.

## Requests

On a serial native worker outside a Tokio runtime, call
`request(operation, inputJson)` with one JSON object. The result is the
client's JSON text. Pass it through without converting decimal counters to
floating-point numbers. Use the profile-scoped `groupId` from the list.

| UniFFI operation | Client method | Input fields |
| --- | --- | --- |
| `List` | `groups.list` | Optional `cursor` from the previous page's `next` |
| `Info` | `groups.info` | `groupId` |
| `ChannelInfo` | `groups.channels.info` | `groupId`, `channelId` |
| `Open` | `groups.open` | `groupId`, `channelId`, optional decimal string `after` |
| `Send` | `groups.send` | `groupId`, `channelId`, `clientMessageId`, `text`, empty `mentions` array |
| `JoinPreview` | `groups.join.preview` | `locator` |
| `Join` | `groups.join` | `operationId`, `locator`, `displayName` |
| `JoinStatus` | `groups.join.status` | `operationId` |
| `PendingList` | `groups.pending.list` | `groupId` |
| `PendingDecide` | `groups.pending.decide` | `groupId`, `opId`, `expectedRevision`, `requestId`, `approve` |
| `Leave` | `groups.leave` | `groupId`, `opId`, `expectedRevision` |
| `Delete` | `groups.delete` | `groupId`, `opId`, `expectedRevision` |
| `CommandStatus` | `groups.commands.status` | `groupId`, `opId` |

Omit absent fields. The client limits each input and output to less than
256 KiB and applies a 30-second request timeout. Keep the signing callback
bounded, since a blocking platform call cannot be interrupted by Tokio.
Joins and Group commands are journaled by their operation ID: after any outcome that is not a definite answer (`uncertain`, `unavailable`, a timeout, or a denied or expired lookup), ask `groups.join.status` or `groups.commands.status`, and repeat a join with the same ID and input only when its state is `retry`. On an uncertain send, retry explicitly with the original client message ID
and unchanged content. Surface the returned failure code without logging
message data.

On a profile switch, stop accepting requests, discard late results from the
old profile and call `shutdown()` after its current request finishes.
Overlapping calls return `busy`. Shutdown is idempotent and subsequent
requests return `closed`. Drop the old object before opening a replacement.
