# Joint phone + computer check

On a Group of **one plain Spaces server, with no recovery services** (no keeper, no witness), this checks three things.
A phone with Full access can ask its owner's computer to add a bot of the owner's own to a Group, and the owner confirms
on the computer. The phone can hold private conversations. And a bot's owner can give or refuse its OK on the phone. The feature is described in `docs/phone-spaces.md` ("Adding a bot of one's
own") and in the desktop's `docs/plans/groups-phone-admission.md`. Status: **prepared, not run.** Nothing in the Swift
part has been compiled yet, because that needs a Mac. Nothing here is enabled in CI.

## What is real and what is simulated

| Part | In this check |
| --- | --- |
| The phone app, the desktop app, the Spaces server, pairing, routed calls | **Real.** |
| The computer's system confirmation (Touch ID, or its dialog in `src/main/ipc/groupConsent.ts`) | **Simulated.** The bench's own entry file (`desktop-main.mjs`) answers it. The app has no bypass. A pass here is never evidence that real OS authentication works. |
| The phone's device keys | **Simulated.** On the simulator they are software P-256 keys in files (`MousseGroupsPlugin.swift:467`, `MousseNetKeys.swift:12,30,111,161`). A real phone keeps them in the Secure Enclave. |
| The phone's own system check on an OK (`MousseConsent`) | **Real on an Android emulator with a screen-lock PIN.** `setPin` sets one, and the steps type it into the OS credential prompt. That is the emulator's real OS check, but with no secure hardware behind it. **No prompt** on an iOS simulator or on an emulator without a PIN: the app then approves by itself (`MousseGroupsPlugin.swift:47`, `MousseConsent.kt:53`). Every report says which it was, in each system-check step. |
| The phone's biometrics when adding a bot | **Not asked.** Adding a bot is a routed call (`routedCall`, `src/connection/terminals.ts:127`), and it never reaches `MousseConsent`. On a fresh simulator `MousseConsent.ask` would let every change through anyway (`passcodeNotSet`, `MousseGroupsPlugin.swift:47`). |
| Secure storage of the kept IDs | The simulator's keychain: the real Keychain API, with no hardware behind it. |
| Mousse Plus (the stand-in) | **Not used.** These scenarios run on a private (direct) server. Plus Groups are blocked on the phone, see below. |

Every report prints this list first (`steps.mjs`, `SIMULATED`).

## Layout

- `steps-private.mjs` and `steps-approval.mjs`: private conversations and a bot owner's OK. `words.mjs` holds the phone's words, each with the app file it comes from, and a test checks them against those files. `step-tools.mjs` holds the shared helpers.
- `android/phone.mjs`: `jointPhone(Phone)`, a subclass of the bench's Android `Phone` that adds what the steps need: `killApp`, `restart`, `typeInto`, `pairWithIp`, `connections`, `disconnect` and `reconnect` through the proxy, `setPin` with `confirmation` and `confirmSystem`, and `answerAlert`. The first real run is meant to be Android on Linux.
- `steps.mjs`: the scenarios as data, with the actions and a runner. They work with any phone that has `screen()`, `touch()`, `tap()` and so on, so Android can use them as they are. Every scenario ends with a check on the server (one bot, or none), held for a while so a late commit is caught too.
- `fault-proxy.mjs`: a TCP relay between the phone and the computer. It holds, drops or cuts traffic one direction at a time and never reads a byte (the link is end-to-end encrypted). This gives the lost answers, the reconnects and the "killed before send" case.
- `ios/phone.mjs`: `IosPhone`, with the methods of the bench's Android `Phone` that the joint steps need. Its `screen()` returns the same `{ name, kind, enabled, x, y }` nodes, so the bench's screen helpers read it unchanged. It also adds `pairWithIp`, `typeInto`, `killApp`, `restart`, `connections` and `answerAlert`.
- `ios/XcuiDriver/`: a standalone XCUITest runner. It is not a target of the app's project. It starts the app by its bundle ID and serves `/tree`, `/tap`, `/type` and similar commands on 127.0.0.1, reading WKWebView's accessibility tree.
- `run-ios.mjs`: the entry point. `--check` looks at the prerequisites in seconds.
- `ci/joint-check-ios.yml`: the **draft** by-hand job, kept outside `.github/workflows` so it can't run.

Tests: `node --test <file>`, one file at a time (`*.test.mjs` here and in `ios/`).

## Scenarios

The private-conversation scenarios: start one and answer it, while a third member sees neither it nor its count; the
phone's member taken out while it is open (it is gone at once, and the send still on its way is refused); the other
side taken out; a lost send answer; a reconnect; a restart. Each ends with the server's count of conversations and
messages, and with what each other member sees. The phone reaches the Spaces server through a second fault proxy
(`links.server`).

The approval scenarios use the card "{bot} wants to do this." (`RequestLine.tsx`, `groups.requests.confirm`): allow one
request and reject the next (the action ran once, then never); unanswered until it ends (slow); the right taken away
between the request and the OK; the card changes before the OK, so the old digest is refused; the answer to the OK is
lost. Each ends with how often the action ran on the bot's computer, the request as the server holds it, and what a
third member sees. A check refuses any OK without the system check after it, and any plain no that asks for one.

The bot scenarios:

The ones in `SCENARIOS` are: confirm; decline; system check refused; expiry (slow, waits out the ten minutes); Full
access removed before confirming and then given back; Full access removed after confirming; lost add answer; lost final
answer; reconnect; phone restart; phone killed between saving the ID and sending; computer restart before confirming;
computer restart after the commit.

"Phone killed before send" holds the phone's outgoing bytes at the relay, kills the app, then cuts the link. It can't
see inside the encrypted stream, so it also checks that the computer never listed the request. Seeding the keychain
from outside is not possible, because the simulator's `simctl keychain` only resets the keychain or adds certificates.

## What the desktop bench needs to provide

All of this belongs to the desktop lead (the repository `mousse-agent/mousse`, the Groups bench on
`groups-combined-249a95`).

1. `scripts/groups-bench/joint.mjs`, exporting `createJointWorld({ phone, out, log })`. It resolves to
   `{ computer, server, place, people, admin, direct, provision, invite(), approvePairing({ access }), reset(), stop() }`:
   - `computer`: `{ name, requests(), answerSystemCheck(yes), pressAdd(), decline(), setPhoneAccess(level), restart(), deadlineMs }`. `pressAdd()` does nothing when there is no sheet.
   - `computer` also needs `runs(requestId)` (how often the bot's action ran), `changeAction(requestId)` and `requestEndsMs`.
   - `server`: `bots({ groupId, channelId })`, `private({ groupId, channelId })` (`{ conversations, messages }`) and `request(requestId)` (`{ state }`, mapped to `open`, `ran`, `refused` or `ended`). All are read from the server itself.
   - `people`: `{ b, c }`, two more members on their own real clients (the bench's managed or native clients, `device.mjs`). Each has `name`, `privateConversations`, `privateSend`, `privateUnread`, `askBot` and `requests` (see the top of `steps-private.mjs` and `steps-approval.mjs`).
   - `admin`: `removeMember(who)` and `takeRight({ who, bot })`, done as the Group's owner or the bot's owner.
   - `place`: `{ group, groupId, channel, channelId, bot, botId, me }`.
   - `direct`: the computer's direct listener, on loopback.
   - `provision`: the Group, with the phone enrolled as a device of the owner's member (`addDevice`, `device.mjs:200`).
2. **The consent stand-in.** Today `desktop-main.mjs:12-16` answers every `showMessageBox` with `0`, which is Cancel. So every system confirmation is refused, and the stand-in doesn't say that it is simulated. Proposal, in the entry file only:
   - stub `systemPreferences.canPromptTouchID` to `false`;
   - answer Confirm only for `'Confirm this Group change in Mousse?'` and only when `answerSystemCheck(true)` armed it;
   - log `SIMULATED system confirmation (bench stand-in, not Touch ID)`.
   `groupConsent.ts:72-74,85-89` stays as it is.
3. **Pairing.** The bench never pairs a phone today. Proposal: `netEngine.enable`, then `netEngine.invite { kind: 'direct', way: 'lan' }` (`pairing.ts:684`), then the phone's Pair with IP through the fault proxy, then `netEngine.approve { access: { level: 'full' } }` (`pairing.ts:752-754,816`). The simulator shares the Mac's loopback, so no `adb reverse` is needed. `run-ios.mjs` checks with `lsof` that the phone reaches the computer only through the relay, because Bonjour (`MousseNetLanBrowser`) could otherwise lead it around the relay.
4. **macOS arm64.** These parts are Linux-only today, each with the smallest change proposed (all on `groups-combined-249a95`):
   - the platform gate, `groups-bench.mjs:40`: allow darwin arm64;
   - the Rust target, `builds.mjs:171`: `aarch64-apple-darwin`;
   - the openssl path, `server.mjs:39`: macOS's `/usr/bin/openssl` is LibreSSL, so take openssl@3 from an env variable;
   - `setpriv --pdeathsig`, `lib.mjs:98`: a perl watchdog that kills the process group;
   - `flock`, `lib.mjs:219`: `perl -MFcntl=:flock`;
   - the abstract socket, `lib.mjs:207` (emulator turns only): a socket file, or one simulator per run;
   - the `/proc` reads, `lib.mjs:151,165,183-185`: `lsof`;
   - the prerequisite checks, `run.mjs:27-36`: an iOS variant;
   - the KDE keyring, `keyring.mjs`, and `--password-store`/D-Bus, `desktop.mjs:42,54`: a throwaway keychain from `security create-keychain`;
   - the Electron path, `desktop.mjs:8`: `Electron.app/Contents/MacOS/Electron`;
   - `--ozone-platform=headless`, `desktop.mjs:91,112`: macOS shows a real window, which consent needs anyway (`window.isFocused()`);
   - the Android build parts, `builds.mjs:228-254`: an iOS build part.
   Already portable: `plus.mjs` and `relay.mjs`, plain Node on 127.0.0.1. The "networking helper" is mousse-net's debug `mousse-helper` (`builds.mjs:210-226`); the bench uses no netns, iptables or tc.

## Blockers

| Blocker | Owner |
| --- | --- |
| The approval scenarios can't pass yet. `groups.requests.*` is still a draft in mousse-spaces (`crates/mousse-spaces-client/src/groups/requests.rs:1-3`, at both `7816f08c…` and `ee24307d…`: "not activated … until verified"), and so are the owner-runtime modules the bot's computer runs actions through (`owner_stream.rs`, `owner_ops.rs`) | mousse-spaces / Rust thread |
| `people`, `admin`, `server.private`/`request`, and `computer.runs`/`changeAction`: nothing in the bench provides them yet. The nearest are the managed and native clients (`device.mjs:200` `addDevice`) and `letIn` (`groups.pending.decide`) | desktop lead |
| Whether Android's accessibility tree names WebView form fields: `typeInto` falls back to the fields' order on Pair with IP | first Android run |
| Compile and run the Swift driver and `IosPhone` on a Mac for the first time | whoever gets a Mac runner; nothing of it was compiled here |
| `joint.mjs`, the consent stand-in, pairing and the darwin support listed above | desktop lead |
| A mousse-spaces pin that compiles: `7816f08c…` doesn't, and the candidate needs `Cargo.lock` changes | Rust thread |
| Plus Groups on the phone (needed by the release evidence "direct and Plus") | Rust thread |
| Whether `xcrun simctl` and XCUITest are fast enough with the app's animations: XCUITest waits for an idle app, and Reduce Motion is turned on as a mitigation | first Mac run |

**Plus Groups.** This is still the case at `f590db5c`, whose pin is mousse-spaces `7816f08c…`, and the candidate
`ee24307d…` has the same code:
- `node()` (`crates/mousse-spaces-client/src/groups/hosted.rs:335-354`) takes `https://localhost:PORT` only in a debug build with `hosted_roots` set.
- `set_hosted_roots` (`profile.rs:1141`) is ignored in a release build.
- The phone never calls it: `native/mousse-phone-net/src/spaces.rs:1121,1357` call `Profile::open_hosted` and nothing else.

The smallest debug-only change: right after `Profile::open_hosted` at those two places, under `#[cfg(debug_assertions)]`,
read `<root>/test-hosted-root.der` if it exists and pass it to `set_hosted_roots`. Then build the iOS library with
`PROFILE=debug` for that run (`build-rust-ios.sh:15` defaults to release). A release build ignores the file twice.

## Time per run on `macos-15` (estimate, not measured)

Measured, from the `ios` job of CI on main at 8cf30c6c: 14 minutes in all. The Rust build took 8 minutes, the app build 1
minute, and the simulator check 3.5 minutes. Added by this job, estimated: the driver build 1–2 minutes, the desktop app
and the bench's server and helper builds 10–20 minutes uncached, and about 1–3 minutes per scenario (12 without expiry),
plus 11 minutes for expiry. That comes to about 45–70 minutes uncached and 30–45 cached. The job's time limit is 120
minutes.

What can be cached or reused:
- the Cargo registry and target for the phone crate, as `ci.yml` does;
- the bench's build store (`.mousse-dev/groups-bench/builds`, `builds.mjs:12-23`), keyed by its pins;
- npm caches.

The `ios-simulator-app` artifact of a `ci.yml` run could replace the app build, but downloading it from another run
needs `actions: read` in addition to `contents: read`.
