## Verification report: after a restart, the chat asks for its messages first (#577)

**Emulator only.** Measured on a GitHub-hosted Android emulator; no physical device. The Groups server is private and runs on the same runner's LAN.

**Result:** #577 works as described.

- **Call order:** after an app restart, with #general's details saved on disk, the chat now asks for `groups.open` before `groups.info` and `groups.channels.info` (8 of 8; before: 0 of 8).
- **Newest message:** it shows about 2.5 s sooner (median 3161 → 686 ms).
- **Saved messages:** still show at once (about 65 ms), as before.
- **Trade-off:** Send now enables about 0.6 s later (median 2641 → 3268 ms). The phone answers Groups calls one at a time, so the live details now wait behind `groups.open`.
- **Recovery check, all 8 "after" rounds:** a message written while the app was stopped replaced the saved data, and Send stayed off until the live details answered.

### What was built

- **After:** #577 head `27b18e4c2231b06605a4da1339c455bd6efe3ab9`, CI debug APK (`android-debug-apk`) of pull_request run [52907065345](https://github.com/mousse-agent/mousse-client/actions/runs/52907065345). That run built merge commit `a5301cd687a957076a5fb21f18e2782f0935b8a4` ("Merge 27b18e4c… into 5bb16822…"), read from its own checkout log. The timing run checked that its tree equals the head's. APK sha256 `2634affcb5ccac6500bb4dc5ea217fdf73f6b27a47ed9a1e06ac53c391fe4707`. The head contains main `5bb16822` and differs from it only by #577: `src/ui/groups/ChannelScreen.tsx`, its tests and the changelog.
- **Before:** main at `5bb168223c1067ab6f63e7b865df240f8b1e4e35`, CI debug APK of push run [52904088931](https://github.com/mousse-agent/mousse-client/actions/runs/52904088931). This is the same "before" APK as for #564. APK sha256 `01deb8103a9b73c9f3a0e9dab15d6120b1e3538f91b0902798e6a2c9c211ec26`.
- **Build type:** debug APKs built by CI. No APK was built for this check.
- **Emulator:** GitHub-hosted ubuntu-24.04 runner with KVM, `system-images;android-35;google_apis;x86_64` (Android 15), pixel_6 profile, 4 GB, 3 cores. One boot for the whole run.
- **Groups server:** open-source mousse-spaces at the revision the app pins (`148c0d6b…`), on the runner's private address.
- **Run:** [52926547507](https://github.com/mousse-agent/mousse-client/actions/runs/52926547507) on branch `ci/groups-564-timing`, the same harness and conditions as #564's report.

### Steps

1. The server starts with the same made-up Group, "Harbour Bakery". Mina (owner) writes 100 numbered messages and a welcome in #general. Kit joins. There are three channels.
2. Four blocks in this order: before, after, before, after. Each block does the same for both APKs:
   - Uninstall the app, install that block's APK fresh, and join by a new link as Jo (Mina approves).
   - Open #general once and close it, so its details and messages are saved.
   - At the end of the block, Jo leaves the Group and the app is uninstalled.

   Every block measured the same Group: Mina, Kit, Jo.
3. Each block runs one warm-up round, not counted (filmed for the GIF in the first block of each APK), then 4 measured rounds. That gives n = 8 per APK. A round:
   - Force-stop the app (`am force-stop`, a real process restart).
   - While the app is stopped, Mina writes "Live check #N ok" in #general from the runner.
   - Start the app. It opens at the Groups list; wait 3 s.
   - Tap "Open #general" and measure, then go back.

### How each point was detected

- **Clock:** the app page's own clock (`performance.now`), from the tap to the first animation frame where the DOM shows the thing. The tap is the page's `pointerdown` for adb `input tap`. Read through the WebView's DevTools socket, which a debug build has.
- **(a) First usable:** the timeline shows any message. In every round this came before `groups.open` answered, so these were the saved messages.
- **(b) Newest message:** the timeline shows the "Live check #N ok" written while the app was stopped.
- **(b) Send enabled:** Send needs text, so the probe put "A draft, never sent" in the box as soon as it appeared. It then timed when the Send button lost `disabled`. The draft was never sent and was cleared after each round.
- **Order and answer times of the plugin calls:** the page's calls to the native MousseGroups plugin were timed by wrapping `Capacitor.nativePromise` on the page. Only operation names and times were kept.

### What happened (ms from the tap: median (range), n = 8 each)

| Measured | Before (main) | After (#577) | Median change |
| --- | --- | --- | --- |
| (a) Saved messages shown | 72 (64–130) | 63 (54–270) | −9 |
| (b) Newest message shown | 3161 (2664–3443) | 686 (625–854) | −2475 |
| (b) Send enabled | 2641 (2141–2748) | 3268 (2819–3446) | +627 |
| `groups.open` answered | 3152 (2654–3430) | 661 (609–824) | −2491 |
| Live details answered (`groups.info` and `groups.channels.info`) | 2632 (2132–2730) | 3258 (2800–3441) | +626 |

| Check | Before | After |
| --- | --- | --- |
| `groups.open` asked before `groups.info` and `groups.channels.info` | 0 of 8 | 8 of 8 |
| Saved messages shown before `groups.open` answered | 8 of 8 | 8 of 8 |
| The message written while the app was stopped shown (saved data replaced) | 8 of 8 | 8 of 8 |
| Send off when first seen | 8 of 8 | 8 of 8 |
| Send enabled only after the live details answered | 8 of 8 | 8 of 8 |

**Order of the calls after the tap:**

- **Before (every round):** `groups.info` and `groups.channels.info` at about 9 ms, then `groups.open` at about 30 ms.
- **After (every round):** `groups.open` first at about 28 ms, then the two details reads in the same millisecond.

After #577 the details read waits up to 300 ms for the saved details. On this emulator they were found within about 20 ms. Each round's order is in `timing.json`.

### Failure and recovery (the "after" APK)

Every measured round was this check, because each time Mina wrote a new message while the app was stopped. In all 8 "after" rounds:

- the saved messages showed first;
- the new message replaced the saved data, 625–854 ms after the tap;
- Send was off when the box first appeared, and enabled only 5–19 ms after the live details answered (2819–3446 ms).

### What bounds each number

- **Resolution:** one frame (about 16 ms) for the DOM marks. Plugin times are exact in the page's clock. The adb delay before the page sees the tap is not counted.
- **Total time is about the same:** from tap to both live reads answered, about 3.3 s either way. #577 changes which answer comes first, not the total. That fits a phone that answers one Groups call at a time.
- **The 2.5 s gain and the 0.6 s Send delay are the same reordering.** The details read takes most of that time: about 2.1–2.7 s right after a restart, against about 0.6 s for `groups.open`. A real phone over the internet would show larger absolute numbers.
- **Network:** the server is on the runner's LAN, so network time is small. Each Groups call still opens its own connection from an emulated phone.
- **Build type:** debug builds are slower than release builds. Both APKs are equally so.

### Pictures (made-up data only)

- `before-restart-open.gif`, `after-restart-open.gif`: #general opened from the Groups list after a restart, from the tap. Filmed with adb screen captures in each APK's first warm-up round. They show what opening looks like, not how fast it is; the captures slow the emulator.
- `before-restart-open.png`, `after-restart-open.png`: #general once loaded after a restart. The newest message is below the visible part. The DOM shows it was there (see the timings), but this picture does not.

### What could not be checked

- No physical device, no release build, and no Groups server across the internet.
- Hanging saved-details reads (the 300 ms limit) were not tested on the emulator; on disk they answered at once.
- Not in these numbers: the time from a finger to `pointerdown`, and from the DOM frame to the pixels.
- **Seen in both APKs, not caused by #577 (to file separately):**
  - In both pictures, the Groups list (the "orders" row) shows through the bottom of the chat, and the chat stops a few messages above the newest.
  - #general says "Can't check who can read this right now." on this emulator.
