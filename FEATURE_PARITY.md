# Mousse Mobile feature parity

| Electron GUI surface | Mobile client | MMS method family / adaptation |
| --- | --- | --- |
| Reaching a computer | Full (Android) | Pairing by QR, link or IP; the mousse-net engine does the connection. Mousse ID sign-in (in the system browser) links the account; opening the account's computers without pairing comes later |
| Projects and thread lifecycle | Full core | `projects.*`, `threads.*`, `thread.snapshot` |
| Chat streaming, tool events, steering, retries, stop | Full core | SSE plus `orchestrator.*`, `queue.*` |
| Slash commands in a thread | Full core | The computer's own list (`composer.options`: `/new`, `/stop`, `/steer`, `/skills`) plus the ones the phone runs: `/secform` (`secrets.share`, `secrets.shares.*`), `/goal` (`threads.goal`), `/compact`, `/clear` (`threads.clearContext`), `/fork` and `/sidechat` (`thread.fork`), `/rename`, `/archive`, `/usage`. A command the computer is too old for says so. Not yet: a goal set as a new thread's first message, and the running goal shown in the thread |
| Pending questions | Full core | `orchestrator.answerQuestions`, `orchestrator.dismissQuestions` |
| Agents and tasks | Full core | `agents.*`, `tasks.*`, `mousseAgent.*` |
| Workspace state, undo, redo, fork and publish | Full core | `workspace.*`, `actions.*`, `operations.*`, `publish.*` |
| File read/write and Git | Full core | `files.*`, `git.*`; paths are server-relative |
| Terminal | Full | The desktop's terminal (xterm) over routed `pty.*` rows and the terminal's own stream: list, open, close and attach to a thread's terminals, type into them, select, paste, zoom and swipe between them. Full-screen programs work. A row of keys and a panel hold what a phone keyboard lacks, the commands run from this phone and the project's command quick actions |
| Scheduled jobs | Full core | `scheduled.*` |
| Personal bots | Full remote | `bots.*` (chat, cards, held action reviews, quick-reply asks/questions/reminders, slash commands, Find in chat, presence/tasks/menu/memory/About sheets, per-permission switches, rename/look, empty-page mascot, New bot in steps: look, what it does, computer, models, sandbox, review). Computer-only features (`bots.model.*`, `bots.files.*`, `bots.browser.*`, `bots.chat.react`, `secrets.*`, applets, prompt/device/delete/clear/forget/reset) are not exposed remotely by MMS |
| Channel activity/configuration | Full core | `channels.*` |
| Providers, MCP, skills and settings | Full core | `providers.*`, `mcp.*`, `skills.*`, `settings.*`; credentials remain write-only |
| Error reports | Anonymous only | Report a problem (Settings) and Report on errors send a cleaned draft the person sees first to Mousse Plus (`POST /v1/reports`), which files it as its bot; Your reports lists them with Revoke. No filing from the person's own GitHub account; GitHub's prefilled page is the fallback when Mousse can't take it |
| Offline/reconnect and event replay | Full | Reconnecting SSE, last event ID, reset snapshot reload, lifecycle suspension |
| Browser tabs / native browser view | Not applicable | The system browser is used for Mousse ID sign-in and links |
| Electron windows, titlebar, restart, OS dialogs | Clearly unavailable | Intentionally excluded by the MMS protocol |
| Local Mousse folder / named pipe IPC | Not applicable | Client uses HTTP only |

Some advanced operations are server-version/capability dependent. The client sends the documented method to MMS and reports a structured server error when a method or scope is unavailable.
