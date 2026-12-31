# The Groups list shows through the bottom of a Group chat (emulator)

**Seen:** with #general open, a band above the message box shows the Groups list behind the chat (the "orders" row with
its unread badge and info button) instead of the chat's own messages. The chat's last visible message line is cut by it.

**Where:** every chat picture taken by the timing harness on `ci/groups-564-timing`, in every APK tried. It is not caused
by #564 or #577:
- run 52926547507: `before-restart-open.png` (main 5bb16822) and `after-restart-open.png` (#577 at 27b18e4c);
- run 52932795644: `before-restart-open.png` (main 7bfbe743) and `after577-restart-open.png` (#577 at 9afe7aff);
  the same in the #564 pictures `*-general-open.png` of that run (artifact `groups-564-verification-931c67b7`).

**How it was reached:** Groups list → "Open #general" (the chat opens as a dialog over the list), and in the restart
rounds after `am force-stop` and a fresh start. Android's accessibility tree also still listed the list's rows while Group
info was open over it (run 52919811184, `*-group-info-loaded.txt`).

**Not known:** whether it happens on a physical phone. Only a GitHub-hosted emulator was used (Android 15 google_apis
x86_64, `-gpu swangle_indirect`), which may composite the WebView differently. Check on a real phone first; if it is
there too, the chat's dialog (or its timeline's height) does not cover the screen down to the message box.

Made-up data only. Emulator only; no physical device was checked.
