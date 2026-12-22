# Agents

- A PR that changes UI or behaviour publishes a `verification-report` pull request artifact from a real build, tied to the tested commit, and merges only when that report names the current head. Follow "Verification report" in `docs/team-workflow.md`.
- Issues, PRs and comments follow "Writing PRs and issues" in `docs/team-workflow.md`.

## This repository

The Mousse phone app: React and TypeScript built with Vite and packaged with Capacitor for Android and iOS. It connects to a Mousse daemon directly or through Mousse Plus.

- Check with `npm run typecheck` and `npm test`; build the web bundle with `npm run build` and sync native projects with `npm run cap:sync`.
- Connections follow `docs/connection.md` on every screen that talks to a computer: keep what is on screen through a dropped link, retry quietly for about 45 seconds, queue sends in the outbox with an idempotency key (other actions fail at once while it is down, never replayed later), and show only real failures, calmly, with `ConnectionNotice`. Use the store's shared layer for this instead of screen-local banners, reloads or retries.
- The desktop app lives in `../mousse` and the hosted service in `../mousse-plus`. The phone app follows the desktop app's design language and must keep the shared protocol test vectors in step with both.
- Keep Rust builds small and bounded across worktrees: pass `CARGO_INCREMENTAL=0` for one-shot test or review builds, and pass `ABIS=arm64-v8a` (or `x86_64`) to `scripts/build-rust-android.sh` for local Android builds so it doesn't build both ABIs. Pass `CARGO_TARGET_DIR` only to `scripts/build-rust-android.sh`, not globally (`scripts/build-rust-ios.sh` hardcodes `target/`). Never share a build folder between worktrees (`build.build-dir`, `CARGO_BUILD_BUILD_DIR` or `CARGO_TARGET_DIR`): Cargo treats two worktrees of one repository as the same build, so one can silently run the other's code. Cap `build.jobs` in `~/.cargo/config.toml`.

## Team workflow

- For authorized implementation or resuming implementation, read and follow `.agents/skills/work/SKILL.md` before editing. Discussion, planning, reviews, and diagnosis alone do not authorize implementation or GitHub writes.
- Only when explicitly asked to end the session, read and follow `.agents/skills/end-session/SKILL.md`.
- Both skills share `docs/team-workflow.md`. Track meaningful work intended for the shared codebase; reuse existing issues/PRs and record material decisions and handoffs. Local PR testing, temporary integrations, and experiments do not create issues, PRs, or pushed checkpoints unless explicitly requested.
- If your client does not discover `.agents/skills` automatically, read the paths above directly. For small, low-risk documentation and communication-guidance changes, review the diff and merge promptly without asking again, subject to GitHub requirements. Other changes need task-specific merge authorization.
