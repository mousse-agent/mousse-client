# Embedded Spaces on the phone

The phone uses its own native Spaces client. A linked phone opens the hosted
profile for its Plus origin and endpoint. An unlinked phone can open its
enrolled private server. Neither uses a paired computer.

## Hosted Groups

Call `hostedSession()` on the phone engine for the profile, session and any
unfinished creation. Pass that session ID to `hostedRequest`. The engine
checks the current link before dispatch and before returning the result.
It posts authenticated CBOR to Plus. The embedded profile stores device keys
in its private database and validates signed passes before opening WSS.

- `groups.list` returns one Group per page. One that cannot be read right now
  has `unreachable`, a code for the reason, and never fails the list. The
  whole list fails only for all Groups at once: `offline`, `signed_out`,
  `closed` or `storage_unavailable`. `src/ui/groups/problems.ts` has the words.
- `groups.usage` returns the used and allowed hosted Group counts.
- `groups.create` takes one immutable operation ID, name, display name and
  hosted target. Reuse the submission to check or resume it after a restart.
- `groups.cancel` takes that submission. If initialization won the race,
  the result is a created Group. Only its owner can delete it.
- Owners use `groups.delete` and members use `groups.leave`.

While the app is open the engine reads the account's Groups from Plus every
10 seconds and on each return to the app, and sends `groups.changed` with
reason `discovery` when they changed. When the quiet reload after that fails,
the app tries it again, less and less often. In the background nothing starts
a read. Groups
from other devices are listed only when Plus says that this device may enroll
(`3: 1` on `/v1/spaces/list`, set by `PLUS_SPACES_AUTO_BIND_DEVICES`).

A computer on the same Mousse ID says when it made, joined, left or deleted a
Group: its lists carry `groups`, a random mark that moves then. `useGroupsMarks`
hears it only from computers in the device list of the account signed in to
now, and calls `hostedLook()`. The engine then also reads after about 0.5, 4,
9, 14, 20 and 30 seconds, as the desktop does, because Plus may list a new
Group later than its computer tells of it. The mark names no Group and gives no
access.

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

## Private server enrollment

Construct one profile per active enrollment set from trusted platform state.
Keep these inputs outside the WebView.

- Use an existing absolute private directory dedicated to this profile and
  excluded from backup. On Unix, give it mode `0700`. The client holds an
  exclusive SQLite database for read positions and pending sends.
- Supply a stable 16-byte profile ID and zero to sixteen unique enrollments.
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
`request(method, inputJson)` with one JSON object. The result is the
client's JSON text. Pass it through without converting decimal counters to
floating-point numbers. Use the profile-scoped `groupId` from the list.

Use the method names from the client directly. For private creation,
`groups.protect` converts the setup text to a one-use handle.
`groups.connect` reviews the server locally. Confirm the verified server with
`groups.confirm` and pass its server handle to `groups.create`.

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
