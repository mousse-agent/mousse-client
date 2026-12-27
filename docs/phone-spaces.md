# Embedded Spaces on the phone

The phone uses its own native Spaces client. A linked phone opens the hosted
profile for its Plus origin and endpoint. An unlinked phone can open its
enrolled private server. Neither uses a paired computer.

## Hosted Groups

Call `hostedSession()` on the phone engine for the profile, session, owner and any
unfinished creation. `owner` stands for the Plus server and account, and is the same
at each sign-in, while the profile is new. Pass that session ID to `hostedRequest`. The engine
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

While the app is in front, the engine holds a stream to Plus
(`/v1/account/events`) that says when the account's Groups changed. It then
reads them once and sends `groups.changed` with reason `discovery`. No timer
asks. In the background there is no stream, except while the engine is held for
an upload or a voice chat. The app reads nothing then: a message that nobody
saw must not count as read. Each return to the app and each
change of network starts a new one, whose first number says whether anything
was missed. A read or a quiet reload that failed stays owed until the next
event, connection (`connected`) or return. Where no stream comes up, from an
older Plus or on a network that lets none through, Plus is read once each time
the app opens. Groups from other devices are listed only when
Plus says that this device may enroll (`3: 1` on `/v1/spaces/list`).

While a Group is open and the app is in front, the engine keeps one live watch
of all its channels (`spaces/live.rs`). Whatever ends it, it goes on from the
last message, revision and read mark it had, so no message in between is
missed. An older server does not say what was read in between: the counts are
read when each watch on it begins.
It renews its pass once for each start and in place while it is up. Only a lost
connection is tried again after a wait, from 1 to 30 seconds. A refusal waits
until Plus tells of a change or the app comes back to the front. The app hears
`ended` with the reason, and `resumed` when it must read everything again.
When access was refused, the app takes away what it shows of the Group at
once, before it asks anything.
A server that is not updated yet watches only the first 8 channels. The one on
screen is asked for first, and `coverage` names those that are not live
(`notLive`). The app says so until the next connection covers them.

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
- Supply a stable 16-byte profile ID and any number of unique enrollments.
  Each has a 16-byte Group ID and its enrolled device public key.
- For Groups on more private servers fill `servers`. Each has its own address,
  trust and enrollments and is named once. A device key belongs to one server.
  Each Group is reached at its own server only. When a server is removed its
  Groups leave the list but stay saved, and they come back with it.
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

Android and iOS read this from `profile.json` in the app's private
`mousse-groups` folder. The app never writes that file. Its first server is at
the top level. `servers` is optional, so a file from before still opens.

```json
{
  "profileId": "HEX", "address": "192.0.2.5:8443", "caDer": "BASE64",
  "spkiSha256": "BASE64", "serverPublicKey": "BASE64",
  "enrollments": [{ "groupId": "HEX", "devicePublicKey": "BASE64", "keyAlias": "NAME" }],
  "servers": [{
    "address": "192.0.2.7:8443", "caDer": "BASE64",
    "spkiSha256": "BASE64", "serverPublicKey": "BASE64",
    "enrollments": []
  }]
}
```

If any part of the file is wrong the profile does not open and Groups are
unavailable. A server that is down or fails its pin only marks its own Groups.

## Requests

On a serial native worker outside a Tokio runtime, call
`request(method, inputJson, waitedMs)` with one JSON object. `waitedMs` is how
long the call waited for its worker. The result is the
client's JSON text. Pass it through without converting decimal counters to
floating-point numbers. Use the profile-scoped `groupId` from the list.

Use the method names from the client directly. For private creation,
`groups.protect` converts the setup text to a one-use handle.
`groups.connect` reviews the server locally. Confirm the verified server with
`groups.confirm` and pass its server handle to `groups.create`.

Omit absent fields. The client limits each input to less than 64 MiB and
applies a 30-second request timeout. There is no general limit on an output: it
grows with the people and bots of the Group. A page of messages stays within
256 KiB. Keep the signing callback
bounded, since a blocking platform call cannot be interrupted by Tokio.
Joins and Group commands are journaled by their operation ID: after any outcome that is not a definite answer (`uncertain`, `unavailable`, a timeout, or a denied or expired lookup), ask `groups.join.status` or `groups.commands.status`, and repeat a join with the same ID and input only when its state is `retry`. On an uncertain send, retry explicitly with the original client message ID
and unchanged content. Surface the returned failure code without logging
message data.

A chat asks about its send with no answer yet in `clientMessageIds` of `groups.open` and `groups.history`. The client
compares each message it reads with its own record of that send, on the phone. Only a message that comes back with that
`clientMessageId` is the send: the chat then shows it once, as sent, however the send itself still ends. A send that is
not on the page may still have arrived, so it keeps Retry, under the same ID. The same words from this person's other
device stay a message of their own. The chat removes each `clientMessageId` before it shows or saves a page.

### Messages not confirmed yet

The phone saves each message before its first attempt, and deletes it only when the
server's receipt or a match in the history (above) confirms it, or its writer presses
**Remove** (`src/ui/groups/unsent.ts`). When the app ends in between, however that
happens, the message goes out by itself once Groups are open after the next start.
Nothing sends it while the app is closed.

- **What is saved.** The whole request, which never changes: client message ID, the
  time of the first attempt (`createdAt`), text, mentions, Group and channel. With it
  the member ID, the names of the Group and channel, its place in the order, and whether
  it was refused. With the ID and the time, the Groups client answers a repeat with the
  first receipt, even after it lost its own record. So no message is posted twice.
- **Where.** In secure storage, one entry for each message: sealed with a key of the
  Android Keystore, or in the iPhone's Keychain. The box empties only once it is on the
  disk; on Android `MousseStorage.settle` waits for that. If it can't be saved, the app
  says so, sends nothing and leaves the words in the box. It is never written elsewhere.
- **Whose.** Entries are kept apart by owner: `hosted-<owner>`, or `private-<profileId>`
  for the phone's own servers while signed out. Another account is told nothing of them.
  The `groupId` in the request stands for the server, the Group and this device's key.
  A new enrollment has another one, so an old message never goes under it.
- **When it is sent again.** After the Groups were listed, and only to the same Group,
  membership and channel. The channel is read first; a refusal, or a channel where only
  admins may post now, sends nothing. Messages of a channel go one after the other, the
  oldest first. One that gets no answer then is tried again with the next list. While the
  app stays open, a send that failed shows **Retry** and does not go by itself.
- **Refused.** `id_conflict`, `access_denied` and other refusals confirm nothing. The
  message is marked before the screen says so, and only **Retry** sends it again, also
  after a restart. If the phone can't write that mark, it tries again with the next
  list; if the app ends first, the message goes out once more under its ID.
- **No longer listed.** After the person left or lost the Group or channel, or signed in
  again, their messages are under **Unsent messages** below the Groups, to copy or
  remove. Signing out of Plus deletes the device's key, so what was still waiting then
  can't be sent. A message that does not open stays there until it is removed.

A channel has one such message at a time; the next waits in the box. Words not sent
yet (drafts) are only in memory.

### Order of requests

Requests run one at a time, in the order asked. Older pages of a chat
(`groups.history`) are the exception, as they may take long and a new message
must not wait for them:

- Ask for them from a worker of their own. They run only while nothing else
  waits. When any other request comes, the read stops and starts anew by itself
  after it. Nothing is lost, as it changes nothing.
- A newer `groups.history` ends the one before it with `cancelled`. That is not
  a refusal: the channel stays.
- A read answers `timeout` after 30 seconds, with the wait for its turn. On a
  private server these are `groups.list`, `groups.info`, `groups.channels.info`,
  `groups.open` and `groups.history`; with Mousse Plus `groups.open` and
  `groups.history`. A read the app gave up on while it waited is not made.
- A send, or any other request that changes something, is never stopped.

Mousse Plus Groups follow the same order inside the library, so the app may
call from any thread there. A sign-out does not wait for older pages either.

The chat lets its next read go after 35 seconds without an answer, should a call
never come back at all. A late answer or refusal still counts in its order.

## Personal bots

Personal bots do not work in Groups. The phone sends every message with empty
`mentions`, and a bot hears only of a message that carries its ID, so a typed
`@Name` is only words. The box offers no bots, and a bot's question shows its
words, choices and outcome with nothing to answer. Past messages keep their
authors, mentions and answers.

A new channel is saved with no bots. Editing one keeps the bots it has as last
read, less those the person switched off, so a bot removed elsewhere meanwhile
is not added back.

The phone cannot remove a bot today. Hosted and private sessions both say
`writable: false`, and the requests allowed on the phone hold no bot removal
and no `groups.channels.update`. The controls that remove a bot work only in a
session that is `writable`. Until then, remove a bot on the desktop.

## Profile switches

On a profile switch, stop accepting requests, discard late results from the
old profile and call `shutdown()` after its current request finishes. A read of
older pages ends for it. Other overlapping calls return `busy`. Shutdown is idempotent and subsequent
requests return `closed`. Drop the old object before opening a replacement.
