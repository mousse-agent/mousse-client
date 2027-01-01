# Staying connected

A phone loses its link to a computer all the time: the app goes to the background, the screen locks, the network
changes, the relay restarts. Almost every drop heals by itself within seconds. The app must not punish the person for
that. This is the rule for every screen that talks to a computer.

## The principle

1. **Keep what is on screen.** A dropped link never unmounts a screen, clears its state, resets its scroll or reloads
   it. The screen keeps showing what it had (from memory, then from the phone's saved copy) while the link comes back.
2. **Retry quietly.** The phone reconnects on its own, with backoff, for about 45 seconds (`QUIET_RECONNECT_MS`) before
   it says anything. A return to the app or a network change tries again at once.
3. **Debounce every state change.** A blip shorter than `RECONNECTING_HINT_MS` (3 seconds) never shows. A longer one
   shows at most a small "Reconnecting…" line or header status, never a banner.
4. **Queue what the person sends.** A message sent while the link is down waits in the computer's outbox with a small
   pending mark and goes, in order, once the link is back. Each one keeps one idempotency key on every attempt, so a
   retry never sends it twice. Reads wait for the link too. Other actions (pause, resume, stop, settings) carry no key
   or precondition, so they are never replayed later: while the link is down they fail at once with a calm "not
   connected", and the person does them again once it is back.
5. **Resync only what changed.** When the link is back, a live view goes on from the last thing it was given, and gets
   only what changed since. A screen that reads by calls reads the newest part again and merges it into what it shows.
   Neither throws away what it has and reads everything again.
6. **Show only real failures.** A link error shows only when the link is still down after the quiet window, or when the
   computer refused (removed this phone, access withdrawn, over the account's budget). It is a calm line with Retry
   (`ConnectionNotice`), never a red alert, and a screen does not add a second error or toast for the same cause.
   It stays, through every try, until the link is open again.

## Live views

What the phone shows of a computer (its lists, a thread, a terminal, a bot's chat) is a live view: the whole state once,
then only what changed. The desktop's `docs/plans/live-views.md` says how it works; the rules both sides share are in
`src/net/live.ts`, `liveReader.ts` and `liveLists.ts`, kept the same as the desktop's `src/shared/bridge` files.

- `LiveViews` (`src/connection/liveViews.ts`) holds one computer's views. They outlive links and sessions: when a link
  drops, a view keeps what it shows and goes on over the next one, from its last whole batch. Only when the computer no
  longer has those changes does it send the whole state again.
- What a view shows is its model: `FollowedLists` (`lists.ts`), `FollowedThread`, `FollowedBot` and `TerminalScreen`
  (`terminals.ts`). Screens that follow the same thing share one.
- A view has one state: `loading`, `live`, `catching_up`, `offline` (only the computer's own status says so) or
  `refused`. One that could not be given is asked for again after 1 second, then longer, up to a minute. A refused one
  is asked for again when a screen follows it anew, on a new link, and as soon as the computer says that what this
  phone may do there changed (`onAccessChange`): a thread left open goes on by itself once the phone is let in again.
- A view nobody follows closes at once. The last 4 keep what they show, so coming back to one is instant.
- The copy saved on the phone (`threadCache.ts`, `botChatCache.ts`) shows until the computer answers. A view never goes
  on from it: the whole state replaces it.
- When this phone may no longer read something, the computer ends its view, and what the phone kept of it goes.
- Anything that sounds or notifies may follow only a change on a view that was already live (`LiveModel.apply` says
  so), never a first load or a catch-up. Today only voice chat follows one, and it reads aloud only the reply to what
  was just said.

## What the computer lets this person do

The computer's owner gives each person a level: Off, Read-only or Full (`net/accessByPerson.ts`). The computer says it in
its answer to `mousse.hello` (`access: { level, isMe }`), and on the `access.watch` stream after each change, a project
ticked or unticked included (`{ t: 'access.changed', level, isMe }`). A computer that doesn't say it may be read, and
nothing that writes is sent to it.

- `RoutedSessionLink.require` is the one check that every call, send and view passes. Below Full it lets through only
  `READS`. The computer checks again.
- A level lasts as long as a session. Another level ends the computer's access here (`EngineMousseConnection.sameAccess`):
  its lists, threads, bot chats, waiting messages and files go, from the phone's storage too, and a new session opens.
  A session below Full has no part that writes (`bots`, `terminals`, `panels`, …).
- A computer forgotten here keeps only whose the phone was (`isMe`), and only while its message boxes keep something
  (`keepWhoseItWas`), so a pairing after a restart still sees a phone handed to somebody else. No count bounds it. It
  goes with the next hello that says whose the phone is, with a sign-out, when the first account computer of another
  Plus URL connects, and at a start once nothing of that computer is known to be saved (`pruneForgottenIsMe`). That
  runs in the background and never holds up connecting; one whose attachments can't be read stays, also while the
  attachment store is missing. So it outlives the last draft until the next start that can read them, and one kept
  longer only makes the next hello compare with it. In a webview that never has the store, only a hello that says
  whose the phone is, a sign-out, or a change between two known account URLs takes it.
- A reader's views have fewer fields: `ReaderLists` and `ReaderThreadState`. A message comes once it is finished, never
  while it is written; until then the thread only says `working`. Attachments, applets too, are read with
  `thread.handedFile` by the attachment's id.

## The shared layer

Screens get this from `ComputerStore` (`src/connection/computerStore.ts`) instead of building it themselves:

- **Link state.** `ComputerView.link` stays `connecting` through the quiet window: `closed` and `error` mean a real
  failure. `ComputerView.reconnecting` is the debounced hint. After a failed try, `link` and `error` keep it while the
  phone dials again, until the link is open. A tap on Retry shows `reconnecting` instead until that try fails, and a
  return to the app starts over quietly.
- **Parts that outlive a session.** `store.bots()` is the same object across reconnects (`liveApi`,
  `src/connection/liveApi.ts`). A read made while the link is down waits for it; once the failure is real it fails
  with a `LinkDownError` (`isLinkDown`), which the screen leaves to the connection notice. An action fails at once
  while the link is down; a send goes through the outbox.
- **Applets.** What is done in an applet is saved on its computer (`store.applets()`, a bot's through its message), and
  the phone keeps a copy while the app runs (`src/ui/applets/appletStates.ts`). The phone looks at the computer's state
  when the applet starts, when the person comes back to the app, when the link comes back, and before each save. It
  writes over only what it has seen: an applet used on another device since starts again from there. A save acts only on
  a link open now and gives up after five seconds, so none arrives late; what was lost goes after the next look.
- **The outbox.** `store.outbox` (`src/connection/outbox.ts`) holds sends and actions while the link is down. It keeps
  their order and tries a send that could not reach the computer again with the same key. All a person sends to one
  thread (words, pictures and files, steers, a new thread's first message) goes through `store.sendToThread` as one
  line of its own, so it arrives in the order it was written, and a large file in one thread holds up no other. While the computer is out of
  reach a message waits, however long that takes, and goes once the link is back. It fails only when the computer
  refuses it, when the link will not come back by itself (the computer needs an update), or when the computer was
  connected for a minute without an answer. Only time with the link up counts toward that minute, never time the phone
  slept, so a message never shows as on its way for good while the computer is there. Only bytes of its files going up
  start the minute again, for at most 30 minutes in all. A call without files never runs past what is left of it, so
  what is queued behind goes on; a call with files runs as long as its bytes keep going up, and ends once they stall
  (`uploadStallMs`).
- **What the person sees.** A message on its way shows a small clock by its time (`SendingClock`). Once the link has
  been down for 3 seconds, one that waits can be taken back with Delete (`forget`), and in a thread it says "Waiting to
  send". Once it fails it says "Not sent", with Retry and Delete. A screen that sees the computer already holds an item
  (a chat read shows its key) settles it with `confirm`, so what is queued behind it goes on without waiting for a lost
  answer. A failed item stays in the outbox, with its key and everything it carried, until the person sends it again
  (`retry`) or deletes it. Screens read `outbox.items()` to show what is waiting and what failed, also after they are
  opened again. A thread opened while its computer is out of reach has its message box, as a bot's chat has. After an
  app start with the computer not reached yet it has none: the phone does not know yet what it may do there. A failed
  message shows where it was sent, and never replaces what the person is writing. When a
  computer removes this phone, or its owner gives the phone to somebody else, its outbox is emptied before the link
  opens again, so nothing that waited goes.
- **Voice chat.** Words said while the computer is out of reach wait in the chat like typed ones. Voice chat stops
  waiting for them after about a minute (`SEND_WAIT_MS`), says "Waiting to send" and listens again.
- **An app that is closed.** The outbox lives in memory. The words of a message that still waits are kept on the phone
  (`holdUnsent`), and are back in the message box when the chat is opened after a restart. They are never sent by
  themselves then: the person sends them again. They go when the phone changes hands, like any draft.
- **A busy computer.** A stream the computer refuses unread because it has no room for another yet is opened again
  by the engine client (`src/net/engine/client.ts`), after a wait that grows from 50 ms to a second, for up to 30
  seconds within the call's own deadline. Nothing ran there, so a short burst never shows; only a computer still busy
  after that says so (`rate_limited`). A live view with no room keeps what it shows and is asked for again quietly.
- **Sends with files.** A message with pictures or files keeps one key on every attempt, so a send tried again goes on
  from the bytes the computer holds instead of from the start. Each file is read from the phone's storage a piece at a
  time (`src/net/engine/stagedFiles.ts`), once for its digest and again only from where the computer stands, so a
  2 GB video never sits in memory. How large a file may be is what the computer says in `net.info`
  (`threadFiles.sentFiles` with `orchestrator.send` 14 and `queue.enqueue` 7, `botFiles`); an older computer's smaller
  limit is said before anything goes. A computer without room for the files (`stage_no_room`) refuses them as the send
  opens: a refusal, shown calmly and not tried again by itself. An attempt that ran for a while while more of its bytes
  reached the computer starts the quiet window again. While one goes up or waits to be tried again, the app keeps running in the
  background (`uploadKeepAlive`: on Android a foreground service with a "Sending" notification, during which the
  engine keeps its connections as on screen).
- **Commits.** `store.commits` (`src/connection/commitRuns.ts`) takes a thread's changes to a commit, a push and a pull
  request, as far as the person chose. The run is the store's, not the screen's: it goes on with its sheet closed, in
  another thread, and over the next link. Each step has one key until it is answered. When the answer gets lost the
  computer is first asked what came of it (`result.get`), and only a step it never heard of is sent again, for up to 10
  minutes. The files are read again right before each send: the commit takes what the page showed, or nothing. A
  message the person began waits in the store while the page is left. The app keeps running in the background
  meanwhile, as for a send with files. A run ends with the app: the
  step under way finishes on the computer, and Changes shows what is left. Choosing files is not queued: it fails at
  once while the link is down.
- **Dictation.** `store.speech()` is the same object across reconnects. A recording is sent while it is made and its
  words come back meanwhile (`src/connection/recordingSender.ts`, the same file as the desktop's). The phone keeps all
  of the sound until it has the text. When the link breaks, the computer goes on with what it holds, and the phone makes
  the same calls again until they get through and sends what is missing, so nothing said is lost. The screen shows
  nothing about it. After Stop it gives up once the link was away for 20 seconds (`PATIENCE_MS`): the words heard stay
  in the message, the error shows, and Retry sends the kept recording again and puts the whole text in their place.
- **What voice chat sends.** The microphone stays open for the whole voice chat, also while a reply is awaited or spoken.
  The phone finds the speech in it (`src/ui/speech/speechModel.ts`, `turnDetector.ts`, the desktop's own detector and
  pauses), and only speech goes to the computer, from 300 ms before its first sound to the pause that ends it. It goes as
  plain 16 kHz sound (`audio/pcm;rate=16000`, 32 KB for each second of speech), which the computer writes down while it
  comes, on iOS as on Android.
- **Voice chat and read aloud.** On Android they go on off screen and with the phone locked
  (`src/ui/speech/backgroundVoice.ts`, `MousseVoiceService`): a foreground service with a notification that controls
  them, during which the engine keeps its connections as on screen (a paused read for 10 minutes, as it cannot go on
  over a new connection). It starts only while the app is on screen. Where
  nothing keeps them going (iOS, the web build), leaving the app pauses read aloud and ends voice chat. Voice chat ends
  by itself after 10 minutes with nothing said and no reply on its way (`QUIET_END_MS`), so a forgotten one lets the
  microphone and the connection go.
  A bot's reply is spoken as the bot writes it: `FollowedBot` keeps the lines its turn wrote (`bots.reply`), and
  `botVoiceMessages` makes each one and the message it is posted as the same reply, so nothing is said twice.
  A spoken reply that stops before its end is told to the computer just before the person's next words
  (`threads.noteHeard`, `bots.chat.heard`). The words wait for that at most 1.5 seconds (`NOTE_HEARD_WAIT_MS`), and go
  at once when the link drops, voice chat ends or the app leaves the screen. The note itself never shows an error.
  When the agent changes how voice chat speaks or listens, or ends it, the computer asks this phone with a notice on the
  thread's or bot's live view (`voice.ask`, `src/connection/voiceAsk.ts`). Voice chat does it, keeps it on the phone
  (`voiceValues`), and answers with its values (`threads.voiceAnswer`, `bots.chat.voiceAnswer`). Not done means not
  answered, and the agent is told so. A speed kept this way goes with every read aloud request.
- **The notice.** `ConnectionNotice` (`src/ui/components/ConnectionNotice.tsx`) is the one way a screen says the link
  is down. After a real failure what the computer was last doing may be over, so nothing shows it as going on: a
  running reply reads "Was working when Studio Mac went offline" and nothing counts up (`OfflineComputerContext` in a
  thread, `withoutUnknownWork` in the lists). In a thread and a bot's chat it floats over the conversation: when it comes or goes,
  what is being read stays where it is on screen (`useTopRoom`).

## Writing a screen

- Hold the part you need through the store (`store.bots()` and the like), not `view.session`: `session` is undefined
  while the link reconnects, so a screen keyed on it unmounts.
- Do not show a spinner, an error or a toast for a call that failed with `isLinkDown` or `isUnreachable` while
  `ConnectionNotice` covers it.
- Send through the outbox with an idempotency key; show a pending mark from its items, and a failed item with Retry
  and Delete. Only once the computer took the message may a screen say that the agent works: a dead link still counts
  as open for a while.
- Follow a live view for what has one; it catches up by itself. For the rest, on the link coming back (`link` returns
  to `open`), read what may have changed and merge it.

## Where the app is now

Home shows no box above its lists: each row of a computer that can't be reached carries the offline mark, and
Settings › Devices says why, with Retry (`ConnectionNotice`). With nothing saved to list, Home itself says why.

Bot chats and a thread's Changes follow this. These screens still key on `view.session` or show their own error and move over next:

- Files, the Files panel and downloads, terminals and the Browser panel.
- Read aloud: it holds `store.speech()`, but a drop still ends what it reads with its own error.
- Settings screens that read from a computer.
