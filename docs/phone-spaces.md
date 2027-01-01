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
of all its channels (`spaces/live.rs`). While the list of Groups is on screen it
keeps one for each Group in it that can be read, so the numbers there change at
once. A Group has one watch, on for as long as an open screen, the list or a
message that waits wants it (`WatchedBy`). Whatever ends it, it goes on in each
channel from the last `place` it had, so nothing in between is missed. The open
channel goes on from the place its chat holds, also after a start of the app.
It renews its pass once for each start and in place while it is up. Only a lost
connection is tried again after a wait, from 1 to 30 seconds. A refusal waits
until Plus tells of a change or the app comes back to the front. The app hears
`ended` with the reason, and `resumed` when it must read everything again.
When access was refused, the app takes away what it shows of the Group at
once, before it asks anything.
When the Group's server is too old for this app (`server_update_required`), or
this app for the server (`update_required`), the Group's row says "Needs an
update" or "Update Mousse", and the channel why nothing new comes. What the
phone kept of it stays, and what is written waits. The watch asks an old server
again after growing waits, up to 5 minutes, and a message that waits does too,
so both go on by themselves after the update.

The watch answers as soon as its events come. What it then still owes, to tell
the Group what this phone takes past the old caps and to read what all of the
owner's devices take, is done once the app asked nothing for 300 ms, and gives
way to any request (`Turns::quiet`). So the first `coverage` may come without
`uncapped`: the old caps hold until it follows by itself.
Approval cards are left to the owner's computer.

The embedded client keeps the connection of a request for the next one to the
same Group, so only the first has to sign in. Each profile does so only while
the app is in front: its kept connections close as the app leaves, and one in
use closes after its answer. They also close when the phone changes networks,
as the first request on one from before would wait 3 seconds to find it lost.

### The messages of a channel

A message has one shape everywhere (`channelMessages.ts`): on a page, by its ID
and live. It is always the whole message as it stands now, with its reactions,
and one with a higher `clock` takes the place of the one before
(`groupCopy.ts`, the same rule as the desktop's). `channelHistory.ts` keeps an
open channel up to date with it:

- What the phone saved shows at once. The newest page is asked for right away,
  before the watch. Only when nothing was saved is it read once more behind the
  watch, as nobody told what changed between the two.
- `coverage` and `resumed` say from which place each channel goes on. The same
  place the chat has: nothing is read. Another one, or `reset` as the server
  went back to an earlier state: the newest page takes the place of all of it.
- Live changes that come while a page is read are kept, and brought onto that
  page. A page older than changes that are not at hand any more is asked again.
- Somebody who reads further up keeps what is on screen: all from a little
  above it is read first, page by page, and only then drawn.
- A message that came live is marked as read (`groups.messages.read`) once the
  app is in front, one call at a time, always with the newest number. The
  counts of the Group are read when the watch says so (`read`).
- A live message too large for one event comes as a part (`partial`), shows as
  far as it goes, and is read whole with `groups.messages.get`.
- Up to 100 messages of a channel are saved, in 400 KB, with the place. So are
  those of the 8 replies lists read last.

### Replies

The channel and the replies to a message are both a `ChatPane`
(`ChannelChat.tsx`): one list with its own box, draft, picked files and place.
The replies are a page over the channel, one Back away, with the rules of the
desktop:

- A message with replies has a line under it: who replied last, how many there
  are and how many are new. Reply on a message, or a swipe, opens the same page
  with the box ready. A reply can't be replied to on its own.
- On the phone, the message after one with that line, or with a chosen answer,
  says again who wrote it: else it reads as if those who replied had.
- The box says whom it answers. "Also in #channel" is off again after each
  send. The reply then stands in both lists, as the same message, and says in
  the channel what it answers.
- The first message that is new has a line over it, "New" with their number,
  and the list opens there when they are more than fit. The number is left out
  while more of them may come before what is read.
- New replies to messages out of sight show as a button over the channel's box
  (`NewReplies`), which opens those with the newest one.
- Replies are read, and marked as read, only while their page shows. New ones
  count for a Group's unread number only under messages one follows.

### Editing, deleting and answers

Hold a message for "Use this answer", Edit and Delete for everyone. The rules
are the desktop's. What a person does shows at once and is kept on the phone
(`groupChanges.ts`, `unsentStore.ts`), as a message on its way is: it goes on
with no chat open, after the app was closed, and once this app or the server
had its update.

- The words of a message are changed in the box at the foot of its list, in
  place of a new message, whose draft waits. Back closes the keyboard first and
  then leaves the change.
- When another device was faster, its words stand in the message and one's own
  stay in the box under them. Save counts only 0.7 s after other words came.
- An edit that was not saved opens in the box again where nothing else is
  written. Else it waits over the box as a card: Edit again, or for a message
  that is gone Write it again.
- What a removed message said is only in the memory of the app that removed it
  ("Write it again"). Its files are read before it goes, for up to 10 s.
- An answer shows under its question, and at the reply as "Chosen by you". A
  reply that was edited since says so, without its new words, until the person
  who asked chooses it again.

### Naming somebody

`@` offers bots and people in one list, and `@channel` at its end: the best match
first, then who wrote last, never oneself. A message carries whom it names by ID,
in `mentions` (bots), `people` and `everyone`. `draftNames` (`groupMentions.tsx`)
is the one place that says whom a draft names. The desktop has the same rules:

- The list stays as it was when it opened, so no row moves under a finger. It
  goes on through the second word of a name.
- A person's whole name, typed, counts as picked: with the space or sign after
  it, or with Send. A bot's never does, as a bot answers. A pasted name is words.
- Whom the box names is marked in it, and stays with the draft, with Retry and
  with an edit.
- `@channel` is offered only in the channel's own box, as not everybody sees a
  reply, and an edit tells nobody. The box says so when an edit adds a name. A
  private box offers its bots alone. `@here` is shown and never offered.
- In a message each name is a chip where the words say it, or after them. The
  words alone make none, and one who left the Group has none (`groupNames.ts`).
- A message that names whoever reads it has a warm row, with "@You" in it.

`namedLook` (`GroupChip.tsx`) is the one place for the face and colour of whom
the box, the list and a message name.

### Reactions

A person can put several emoji on a message. A tap on one under it adds or takes
back one's own, and the last button asks for another. A hold names who reacted,
each person once with all of theirs: "You", then those with the emoji held, which
is their first. After the last of an emoji went, what moved into its place takes
no tap for 0.4 s. An emoji pops in and its number rolls only for a change that
comes while the message shows, and not with less motion asked for.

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

### A local profile, from a fresh install

Proven on Android in the real app against a real `mousse-spaces` server, on an
emulator (#510). Not proven on a real phone or on iOS yet (#502). An enrolled
private server is not affected.

A fresh install offers "Join a Group with a link" on its first screen, next to
the sign-in, and on the Groups tab of a phone that isn't signed in to Mousse
Plus. Both open the profile below, and then the join sheet.

Without `profile.json`, the phone makes a local profile only when the person
opens a link to a private server or sets one up (`prepare()` of the
`MousseGroups` plugin, no arguments), never at start. `prepare()` answers `{}`
once a private session exists: an existing `profile.json`, a local profile from
before, or a new one. Asked again, it changes nothing.

- The app makes a random 16-byte profile ID once and keeps it as 32 lower-case
  hex characters in `local-profile` in the same private folder: mode 0700, out
  of backups, on iOS with complete file protection. It writes a new file and
  moves it in place, so a crash leaves none or a whole one. Two calls at once
  make one.
- A `local-profile` that can't be read is never replaced, since that would lose
  the Groups in its profile: `prepare()` fails with `broken_profile`. So does
  a `profile.json` that is there but didn't open. When nothing could be saved
  it fails with `storage_unavailable`.
- An existing `profile.json` stays untouched and wins.
- The client is opened with the private folder, the ID and the signer only
  (proposed: `PhoneSpacesProfile.local(privateRoot, profileId, signer)`), with
  no server. The servers the person trusts are kept by the client in its own
  database, never by the app. Until the bindings have that constructor,
  `prepare()` fails with `unavailable`.
- When it opens a profile, the page hears `sessionChanged` once. At the next
  start a local profile made before is opened again.
- `groups.server.trust` always needs the person's confirmation on the phone;
  `groups.server.review` never does.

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

## Trusting a private server

A Join or device link may lead to a server this phone has not used. The phone
trusts it only after the person checks it and says yes. Joining and adding
this phone (`src/ui/groups/JoinGroupSheet.tsx`, `TrustServer.tsx`) go the same
way:

1. `groups.join.preview {locator}` reads the link offline. `trust` is `known`
   (go on as before), `new` (the steps below) or `changed` (the end). A
   client without `trust` is taken as `known`. Any other word stops it.
2. On a press, `groups.server.review {locator}` contacts the server and proves
   its key against the link. It sends nothing about the person or the Group
   and saves nothing.
3. The phone shows the host, the fingerprint in fours, a line for a private
   network address and what trust means. The person compares the fingerprint
   with what the server's owner gives them.
4. Only "Trust this server" sends `groups.server.trust {operationId,
   candidateId, fingerprint}`, after the phone's own confirmation. A lost
   answer sends the same call again. Only `trusted` goes on.
5. The person then presses Ask to join or Add this phone. Trusting joins
   nothing by itself.

Never trusted: a server from the link alone, from pairing or from a Plus
sign-in, or a review whose host or fingerprint differs from the preview's.

What ends it: `changed` in the preview or the review, `trust_failed`,
`blocked_address`, an expired link, and a client without these calls. A
check that ran out (`expires`, in milliseconds) is checked again before any
trust. `unavailable` may be checked again. `not_confirmed` (the confirmation
was turned down) trusts nothing, and a later yes is a new call. Once trusted,
a key or pin that changes is `trust_failed` at join or add.

A server trusted by host name is held to the kind of network it was reviewed
on. Reviewed on the internet, a private address for that name is refused later
with `blocked_address`, on any call. The app says so and offers no way around
it. A private server whose name leads to a home or office address only there
(split DNS) is therefore not reached on that network.

The client saves a trusted server. The app keeps no server, key or fingerprint
of its own, and never writes `profile.json`.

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
device stay a message of their own. The chat removes each `clientMessageId` before it shows or saves a page. A live
message has none: one of this person's that came while a send waits for its answer is held back for that answer, 1.5
seconds at most, and then a page is asked which it is.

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
  `groups.open`, `groups.messages.get`, `groups.files.read` and `groups.history`;
  with Mousse Plus `groups.open`, `groups.messages.get`, `groups.files.read` and
  `groups.history`. A read the app gave up on while it waited is not made.
- A send, or any other request that changes something, is never stopped.

Mousse Plus Groups follow the same order inside the library, so the app may
call from any thread there. A sign-out does not wait for older pages either.

The chat lets its next read go after 35 seconds without an answer, should a call
never come back at all. A late answer or refusal still counts in its order.

### Messages on their way

`src/ui/groups/groupOutbox.ts` holds what was written until its channel has it, as the desktop's `groupOutbox.ts` does.

- A message shows in the chat at once and the box is free. A channel's messages go one at a time, in the order they were
  written, each after its own files: nobody sees words from after a picture before the picture. Channels do not wait for
  one another.
- To write and to send are two things. The box takes a message on what the phone read last: the same member, the channel
  and who may post there. It goes only once the Group was asked again, after each start and each return to the app. A
  private message is taken only then, too.
- What may pass by itself is tried again quietly under the same `clientMessageId`, after 1, 2, 4 and then 8 seconds, and
  at once when the network, the app or the channel comes back.
- With no answer it waits, with no limit of time. After 5 seconds it says "Waiting for a connection", with Remove (after
  20 seconds without a piece of its files). Only a refusal, or 30 seconds of answers that the server can't take it, end
  in "Not sent" or "May not have been sent", with Retry and Remove, and the next message goes. Time with the app off
  screen does not count.
- One that failed stays above what arrived after it. Retry makes it the newest.
- It goes on with the channel closed. If one fails there, a toast says so. While a message's files go up, Android keeps
  the app running, as for files to a computer (`uploadKeepAlive`).
- Once a channel is refused, nothing that waits goes there by itself. The words stay, to copy or remove. A sign-out
  removes all of it.
- What had not arrived outlives the app (below). Drafts of channels are in memory only.

### Messages kept for the next start

`src/ui/groups/unsentStore.ts` keeps each message of the queue on the phone, from Send until it arrived or its writer
removed it. Nothing is sent while the app is closed.

- **What.** The whole request, which never changes: words, mentions, `clientMessageId` and `createdAt`, the time it was
  written. With it who wrote it (their member ID), the names of the Group and channel, its place in the order, and whether
  it was not sent. Its files are kept as they go up, with their hash, so nothing is taken out of a photo a second time.
- **Where.** In an IndexedDB of its own, sealed with the key of the saved Groups, which is in secure storage. The keys of
  its rows (profile and message IDs) are readable. A message the phone can't keep is sent all the same.
- **After a start.** While something waits, Groups are read on every tab, not only on their own. `sendWaiting.ts` then
  looks at the Group and the channel again, and the queue goes on, also with no chat open. A Group that gave no answer
  is asked again when the network comes back, and every 10 seconds while a message waits for it, the app is open and the
  phone is online. Meanwhile its channels stay in the list as they were last read, to read what is saved and to write.
  The client answers a repeat with the first receipt, and with `createdAt` the server knows it even if the client lost
  its record. So no message is posted twice. One that went out before its channel was opened shows there until the
  channel's page has it.
- **Not by itself** goes one that was not sent before, one written as another member (they left and came back), one that
  names a bot no longer there, and any where only admins write now. It stands in its channel with Retry and Remove, or,
  as a server refuses a bot that is gone, with that reason and Copy instead of Retry. So does one whose files were not
  all kept when the app was closed: it can't go, but its words are there.
- **With no channel left**, as the Group or channel is not listed any more, its files are deleted and its words are under
  **Unsent messages** below the Groups, to copy or remove. A Group that only can't be reached is no such case.
- **Whose.** Signing out of Mousse Plus deletes all of it, and so does another profile's sign-in. A check of the sign-in
  that fails deletes nothing. What does not open with the key is deleted; while the key can't be read, everything stays.
- **A private message** is kept in the same place, with the box it was written in and who would read it then. After a
  start one whose sending was cut off goes by itself, with the same ID and the same `audienceVersion`: to the readers it
  was written for, or to nobody. It needs the Group's live watch: with none on it begins one, which ends once nothing
  waits there, or is the chat's when one opens. With no word for 30 seconds, or refused, it stands where it
  was written, with Retry and Remove, as does one that had failed before. Once its Group or channel is not listed any
  more, or others are listed and its conversation isn't, it is deleted with its words. No conversation listed at all is
  no word: the client also answers so when it can't read who owns the Group. It is not shown under Unsent messages.

### Files of messages

A file goes in pieces of 128 KiB, each a request of its own, so reads and other
channels never wait for a whole file.

- A picked file goes up at once, one file at a time in a channel:
  `groups.files.begin` gives its upload, and `groups.files.part` takes each
  piece at the offset the last answer named. The same file begun again goes on
  from there. The details in a photo are taken out first.
- `groups.send` names the uploads in `files`, once all of them are there. It has
  no words when there are only files. A send refused because the server let an
  upload go puts the files up again, once.
- A message names its files, with their size and hash. `groups.files.read` gives
  a piece only once its bytes match the hash. Pictures up to 10 MB are read as
  they come near the screen, one at a time, and only after the channel's
  messages came. Any other file is read when it is tapped.
- `fallback` marks the line a message has for an app that shows no files. The
  chat leaves it out.
- The box offers files only where `groups.features` names all three calls.
- A picture over the whole screen has Save and Share. Save puts it in `Pictures/Mousse` (`MousseFilesPlugin`), where
  the phone's gallery shows it. Android before version 10 and an iPhone save it from the share sheet.
- Share on messages gives the share sheet all their files and their words together, or nothing when one can't be read.
- Pictures stay in memory, and go with the access to their channel, as do an
  opened file and what was picked for the channel.

### Pictures of people

A person with a picture has it wherever the app draws them, and everybody in the Group sees the same one. Without one it
is their letter in its colour. `PersonFace.tsx` is that face, the only one there is for people. The rules are the
desktop's (its `docs/group-chats.md`, "Pictures of people"), so a phone and a computer of one person agree.

- **The picture of the Mousse ID** is in every Group by itself (`myPicture.ts`), 3 seconds after the Groups were read or
  the profile got another picture. The app asks Mousse ID at each start and return. Whoever never chose one there has none
  here. The phone changes a picture only from what the Group and Mousse ID say at that moment, never because the Group's
  picture changed. So two devices don't undo each other's work, and one that was off for long brings no old picture back.
- **Another one for one Group:** a tap on your own face or name opens your card (`OwnPicture.tsx`), which has the way to
  the phone's photos and the way back. It shows at once (`setOwn`), and what was there is back if the Group doesn't take
  it. An iPhone offers only the way back: a Group takes WebP alone, which Safari's canvas can't write.
- **A Group on a server from before pictures** shows letters and offers nothing (`groups.features`).
- **Reading them** (`groupPictures.ts`). `groups.info` names each picture by the SHA-256 of its bytes. A face on screen or
  close to it is looked up on the phone first. Only then its Group is asked, one picture at a time, the face seen last
  first. The client puts that behind everything else: a message waits for the end of one picture for 2 seconds at most.
- **Kept** sealed with the key of the saved Groups, in an IndexedDB of its own: 1,000 pictures or 30 MB, those used last.
  The 40 shown last are read when the app starts, so a channel opens with its faces. They go with their Group, once
  nobody there has them any more, and at a sign-out.

## Bots

A Group bot hears only of a message that carries its ID in `mentions`, which only
a pick from the `@` list gives. The list has the active bots of the channel. A
picked bot that left the channel stops the send, and the box says so.

Personal bots do not answer in Groups. A bot's question shows its words, choices
and outcome with nothing to answer. Past messages keep their authors, mentions
and answers.

A bot has the look its Group shares (`look`), else a face worked out from its ID
(`groupLooks.ts`), so it looks the same on the desktop.

A tap on a picture, a name or a chip opens the card of that person or bot
(`GroupCard.tsx`), a sheet from below that says what the desktop's card says. One
who left has none. Holding a message works on these too, so they are no `button`
(`GroupWho.tsx`): the row leaves a hold on a button alone. Message opens the
private conversation with that person alone, else it locks the channel's box for
them. It shows only where this person can start one, and in Group info never,
which is no place to write in.

A new channel is saved with no bots. Editing one keeps the bots it has as last
read, less those the person switched off, so a bot removed elsewhere meanwhile
is not added back.

The phone cannot remove a bot today. Hosted and private sessions both say
`writable: false`, and the requests allowed on the phone hold no bot removal
and no `groups.channels.update`. What only a `writable` session can change is not
shown, and the info of a Group on a private server says "You can change this
Group on your computer." Until then, remove a bot on the desktop.

## Who can ask and who can read

The rules are in the desktop's `docs/plans/groups-permissions-architecture.md`. The phone decides none of them. Its
client does, and the Group's server. The screens show what they are told and send what the person pressed.

- **What is offered.** A method shows only when this build of the client has it (`permissionMethods` on both sessions)
  and `groups.features` names it for that Group, for this person, now. `src/ui/groups/native.ts` sends nothing else.
  A method can be switched on in the client without a change here.
- **Answers.** `src/ui/groups/permissionAnswers.ts` checks each one, field by field, before a screen sees it. One that is
  not what the contract says is `cannot_check`, and nothing of it shows. `groupPermissions.ts` and
  `groupPrivateDrafts.ts` are copies of the desktop's files. Change them there first.
- **Private conversations.** The client gives the desktop and the phone the same raw answers. `src/ui/groups/privateClient.ts`
  makes the contract of them, as `src/mms/groups/private` does on the desktop: the page with its readers and where this
  person's reading starts, and each change with what became of it. They are offered only with all nine
  calls (`PRIVATE_NATIVE`), from the build and from the Group, and only while the Group's live watch is up: from
  `coverage` or `resumed` until `ended`. Without it the phone would not hear at once that somebody may no longer read. When
  the watch comes up, more may be offered and nothing is taken away: the app tells its screens `watched`, and they ask only
  `groups.features` again and what stays open. What changed in the Group just before is the watch's to tell. A
  lost answer is looked up by its ID (`groups.private.status`). The last words of a conversation are never passed on.
- **The Group's server must be updated** before it has private conversations, on Plus and on a private server alike: one
  that does not offer `private-v0` names none of the nine calls. The phone then shows nothing of them. Channels, roles and
  rights go on as the server supports them. The phone goes by what the client and the Group offer, and asks for no service
  beside the Group's own server.
- **Putting an old backup of a server back is not supported yet.** An old copy may not know of access that was taken away,
  or of an approval that was used, since it was made. The phone can't find that out for certain: the server it asks is the
  one that forgot. Don't put one back into use for a Group with private conversations, approvals or personal bots.
- **Unread private messages** count beside the channel's own in the Groups list, for a Group with a live watch: each one
  that can be read, while the list is on screen.
- **Approvals** belong to the person, not to a Group. They are asked for without a Group, and never sent to one.
- **A lost answer.** The same change goes again with the same `opId` and the version it was made for. The client must
  look up the `opId` before it compares versions, or a change that was made would read as somebody else's.
- **Changes.** `groups.changed` with the reason `permissions` or `revision` makes the phone read again. Until then no
  reader is named. What the person has open or is writing stays.
- **While the app is not on screen** only approvals are read, as reading a channel would mark it as read. If the person
  turned it on, the phone shows a notification of its own, "A bot needs your OK", with nothing more. It works only
  while the app runs. No server sends anything to a closed app.
- **The person confirms.** Before the calls in `GROUP_CONSENT_METHODS`, `MousseConsent` (Kotlin and Swift) asks for
  their face, finger or screen lock, where the phone has one. A plain no, or an end, gives nobody anything and needs none
  (`needsSystemConsent`). The page can neither skip it nor say that it was given.
  Refused is `not_confirmed`, and nothing reaches the client.
- **A right that was never saved** (`set: false`) is nobody's, in every Group alike, whenever it was made. Whoever may
  change the rights sees "Nobody yet" and grants them on the same sheet as ever. Others see nothing to use. No list that
  the bot's computer kept counts, also when one is sent along.
- **When access may have changed** (`mayTakeAccess`: rights, a handover, a watch that stopped or began anew), all that was
  read of what a person may do or read is dropped at once and asked anew. What they are writing stays, and a locked
  message stays locked.
- **Adding a bot of one's own** goes through its owner's computer (the desktop's `docs/plans/groups-phone-admission.md`).
  The bot and its key stay there. The phone leaves a request, the person reviews it in Mousse on that computer, presses
  Add there and confirms with the system. `src/ui/groups/ownerComputer.ts` holds the three calls
  (`groups.phone.personal.list`, `.add`, `.status`, version 2) and checks their answers.
  - It shows only where a paired computer that gives this phone Full access offers all three. The level alone decides:
    the computer refuses them to any other phone. The Group's own client is never asked for it.
  - The Group is named by the person's `memberId` there, which is the same on all of their devices. A `groupId` holds on
    one device only, so the phone's is never sent, and an answer has to name the same `memberId`.
  - Each time Group info opens, each such computer is asked for its list. One that answers `not_in_group` offers nothing
    here. Any other failure is told of in the sheet, with Try again.
  - The ID is kept in secure storage before anything is sent (`keptAdds.ts`): with the computer, Group, member, bot and
    person, and nothing else. If it cannot be kept, nothing is sent.
  - `add` goes once. After that only `status` is asked, also after a restart and when the computer lists nothing as
    pending. Only `added` or `refused` from that computer ends it. An error, a timeout or `unknown` says nothing.
  - An ask from before Full access was taken away and given back is not told of any more: `status` then fails with
    `earlier_access`. The phone keeps the ID, shows that it isn't known, and never sends it again.
  - Such an ID is set aside (`KeptAdd.aside`): kept for good with no end to it, asked about once on each new connection,
    and in the way of no new request. That takes either the computer's own word that this phone has no Full access any
    more, or `earlier_access` for its status and after that a list that names all of this phone's pending requests
    without it. Any other failure, `not_available` too, or `unknown` is not enough, and a list without the whole of
    `pending` is no answer at all. A new request for the same bot begins at the list, with everything chosen anew and an
    ID of its own. The computer enforces the limits itself.
- **Private drafts.** A draft stays on this phone. Only where the client and the Group offer to keep drafts would a
  locked one also reach the person's other devices, and then two versions are both kept. Neither does today.

## Profile switches

On a profile switch, stop accepting requests, discard late results from the
old profile and call `shutdown()` after its current request finishes. A read of
older pages ends for it. Other overlapping calls return `busy`. Shutdown is idempotent and subsequent
requests return `closed`. Drop the old object before opening a replacement.
