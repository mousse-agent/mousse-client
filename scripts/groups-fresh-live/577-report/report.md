## Verification report: after a restart, the chat asks for its messages first (#577, head 2d2c46ba)

**Emulator only, no physical device.** Measured on a GitHub-hosted Android emulator against a private Groups server on the same runner's LAN.

**In short:** `groups.open` asked before the details reads in 0 of 6 rounds before and 6 of 6 after. Median newest message 1067 → 755 ms; Send enabled 617 → 755 ms; saved messages 268 → 189 ms.

**Result:** the order holds on this main (with #589 and #591): after a restart, with #general's details saved, the chat asks `groups.open` before `groups.info` and `groups.channels.info` in 6 of 6 rounds (before: 0 of 6). The newest message shows sooner, median 1067 → 755 ms: before, `groups.open` answered last (median 1027 ms), now it answers with the details (436 ms). Send turns on a little later (median 617 → 755 ms): it now turns on with the newest message, not ahead of it. Saved messages show at about the same time (268 → 189 ms; ranges overlap). Failure and recovery held in all 6 "after" rounds: the message written while the app was stopped replaced the saved data, and Send was off until the live details answered.

### What was built

- **After:** #577 head `2d2c46baa18dab10cae67a7ddac29a113b64df70`, CI debug APK (`android-debug-apk`) of pull_request run [52944628414](https://github.com/mousse-agent/mousse-client/actions/runs/52944628414). That run built merge commit `319e8ba1eb8b2ad4a9fca4d886f6224592782601`, read from its own checkout log; this run checked that its tree equals the head's. APK sha256 `785e5c5166c76a8bca8069dbd1eb4d901457fb3906979d22f456a7ecca28e190`.
- **Before:** main at `3aba4bf446e209ab966f2e444b44b51c1f90ae61` (the head's base), CI debug APK of push run [52944549132](https://github.com/mousse-agent/mousse-client/actions/runs/52944549132), attempt 2 (its Android job was cancelled when main moved on, and only that job was re-run on GitHub for this check; no local build). APK sha256 `b319b23034ddd2bed46976a132a3bba740e52f429dccb73aa5591df55063063f`. The two differ only by #577: `src/ui/groups/ChannelScreen.tsx`, its tests and the changelog.
- **Build type:** debug APKs built by CI. No APK was built for this check.
- **Emulator:** GitHub-hosted ubuntu-24.04 runner with KVM, `system-images;android-35;google_apis;x86_64` (Android 15), pixel_6 profile, 4 GB, 3 cores. One boot for the whole run, both APKs in turn.
- **Groups server:** open-source mousse-spaces `148c0d6b456e…`, the revision the app pins, on the runner's private address.
- **Run:** https://github.com/mousse-agent/mousse-client/actions/runs/52944767057. `timing.json` (every measured round) is in this run's workflow artifact.

### Steps

1. The same made-up Group as #564's check: "Harbour Bakery", 100 numbered messages and a welcome in #general, Kit, three channels.
2. Each block: uninstall, install that block's APK fresh, join by a new link as Jo (Mina approves), and open #general once and close it so its details and messages are saved. At the end, Jo leaves and the app is uninstalled.
3. Blocks in this order, each a fresh install and join of one APK: 1. before (restart rounds; members Mina, Jo, Kit); 2. after577 (restart rounds; members Jo, Mina, Kit); 3. before (restart rounds; members Mina, Jo, Kit); 4. after577 (restart rounds; members Jo, Mina, Kit).
4. Each restart block: one warm-up round (not counted; filmed for the GIF in the first block of each APK), then 3 measured rounds. A round: force-stop the app (`am force-stop`, a real process restart); while it is stopped Mina writes "Live check #N ok" in #general; start the app at the Groups list, wait 3 s; tap "Open #general" and measure; back.

### How each point was detected

- **Clock:** the app page's own clock (`performance.now`), from the tap (`pointerdown` for adb `input tap`) to the first animation frame where the DOM shows the thing, read through the WebView's DevTools socket (a debug build's).
- **(a) Saved messages:** the timeline shows any message (checked to be before `groups.open` answered). **(b) Newest:** the timeline shows the message written while the app was stopped.
- **Send:** Send needs text, so the probe put "A draft, never sent" in the box as soon as it appeared, and timed when the Send button lost `disabled`. Never sent; cleared after each round.
- **Order and answers of the plugin calls:** timed by wrapping `Capacitor.nativePromise` on the page (operation names and times only).

### What happened (ms from the tap: median (range, n))

| Measured | Before (main) | After (#577) | Median change |
| --- | --- | --- | --- |
| (a) Saved messages shown | 268 (111–424, n=6) | 189 (127–402, n=6) | -79 |
| (b) Newest message (written while the app was stopped) shown | 1067 (746–1268, n=6) | 755 (465–1158, n=6) | -312 |
| (b) Send enabled (a draft in the box; needs live details) | 617 (401–800, n=6) | 755 (465–1158, n=6) | +138 |
| `groups.open` answered | 1027 (404–1136, n=6) | 436 (407–1126, n=6) | -591 |
| Live details answered (`groups.info` and `groups.channels.info`) | 395 (380–427, n=6) | 439 (412–1134, n=6) | +44 |

| Check | Before | After |
| --- | --- | --- |
| `groups.open` asked before `groups.info` and `groups.channels.info` | 0 of 6 | 6 of 6 |
| Saved messages shown before `groups.open` answered | 6 of 6 | 6 of 6 |
| The message written while stopped shown (saved data replaced) | 6 of 6 | 6 of 6 |
| Send off when the box first showed | 6 of 6 | 6 of 6 |
| Send enabled only after the live details answered | 6 of 6 | 6 of 6 |

### Failure and recovery (the "after" APK)

Every measured round is this check: a message was written while the app was stopped. After #577, it showed in 6 of 6 rounds; Send was off when the box showed in 6 of 6, and turned on 24–332 ms after the live details answered.

Order of the calls after the tap, each round:

- before block 1 round 1: groups.info@12 < groups.channels.info@12 < groups.open@49
- before block 1 round 2: groups.info@12 < groups.channels.info@12 < groups.open@47
- before block 1 round 3: groups.info@11 < groups.channels.info@11 < groups.open@45
- after577 block 2 round 1: groups.open@55 < groups.info@55 < groups.channels.info@55
- after577 block 2 round 2: groups.open@45 < groups.info@45 < groups.channels.info@45
- after577 block 2 round 3: groups.open@45 < groups.info@45 < groups.channels.info@45
- before block 3 round 1: groups.info@11 < groups.channels.info@11 < groups.open@48
- before block 3 round 2: groups.info@12 < groups.channels.info@12 < groups.open@55
- before block 3 round 3: groups.info@12 < groups.channels.info@12 < groups.open@54
- after577 block 4 round 1: groups.open@44 < groups.info@44 < groups.channels.info@44
- after577 block 4 round 2: groups.open@45 < groups.info@45 < groups.channels.info@45
- after577 block 4 round 3: groups.open@45 < groups.info@45 < groups.channels.info@45

### What bounds each number

- **Resolution:** one frame (about 16 ms) for DOM marks; plugin times exact in the page's clock.
- **One call at a time:** the phone answers Groups calls in turn, so asking `groups.open` first moves the newest message forward and the live details (and Send) back by about the time of the other call.
- **Network:** private server on the runner's LAN. This main keeps one connection for each Group (#580), so calls no longer each connect and sign in, and several can be in flight. A real phone over the internet would show larger numbers. Debug builds are slower than release; both APKs equally so.

### Pictures (made-up data only)

- `before-restart-open.gif`: before: #general opened from the Groups list after a restart, from the tap (filmed warm-up: screen captures slow the emulator)
- `after577-restart-open.gif`: after577: #general opened from the Groups list after a restart, from the tap (filmed warm-up: screen captures slow the emulator)
- `before-restart-open.png`: before: #general after a restart, with "Live check #1 ok" written while the app was stopped (made-up data)
- `after577-restart-open.png`: after577: #general after a restart, with "Live check #5 ok" written while the app was stopped (made-up data)
- The GIFs show what opening looks like, **not how fast it is** (filmed in a warm-up round; screen captures slow the emulator).

### What could not be checked

- Earlier #577 reports (heads 27b18e4c and 9afe7aff) measured other mains; their numbers are not comparable with these.

- No physical device, no release build, no Groups server across the internet.
- A saved-details read that hangs (the 300 ms limit) was not exercised: on disk it answered at once.
