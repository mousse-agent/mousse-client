## Verification report: after a restart, the chat asks for its messages first (#577, head 9afe7aff)

**Emulator only, no physical device.** Measured on a GitHub-hosted Android emulator against a private Groups server on the same runner's LAN.

**In short:** `groups.open` asked before the details reads in 0 of 6 rounds before and 6 of 6 after. Median newest message 694 → 693 ms; Send enabled 673 → 727 ms; saved messages 341 → 153 ms.

**Result:** #577 does what it says on this main: after a restart, with #general's details saved, the chat asks `groups.open` before `groups.info` and `groups.channels.info` (6 of 6 rounds; before, 0 of 6). Saved messages show sooner (median 341 → 153 ms): before, they mostly appeared only once the live details answered. The newest message shows at the same time (694 → 693 ms), and Send turns on slightly later (673 → 727 ms; ranges overlap). Failure and recovery held in all 6 "after" rounds: the message written while the app was stopped replaced the saved data, and Send stayed off until the live details answered. This main includes #580 (one connection per Group), so calls answer in about 0.4 s and overlap; the 2.5 s gain measured on the earlier head (27b18e4c, base 5bb16822) does not apply here.

### What was built

- **After:** #577 head `9afe7affb68ebaab8989953c7306ec20d7c536ea`, CI debug APK (`android-debug-apk`) of pull_request run [52926650274](https://github.com/mousse-agent/mousse-client/actions/runs/52926650274). That run built merge commit `02b686ffaae76860172e57adfe14dfa393d50eb7`, read from its own checkout log; this run checked that its tree equals the head's. APK sha256 `27eb488efab9d44e430d39a0a6dc551f7a84a81c86437dc18ae08115ccee7268`.
- **Before:** main at `7bfbe743d13353b978b3b84452c4a1b8b3adcc34` (the head's base), CI debug APK of push run [52923040509](https://github.com/mousse-agent/mousse-client/actions/runs/52923040509). APK sha256 `ea64d658d0bea39a84f7fcb61c06be370ffd8e831ec6e5464bb82fa39007d1f0`. The two differ only by #577: `src/ui/groups/ChannelScreen.tsx`, its tests and the changelog.
- **Build type:** debug APKs built by CI. No APK was built for this check.
- **Emulator:** GitHub-hosted ubuntu-24.04 runner with KVM, `system-images;android-35;google_apis;x86_64` (Android 15), pixel_6 profile, 4 GB, 3 cores. One boot for the whole run, shared with the other pull request's check (three APKs in turn).
- **Groups server:** open-source mousse-spaces `148c0d6b456e…`, the revision the app pins, on the runner's private address.
- **Run:** https://github.com/mousse-agent/mousse-client/actions/runs/52932795644. `timing.json` (every measured round) is in this run's workflow artifact.

### Steps

1. The same made-up Group as #564's check: "Harbour Bakery", 100 numbered messages and a welcome in #general, Kit, three channels.
2. Each block: uninstall, install that block's APK fresh, join by a new link as Jo (Mina approves), and open #general once and close it so its details and messages are saved. At the end, Jo leaves and the app is uninstalled.
3. Blocks in this order, each a fresh install and join of one APK: 1. before (Group info rounds; members Mina, Kit, Jo); 2. after564 (Group info rounds; members Mina, Kit, Jo); 3. before (restart rounds; members Mina, Kit, Jo); 4. after577 (restart rounds; members Mina, Jo, Kit); 5. before (Group info rounds; members Mina, Jo, Kit); 6. after564 (Group info rounds; members Mina, Kit, Jo); 7. before (restart rounds; members Mina, Jo, Kit); 8. after577 (restart rounds; members Mina, Jo, Kit).
4. Each restart block: one warm-up round (not counted; filmed for the GIF in the first block of each APK), then 3 measured rounds. A round: force-stop the app (`am force-stop`, a real process restart); while it is stopped Mina writes "Live check #N ok" in #general; start the app at the Groups list, wait 3 s; tap "Open #general" and measure; back.

### How each point was detected

- **Clock:** the app page's own clock (`performance.now`), from the tap (`pointerdown` for adb `input tap`) to the first animation frame where the DOM shows the thing, read through the WebView's DevTools socket (a debug build's).
- **(a) Saved messages:** the timeline shows any message (checked to be before `groups.open` answered). **(b) Newest:** the timeline shows the message written while the app was stopped.
- **Send:** Send needs text, so the probe put "A draft, never sent" in the box as soon as it appeared, and timed when the Send button lost `disabled`. Never sent; cleared after each round.
- **Order and answers of the plugin calls:** timed by wrapping `Capacitor.nativePromise` on the page (operation names and times only).

### What happened (ms from the tap: median (range, n))

| Measured | Before (main) | After (#577) | Median change |
| --- | --- | --- | --- |
| (a) Saved messages shown | 341 (124–388, n=6) | 153 (99–420, n=6) | -188 |
| (b) Newest message (written while the app was stopped) shown | 694 (389–1052, n=6) | 693 (166–726, n=6) | -1 |
| (b) Send enabled (a draft in the box; needs live details) | 673 (389–702, n=6) | 727 (650–1277, n=6) | +54 |
| `groups.open` answered | 377 (343–1018, n=6) | 359 (108–421, n=6) | -18 |
| Live details answered (`groups.info` and `groups.channels.info`) | 364 (327–376, n=6) | 560 (362–1115, n=6) | +196 |

| Check | Before | After |
| --- | --- | --- |
| `groups.open` asked before `groups.info` and `groups.channels.info` | 0 of 6 | 6 of 6 |
| Saved messages shown before `groups.open` answered | 5 of 6 | 5 of 6 |
| The message written while stopped shown (saved data replaced) | 6 of 6 | 6 of 6 |
| Send off when the box first showed | 6 of 6 | 6 of 6 |
| Send enabled only after the live details answered | 6 of 6 | 6 of 6 |

### Failure and recovery (the "after" APK)

Every measured round is this check: a message was written while the app was stopped. After #577, it showed in 6 of 6 rounds; Send was off when the box showed in 6 of 6, and turned on 28–366 ms after the live details answered.

Order of the calls after the tap, each round:

- before block 3 round 1: groups.info@12 < groups.channels.info@12 < groups.open@62
- before block 3 round 2: groups.info@11 < groups.channels.info@12 < groups.open@47
- before block 3 round 3: groups.info@14 < groups.channels.info@14 < groups.open@60
- after577 block 4 round 1: groups.open@40 < groups.info@40 < groups.channels.info@40
- after577 block 4 round 2: groups.open@64 < groups.info@64 < groups.channels.info@64
- after577 block 4 round 3: groups.open@45 < groups.info@45 < groups.channels.info@45
- before block 7 round 1: groups.info@18 < groups.channels.info@18 < groups.open@60
- before block 7 round 2: groups.info@13 < groups.channels.info@13 < groups.open@48
- before block 7 round 3: groups.info@13 < groups.channels.info@13 < groups.open@51
- after577 block 8 round 1: groups.open@42 < groups.info@42 < groups.channels.info@42
- after577 block 8 round 2: groups.open@35 < groups.info@35 < groups.channels.info@35
- after577 block 8 round 3: groups.open@48 < groups.info@48 < groups.channels.info@48

### What bounds each number

- **Resolution:** one frame (about 16 ms) for DOM marks; plugin times exact in the page's clock.
- **One call at a time:** the phone answers Groups calls in turn, so asking `groups.open` first moves the newest message forward and the live details (and Send) back by about the time of the other call.
- **Network:** private server on the runner's LAN. Since #580 (in this main) the phone keeps one connection for each Group while the app is in front, so calls no longer each connect and sign in, and several can be in flight. A real phone over the internet would show larger numbers. Debug builds are slower than release builds; both APKs equally so.

### Pictures (made-up data only)

- `before-restart-open.gif`: before: #general opened from the Groups list after a restart, from the tap (filmed warm-up: screen captures slow the emulator)
- `after577-restart-open.gif`: after577: #general opened from the Groups list after a restart, from the tap (filmed warm-up: screen captures slow the emulator)
- `before-restart-open.png`: before: #general after a restart, with "Live check #9 ok" written while the app was stopped (made-up data)
- `after577-restart-open.png`: after577: #general after a restart, with "Live check #13 ok" written while the app was stopped (made-up data)
- The GIFs show what opening looks like, **not how fast it is** (filmed in a warm-up round; screen captures slow the emulator).

### What could not be checked

- Seen in both APKs, not caused by this pull request (to file separately): in the chat pictures the Groups list (the "orders" row) shows through the bottom of the chat, which stops a few messages above the newest. The newest message is confirmed by the DOM (see the timings), not by these pictures.
- The earlier report (head 27b18e4c, base 5bb16822) measured before #580; its numbers are not comparable with these.

- No physical device, no release build, no Groups server across the internet.
- A saved-details read that hangs (the 300 ms limit) was not exercised: on disk it answered at once.
