// Bots for the demo build (VITE_FAKE_CONNECTION=1) and the UI tests: two bots with a chat each, an
// open ask, a piece of work, a reminder, pictures, and replies that arrive a moment after a message. Juno also shows
// what only a person answers: a folder ask, a server ask, a memory export ask, a kept command and held bot messages.
import type { FileStart } from '../../connection/fileStart'
import { replyWords } from '../../connection/chatOnly'
import type { HeardPart } from '../../connection/heardReply'
import { CHAT_ONLY_REPLY, chatOnlyDemoOn, replyDemoBotChat, replyDemoOn } from './replyDemo'
import { reminderDemoBotChat, reminderDemoCount, reminderDemoReminders, reminderDemoRuns } from './reminderDemo'
import { stepsDemoBotChat, stepsDemoCount } from './stepsDemo'
import { demoWebPicture, picturesDemoBotChat, picturesDemoCount } from './picturesDemo'
import { appletSourceHash } from '../../connection/applets'
import { endUpload, reportUpload } from '../../connection/uploadProgress'
import { NetError } from '../../net/errors'
import { DEMO_LONG_REPLY, DEMO_PASTED_LOG, DEMO_UNBROKEN, demoReminders } from './longMessages'
import type { AppletSubmission } from '../../connection/types'
import type { BotBrowsers } from '../../connection/botBrowser'
import { fakeFollow, refreshChats } from './fakeFollow'
import { fakeFolders } from './fakeFolders'
import type { FolderList } from '../../connection/folders'
import { FakeThreadPanels } from './fakePanels'
import type { HandedFilePiece } from '../../connection/handedFiles'
import type {
  BotFileInfo,
  BotActionRefusal,
  BotAppletRef,
  BotAskAnswer,
  BotFileAccessLevel,
  BotFileAskScope,
  BotKeptLaunch,
  BotLaunchAnswer,
  BotOpenedServer,
  BotFile,
  BotReadOptions,
  BotWebPictureOptions,
  BotAttachmentImage,
  BotChatMessage,
  BotChatPage,
  BotDetail,
  BotLook,
  BotOutgoingFile,
  BotSendOptions,
  BotMemoryItem,
  BotModelPick,
  BotModelsRead,
  BotModelRows,
  BotTalkUsage,
  BotPermissionItem,
  BotQuestionAnswer,
  BotReminderItem,
  BotRunItem,
  BotSnoozeChoice,
  ComputerBots,
  ListBot,
} from '../../connection/bots'
import { asksOwner, botFolderListingOf, BotStaleError, type BotFolderEntry, type BotFolderListing, parseModels, parseNewBotChoices, parseTalkUsage, type NewBotChoices, type NewBotHost, type NewBotInput } from '../../connection/bots'
import type {
  BotFileAccessChange,
  BotFileAccessEntry,
  BotFileAccessView,
  BotSandboxChange,
  BotSandboxView,
  BotSystemInstructions,
} from '../../connection/bots'
import type { BotSecretShare, SecretShareView } from '../../connection/botSecrets'

/** A message's reply quotes (each a paragraph in double quotes, as the desktop and the phone send them) and its other words. */
export function demoQuotesOf(text: string): { quotes: string[]; words: string } {
  const paragraphs = text.split('\n\n')
  const quoted = (part: string) => part.length > 1 && part.startsWith('"') && part.endsWith('"')
  return { quotes: paragraphs.filter(quoted).map((part) => part.slice(1, -1)), words: paragraphs.filter((part) => !quoted(part)).join(' ') }
}

function demoBotReply(text: string): string {
  if (chatOnlyDemoOn()) return CHAT_ONLY_REPLY
  // Asking for a long answer gets one taller than the screen, to see how a long reply lands.
  if (/\blong answer\b/i.test(text)) {
    return Array.from({ length: 14 }, (_, index) => `${index + 1}. Part ${index + 1} of the long answer. It runs on for a few lines, so the reply is taller than the screen and shows where the chat lands when it comes in.`).join('\n\n')
  }
  const { quotes, words } = demoQuotesOf(text)
  if (quotes.length) return `On it. You replied to “${quotes[0]!.slice(0, 60)}”${words ? ` with “${words.slice(0, 60)}”` : ''}; I’ll report back here.`
  return `On it. I noted “${text.slice(0, 60)}” and I’ll report back here.`
}

/** A small picture: the photo the owner attached, and the chart in a reply. */
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAADRklEQVR42g3MsQquIBgA0Pucd2lpaWlpaWlpaWlpEa6CCCKFEUYI8UEJIogURtTQ69z/PMD58xc9CbpTFDN05igUyJfIVcjWyDRoaxF0aEVIE7QwpASaJJIKDRoJQNwg5hANiET0789f/CT4TnHM8JnjUGBfYldhW2PT4K3F0OEVYU3wwrASeJJYKjxoLABzg5nDNGAS8S+iT0LvlMaMnjkNBfUldRW1NTUN3VoKHV0R1YQujCpBJ0mlooOmAig3lDlKAyWR/iL+JPxOecz4mfNQcF9yV3Fbc9PwreXQ8RVxTfjCuBJ8klwqPmgugHPDmeM0cBL5L+qfpL/TPmb9mfeh6H3Zu6q3dW+afmt76PoV9Zr0C+uV6CfZS9UPuhfQc9Mz19PQk9j/ovFJxjsdYzae+RiK0Zejq0Zbj6YZt3aEblzRqMm4sFGJcZKjVOOgRwEjNyNzIw0jieMvmp9kvtM5ZvOZz6GYfTm7arb1bJp5a2fo5hXNmswLm5WYJzlLNQ96FjBzMzM30zCTOP8i/ST6TnXM9JnrUGhfaldpW2vT6K3V0OkVaU30wrQSepJaKj1oLUBzo5nTNGgS9S+CJ4E7hZjBmUMowJfgKrA1mAa2FqCDFYEmsDBQAiYJUsGgQQBwA8wBDUAi/KL9SfY73WO2n/keit2Xu6t2W++m2bd2h25f0a7JvrBdiX2Su1T7oHcBOzc7czsNO4n7L7JPYu/UxsyeuQ2F9aV1lbW1NY3dWgudXZHVxC7MKmEnaaWyg7YCLDeWOUuDJdH+Iv8k/k59zPyZ+1B4X3pXeVt70/it9dD5FXlN/MK8En6SXio/aC/Ac+OZ8zR4Ev0vOp7kuNMjZseZH6E4fHm46rD1YZpjaw/ojhUdmhwLO5Q4JnlIdQz6EHBwczB30HCQePyi60muO71idp35FYrLl5erLltfprm29oLuWtGlybWwS4lrkpdU16AvARc3F3MXDReJ1y96n+S90zdm75m/oXh9+brqtfVrmndrX+jeFb2avAt7lXgn+Ur1DvoV8HLzMvfS8JL4/qLvSb47/WL2nfkXis+Xn6s+W3+m+bb2g+5b0afJt7BPiW+Sn1TfoD8BHzcfcx8NH4nfv/9RPP8vpV9HpQAAAABJRU5ErkJggg=='

/** The applet Juno's nightly report published: a small chart of test times. */
export const DEMO_BOT_APPLET: AppletSubmission = {
  schemaVersion: 1,
  title: 'Nightly test times',
  description: 'Minutes per platform, last night.',
  html: '<ul id="bars"></ul>',
  css: 'ul{list-style:none;margin:0;padding:16px;display:grid;gap:8px}li{display:grid;grid-template-columns:72px 1fr 48px;gap:8px;align-items:center;color:var(--text-primary)}span.bar{height:10px;border-radius:5px;background:var(--accent)}',
  js: "const times={Linux:11,macOS:14,Windows:19};const list=document.getElementById('bars');for(const [name,minutes] of Object.entries(times)){const row=document.createElement('li');row.innerHTML='<span>'+name+'</span><span class=\"bar\" style=\"width:'+(minutes*5)+'%\"></span><span>'+minutes+' min</span>';list.appendChild(row)}",
  stateVersion: 1,
}
/** A long message Juno sent Pip: as a chat row keeps another bot's message (botMessages.ts). */
const DEMO_BOT_MESSAGE = `**Message from your bot Juno**\n\n> Nightly 20261110 is done. Here is everything I found, so you can pick it up in the morning.\n>\n> ## Results\n>\n> - **2,814 tests** ran, **0 failures**, 6 skipped on purpose.\n> - The Windows build took **4 minutes longer** than usual: 23m 10s against a usual 19m.\n> - The macOS and Linux builds kept their usual times.\n>\n> ## What slowed Windows down\n>\n> 1. The package cache missed on the first try, so every dependency downloaded again.\n> 2. The signing step waited 90 seconds for the timestamp server.\n> 3. The installer test ran twice after a flaky retry.\n>\n> The cache key changed with yesterday's lockfile update:\n>\n> \`\`\`\n> cache-key: win-node22-7f3a9c → win-node22-b81e04\n> \`\`\`\n>\n> ## What I suggest\n>\n> - Leave it for tonight: the next run should hit the new cache.\n> - If tomorrow's build is still slow, look at the timestamp server first.\n> - Full logs: [nightly 20261110](https://example.com/nightly/20261110).\n>\n> I'll tell you here if tonight's run is slow again.`
const DEMO_APPLET_REF: BotAppletRef = { appletId: 'nightly-times', revisionId: 'rev-1', sourceHash: appletSourceHash(DEMO_BOT_APPLET), title: DEMO_BOT_APPLET.title, description: DEMO_BOT_APPLET.description }
/** The demo files in the bots' files folders, by their places there, with how those with words start. */
const DEMO_FILES: Record<string, BotFile & { start?: FileStart }> = {
  'inbox/statement.pdf': { mime: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.4\n% Demo statement\n') },
  'charts/spending.png': { mime: 'image/png', bytes: Uint8Array.from(atob(PICTURE), (char) => char.charCodeAt(0)) },
  'out/spending.csv': { mime: 'text/csv', bytes: new TextEncoder().encode('Week,Paid,Note\n1,42,Groceries\n2,118,Train\n3,35,Books\n'), start: { text: 'Week\tPaid\tNote\n1\t42\tGroceries\n2\t118\tTrain\n3\t35\tBooks' } },
  'out/bank-letter.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: new Uint8Array(5200), start: { title: 'To the bank', text: 'Please send my statements by email from now on, and close the paper ones.' } },
  'out/receipts.zip': { mime: 'application/zip', bytes: new Uint8Array(8900) },
  // A full-size photo: larger than the computer hands over as a message's file (`bots.chat.attachment`).
  'inbox/receipt.png': { mime: 'image/png', bytes: Uint8Array.from(atob(PICTURE), (char) => char.charCodeAt(0)) },
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

interface FakeBot { bot: ListBot; messages: BotChatMessage[]; reminders: BotReminderItem[]; memory: BotMemoryItem[]; schedules: BotRunItem[]; permissions: BotPermissionItem[] }

function initialBots(): FakeBot[] {
  const bots = demoBots()
  // `?replies`: Pip's chat also has replies that quote far-back or missing messages (replyDemo.ts).
  if (replyDemoOn()) bots[0]!.messages = replyDemoBotChat(bots[0]!.messages, minutesAgo)
  // `?reminderDemo`: it ends with two replies that set and changed reminders (reminderDemo.ts).
  const reminders = reminderDemoCount()
  if (reminders !== undefined) Object.assign(bots[0]!, {
    messages: reminderDemoBotChat(bots[0]!.messages, reminders, minutesAgo),
    schedules: [...bots[0]!.schedules, ...reminderDemoRuns()],
    reminders: [...bots[0]!.reminders, ...reminderDemoReminders((minutes) => minutesAgo(-minutes))],
  })
  // `?stepsDemo`: it ends with replies that show what the bot did for them (stepsDemo.ts).
  const steps = stepsDemoCount()
  if (steps !== undefined) bots[0]!.messages = stepsDemoBotChat(bots[0]!.messages, steps, minutesAgo)
  // `?picturesDemo`: it ends with pictures from the web and cards of its own HTML (picturesDemo.ts).
  const pictures = picturesDemoCount()
  if (pictures !== undefined) bots[0]!.messages = picturesDemoBotChat(bots[0]!.messages, pictures, minutesAgo)
  return bots
}

function demoBots(): FakeBot[] {
  return [
    {
      bot: {
        id: 'bot-inbox', name: 'Pip', description: 'Sorts my inbox every morning and tells me what needs me.',
        look: { colour: 'teal', accessory: 'headphones' }, state: 'needs_you', needsOwner: true, stateText: 'Wants to read your Gmail',
        last: { text: 'I need to read your Gmail to sort it.', at: minutesAgo(12), author: 'bot' },
        lastReply: 'Sure. I need to read your Gmail to sort it, so I asked.',
        unread: 1, createdAt: minutesAgo(60 * 24 * 3),
        // `?pageAsk`: its browser also asks the owner to type a dummy code on example.com, for the page chip.
        ...(typeof location !== 'undefined' && new URLSearchParams(location.search).has('pageAsk') ? { browser: { title: 'Example Domain', site: 'example.com', asks: 'example.com: type the 6-digit code' } } : {}),
        tasks: [
          { id: 'tk-1', text: 'Scan unread bank emails', status: 'completed' },
          { id: 'tk-2', text: 'Draft reply list for morning summary', status: 'in_progress', note: 'Waiting on Gmail access' },
        ],
      },
      schedules: [{ id: 's1', name: 'Morning inbox sort', label: 'every day · 08:00', nextAt: minutesAgo(-600), kind: 'schedule', does: 'Check unread mail and flag anything urgent.' }],
      permissions: [{ id: 'p1', title: 'search the web', note: 'Only reading pages.', grantedAt: minutesAgo(60 * 24 * 3), enabled: true }],
      reminders: [{ id: 'rem_1', dueAt: minutesAgo(-60 * 26), text: 'Pay the electricity bill' }],
      memory: [
        { id: 'm1', ref: 'm1', version: 1, text: 'Mail from the bank always needs me.', kind: 'owner', learnedAt: minutesAgo(60 * 24 * 2) },
        { id: 'm2', ref: 'm2', version: 1, text: 'No em dashes in summaries.', kind: 'owner', learnedAt: minutesAgo(60 * 24) },
      ],
      messages: [
        { seq: 1, id: 'm1', at: minutesAgo(60 * 24 * 3), author: 'bot', kind: 'text', text: "Hi! I'm **Pip**. Each morning at 8 I'll sort your inbox and tell you what needs you.", chips: [{ icon: 'name', text: 'Picked a name', highlight: 'Pip' }] },
        { seq: 2, id: 'm1b', at: minutesAgo(60 * 24 * 3 - 1), author: 'bot', kind: 'text', text: 'Tell me what matters most, and I’ll remember it.', chips: [] },
        { seq: 3, id: 'm1c', at: minutesAgo(60 * 24 * 2), author: 'owner', kind: 'text', text: 'Here’s the receipt from the bank, keep an eye out for more like it.', chips: [], attachments: [{ name: 'receipt.png', mime: 'image/png', image: true, path: 'inbox/receipt.png' }, { name: 'statement.pdf', mime: 'application/pdf', path: 'inbox/statement.pdf' }] },
        { seq: 4, id: 'm1d', at: minutesAgo(60 * 24 * 2 - 2), author: 'bot', kind: 'text', text: `Got it. This week so far:\n\n![Mail this week](data:image/png;base64,${PICTURE})\n\nSpending by week, from my files folder:\n\n![Spending by week](/Users/me/.mousse/profiles/demo/bots/files/bot-inbox/charts/spending.png)\n\nMore on [the bank’s site](https://example.com/statements).`, chips: [{ icon: 'memory', text: 'Remembered', highlight: 'bank receipts' }], attachments: [{ name: 'spending.csv', mime: 'text/csv', path: 'out/spending.csv' }, { name: 'bank-letter.docx', path: 'out/bank-letter.docx' }, { name: 'receipts.zip', path: 'out/receipts.zip' }] },
        { seq: 5, id: 'bm_rem_0', at: minutesAgo(60 * 20), author: 'bot', kind: 'run_report', text: 'Reminder: water the plants.', chips: [], reminder: { expiresAt: minutesAgo(-120) } },
        // A long message from another of the owner's bots: the chat folds it behind one quiet line.
        { seq: 6, id: 'bm_botmsg_bot-release_5f1c2a7e-8d3b-4c9a-a1e2-7b6d0c4f9e31', at: minutesAgo(30), author: 'bot', kind: 'text', text: DEMO_BOT_MESSAGE, chips: [] },
        { seq: 7, id: 'm2', at: minutesAgo(15), author: 'owner', kind: 'text', text: 'Can you start today?', chips: [] },
        { seq: 8, id: 'm2b', at: minutesAgo(14), author: 'owner', kind: 'text', text: 'Only the inbox, not the archive.', chips: [] },
        {
          seq: 9, id: 'm3', at: minutesAgo(12), author: 'bot', kind: 'text', text: 'Sure. I need to read your Gmail to sort it, so I asked.',
          chips: [{ icon: 'schedule', text: 'Scheduled', highlight: 'every day · 08:00' }, { icon: 'ask', text: 'Asked for', highlight: 'Gmail' }],
          ask: { askId: 'ask-1', title: 'read your Gmail', note: 'Only reading. It can’t send or delete mail.', status: 'open' },
          replyTo: { id: 'm2', author: 'owner', text: 'Can you start today?' },
        },
      ],
    },
    {
      bot: {
        id: 'bot-release', name: 'Juno', description: 'Watches the Mousse nightly and tells me when it breaks.',
        look: { colour: 'purple', accessory: 'goggles', kind: 'mousse', eyes: 'star' }, state: 'working', stateText: 'Working on Check tonight’s nightly',
        last: { text: 'Checking the nightly now.', at: minutesAgo(3), author: 'bot' },
        lastReply: 'Checking the nightly now. I’ll tell you here when I know.',
        unread: 0, createdAt: minutesAgo(60 * 24 * 9),
        work: [{ id: 'act-9', title: 'Check tonight’s nightly', status: 'running', startedAt: minutesAgo(4) }],
        chainHold: { holdId: 'hold-1', held: 3, to: ['Pip'], wakes: 1 },
      },
      schedules: [],
      permissions: [
        { id: 'p1', title: 'search the web', note: 'Only reading pages.', grantedAt: minutesAgo(60 * 24 * 9), enabled: true },
        // The computer's own texts for these (its About tooltips), so the rows show what a real one sends.
        { id: 'p2', title: 'run commands', note: 'Commands start in its files folder and can reach other files on this computer. Deleting, moving or overwriting outside its folders, force-pushing, system and registry changes, running as administrator, uninstalling and stopping processes each ask you first.', grantedAt: minutesAgo(60 * 24 * 9), enabled: true },
        { id: 'p3', title: 'run full commands', note: 'Any command without asking you, destructive ones too.', grantedAt: minutesAgo(60 * 24 * 2), enabled: true },
        { id: 'p4', title: 'use the browser', note: 'A browser it shares with you: the tabs you open there are its tabs too, until you take one back. It can open pages, click and type. Sites you sign in to there stay signed in for it.', grantedAt: minutesAgo(60 * 24 * 2), enabled: true },
        { id: 'p5', title: 'use your threads', note: 'It can read your threads, their queues and their Git status and diffs, here and on your other computers that let agents work there. When you ask it in its chat, or in work you gave it, it can start new threads, message, steer or stop them, change what waits in their queues, fork one and hand a fork\'s work back, and archive or unarchive them. A thread it starts runs commands and changes files without asking; a message it sends runs in that thread\'s own mode. It answers the questions and approvals of the threads it starts, and of your other threads it reaches; its answers are labelled as its own.', grantedAt: minutesAgo(60 * 24), enabled: true },
      ],
      reminders: demoReminders((minutes) => minutesAgo(-minutes)),
      memory: [],
      messages: [
        // Long messages, a few hours back: a pasted log with a question under it, a long reply and a long unbroken string.
        { seq: 1, id: 'r-log', at: minutesAgo(60 * 4), author: 'owner', kind: 'text', text: DEMO_PASTED_LOG, chips: [] },
        { seq: 1, id: 'r-long', at: minutesAgo(60 * 4 - 2), author: 'bot', kind: 'text', text: DEMO_LONG_REPLY, chips: [{ icon: 'web', text: 'Read', highlight: 'example.com' }] },
        { seq: 1, id: 'r-token', at: minutesAgo(60 * 4 - 5), author: 'owner', kind: 'text', text: DEMO_UNBROKEN, chips: [] },
        { seq: 1, id: 'r1', at: minutesAgo(5), author: 'owner', kind: 'text', text: 'Did the nightly pass?', chips: [] },
        { seq: 2, id: 'r2', at: minutesAgo(3), author: 'bot', kind: 'text', text: 'Checking the nightly now. I’ll tell you here when I know.', chips: [{ icon: 'think', text: 'Started work', highlight: 'Check tonight’s nightly' }] },
        { seq: 3, id: 'r0', at: minutesAgo(60 * 20), author: 'bot', kind: 'run_report', text: '**Nightly 20261110 passed.** 2,814 tests, 0 failures. The Windows build took 4 minutes longer than usual.\n\n_Applet: Nightly test times. It opens on the computer._', plainFrom: 105, applets: [DEMO_APPLET_REF], chips: [{ icon: 'web', text: 'Read', highlight: 'github.com' }] },
        { seq: 4, id: 'r0b', at: minutesAgo(60 * 19), author: 'bot', kind: 'text', text: 'I drafted a note for Pip about the slow Windows build.', chips: [], reaction: '👍', cards: [{ type: 'offer', message: 'The Windows nightly build took 4 minutes longer than usual. Worth a look tomorrow.', to: 'Pip', computer: 'Studio Mac', state: 'queued' }] },
        { seq: 5, id: 'r0c', at: minutesAgo(60 * 18), author: 'bot', kind: 'notice', text: 'I couldn’t run the test command.', chips: [], cards: [{ type: 'sandbox', computer: 'Studio Mac', text: 'Mousse couldn’t start the sandbox.', detail: 'sandbox-exec: sandbox_apply: Operation not permitted', reason: 'start_failed', repair: 'none', provider: 'Mousse', entry: 'mousse', launch: { id: 'launch-1', revision: 3, command: 'npm run test -- --watch=false' } }] },
        {
          seq: 6, id: 'r0d', at: minutesAgo(60 * 17), author: 'bot', kind: 'text', text: 'The nightly logs are on the photo drive. Can I read them?', chips: [{ icon: 'ask', text: 'Asked for', highlight: 'Logs' }],
          ask: { askId: 'ask-files', title: 'read /Volumes/Builds/nightly-logs', note: '', status: 'open', files: { folder: '/Volumes/Builds/nightly-logs', access: 'read', reason: 'To compare tonight’s test times with last week’s.' } },
        },
        {
          seq: 7, id: 'r0e', at: minutesAgo(60 * 16), author: 'bot', kind: 'text', text: 'I started the test report viewer in my sandbox.', chips: [],
          ask: { askId: 'ask-server', title: 'open port 4173', note: '', status: 'open', server: { port: 4173, reason: 'So you can look through the report in your browser.' } },
        },
        {
          seq: 8, id: 'r0f', at: minutesAgo(60 * 15), author: 'bot', kind: 'text', text: 'Want a copy of what I remember about the nightly?', chips: [],
          ask: { askId: 'ask-export', title: 'save its memory to a folder', note: 'A copy of what it remembers, as files. Nothing is removed.', status: 'open', kind: 'export_memory' },
        },
      ].sort((a, b) => a.at.localeCompare(b.at)).map((message, index) => ({ ...message, seq: index + 1 })) as BotChatMessage[],
    },
    limitedBot(),
  ]
}

/** The computer's clock time for a reset ("14:00"), as its bot lines name it. */
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/**
 * A bot paused by a usage limit: its runs before the computer learned to pause logged one red error each, then the
 * computer paused it until the reset with one line.
 */
function limitedBot(): FakeBot {
  const until = clock(Date.now() + 2 * 3_600_000)
  const refused = (n: number): BotChatMessage => ({
    seq: n + 1, id: `l-err${n}`, at: minutesAgo(50 - n * 10), author: 'bot', kind: 'notice', text: '', chips: [],
    error: { text: 'Provider error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."}}', action: { kind: 'retry', label: 'Retry' } },
  })
  return {
    bot: {
      id: 'bot-digest', name: 'Wren', description: 'Writes a digest of the team threads every hour.',
      look: { colour: 'orange', accessory: 'none' }, state: 'paused', stateText: `Paused until ${until}`,
      last: { text: `Paused until ${until} (your Claude usage limit)`, at: minutesAgo(5), author: 'bot' },
      unread: 0, createdAt: minutesAgo(60 * 24 * 5),
      error: { text: `Paused until ${until} (your Claude usage limit)`, action: { kind: 'resume', label: 'Resume' } },
    },
    schedules: [{ id: 's-digest', name: 'Hourly digest', label: 'every hour', nextAt: minutesAgo(-120), kind: 'schedule', does: 'Sum up the team threads.', paused: true }],
    permissions: [], reminders: [], memory: [],
    messages: [
      // A held action its owner asked for in a Group, where they were alone.
      {
        seq: 0, id: 'l-held', at: minutesAgo(90), author: 'bot', kind: 'text', text: '', chips: [],
        action: { actionId: 'action-group', digest: 'd-1', title: 'Send email', serverName: 'Mail', askedIn: 'Nightly crew · #builds', args: { to: 'crew@example.com', subject: 'Nightly passed', body: 'All 2,814 tests passed. Windows was 4 minutes slower.' }, hasHiddenValues: false, hiddenPaths: [], status: 'open' },
      },
      { seq: 1, id: 'l-ask', at: minutesAgo(60), author: 'owner', kind: 'text', text: 'Write the digest for this afternoon.', chips: [] },
      refused(1), refused(2), refused(3),
      { seq: 5, id: 'l-pause', at: minutesAgo(5), author: 'bot', kind: 'notice', text: '', chips: [], error: { text: `Paused until ${until} (your Claude usage limit)`, action: { kind: 'resume', label: 'Resume' } } },
    ],
  }
}

const DEMO_SYSTEM_TEXT = 'You are a personal bot in Mousse. Reply in plain words, keep to what your owner allows, and ask before you reach for anything new.'

/** Juno's sandbox on Studio Mac: on with the public web; Mousse's own runner can't start there until it is checked again. */
interface DemoSandbox { sandbox: 'on' | 'off'; network: BotSandboxView['setting']['network']; servers: 'inside' | 'ask'; revision: number; allowances: BotSandboxView['setting']['allowances']; runnerStarts: boolean; forwards: NonNullable<BotSandboxView['servers']>['forwards'] }

/** A message's attachments going up over `ms`, in ten steps, as a computer would report them. */
export async function fakeUpload(ms: number, onProgress?: (sent: number, total: number) => void): Promise<void> {
  if (ms <= 0) return
  for (let step = 0; step <= 10; step++) {
    onProgress?.(step * 10, 100)
    if (step < 10) await new Promise((resolve) => setTimeout(resolve, ms / 10))
  }
}

/** How long a bot send waits for an answer that never comes before it runs out of time, as a real call does. */
const LOST_ANSWER_DEADLINE_MS = 30_000

export class FakeBots implements ComputerBots {
  private readonly bots: FakeBot[]
  /** The background commands the demo sandbox keeps, and the memory exports and folder answers made, for tests. */
  private kept = new Set(['launch-1'])
  private demoSandbox: DemoSandbox = { sandbox: 'on', network: { kind: 'public' }, servers: 'ask', revision: 3, allowances: [], runnerStarts: false, forwards: [{ id: 'fwd_7a1c0b2e', port: 3000, hostPort: 3000, browser: false }] }
  private files: { revision: number; whole?: 'read' | 'readWrite'; folders: Array<{ path: string; access: 'read' | 'readWrite'; unavailable?: true }> } = {
    revision: 2,
    folders: [{ path: '/Users/sam/Projects/mousse', access: 'readWrite' }, { path: '/Volumes/Archive', access: 'read', unavailable: true }],
  }
  private system: { text?: string; revision: number } = { revision: 1 }
  /** Every change made in the Sandbox settings and to file access, for tests. */
  readonly settings: Array<{ method: string; change: unknown; revision?: number }> = []
  readonly exports: Array<{ botId: string; dir: string; askId?: string }> = []
  // Past the demo replies' messages (`?replies`), so a message sent now comes after them.
  private seq = replyDemoOn() ? 1000 : 100
  /** Every message sent, for tests. */
  readonly sent: Array<{ botId: string; text: string; replyTo?: string; files?: string[]; spoken?: true; quotes?: BotSendOptions['quotes'] }> = []
  /** What voice chat told was not heard of a bot's replies, for tests. */
  readonly heardNotes: Array<{ botId: string; parts: readonly HeardPart[] }> = []
  /** Bots voice chat asked to get ready, in order. */
  readonly prepared: string[] = []

  /** How long a message's files take to go up, in ms. */
  uploadMs = 0
  /** The computer keeps each message, but the answer to its send never comes back (`FakeConnectionOptions.lostBotAnswers`). */
  lostAnswers = false
  /** How long the computer takes to answer a message (`FakeConnectionOptions.botSendMs`). */
  sendMs = 0
  /** How long after the first message the computer can't be reached (`FakeConnectionOptions.botSendDownMs`). */
  downMs = 0
  private downSince?: number

  /**
   * Each bot's own browser: the thread panels' fixture page and its fake computer (`FakeThreadPanels`), named by the bot's
   * id, with control offered. Tests may set its flags.
   */
  readonly browserFixture = Object.assign(new FakeThreadPanels(), { controlOffered: true })
  readonly browsers: BotBrowsers = {
    offered: async () => true,
    browser: (botId) => this.browserFixture.browser(botId),
    watchBrowser: (botId, need, listener) => this.browserFixture.watchBrowser(botId, need, listener),
    browserControl: () => this.browserFixture.browserControl(),
    browserFocusChecks: () => this.browserFixture.browserFocusChecks(),
    holdBrowser: (botId, viewId, request) => this.browserFixture.holdBrowser(botId, viewId, request),
    sendBrowser: (botId, viewId, holdId, inputs) => this.browserFixture.sendBrowser(botId, viewId, holdId, inputs),
  }

  /** A folder of a bot's files folder, from the demo files (Pip's alone have any). */
  async folder(botId: string, path = ''): Promise<BotFolderListing | undefined> {
    if (botId !== 'bot-inbox') return { entries: [] }
    const prefix = path ? `${path}/` : ''
    const seen = new Map<string, BotFolderEntry>()
    for (const [place, file] of Object.entries(DEMO_FILES)) {
      if (!place.startsWith(prefix)) continue
      const [first, ...rest] = place.slice(prefix.length).split('/')
      if (!first || seen.has(first)) continue
      seen.set(first, rest.length ? { name: first, kind: 'directory' } : { name: first, kind: 'file', size: file.bytes.length })
    }
    return botFolderListingOf({ entries: [...seen.values()] })
  }

  readonly follow = fakeFollow.follow
  private readonly changed: () => void

  /** `listed`: the computer's bots in place of the demo's own; empty for a computer with none. */
  constructor(changed: () => void, private readonly replyMs = 1200, listed?: readonly ListBot[]) {
    this.changed = () => {
      changed()
      void refreshChats()
    }
    this.bots = listed?.map((bot) => ({ bot, messages: [], reminders: [], memory: [], schedules: [], permissions: [] })) ?? initialBots()
  }

  list(): ListBot[] {
    return this.bots.map((entry) => ({ ...entry.bot }))
  }

  private find(botId: string): FakeBot {
    const entry = this.bots.find((candidate) => candidate.bot.id === botId)
    if (!entry) throw new Error('This bot was deleted.')
    return entry
  }

  private push(entry: FakeBot, message: Omit<BotChatMessage, 'seq' | 'id' | 'at'>): BotChatMessage {
    const full: BotChatMessage = { ...message, seq: ++this.seq, id: `fm-${this.seq}`, at: new Date().toISOString() }
    entry.messages.push(full)
    entry.bot = { ...entry.bot, last: { text: full.text, at: full.at, author: full.author }, ...(full.author === 'bot' && full.text ? { lastReply: full.text } : {}) }
    return full
  }

  async chat(botId: string, page: { beforeSeq?: number; limit?: number } = {}): Promise<BotChatPage> {
    const entry = this.find(botId)
    const before = entry.messages.filter((message) => !message.waiting && (page.beforeSeq === undefined || message.seq < page.beforeSeq))
    return { messages: before.slice(-(page.limit ?? 50)), open: entry.messages.filter(asksOwner), ...(entry.bot.chat && entry.bot.activity ? { live: { activationId: entry.bot.chat.activationId, chip: entry.bot.activity, ...(entry.bot.status ? { status: entry.bot.status } : {}) } } : {}) }
  }

  async send(botId: string, text: string, replyTo?: string, clientRequestId?: string, files: readonly BotOutgoingFile[] = [], options: BotSendOptions = {}): Promise<BotChatMessage> {
    const entry = this.find(botId)
    if (this.sendMs) await new Promise((resolve) => setTimeout(resolve, this.sendMs))
    if (this.downMs) {
      this.downSince ??= Date.now()
      if (Date.now() - this.downSince < this.downMs) throw new NetError('peer_offline', 'The computer can’t be reached.')
    }
    const again = clientRequestId ? entry.messages.find((message) => message.clientRequestId === clientRequestId) : undefined
    if (again) return this.answered(again)
    const names = files.map((file) => file.name || 'file')
    if (files.length && clientRequestId) await fakeUpload(this.uploadMs, (sent, total) => reportUpload(clientRequestId, sent, total))
    if (files.length && clientRequestId) endUpload(clientRequestId)
    this.sent.push({ botId, text, ...(replyTo ? { replyTo } : {}), ...(names.length ? { files: names } : {}), ...(options.spoken ? { spoken: true as const } : {}), ...(options.quotes ? { quotes: options.quotes } : {}) })
    const quoted = replyTo ? entry.messages.find((message) => message.id === replyTo) : undefined
    const message = this.push(entry, { author: 'owner', kind: 'text', text, chips: [], ...(names.length ? { attachments: names.map((name) => ({ name, ...(/\.(png|jpe?g|gif|webp)$/i.test(name) ? { image: true as const } : {}) })) } : {}), ...(quoted ? { replyTo: { id: quoted.id, author: quoted.author, text: quoted.text.split('\n')[0] } } : {}), ...(options.quotes ? { quotes: [...options.quotes] } : {}), ...(clientRequestId ? { clientRequestId } : {}) })
    entry.bot = { ...entry.bot, state: 'working', stateText: 'Working…', chat: { activationId: `chat-${this.seq}` }, activity: { icon: 'think', text: 'Thinking' }, status: 'Reading the last nightly build log for the failing test' }
    this.changed()
    setTimeout(() => {
      if (!entry.bot.chat) return
      this.push(entry, { author: 'bot', kind: 'text', ...replyWords(demoBotReply(text)), chips: [{ icon: 'memory', text: 'Remembered', highlight: 'your request' }], replyTo: { id: message.id, author: 'owner', text } })
      const { chat: _chat, activity: _activity, status: _status, ...rest } = entry.bot
      entry.bot = { ...rest, state: entry.bot.work?.length ? 'working' : 'idle', stateText: '', lastOutcome: 'ok' }
      this.changed()
    }, this.replyMs)
    return this.answered(message)
  }

  /** The send's answer: none, and the call's deadline instead, when answers are lost. */
  private async answered(message: BotChatMessage): Promise<BotChatMessage> {
    if (!this.lostAnswers) return message
    await new Promise((resolve) => setTimeout(resolve, LOST_ANSWER_DEADLINE_MS))
    throw new NetError('deadline_exceeded', 'The computer didn’t answer.')
  }

  async noteHeard(botId: string, parts: readonly HeardPart[]): Promise<void> {
    this.heardNotes.push({ botId, parts })
  }

  async prepare(botId: string, current?: () => boolean): Promise<void> {
    if (current && !current()) return
    this.prepared.push(botId)
  }

  async stop(botId: string): Promise<void> {
    const entry = this.find(botId)
    const { chat: _chat, activity: _activity, status: _status, ...rest } = entry.bot
    entry.bot = { ...rest, state: entry.bot.work?.length ? 'working' : 'idle', lastOutcome: 'stopped' }
    this.changed()
  }

  async retry(botId: string): Promise<void> {
    const entry = this.find(botId)
    const { retry: _retry, ...rest } = entry.bot
    entry.bot = { ...rest, state: 'working', chat: { activationId: 'again' } }
    this.changed()
  }

  async stopWork(botId: string, workId: string): Promise<void> {
    const entry = this.find(botId)
    const work = (entry.bot.work ?? []).filter((item) => item.id !== workId)
    const watchers = (entry.bot.watchers ?? []).filter((item) => item.id !== workId)
    entry.bot = {
      ...entry.bot,
      work,
      ...(entry.bot.watchers ? { watchers } : {}),
      ...(work.length || entry.bot.chat ? {} : { state: 'idle' as const, stateText: '' }),
    }
    this.changed()
  }

  async markRead(botId: string): Promise<void> {
    const entry = this.find(botId)
    if (!entry.bot.unread) return
    entry.bot = { ...entry.bot, unread: 0 }
    this.changed()
  }

  /** Every call to bring something up, for tests: the picked message's id, or none for an owner who came to the chat. */
  readonly broughtUp: Array<string | undefined> = []

  async bringUp(botId: string, messageId?: string): Promise<BotChatMessage | undefined> {
    this.broughtUp.push(messageId)
    return this.up(this.find(botId), messageId)
  }

  private up(entry: FakeBot, messageId?: string): BotChatMessage | undefined {
    const row = entry.messages.filter((message) => message.waiting && (messageId === undefined || message.id === messageId)).at(-1)
    if (!row) return undefined
    const { waiting: _waiting, ...rest } = row
    const up = { ...rest, seq: ++this.seq, at: new Date().toISOString() }
    entry.messages = [...entry.messages.filter((message) => message.id !== row.id), up]
    this.changed()
    return up
  }

  async answer(botId: string, askId: string, answer: BotAskAnswer): Promise<BotChatMessage> {
    const entry = this.find(botId)
    const index = entry.messages.findIndex((message) => message.ask?.askId === askId)
    if (index < 0) throw new Error('This ask was already answered.')
    const updated = { ...entry.messages[index], ask: { ...entry.messages[index].ask!, status: answer === 'not_now' ? 'not_now' as const : 'allowed' as const, ...(answer === 'allow_once' ? { allowedOnce: true as const } : {}) } }
    entry.messages[index] = updated
    const { needsOwner: _needs, ...rest } = entry.bot
    entry.bot = { ...rest, state: 'idle', stateText: '' }
    this.changed()
    return updated
  }

  async answerAction(botId: string, actionId: string, _digest: string, answer: 'send' | 'not_now'): Promise<BotActionRefusal | null> {
    const entry = this.find(botId)
    const index = entry.messages.findIndex((message) => message.action?.actionId === actionId)
    if (index < 0) return { reason: 'bot_action_gone', text: "This can't be sent any more." }
    const card = entry.messages[index]!.action!
    if (card.status !== 'open') return { reason: 'bot_action_settled', text: 'This was already answered.' }
    entry.messages[index] = {
      ...entry.messages[index]!,
      action: { ...card, status: answer === 'send' ? 'done' : 'declined', at: new Date().toISOString() },
    }
    this.changed()
    return null
  }

  /** The ask settles as the bot's computer settles it once a folder or server is allowed there. */
  private settleAsk(botId: string, askId: string): void {
    const entry = this.find(botId)
    const index = entry.messages.findIndex((message) => message.ask?.askId === askId)
    if (index < 0) return
    entry.messages[index] = { ...entry.messages[index]!, ask: { ...entry.messages[index]!.ask!, status: 'allowed' } }
    this.changed()
  }

  async folders(path?: string): Promise<FolderList> {
    try {
      return fakeFolders(path)
    } catch {
      throw new Error('That folder is not there. Pick another one.')
    }
  }

  /** The `bots.memory.export` version this demo computer takes: from 2 the export answers its ask itself. */
  exportVersion = 2

  async exportMemory(botId: string, dir: string, askId?: string): Promise<boolean> {
    this.find(botId)
    // As the call goes out: the ask's id only to a computer that takes it.
    const claims = askId !== undefined && this.exportVersion >= 2
    this.exports.push({ botId, dir, ...(claims ? { askId } : {}) })
    if (claims) this.settleAsk(botId, askId)
    return claims
  }

  async answerFileAsk(botId: string, askId: string, folder: string, _scope: BotFileAskScope, access: BotFileAccessLevel): Promise<string | undefined> {
    this.settleAsk(botId, askId)
    if (!this.files.folders.some((entry) => entry.path === folder)) this.files = { ...this.files, revision: this.files.revision + 1, folders: [...this.files.folders, { path: folder, access }] }
    return undefined
  }

  async answerServerAsk(botId: string, askId: string, port: number, to: 'browser' | number): Promise<{ opened?: BotOpenedServer; refused?: string }> {
    this.settleAsk(botId, askId)
    const opened = { id: 'fwd_3f9a2c1b', hostPort: to === 'browser' ? 49231 : to, browser: to === 'browser' }
    this.demoSandbox = { ...this.demoSandbox, forwards: [...this.demoSandbox.forwards, { ...opened, port }] }
    return { opened }
  }

  async answerLaunch(botId: string, launch: BotKeptLaunch, answer: BotLaunchAnswer): Promise<BotSandboxView> {
    this.find(botId)
    if (!this.kept.delete(launch.id)) throw new Error('This command is no longer waiting: it ran, the setting changed, or Mousse restarted.')
    if (answer === 'keep_allowing') {
      this.demoSandbox = { ...this.demoSandbox, revision: this.demoSandbox.revision + 1, allowances: [{ id: 'allow-1', access: 'outside', reason: 'start_failed' }] }
    }
    return this.sandboxView()
  }

  /** The Sandbox settings as Studio Mac reads them for Juno. */
  private sandboxView(): BotSandboxView {
    const box = this.demoSandbox
    const runnerOff = box.sandbox === 'off' || box.allowances.length > 0
    const runner: BotSandboxView['policy'] = runnerOff
      ? { kind: 'open' }
      : box.runnerStarts
        ? { kind: 'held', network: box.network.kind === 'open' ? 'direct' : box.network.kind }
        : { kind: 'unavailable', reason: 'start_failed', provider: 'Mousse', repair: 'none' }
    const work: BotSandboxView['policy'] = box.sandbox === 'off' ? { kind: 'open' } : { kind: 'held', network: box.network.kind === 'open' ? 'public' : box.network.kind }
    return {
      setting: { sandbox: box.sandbox, network: box.network, servers: box.servers, revision: box.revision, allowances: box.allowances },
      computer: 'Studio Mac',
      provider: 'Claude Code',
      policy: work,
      ...(box.sandbox === 'on' ? { runner } : {}),
      entries: { mousse: box.sandbox === 'off' ? { kind: 'open' } : runner, 'claude-cli': work },
      reach: { work: { reads: 0, servers: false }, runner: { reads: 0, servers: true } },
      launches: [...this.kept],
      runnerLifetime: 'process_group',
      servers: {
        hold: box.sandbox === 'off' ? 'open' : box.network.kind === 'direct' ? 'host' : 'inside',
        forwards: box.sandbox === 'off' ? [] : box.forwards,
        apart: 'Claude Code',
      },
    }
  }

  async sandbox(botId: string, recheck = false): Promise<BotSandboxView> {
    this.find(botId)
    // Checked again, Mousse's runner starts on the demo computer.
    if (recheck) this.demoSandbox = { ...this.demoSandbox, runnerStarts: true }
    return this.sandboxView()
  }

  async setSandbox(botId: string, change: BotSandboxChange, expectedRevision?: number): Promise<BotSandboxView> {
    this.find(botId)
    if (expectedRevision !== undefined && expectedRevision !== this.demoSandbox.revision) throw new BotStaleError()
    this.settings.push({ method: 'bots.sandbox.set', change, ...(expectedRevision !== undefined ? { revision: expectedRevision } : {}) })
    const box = this.demoSandbox
    this.demoSandbox = {
      ...box,
      revision: box.revision + 1,
      ...(change.sandbox ? { sandbox: change.sandbox } : {}),
      ...(change.network ? { network: change.network } : {}),
      ...(change.servers ? { servers: change.servers } : {}),
      ...(change.removeAllowance ? { allowances: box.allowances.filter((allowance) => allowance.id !== change.removeAllowance) } : {}),
    }
    // A change drops the background commands kept for a card.
    this.kept.clear()
    return this.sandboxView()
  }

  async installSandbox(botId: string): Promise<{ command?: string }> {
    this.find(botId)
    return {}
  }

  async closeServer(botId: string, forwardId: string, expectedRevision: number): Promise<BotSandboxView> {
    this.find(botId)
    if (expectedRevision !== this.demoSandbox.revision) throw new Error('This changed meanwhile. Look again, then answer.')
    this.settings.push({ method: 'bots.sandbox.forward', change: { close: forwardId }, revision: expectedRevision })
    this.demoSandbox = { ...this.demoSandbox, forwards: this.demoSandbox.forwards.filter((forward) => forward.id !== forwardId) }
    return this.sandboxView()
  }

  private fileAccessView(): BotFileAccessView {
    const own: BotFileAccessEntry = { kind: 'files', path: '/Users/sam/Library/Application Support/Mousse/bots/files/bot-release', access: 'readWrite' }
    const granted: BotFileAccessEntry[] = this.files.whole
      ? [{ kind: 'wholeComputer', path: '/', access: this.files.whole }]
      : this.files.folders.map((entry) => ({ kind: 'folder', path: entry.path, access: entry.access, ...(entry.unavailable ? { unavailable: true as const } : {}) }))
    return {
      computer: 'Studio Mac',
      revision: this.files.revision,
      wholeComputer: Boolean(this.files.whole),
      entries: [own, ...granted],
      commandLines: [this.demoSandbox.sandbox === 'on' ? 'Commands can’t reach the folders above yet: they use only the files folder. File tools still work.' : 'Commands can read and change any file your account can.'],
      platform: 'posix',
    }
  }

  async fileAccess(botId: string): Promise<BotFileAccessView> {
    this.find(botId)
    return this.fileAccessView()
  }

  async setFileAccess(botId: string, change: BotFileAccessChange, expectedRevision: number): Promise<BotFileAccessView> {
    this.find(botId)
    if (expectedRevision !== this.files.revision) throw new BotStaleError()
    this.settings.push({ method: 'bots.fileAccess.set', change, revision: expectedRevision })
    const files = this.files
    if ('add' in change) {
      if (change.add.scope === 'wholeComputer') this.files = { ...files, whole: change.add.access }
      else if (!files.folders.some((entry) => entry.path === change.add.path)) this.files = { ...files, folders: [...files.folders, { path: change.add.path, access: change.add.access }] }
    } else if ('remove' in change) {
      this.files = change.remove === 'wholeComputer' ? { revision: files.revision, folders: files.folders } : { ...files, folders: files.folders.filter((entry) => entry.path !== change.remove) }
    } else {
      const { path, access } = change.access
      this.files = path === 'wholeComputer' ? { ...files, whole: access } : { ...files, folders: files.folders.map((entry) => (entry.path === path ? { ...entry, access } : entry)) }
    }
    this.files = { ...this.files, revision: files.revision + 1 }
    return this.fileAccessView()
  }

  async systemInstructions(botId: string): Promise<BotSystemInstructions> {
    this.find(botId)
    return { text: this.system.text ?? DEMO_SYSTEM_TEXT, edited: this.system.text !== undefined, behind: false, maxBytes: 40_000, revision: `rev-${this.system.revision}` }
  }

  async setSystemInstructions(botId: string, text: string | null, expectedRevision?: string): Promise<BotSystemInstructions> {
    const entry = this.find(botId)
    if (expectedRevision !== undefined && expectedRevision !== `rev-${this.system.revision}`) throw new BotStaleError()
    this.system = text === null ? { revision: this.system.revision + 1 } : { text, revision: this.system.revision + 1 }
    const { systemEdited: _edited, ...rest } = entry.bot
    entry.bot = text === null ? rest : { ...rest, systemEdited: true }
    this.changed()
    return this.systemInstructions(botId)
  }

  async answerChainHold(botId: string, holdId: string, _answer: 'continue' | 'stop'): Promise<void> {
    const entry = this.find(botId)
    if (entry.bot.chainHold?.holdId !== holdId) throw new Error('These were already answered. The chat shows what waits now.')
    const { chainHold: _hold, ...rest } = entry.bot
    entry.bot = rest
    this.changed()
  }

  async answerQuestion(botId: string, questionId: string, answer: BotQuestionAnswer, clientRequestId?: string): Promise<{ message: BotChatMessage; question?: BotChatMessage }> {
    const entry = this.find(botId)
    // An answer to one that is not in the chat yet brings it up first.
    const asks = (message: BotChatMessage) => message.questions?.some((question) => question.questionId === questionId) === true
    const kept = entry.messages.find((message) => message.waiting && asks(message))
    if (kept) this.up(entry, kept.id)
    const index = entry.messages.findIndex(asks)
    if (index < 0) throw new Error('This question is gone.')
    const tapped = 'choice' in answer
    const text = tapped ? answer.choice : answer.text.trim()
    const updatedQuestion: BotChatMessage = {
      ...entry.messages[index]!,
      questions: entry.messages[index]!.questions!.map((question) => (question.questionId === questionId ? { ...question, status: 'answered', answer: text, answeredWith: tapped ? 'choice' : 'text' } : question)),
    }
    entry.messages[index] = updatedQuestion
    const ownerMsg = this.push(entry, {
      author: 'owner',
      kind: 'text',
      text,
      chips: [],
      answers: { questionId, tapped },
      replyTo: { id: updatedQuestion.id, author: 'bot', text: updatedQuestion.text.split('\n')[0] ?? '' },
      ...(clientRequestId ? { clientRequestId } : {}),
    })
    this.changed()
    return { message: ownerMsg, question: updatedQuestion }
  }

  async snoozeReminder(botId: string, messageId: string, choice: BotSnoozeChoice): Promise<BotChatMessage> {
    const entry = this.find(botId)
    const index = entry.messages.findIndex((message) => message.id === messageId)
    if (index < 0) throw new Error('This reminder is gone.')
    const ms = choice === '10m' ? 10 * 60_000 : choice === '1h' ? 60 * 60_000 : 24 * 60 * 60_000
    const due = new Date(Date.now() + ms).toISOString()
    const updated: BotChatMessage = {
      ...entry.messages[index]!,
      reminder: { ...entry.messages[index]!.reminder, snoozedUntil: due },
    }
    entry.messages[index] = updated
    this.changed()
    return updated
  }

  async get(botId: string): Promise<BotDetail> {
    const entry = this.find(botId)
    return {
      summary: { ...entry.bot },
      permissions: [...entry.permissions],
      runs: [...entry.schedules],
      reminders: [...entry.reminders],
    }
  }

  async cancelReminder(botId: string, reminderId: string): Promise<BotDetail> {
    const entry = this.find(botId)
    this.cancelled.push(...entry.reminders.filter((reminder) => reminder.id === reminderId))
    entry.reminders = entry.reminders.filter((reminder) => reminder.id !== reminderId)
    return this.get(botId)
  }

  private readonly cancelled: BotReminderItem[] = []

  async restoreReminder(botId: string, reminderId: string): Promise<BotDetail> {
    const at = this.cancelled.findIndex((reminder) => reminder.id === reminderId)
    if (at < 0) throw new Error('This reminder can no longer be brought back.')
    this.find(botId).reminders.push(...this.cancelled.splice(at, 1))
    return this.get(botId)
  }

  async memory(botId: string): Promise<BotMemoryItem[]> {
    return [...this.find(botId).memory]
  }

  async forgetMemory(botId: string, id: string): Promise<void> {
    const entry = this.find(botId)
    entry.memory = entry.memory.filter((item) => item.id !== id)
  }

  async editMemory(botId: string, id: string, text: string): Promise<BotMemoryItem | undefined> {
    const entry = this.find(botId)
    const baseId = id.replace(/v[0-9]+$/, '')
    const index = entry.memory.findIndex((item) => item.id === baseId || item.ref === id)
    if (index < 0) throw new Error('This memory is gone.')
    const current = entry.memory[index]!
    const nextVersion = (current.version ?? 1) + 1
    const updated: BotMemoryItem = { ...current, text: text.trim(), version: nextVersion, ref: `${current.id}v${nextVersion}` }
    entry.memory[index] = updated
    return updated
  }

  async attachment(botId: string, messageId: string, index: number): Promise<BotAttachmentImage> {
    const message = this.find(botId).messages.find((candidate) => candidate.id === messageId)
    if (!message?.attachments?.[index]?.image) throw new Error('This picture is gone.')
    // As a computer refuses a picture over 1.5 MB as a message's file: it is read from the files folder instead.
    if (message.attachments[index]!.path === 'inbox/receipt.png') throw Object.assign(new Error('This picture is too large to show here.'), { code: 'too_large' })
    return { mimeType: 'image/png', bytes: Uint8Array.from(atob(PICTURE), (char) => char.charCodeAt(0)) }
  }

  /** The demo computer hands a bot's file over in one stream (`net.info.botFileBlob`), as a current desktop does. */
  readonly streamsFiles = true
  /** Reads for the person served in one stream, for tests. */
  streamReads = 0

  async file(botId: string, path: string, types?: ReadonlySet<string>, onProgress?: (received: number, size: number) => void, _limit?: number, options: BotReadOptions = {}): Promise<BotFile> {
    this.find(botId)
    const file = DEMO_FILES[path]
    if (!file) throw new Error('This file is gone.')
    if (options.first) {
      // One stream, as `mousse.blob` `botFile` serves it: the type is checked at the header, then the bytes in pieces.
      this.streamReads++
      if (types && !types.has(file.mime)) throw new Error('This file can’t be shown here.')
      const piece = 256 * 1024
      for (let at = piece; at < file.bytes.length; at += piece) onProgress?.(at, file.bytes.length)
    }
    onProgress?.(file.bytes.length, file.bytes.length)
    return file
  }

  async filePicture(botId: string, path: string): Promise<BotFile> {
    return { ...(await this.file(botId, path)), drawn: true }
  }

  async webPicture(botId: string, _messageId: string, src: string, options: BotWebPictureOptions = {}): Promise<BotFile> {
    this.find(botId)
    return demoWebPicture(src, () => Uint8Array.from(atob(PICTURE), (char) => char.charCodeAt(0)), options.width)
  }

  async fileInfo(botId: string, path: string): Promise<BotFileInfo> {
    this.find(botId)
    const file = DEMO_FILES[path]
    if (!file) throw new Error('This file is gone.')
    return { size: file.bytes.length, mime: file.mime, ...(file.start ? { start: file.start } : {}) }
  }

  async filePieces(botId: string, path: string, sink: (piece: HandedFilePiece) => Promise<void> | void): Promise<{ size: number; mimeType: string }> {
    this.find(botId)
    const file = DEMO_FILES[path]
    if (!file) throw new Error('This file is gone.')
    let binary = ''
    for (const byte of file.bytes) binary += String.fromCharCode(byte)
    await sink({ offset: 0, size: file.bytes.length, data: btoa(binary), bytes: file.bytes.length, mimeType: file.mime })
    return { size: file.bytes.length, mimeType: file.mime }
  }

  async appletSource(botId: string, messageId: string, applet: BotAppletRef): Promise<AppletSubmission> {
    const message = this.find(botId).messages.find((candidate) => candidate.id === messageId)
    if (!message?.applets?.some((known) => known.appletId === applet.appletId && known.revisionId === applet.revisionId)) throw new Error('This applet is gone.')
    return DEMO_BOT_APPLET
  }

  async removeSchedule(botId: string, scheduleId: string): Promise<BotDetail> {
    const entry = this.find(botId)
    entry.schedules = entry.schedules.filter((run) => run.id !== scheduleId)
    return this.get(botId)
  }

  async setSchedulePaused(botId: string, scheduleId: string, paused: boolean): Promise<BotDetail> {
    const entry = this.find(botId)
    entry.schedules = entry.schedules.map(({ paused: _paused, ...run }) => (run.id === scheduleId ? { ...run, ...(paused ? { paused: true as const } : {}) } : run))
    return this.get(botId)
  }

  async setPermission(botId: string, permissionId: string, enabled: boolean): Promise<BotDetail> {
    const entry = this.find(botId)
    entry.permissions = entry.permissions.map((item) => (item.id === permissionId ? { ...item, enabled } : item))
    return this.get(botId)
  }

  /** The demo computer streams a bot's files to disk: up to about 2 GB each. */
  async fileLimit(): Promise<number> {
    return 2 * 1024 * 1024 * 1024
  }

  async canReact(): Promise<boolean> {
    return true
  }

  async react(botId: string, messageId: string, emoji: string | null): Promise<BotChatMessage> {
    const entry = this.find(botId)
    const index = entry.messages.findIndex((message) => message.id === messageId)
    if (index < 0 || entry.messages[index]!.author !== 'bot') throw new Error('This message is gone.')
    const { reaction: _reaction, ...rest } = entry.messages[index]!
    entry.messages[index] = { ...rest, ...(emoji ? { reaction: emoji } : {}) }
    return entry.messages[index]!
  }

  async undoSettings(botId: string, messageId: string): Promise<BotChatMessage> {
    const entry = this.find(botId)
    const index = entry.messages.findIndex((message) => message.id === messageId)
    if (index < 0) throw new Error('This message is gone.')
    const message = entry.messages[index]!
    entry.messages[index] = { ...message, cards: message.cards?.map((card) => { if (card.type !== 'settings') return card; const { undo: _undo, ...rest } = card; return { ...rest, undone: true as const } }) }
    return entry.messages[index]!
  }

  async revokePermission(botId: string, permissionId: string): Promise<BotDetail> {
    const entry = this.find(botId)
    entry.permissions = entry.permissions.filter((item) => item.id !== permissionId)
    return this.get(botId)
  }

  async pause(botId: string): Promise<ListBot> {
    const entry = this.find(botId)
    entry.bot = { ...entry.bot, state: 'paused', stateText: 'Paused' }
    this.changed()
    return { ...entry.bot }
  }

  async resume(botId: string): Promise<ListBot> {
    const entry = this.find(botId)
    entry.bot = { ...entry.bot, state: 'idle', stateText: '' }
    this.changed()
    return { ...entry.bot }
  }

  async update(botId: string, change: { name?: string; look?: BotLook }): Promise<ListBot> {
    const entry = this.find(botId)
    entry.bot = {
      ...entry.bot,
      ...(change.name !== undefined ? { name: change.name.trim() } : {}),
      ...(change.look !== undefined ? { look: change.look } : {}),
    }
    this.changed()
    return { ...entry.bot }
  }

  async newBotHost(): Promise<NewBotHost> {
    return 'ready'
  }

  async newBotChoices(): Promise<NewBotChoices | undefined> {
    return parseNewBotChoices({
      ...DEMO_MODEL_ANSWER,
      // The newest bot's picks: one made here, else the demo's.
      last: this.lastSlots ?? DEMO_MODEL_ANSWER.slots,
      sandboxOnCreate: true,
    }, 4)
  }

  /** The rows of the last bot New bot made here. */
  private lastSlots?: Record<string, unknown>

  async create(input: NewBotInput): Promise<ListBot> {
    const id = `bot-${++this.seq}`
    if (input.slots) {
      this.slots.set(id, { ...input.slots })
      this.lastSlots = { ...input.slots }
    }
    const name = input.name?.trim() || 'Nova'
    const entry: FakeBot = { bot: { id, name, description: input.description, look: input.look, state: 'idle', stateText: '', unread: 1, createdAt: new Date().toISOString() }, messages: [], reminders: [], memory: [], schedules: [], permissions: [] }
    this.bots.push(entry)
    this.push(entry, { author: 'bot', kind: 'text', text: `Hi, I'm **${name}**. ${input.description} Tell me when to start.`, chips: [{ icon: 'name', text: 'Picked a name', highlight: name }] })
    this.changed()
    return { ...entry.bot }
  }

  /** Each bot's rows as Runs on changed them here. */
  private readonly slots = new Map<string, Record<string, unknown>>()

  async models(botId: string): Promise<BotModelsRead> {
    this.find(botId)
    return parseModels({ ...DEMO_MODEL_ANSWER, slots: { ...DEMO_MODEL_ANSWER.slots, ...this.slots.get(botId) } })!
  }

  async setModelSlots(botId: string, slots: Partial<BotModelRows>): Promise<ListBot> {
    const entry = this.find(botId)
    this.slots.set(botId, { ...this.slots.get(botId), ...slots })
    this.changed()
    return { ...entry.bot }
  }

  /** The `talk.usage` each bot's chat carries (desktop `BotTalkUsage`), parsed as the session reads it. */
  async talkUsage(botId: string): Promise<BotTalkUsage | undefined> {
    this.find(botId)
    return parseTalkUsage(DEMO_TALK_USAGE[botId])
  }

  // `/secform`: as the computer keeps them, the names only. A value is dropped here as soon as the call ends.
  private readonly shares = new Map<string, SecretShareView[]>()

  async offersSecretShare(): Promise<boolean> {
    return true
  }

  async shareSecrets(botId: string, share: BotSecretShare): Promise<SecretShareView> {
    const entry = this.find(botId)
    const shareId = `share-${++this.seq}`
    const hours = share.expiry === '1h' ? 1 : share.expiry === '1d' ? 24 : share.expiry === '7d' ? 168 : 0
    const view: SecretShareView = {
      shareId,
      names: share.fields.map((field) => field.name),
      createdAt: new Date().toISOString(),
      ...(hours ? { expiresAt: hoursFromNow(hours) } : {}),
      ...(share.singleUse ? { singleUse: true as const } : {}),
      state: 'saved',
    }
    this.shares.set(botId, [...(this.shares.get(botId) ?? []), view])
    const names = view.names.map((name) => `\`${name}\``).join(', ')
    this.push(entry, { author: 'bot', kind: 'notice', systemLine: true, secretShare: { shareId }, text: `The user shared secrets with you. Names: ${names}.`, chips: [] })
    this.changed()
    return view
  }

  async secretShares(botId: string): Promise<SecretShareView[]> {
    this.find(botId)
    return [...(this.shares.get(botId) ?? [])]
  }

  async revokeSecretShare(botId: string, shareId: string): Promise<SecretShareView> {
    const list = this.shares.get(botId) ?? []
    const found = list.find((share) => share.shareId === shareId)
    if (!found) throw new Error('The computer couldn’t do this now. It may have changed meanwhile.')
    const revoked: SecretShareView = { ...found, state: 'revoked' }
    this.shares.set(botId, list.map((share) => (share.shareId === shareId ? revoked : share)))
    return revoked
  }
}

/** A `bots.model.get` answer as the desktop sends it (BotChatService.modelGet, trimmed to what the phone reads). */
const DEMO_MODEL_ANSWER = {
  model: 'claude-opus-5-5',
  slots: {
    talk: { instanceId: 'claude-cli', model: 'claude-opus-5-5', effort: 'high' },
    work: null,
  },
  images: { today: 3, perDay: 20, perTurn: 4 },
  custom: [],
  models: [],
  providers: [{ id: 'claude', instanceId: 'claude-cli', label: 'Claude', models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high' }, { id: 'claude-haiku-5-5', label: 'Haiku 5.5' }] }],
  computers: [],
}

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()

/** Each bot's `talk.usage`, as its chat's row carries it. */
const DEMO_TALK_USAGE: Record<string, unknown> = {
  'bot-inbox': { state: 'shown', provider: 'openai-codex', readAt: minutesAgo(3), limits: [{ label: '5-hour', left: 18, resetsAt: hoursFromNow(1.5) }, { label: 'Weekly', left: 64, resetsAt: hoursFromNow(80) }] },
  'bot-release': { state: 'shown', provider: 'claude-subscription', readAt: minutesAgo(1), limits: [{ label: '5-hour', left: 72.4, resetsAt: hoursFromNow(3.3) }, { label: 'Weekly', left: 41, resetsAt: hoursFromNow(52) }] },
}
