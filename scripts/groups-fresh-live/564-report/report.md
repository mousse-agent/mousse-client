## Verification report: Group info reads before its live watch starts (#564, head 931c67b7)

**Emulator only, no physical device.** Measured on a GitHub-hosted Android emulator against a private Groups server on the same runner's LAN. Network time is small, so a before/after difference comes mostly from the page's read waiting behind the live watch as it starts.

**In short:** the watch was asked while the read still waited in 6 of 6 Group info rounds before and 0 of 6 after; for Channel info, 3 of 6 before and 0 of 6 after. Median first usable: Group info 446 → 478 ms, Channel info 655 → 579 ms, #general first messages 53 → 86 ms.

**Result:** #564 still does what it says on this main: Group info no longer asks for its live watch while its read waits (6 of 6 rounds before, 0 of 6 after), and Channel info neither (3 of 6 before, 0 of 6 after). The time gain measured on the earlier head (71ae59c3, base 5bb16822: Group info 1383 → 1251 ms, Channel info 1805 → 1149 ms) is mostly gone here. This main includes #580, one connection per Group, and Groups calls now answer in about 0.4 s and overlap, so the read hardly waits behind the watch: Group info first usable 446 → 478 ms, Channel info 655 → 579 ms, with overlapping ranges. "No Loading… left" fell 1919 → 964 ms (median), but its ranges are wide (861–4029 and 687–3288 ms, bound by Your devices), so that is not shown to be a real change.

### What was built

- **After:** #564 head `931c67b701f68dda5f2f504b02c0cb1e6f9a9512`, CI debug APK (`android-debug-apk`) of pull_request run [52926314608](https://github.com/mousse-agent/mousse-client/actions/runs/52926314608). That run built merge commit `c09f824e291533323abf0166152de518f295e1c9`, read from its own checkout log; this run checked that its tree equals the head's. APK sha256 `521433a933e1c658559aa49bb4281f20e9ba2f3cbe36baf28002f6c6ce578c8b`.
- **Before:** main at `7bfbe743d13353b978b3b84452c4a1b8b3adcc34` (the head's base), CI debug APK of push run [52923040509](https://github.com/mousse-agent/mousse-client/actions/runs/52923040509). APK sha256 `ea64d658d0bea39a84f7fcb61c06be370ffd8e831ec6e5464bb82fa39007d1f0`. The two differ only by #564: `src/ui/groups/GroupSheet.tsx`, its tests and the changelog.
- **Build type:** debug APKs built by CI. No APK was built for this check.
- **Emulator:** GitHub-hosted ubuntu-24.04 runner with KVM, `system-images;android-35;google_apis;x86_64` (Android 15), pixel_6 profile, 4 GB, 3 cores. One boot for the whole run, shared with the other pull request's check (three APKs in turn).
- **Groups server:** open-source mousse-spaces `148c0d6b456e…`, the revision the app pins, on the runner's private address.
- **Run:** https://github.com/mousse-agent/mousse-client/actions/runs/52932795644. `timing.json` (every measured round) is in this run's workflow artifact.

### Steps

1. The server starts with a made-up Group, "Harbour Bakery". Mina (owner) writes 100 numbered messages and a welcome in #general. Kit (a native client) joins by link. Mina makes #orders and #deliveries.
2. Each block: uninstall the app and install that block's APK fresh (a debug APK signed on another runner won't install over another). Join by a new link as Jo ("Check this server", "Trust this server" with the screen-lock PIN, "Ask to join"; Mina approves). Mina adds Jo to #orders and #deliveries; the app restarts at the Groups list. At the end, Jo leaves from the phone's own client and the app is uninstalled, so every block measures the same Group.
3. Blocks in this order, each a fresh install and join of one APK: 1. before (Group info rounds; members Mina, Kit, Jo); 2. after564 (Group info rounds; members Mina, Kit, Jo); 3. before (restart rounds; members Mina, Kit, Jo); 4. after577 (restart rounds; members Mina, Jo, Kit); 5. before (Group info rounds; members Mina, Jo, Kit); 6. after564 (Group info rounds; members Mina, Kit, Jo); 7. before (restart rounds; members Mina, Jo, Kit); 8. after577 (restart rounds; members Mina, Jo, Kit).
4. Each Group info block: one warm-up round (not counted; filmed for the GIF in the first block of each APK), then 3 measured rounds. A round: tap "Group info for Harbour Bakery" on the Groups list, back; Mina writes "Live check #N ok" in #general, tap "Open #general"; in that chat tap "Channel info for #general", back. Before each tap the page settles: no Groups plugin call started or ended for 2 s, none waiting.

### How each point was detected

- **Clock:** the app page's own clock (`performance.now`), from the tap (the page's `pointerdown` for adb `input tap`) to the first animation frame where the DOM shows the thing, read through the WebView's DevTools socket (a debug build's).
- **First usable:** the sheet's header (`.mg-hero`) is in the DOM and the sheet's own "Loading…" is gone. **No "Loading…" left:** no `role=status` in the sheet starts with "Loading".
- **Live read answered, and the watch order:** the page's calls to the native MousseGroups plugin, timed by wrapping `Capacitor.nativePromise` on the page (operation names and times only).
- **#general:** first messages = any message in the timeline; newest = the "Live check #N ok" written just before the tap.

### What happened (ms from the tap: median (range, n))

| Measured | Before (main) | After (#564) | Median change |
| --- | --- | --- | --- |
| Group info from the Groups list: first usable (hero, members or settings shown, top "Loading…" gone) | 446 (393–1297, n=6) | 478 (388–1261, n=6) | +32 |
| Group info: its live read answered (`groups.info` resolved on the page) | 390 (85–407, n=6) | 391 (91–440, n=6) | +1 |
| Group info: no "Loading…" left anywhere in the sheet (roles, devices, join requests too) | 1919 (861–4029, n=6) | 964 (687–3288, n=6) | -955 |
| Channel info from the chat: first usable | 655 (535–1458, n=6) | 579 (555–664, n=6) | -76 |
| Channel info: both live reads answered (`groups.info` and `groups.channels.info`) | 628 (523–1448, n=6) | 571 (546–656, n=6) | -57 |
| #general from the Groups list: first messages shown | 53 (34–88, n=6) | 86 (35–93, n=6) | +33 |
| #general: the newest message (written just before the tap) shown | 141 (106–161, n=6) | 140 (119–154, n=6) | -1 |

| Watch order after the tap | Before | After |
| --- | --- | --- |
| Group info: watch asked while its read was still waiting | 6 of 6 | 0 of 6 |
| Channel info: watch asked while its reads were still waiting | 3 of 6 | 0 of 6 |

`plugin.watch` returns to the page within a few ms; the watch's native start goes on after that, so a wait shows in the reads' times, not in the watch call.

### What bounds each number

- **Resolution:** one frame (about 16 ms) for DOM marks; plugin times are exact in the page's clock. The adb delay before the page sees the tap is not counted (the same for both).
- **Native work the page cannot see:** the settle step waits only for the page's own calls; Groups work still running natively (for example a watch closing) can still delay a read.
- **"No Loading… left"** is bound by `groups.devices` (Your devices), which starts after the read and is not changed by #564.
- **Network:** private server on the runner's LAN. Since #580 (in this main) the phone keeps one connection for each Group while the app is in front, so calls no longer each connect and sign in, and several can be in flight. A real phone over the internet would show larger numbers. Debug builds are slower than release builds; both APKs equally so.

### Pictures (made-up data only)

- `before-group-info.gif`: before: Group info opening from the tap, 4 screen captures, each shown as long as it was on screen
- `after564-group-info.gif`: after564: Group info opening from the tap, 3 screen captures, each shown as long as it was on screen
- `before-group-info-loaded.png`: before: Group info loaded, opened from the Groups list
- `before-general-open.png`: before: #general open, with "Live check #1 ok" (made-up data)
- `before-channel-info.png`: before: Channel info for #general, opened from the chat
- `after564-group-info-loaded.png`: after564: Group info loaded, opened from the Groups list
- `after564-general-open.png`: after564: #general open, with "Live check #5 ok" (made-up data)
- `after564-channel-info.png`: after564: Channel info for #general, opened from the chat
- The GIFs show what opening looks like, **not how fast it is**: they are filmed with adb screen captures in a warm-up round, which slows the emulator (that round is not counted).

### What could not be checked

- Seen in both APKs, not caused by this pull request (to file separately): in the chat pictures the Groups list (the "orders" row) shows through the bottom of the chat, which stops a few messages above the newest. The newest message is confirmed by the DOM (see the timings), not by these pictures.
- The earlier report (head 71ae59c3, base 5bb16822) measured the same rounds before #580; its numbers are not comparable with these.

- No physical device, no release build, no Groups server across the internet; Mousse Plus not used.
- The time from a finger to `pointerdown`, and from the DOM frame to the pixels, is not in these numbers.
