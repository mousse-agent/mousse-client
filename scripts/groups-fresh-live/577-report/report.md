## Verification report: after a restart, the chat asks for its messages first (#577, head 8db9c67d)

**Emulator only, no physical device.** Measured on a GitHub-hosted Android emulator against a private Groups server on the same runner's LAN.

**In short:** `groups.open` asked before the details reads in 0 of 6 rounds before and 6 of 6 after. Median newest message 1103 → 796 ms; Send enabled 140 → 1163 ms; saved messages 278 → 252 ms.

**Result:** the order holds on this main: after a restart, with #general's details saved, the chat asks `groups.open` before `groups.info` and `groups.channels.info` in 6 of 6 rounds (before: 0 of 6). Failure and recovery held in all 6 "after" rounds: the message written while the app was stopped replaced the saved data, and Send was off until the live details answered.

**Trade-off, larger on this main than in earlier runs:** the newest message shows a little sooner (median 1103 → 796 ms), but Send turns on about 1 s later (median 140 → 1163 ms). Before, the live details often answered within about 100 ms of the tap (4 of 6 rounds), so Send was on well before the newest message arrived. After, the details answer after `groups.open` (median 1016 ms), and Send follows them. Saved messages show at about the same time (278 → 252 ms; ranges overlap).

### What was built

- **After:** #577 head `8db9c67d5749c8e81d7a2fd90889da3b53199e10`, CI debug APK (`android-debug-apk`) of pull_request run [52954289006](https://github.com/mousse-agent/mousse-client/actions/runs/52954289006). That run built merge commit `663c04172eb7db103f74a7b8f794e6ce0c1d4c6d`, read from its own checkout log; this run checked that its tree equals the head's. APK sha256 `58174476f2c87ebe7d8e8e2b5ea9dd73ab2dadc03f05167e59ab056ef08b064c`.
- **Before:** main at `21839f011d262dfe550df8f1a4d99903ca1a7236` (the head's base), CI debug APK of push run [52945832446](https://github.com/mousse-agent/mousse-client/actions/runs/52945832446), attempt 2 (its Android job was cancelled when main moved on and was re-run on GitHub; no local build). APK sha256 `3fcf9a47f8d0d53a47078c34592cfd8f13bdf7d117b0566a4062fa4c29f4fa46`. The two differ only by #577: `src/ui/groups/ChannelScreen.tsx`, its tests and the changelog.
- **Build type:** debug APKs built by CI. No APK was built for this check.
- **Emulator:** GitHub-hosted ubuntu-24.04 runner with KVM, `system-images;android-35;google_apis;x86_64` (Android 15), pixel_6 profile, 4 GB, 3 cores. One boot for the whole run, both APKs in turn.
- **Groups server:** open-source mousse-spaces `148c0d6b456e…`, the revision the app pins, on the runner's private address.
- **Run:** https://github.com/mousse-agent/mousse-client/actions/runs/52954459519. `timing.json` (every measured round) is in this run's workflow artifact.

### Steps

1. The same made-up Group as #564's check: "Harbour Bakery", 100 numbered messages and a welcome in #general, Kit, three channels.
2. Each block: uninstall, install that block's APK fresh, join by a new link as Jo (Mina approves), and open #general once and close it so its details and messages are saved. At the end, Jo leaves and the app is uninstalled.
3. Blocks in this order, each a fresh install and join of one APK: 1. before (restart rounds; members Mina, Kit, Jo); 2. after577 (restart rounds; members Jo, Mina, Kit); 3. before (restart rounds; members Jo, Mina, Kit); 4. after577 (restart rounds; members Jo, Mina, Kit).
4. Each restart block: one warm-up round (not counted; filmed for the GIF in the first block of each APK), then 3 measured rounds. A round: force-stop the app (`am force-stop`, a real process restart); while it is stopped Mina writes "Live check #N ok" in #general; start the app at the Groups list, wait 3 s; tap "Open #general" and measure; back.

### How each point was detected

- **Clock:** the app page's own clock (`performance.now`), from the tap (`pointerdown` for adb `input tap`) to the first animation frame where the DOM shows the thing, read through the WebView's DevTools socket (a debug build's).
- **(a) Saved messages:** the timeline shows any message (checked to be before `groups.open` answered). **(b) Newest:** the timeline shows the message written while the app was stopped.
- **Send:** Send needs text, so the probe put "A draft, never sent" in the box as soon as it appeared, and timed when the Send button lost `disabled`. Never sent; cleared after each round.
- **Order and answers of the plugin calls:** timed by wrapping `Capacitor.nativePromise` on the page (operation names and times only).

### What happened (ms from the tap: median (range, n))

| Measured | Before (main) | After (#577) | Median change |
| --- | --- | --- | --- |
| (a) Saved messages shown | 278 (96–580, n=6) | 252 (171–446, n=6) | -26 |
| (b) Newest message (written while the app was stopped) shown | 1103 (787–1443, n=6) | 796 (782–871, n=6) | -307 |
| (b) Send enabled (a draft in the box; needs live details) | 140 (110–787, n=6) | 1163 (791–1368, n=6) | +1023 |
| `groups.open` answered | 1075 (432–1265, n=6) | 438 (417–816, n=6) | -637 |
| Live details answered (`groups.info` and `groups.channels.info`) | 108 (97–430, n=6) | 1016 (434–1183, n=6) | +908 |

| Check | Before | After |
| --- | --- | --- |
| `groups.open` asked before `groups.info` and `groups.channels.info` | 0 of 6 | 6 of 6 |
| Saved messages shown before `groups.open` answered | 6 of 6 | 6 of 6 |
| The message written while stopped shown (saved data replaced) | 6 of 6 | 6 of 6 |
| Send off when the box first showed | 6 of 6 | 6 of 6 |
| Send enabled only after the live details answered | 6 of 6 | 6 of 6 |

### Failure and recovery (the "after" APK)

Every measured round is this check: a message was written while the app was stopped. After #577, it showed in 6 of 6 rounds; Send was off when the box showed in 6 of 6, and turned on 129–413 ms after the live details answered.

Order of the calls after the tap, each round:

- before block 1 round 1: groups.info@12 < groups.channels.info@12 < groups.open@39
- before block 1 round 2: groups.info@14 < groups.channels.info@14 < groups.open@47
- before block 1 round 3: groups.info@12 < groups.channels.info@12 < groups.open@41
- after577 block 2 round 1: groups.open@57 < groups.info@57 < groups.channels.info@57
- after577 block 2 round 2: groups.open@59 < groups.info@59 < groups.channels.info@59
- after577 block 2 round 3: groups.open@55 < groups.info@55 < groups.channels.info@55
- before block 3 round 1: groups.info@11 < groups.channels.info@11 < groups.open@57
- before block 3 round 2: groups.info@11 < groups.channels.info@11 < groups.open@49
- before block 3 round 3: groups.info@12 < groups.channels.info@12 < groups.open@71
- after577 block 4 round 1: groups.open@58 < groups.info@58 < groups.channels.info@58
- after577 block 4 round 2: groups.open@40 < groups.info@40 < groups.channels.info@40
- after577 block 4 round 3: groups.open@55 < groups.info@55 < groups.channels.info@55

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

- Earlier #577 reports (heads 27b18e4c, 9afe7aff and 2d2c46ba) measured other mains; their numbers are not comparable with these.

- No physical device, no release build, no Groups server across the internet.
- A saved-details read that hangs (the 300 ms limit) was not exercised: on disk it answered at once.
