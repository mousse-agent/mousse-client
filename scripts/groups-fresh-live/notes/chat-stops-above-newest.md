# A Group chat opens a few messages above the newest (emulator)

**Seen:** when #general opens, the newest messages are not on screen: the last visible line is a few messages above the
newest one, cut off. The newest message is in the page all the same (the harness found it in the chat's DOM in every
round, e.g. "Live check #N ok"), so this is about what shows, not what was loaded.

**Where:** the same pictures as "The Groups list shows through the bottom of a Group chat", in every APK tried (main
5bb16822 and 7bfbe743, #564 at 931c67b7, #577 at 27b18e4c and 9afe7aff). Not caused by #564 or #577.

**Possibly the same fault:** the cut-off line is exactly where the Groups list starts to show through. The timeline may
scroll to its end correctly while its bottom part is hidden behind the list layer. If so, fixing that one fixes this.
If not (the timeline really stops early), it is a scroll-to-newest problem on open.

**Not known:** whether it happens on a physical phone (only a GitHub-hosted emulator was used).

Made-up data only. Emulator only; no physical device was checked.
