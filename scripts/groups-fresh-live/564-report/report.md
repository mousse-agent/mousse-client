## Verification report: Group info reads before its live watch starts (#564)

**Emulator only, no physical device.** Measured on a GitHub-hosted Android emulator against a private Groups server on the same runner's LAN. Network time is small here, so a before/after difference comes mostly from the page's read waiting behind the live watch as it starts.

**Result:** on this emulator, #564 does what it says. Before, Group info and Channel info asked for the live watch about 5–40 ms after their read, while the read was still waiting (6 of 6 each). After, they asked for it only once the read had answered (6 of 6 each). Channel info from a chat became usable clearly sooner (median 1805 → 1149 ms). Group info from the Groups list gained less, and its ranges overlap heavily (median 1383 → 1251 ms). Opening #general did not change, as expected.

### What was built

- **After:** #564 head `71ae59c3d615f75082b15e01c1e1d4be8ce34e12`, CI debug APK (`android-debug-apk`) of pull_request run [52906482489](https://github.com/mousse-agent/mousse-client/actions/runs/52906482489). That run built merge commit `49b11a418a76a912e6391c9cb0eb8130d79aa588`, read from its own checkout log. The timing run checked that its tree equals the head's. APK sha256 `d16e2a9c2a268fe232da086532d57643ff7a2217647abb964e46ccf4f6e08ccb`.
- **Before:** main at `5bb168223c1067ab6f63e7b865df240f8b1e4e35` (the PR's base), CI debug APK of push run [52904088931](https://github.com/mousse-agent/mousse-client/actions/runs/52904088931). APK sha256 `01deb8103a9b73c9f3a0e9dab15d6120b1e3538f91b0902798e6a2c9c211ec26`. The two differ only by #564: `src/ui/groups/GroupSheet.tsx`, its tests and the changelog.
- **Build type:** debug APKs built by CI. No APK was built for this check.
- **Emulator:** GitHub-hosted ubuntu-24.04 runner with KVM, `system-images;android-35;google_apis;x86_64` (Android 15), pixel_6 profile, 4 GB, 3 cores, `-gpu swangle_indirect`. One boot for the whole run.
- **Groups server:** open-source mousse-spaces at the revision the app pins (`148c0d6b…`, mousse-net `dc7b0ee5…`), on the runner's private address. The other members are its native client.
- **Run:** [52919811184](https://github.com/mousse-agent/mousse-client/actions/runs/52919811184) on branch `ci/groups-564-timing` (harness from `ci/groups-539-check`).

### Steps

1. The server starts with a made-up Group, "Harbour Bakery". Mina (owner) writes 100 numbered messages and a welcome in #general. Kit (a native client) joins by link. Mina makes #orders and #deliveries and writes in each.
2. Four blocks in this order: before, after, before, after. Each block does the same for both APKs:
   - Uninstall the app and install that block's APK fresh. A debug APK signed on another runner won't install over the other one.
   - Join by a new link: "Check this server", "Trust this server" (with the screen-lock PIN), then "Ask to join" as Jo. Mina approves.
   - Mina adds Jo to #orders and #deliveries, and the app restarts at the Groups list.
   - At the end of the block, Jo leaves from the phone's own client (the call behind the app's Leave Group), and the app is uninstalled.

   Every block measured the same Group: Mina, Kit and Jo, 3 channels.
3. Each block runs one warm-up round, not counted, then 3 measured rounds. That gives n = 6 per APK. A round:
   - Tap "Group info for Harbour Bakery" on the Groups list, then go back.
   - Mina writes "Live check #N ok" in #general from the runner. Tap "Open #general".
   - In that chat, tap "Channel info for #general", then go back.
4. Before each tap, the page settles: no Groups plugin call started or ended for 2 s, and none still waiting.

### How each point was detected

- **Clock:** the app page's own clock (`performance.now`), from the tap to the first animation frame where the DOM shows the thing. The tap is the page's `pointerdown` for adb `input tap`. Read through the WebView's DevTools socket, which a debug build has. Each tap target was found first in Android's accessibility tree.
- **First usable (Group info, Channel info):** the sheet's header (`.mg-hero`) is in the DOM and the sheet's own "Loading…" is gone.
- **No "Loading…" left:** no `role=status` in the sheet starts with "Loading". This includes devices, join requests and roles.
- **Live read answered:** the page's calls to the native MousseGroups plugin were timed by wrapping `Capacitor.nativePromise` on the page. This is when the first `groups.info` started after the tap resolved, plus `groups.channels.info` for Channel info. Only operation names and times were kept.
- **#general:** "first messages" is when the timeline shows any message. "Newest message" is when it shows the "Live check #N ok" Mina wrote just before the tap.

### What happened (ms from the tap: median (range), n = 6 each)

| Measured | Before (main) | After (#564) | Median change |
| --- | --- | --- | --- |
| Group info from the Groups list: first usable | 1383 (682–2425) | 1251 (617–2074) | −132 |
| Group info: its live read answered | 1061 (636–2414) | 943 (604–1588) | −118 |
| Group info: no "Loading…" left in the sheet | 3554 (2784–3867) | 3032 (2614–3865) | −522 |
| Channel info from the chat: first usable | 1805 (1245–2367) | 1149 (607–1547) | −656 |
| Channel info: both live reads answered | 1785 (1239–2354) | 818 (605–1486) | −967 |
| #general from the Groups list: first messages shown | 77 (37–101) | 83 (39–114) | +6 |
| #general: newest message shown | 703 (658–724) | 683 (655–845) | −20 |

**Order of plugin calls after the tap:**

| | Before | After |
| --- | --- | --- |
| Group info: watch asked while its read was still waiting | 6 of 6 | 0 of 6 (asked after the read answered) |
| Channel info: watch asked while its reads were still waiting | 6 of 6 | 0 of 6 |

`plugin.watch` returns to the page within a few ms. The watch's native start continues after that, which is why the wait shows up in the reads' times, not in the watch call.

### What bounds each number

- **Resolution:** one frame (about 16 ms) for the DOM marks. Plugin times are exact in the page's clock. The adb delay before the page sees the tap is not counted; it is the same for both APKs.
- **Group info from the list:** its read was bimodal in both APKs.
  - Before: 636, 678, 692 ms, or 1430, 1867, 2414 ms.
  - After: 604, 631, 928, 958 ms, or 1502, 1588 ms.

  So after #564 it still sometimes waited behind other Groups work. That work is native and the page cannot see it (for example, the previous screen's watch closing). The settle step only waits for the page's own calls. With n = 6, this difference is within the noise.
- **Channel info** opens from a chat whose watch is still running. Before, its `groups.channels.info` waited behind the new watch every time. After, it no longer does. This is the clearest effect.
- **"No Loading… left"** is bound by `groups.devices` (Your devices). It starts after the read and takes about 2.2 s (median) in both APKs. #564 does not change it.
- **#general** is unaffected: the chat already started its watch only after loading.
- **Network:** the server is on the runner's LAN, but each Groups call still opens its own connection (TCP, TLS, WebSocket, sign-in) from an emulated phone. On a real phone over the internet, each call, and any wait behind a watch start, would take longer.
- **Build type:** debug builds are slower than release builds. Both APKs are equally so.

### Pictures (made-up data only)

- `before-group-info.gif`, `after-group-info.gif`: Group info opening from the tap, filmed with adb screen captures during each APK's first warm-up round. They show what opening looks like, **not how fast it is.** The captures slow the emulator, which is why those rounds are not counted. In the "after" one, the page's read answered at 693 ms, but the sheet only reached the screen at about 2.2 s.
- `before-group-info-loaded.png`, `after-group-info-loaded.png`: Group info once loaded.
- `before-general-open.png`, `after-general-open.png`: #general open, with the newest message.
- `before-channel-info.png`, `after-channel-info.png`: Channel info for #general, opened from the chat.
- `timing.json`: every measured round, with its marks and plugin-call times.

### What could not be checked

- No physical device, no release build, and no Groups server across the internet: only a private server on the runner's LAN.
- Mousse Plus (hosted Groups) was not used.
- Not in these numbers: the time from a finger to the page's `pointerdown`, and from the DOM frame to the pixels.
- Not caused by #564 and the same in both APKs: Group info and Channel info show "Reconnect to make changes." on this emulator (the private-server session reported itself not writable). `groups.devices` takes about 2 s on a LAN server.
