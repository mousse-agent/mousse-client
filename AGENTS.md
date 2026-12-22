# Agents

- Delegate to subagents only for substantial tasks; handle small changes directly on the main thread.
- Exploration and codebase discovery may be delegated to a dedicated explorer subagent.
- Always use `rg` (ripgrep) for content search, never `grep`.
- While working, default to focused tests for the changed behavior and directly affected areas. Before opening a PR for a code change, run the full test suite locally (`npm test`) and open the PR only when it passes; hosted CI (`.github/workflows/ci.yml`) runs basic checks on pull requests, but the local run stays the gate. After the relevant checks pass, do not broaden or repeat testing without a new change, failure, or concrete unresolved concern.
- In GitHub issues, PRs, and comments, describe the change and the result, not the steps taken: "Sessions now restart when the model changes", "Tested on macOS and Linux". Most sentences need no actor. When one does (a decision, a verification result, a merge), use first person sparingly: "I merged this after the retry test passed." Never narrate requests or approvals in third person ("Merge authorized by the user", "The user requested...").
- A PR that changes UI or behaviour publishes a `verification-report` pull request artifact from a real build, tied to the tested commit, and merges only when that report names the current head. Follow "Verification report" in `docs/team-workflow.md`.
- Write issues, PRs, and comments in plain words for a teammate who has not seen the chat. Follow "Writing PRs and issues" in `docs/team-workflow.md` and use the terms in `docs/GLOSSARY.md`.

## This repository

The Mousse phone app: React and TypeScript built with Vite and packaged with Capacitor for Android and iOS. It connects to a Mousse daemon directly or through Mousse Plus.

- Check with `npm run typecheck` and `npm test`; build the web bundle with `npm run build` and sync native projects with `npm run cap:sync`.
- Connections follow `docs/connection.md` on every screen that talks to a computer: keep what is on screen through a dropped link, retry quietly for about 45 seconds, queue sends in the outbox with an idempotency key (other actions fail at once while it is down, never replayed later), and show only real failures, calmly, with `ConnectionNotice`. Use the store's shared layer for this instead of screen-local banners, reloads or retries.
- The desktop app lives in `../mousse` and the hosted service in `../mousse-plus`. The phone app follows the desktop app's design language and must keep the shared protocol test vectors in step with both.
- Keep Rust builds small and bounded across worktrees: pass `CARGO_INCREMENTAL=0` for one-shot test or review builds, and pass `ABIS=arm64-v8a` (or `x86_64`) to `scripts/build-rust-android.sh` for local Android builds so it doesn't build both ABIs. Pass `CARGO_TARGET_DIR` only to `scripts/build-rust-android.sh`, not globally (`scripts/build-rust-ios.sh` hardcodes `target/`). Never share a build folder between worktrees (`build.build-dir`, `CARGO_BUILD_BUILD_DIR` or `CARGO_TARGET_DIR`): Cargo treats two worktrees of one repository as the same build, so one can silently run the other's code. Cap `build.jobs` in `~/.cargo/config.toml`.

## Team workflow

- For authorized implementation or resuming implementation, read and follow `.agents/skills/work/SKILL.md` before editing. Discussion, planning, reviews, and diagnosis alone do not authorize implementation or GitHub writes.
- Only when explicitly asked to end the session, read and follow `.agents/skills/end-session/SKILL.md`. Follow an already selected outcome without asking again. Ordinary task completion, commit/push requests, and casual goodbyes do not trigger session wrap-up.
- Both skills share `docs/team-workflow.md`. Track meaningful work intended for the shared codebase; reuse existing issues/PRs and record material decisions and handoffs. Local PR testing, temporary integrations, and experiments do not create issues, PRs, or pushed checkpoints unless explicitly requested.
- For shared changes, use a task branch based on the actual remote default branch. For local testing, use the requested source, target, and checkout. Preserve unrelated changes; use a separate worktree when necessary.
- If your client does not discover `.agents/skills` automatically, read the paths above directly. For small, low-risk documentation and communication-guidance changes, review the diff and merge promptly without asking again, subject to GitHub requirements. Other changes need task-specific merge authorization.
