// How a bot's chat, presence and sidebar rows read on the phone, ported from
// mousse/src/renderer/components/bots/botChatShape.ts and shared/bots/personal/chat.ts.
import type {
  BotAskCard,
  BotChatMessage,
  BotChatQuestion,
  BotChecklistState,
  BotChip,
  BotLaunchedThread,
  BotSettingsCard,
  BotWatcherCard,
  BotWorkItem,
  ListBot,
  RemoteBotCard,
} from '../../connection/bots'
import type { LinkState } from '../../connection/computerStore'
import type { LiveState } from '../../net/liveReader'
import { botMessageFrom } from './botMessages'
import { cardHtmlText } from './cardHtml'
import { botGroupTime } from './messageGroups'
import { reminderAtText } from './reminderRows'
import { guardTextCharacters } from './textGuard'
import { collapseBotLimits } from '../lib/usageLimit'
import { plainResultText } from '../timeline/format'

/** How long a thread the bot started stays under "Recent" after it was last updated: six hours. */
export const BOT_LAUNCHED_RECENT_MS = 6 * 60 * 60 * 1000

export function launchedRecent(thread: Pick<BotLaunchedThread, 'updatedAt'>, now: number): boolean {
  return Date.parse(thread.updatedAt) >= now - BOT_LAUNCHED_RECENT_MS
}

export function launchedActive(thread: Pick<BotLaunchedThread, 'status'>): boolean {
  return thread.status === 'running' || thread.status === 'queued' || thread.status === 'paused' || thread.status === 'subagents' || thread.status === 'needs_input'
}

export function launchedGoing(thread: Pick<BotLaunchedThread, 'status'>): boolean {
  return launchedActive(thread) || thread.status === 'on_hold'
}

function launchedRank(status: BotLaunchedThread['status']): number {
  if (status === 'needs_input' || status === 'on_hold') return 1
  if (status === 'idle') return 2
  if (status === 'done' || status === 'failed' || status === 'stopped') return 3
  return 0
}

export function compareLaunched(a: BotLaunchedThread, b: BotLaunchedThread): number {
  return launchedRank(a.status) - launchedRank(b.status)
    || (launchedGoing(a) ? a.startedAt.localeCompare(b.startedAt) : b.updatedAt.localeCompare(a.updatedAt))
    || a.threadId.localeCompare(b.threadId)
}

const CHECK_MARKS: Record<BotChecklistState, string> = { done: '[x]', doing: '[~]', todo: '[ ]', skipped: '[-]' }

/** A sandbox notice's heading, as mobile's card says it. */
export const sandboxTitle = (card: { computer?: string }) =>
  card.computer ? `Command sandbox can’t start on ${card.computer}` : 'Command sandbox can’t start'

/** An offer's state in plain words, as mobile's card says it. */
export function offerStateText(card: { state?: string; sentTo?: string }): string | undefined {
  if (card.state === 'delivered') return card.sentTo ? `Sent to ${card.sentTo}` : 'Sent'
  if (card.state === 'busy') return 'That computer was busy'
  if (card.state === 'expired') return 'Expired'
  if (card.state === 'queued') return 'Waiting to be sent'
  if (card.state === 'unsupported') return 'That computer can’t say whether it was sent'
  return undefined
}

export function plainCard(card: RemoteBotCard): string {
  if (card.type === 'automation') return `${card.did === 'removed' ? 'Removed automation' : 'Automation'}: ${card.name} · ${card.label}`
  if (card.type === 'reminder') return `${card.did === 'removed' ? 'Removed reminder' : 'Reminder'}: ${card.text} · ${reminderAtText(Date.parse(card.dueAt), new Date())}`
  if (card.type === 'watcher') return `Background: ${card.title} · ${card.command}`
  if (card.type === 'offer') return [card.to ? `Offer for ${card.to}` : 'Offer', card.message].join('\n')
  if (card.type === 'sandbox') return [sandboxTitle(card), card.text].join('\n')
  if (card.type === 'settings') return card.changes.map((change) => `${change.name}: ${change.from} → ${change.to}`).join('\n')
  const head = 'title' in card && card.title ? [card.title] : []
  if (card.type === 'facts') return [...head, ...card.rows.map((row) => `${row.label}: ${row.value}`)].join('\n')
  if (card.type === 'checklist') return [...head, ...card.items.map((item) => `${CHECK_MARKS[item.state]} ${item.text}`)].join('\n')
  if (card.type === 'html') return [...head, cardHtmlText(card.html)].filter(Boolean).join('\n') || 'A drawing'
  if (card.type === 'progress') return `${card.done} of ${card.total} · ${card.label}${card.note ? `\n${card.note}` : ''}`
  return [...head, ...card.files.map((file) => `${file.name}${file.caption ? ` (${file.caption})` : ''}`)].join('\n')
}

export function plainCards(cards: readonly RemoteBotCard[] | undefined): string {
  return (cards ?? []).map(plainCard).join('\n\n')
}

export function isWorkStart(chip: BotChip): boolean {
  return chip.icon === 'think' && (chip.text === 'started' || chip.text === 'will start') && Boolean(chip.highlight)
}

export function isNotePassed(chip: BotChip): boolean {
  return chip.icon === 'think' && (chip.text === 'passed on your note' || chip.text === 'noted')
}

function workTitle(chip: BotChip): string {
  return chip.highlight!.split(' · ')[0]!
}

export function workSignalsOf(message: BotChatMessage): { titles: string[]; queued: boolean; noted: boolean; only: boolean; details: string[] } | null {
  if (message.author !== 'bot') return null
  const starts = message.chips.filter(isWorkStart)
  const noted = message.chips.some(isNotePassed)
  if (!starts.length && !noted) return null
  const only = message.kind === 'text' && !message.text.trim() && !message.ask && !message.action && !message.error && !message.questions &&
    !message.attachments?.length && !message.cards?.length &&
    message.chips.every((chip) => isWorkStart(chip) || isNotePassed(chip))
  const details = message.chips.filter((chip) => isWorkStart(chip) || isNotePassed(chip)).flatMap((chip) => (chip.title ? [chip.title] : []))
  return { titles: starts.map(workTitle), queued: starts.length > 0 && starts.every((chip) => chip.text === 'will start'), noted, only, details }
}

/**
 * A background command that belongs to its reply's steps: one that ended, with its result. One that only started is in
 * the list above the message box while it runs. Older computers don't say which it is, and theirs stays a step.
 */
export const endedCommand = (card: RemoteBotCard): card is BotWatcherCard => card.type === 'watcher' && (Boolean(card.result) || !card.started)

/**
 * A bot's reply the transcript doesn't draw: all it did was start a background command, or it has nothing, as what
 * Retry's answer took the place of.
 */
export function backgroundOnly(message: BotChatMessage): boolean {
  return message.author === 'bot' && message.kind === 'text' &&
    (message.cards ?? []).every((card) => card.type === 'watcher' && !card.result) &&
    !message.text.slice(0, message.plainFrom).trim() && !message.chips.length && !message.ask && !message.questions &&
    !message.error && !message.action && !message.actionSentAt && !message.reaction && !message.attachments?.length &&
    !message.applets?.length && !message.reminder
}

export type BotChatRow =
  | { kind: 'message'; message: BotChatMessage }
  | { kind: 'system'; id: string; at: string; text: string; title?: string; of?: string; /** The owner's own message (a tapped answer). */ mine?: true; note?: 'info' | 'error'; copy?: string; expiredReviews?: BotChatMessage[]; secretShare?: string; settings?: BotSettingsCard }

/** A line this view adds to the transcript (a command's result, an address opened); `copy`: words it offers to copy. */
export interface BotWindowLine {
  id: string
  at: string
  text: string
  error?: true
  copy?: string
}

export function withNotes(rows: readonly BotChatRow[], notes: readonly BotWindowLine[]): BotChatRow[] {
  if (!notes.length) return rows as BotChatRow[]
  const merged: BotChatRow[] = []
  let next = 0
  const at = (row: BotChatRow) => Date.parse(row.kind === 'message' ? row.message.at : row.at)
  const toRow = (note: BotWindowLine): BotChatRow => ({ kind: 'system', id: note.id, at: note.at, text: note.text, note: note.error ? 'error' : 'info', ...(note.copy ? { copy: note.copy } : {}) })
  for (const row of rows) {
    while (next < notes.length && Date.parse(notes[next]!.at) < at(row)) merged.push(toRow(notes[next++]!))
    merged.push(row)
  }
  while (next < notes.length) merged.push(toRow(notes[next++]!))
  return merged
}

/** Who sent a message in a run: another of the owner's bots (`botId`, as `botMessageFrom` has it), or an agent thread. */
export interface BotExchangeSender { name: string; botId?: string; threadId?: string }

/**
 * A run of messages the owner's other bots or agent threads sent this bot, one after another (`botMessageFrom`), which the chat folds
 * behind one quiet line ("Juno sent 2 messages") so they don't crowd out the owner's own conversation, as on the
 * computer. `id`: its first message's id; `start` and `end`: its rows (`end` exclusive); `ids`: its messages' ids;
 * `senders`: each sender once, in the order they first wrote.
 */
export interface BotExchange { id: string; start: number; end: number; ids: string[]; senders: BotExchangeSender[] }

/** A message an agent thread sent the bot, as the desktop knows it (`threadMessageRow`): its words, not the bot's. */
const threadMessage = (message: BotChatMessage) => message.kind === 'text' && message.id.startsWith('bm_wake_threadmsg_')

/** The sender of a row another of the owner's bots or an agent thread sent this bot, else undefined. */
function exchangeSender(row: BotChatRow): BotExchangeSender | undefined {
  if (row.kind !== 'message' || row.message.author !== 'bot') return undefined
  const from = botMessageFrom(row.message)
  if (from) return { name: from.name, ...(from.botId ? { botId: from.botId } : {}) }
  const thread = threadMessage(row.message) ? row.message.fromThread : undefined
  return thread ? { name: thread.title?.trim() || 'A thread', threadId: thread.threadId } : undefined
}

/** One thread by its id; one bot by its id when both rows keep it, else by the name each holds. */
const sameSender = (a: BotExchangeSender, b: BotExchangeSender) => (a.threadId || b.threadId ? a.threadId === b.threadId
  : a.botId && b.botId ? a.botId === b.botId : a.name === b.name)

/**
 * The runs of other bots' and threads' messages among `rows`. Any other row ends a run (the bot's reply, the owner's message, a
 * quiet line), and so does a new day (`days[i]`: the day line above row i, when it has one), so a day line never hides
 * inside a fold.
 */
export function botExchanges(rows: readonly BotChatRow[], days: ReadonlyArray<{ day?: string } | undefined>): BotExchange[] {
  const runs: BotExchange[] = []
  let run: BotExchange | undefined
  rows.forEach((row, index) => {
    const from = exchangeSender(row)
    if (!from) { run = undefined; return }
    const id = (row as Extract<BotChatRow, { kind: 'message' }>).message.id
    if (run && !days[index]?.day) {
      run.end = index + 1
      run.ids.push(id)
      if (!run.senders.some((sender) => sameSender(sender, from))) run.senders.push(from)
      return
    }
    run = { id, start: index, end: index + 1, ids: [id], senders: [from] }
    runs.push(run)
  })
  return runs
}

/** The most an opening line says. */
const OPENING_LINE_CHARS = 240

/** A message's opening line, in plain words. */
export function openingLine(message: Pick<BotChatMessage, 'text' | 'plainFrom'>): string {
  const words = (message.plainFrom === undefined ? message.text : message.text.slice(0, message.plainFrom)).replace(/```[\s\S]*?(```|$)/g, '\n')
  const line = [...(words.split('\n').map(plainResultText).find(Boolean) ?? 'An update')]
  return line.length > OPENING_LINE_CHARS ? `${line.slice(0, OPENING_LINE_CHARS - 1).join('').trimEnd()}…` : line.join('')
}

/** A message's words without the plain copy of what is drawn below them: its questions' buttons, its cards and applets. */
export function shownText({ text, plainFrom, questions, cards, applets }: Pick<BotChatMessage, 'text' | 'plainFrom' | 'questions' | 'cards' | 'applets'>): string {
  // A question with no buttons has its answers in that copy alone.
  const drawn = questions?.every(({ choices }) => choices.length) || cards?.length || applets?.length
  return drawn && plainFrom !== undefined ? text.slice(0, plainFrom).trimEnd() : text
}

const NUMBERS = new Intl.ListFormat('en-GB')

/**
 * The quiet lines a message's settled questions leave under it: one for all that ended the same way, named by their
 * numbers ("2 and 3 · Skipped") unless they are all it asked ("Skipped").
 */
export function settledQuestionLines(questions: readonly BotChatQuestion[]): string[] {
  const ended = new Map<string, string[]>()
  for (const [index, question] of questions.entries()) {
    const line = settledQuestionLine(question)
    if (line) ended.set(line, [...(ended.get(line) ?? []), String(index + 1)])
  }
  return [...ended].map(([line, numbers]) => (numbers.length === questions.length ? line : `${NUMBERS.format(numbers)} · ${line}`))
}

/** How a question ended; nothing while it is open, nor when the owner answered it: their own message says so. */
function settledQuestionLine(question: BotChatQuestion): string | undefined {
  if (question.status === 'open') return undefined
  if (question.status === 'withdrawn') return 'No longer needed'
  if (question.status === 'moved_on') return 'You wrote something else'
  if (question.status === 'defaulted') {
    const went = question.answer ? `went with ${question.answer}` : 'went ahead'
    if (question.skipped) return `Skipped · ${went}`
    if (question.late) return `${went.charAt(0).toUpperCase()}${went.slice(1)} · you said ${question.late}`
    return `No answer · ${went}`
  }
  if (question.skipped) return 'Skipped'
  if (question.by === 'chat') return question.answer ? `Answered in chat: ${question.answer}` : 'Answered in chat'
  return undefined
}

/** One question the owner has not answered, as the list above the message box shows it (BotWaiting.tsx). */
export interface WaitingItem {
  /** Its message. */
  id: string
  words: string
  questionId?: string
  /** Its likeliest answer, to tap without opening it. */
  answer?: string
  /** It is not in the chat yet. */
  listed: boolean
}

/** What waits for the owner, in the list's order: what the chat has asked before what it has not yet, the newest first. */
export function waitingItems(open: readonly BotChatMessage[]): WaitingItem[] {
  return [...open].sort((a, b) => Number(Boolean(a.waiting)) - Number(Boolean(b.waiting)) || b.seq - a.seq).map((message) => {
    const open = message.questions?.filter(({ status }) => status === 'open') ?? []
    const question = open.length === 1 ? open[0] : undefined
    const answer = question?.choices[0]?.label
    return { id: message.id, words: open.length > 1 ? `${open.length} questions` : question?.words ?? openingLine(message), ...(question ? { questionId: question.questionId } : {}), ...(answer ? { answer } : {}), listed: message.waiting === true }
  })
}

/**
 * Whether the chat itself stands at a card, which holds what the owner says until it is answered on screen, as on the
 * computer: a question the chat asked, or a permission its turn for one of the owner's messages stopped at. A question of
 * its work or of a thread, and one of its own accord, hold nothing. `open`: every message that waits on the owner.
 */
export function chatWaits(open: readonly BotChatMessage[], messages: readonly BotChatMessage[]): boolean {
  return open.some(({ aside, questions }) => !aside && questions?.some((question) => question.status === 'open' && !question.beside)) ||
    messages.some(({ aside, ask, activationId }) => !aside && ask?.status === 'open' && activationId !== undefined &&
      messages.some((other) => other.author === 'owner' && other.activationId === activationId))
}

/** `rows` with the messages that could not be sent where they were sent (`seq`: the message before them), and the others on their way after all. */
export function withPending(rows: BotChatRow[], pending: readonly BotChatMessage[], failed: ReadonlyMap<string, unknown>): BotChatRow[] {
  if (!pending.length) return rows
  const next = (seq: number): number => {
    const at = rows.findIndex((row) => row.kind === 'message' && row.message.seq > seq)
    if (at < 0) return rows.length
    const [before, row] = [rows[at - 1], rows[at]!]
    // The line of what a reply started belongs to that reply.
    return before?.kind === 'system' && row.kind === 'message' && before.id === `${row.message.id}:started` ? at - 1 : at
  }
  const placed = pending.map((message) => ({ at: failed.has(message.id) ? next(message.seq) : rows.length, row: { kind: 'message' as const, message } }))
  const from = (index: number) => placed.filter(({ at }) => at === index).map(({ row }) => row)
  return [...rows.flatMap((row, index) => [...from(index), row]), ...from(rows.length)]
}

/**
 * What stands above the reply at `index` besides its turn's own messages (what the bot said before a step): the index of
 * that row, and whether one of those messages already quotes what the reply answers. One that quotes another message
 * stands above it: the reply answers something else. `folds`: rows in another bot's run.
 */
export function aboveTurn(rows: readonly BotChatRow[], index: number, folds: ReadonlyMap<number, unknown>): { at: number; quoted: boolean } {
  const row = rows[index]
  const reply = row?.kind === 'message' && row.message.author === 'bot' && row.message.activationId ? row.message : undefined
  let at = index - 1
  for (; reply && !folds.has(at); at -= 1) {
    const own = rows[at]
    if (own?.kind !== 'message' || own.message.author !== 'bot' || own.message.activationId !== reply.activationId) break
    if (reply.replyTo && own.message.replyTo) return { at, quoted: own.message.replyTo.id === reply.replyTo.id }
  }
  return { at, quoted: false }
}

/** "Juno", "Juno and Dotty", "Juno, Dotty and Max". */
export const namesLine = (names: readonly string[]): string => (names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and '))

export function tappedAnswerLine(label: string): string {
  return `You answered “${label}”`
}

export interface OwnerMarks { reaction?: string; passedOn?: boolean; title?: string }

function startedLine(botName: string, titles: readonly string[], queued: boolean): string {
  const named = titles.length > 2 ? `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}` : titles.join(' and ')
  return `${botName} ${queued ? 'will start' : 'started'} ${named}`
}

export function askOnlyNotice(message: BotChatMessage, botName: string): boolean {
  return message.author === 'bot' && !!message.ask && message.text === `${botName} wants to ${message.ask.title}.` &&
    !message.error && !message.questions && !message.action && !message.attachments?.length && !message.cards?.length
}

export function askAnsweredLine(botName: string, ask: Pick<BotAskCard, 'title' | 'status'> & Partial<Pick<BotAskCard, 'note' | 'allowedOnce'>>): string | undefined {
  // Allow once let one command run now: nothing more was given (desktop AskCard's `askAnswerLine`).
  if (ask.status === 'allowed' && ask.allowedOnce) return `Allowed once: ${ask.title}`
  if (ask.status === 'allowed') return ask.title.startsWith('let ‘') ? `You let ${botName}’s automation ${ask.title.slice(4)}` : `You let ${botName} ${ask.title}`
  if (ask.status === 'not_now') return `You said not now to ${botName}: ${ask.title}`
  if (ask.status === 'withdrawn') return ask.title.startsWith('let ‘') && ask.note?.includes('Nothing was allowed.') ? ask.note : `${botName} no longer needs to ${ask.title}`
  return undefined
}

export function chatRows(all: readonly BotChatMessage[], botName: string): { rows: BotChatRow[]; marks: Map<string, OwnerMarks> } {
  // A run that hit a usage limit, again and again, reads as one calm line.
  const messages = collapseBotLimits(all)
  const rows: BotChatRow[] = []
  const marks = new Map<string, OwnerMarks>()
  let lastOwner: string | undefined
  let expired: { schedule: string; count: number; row: Extract<BotChatRow, { kind: 'system' }> } | undefined
  const latestAction = new Map<string, BotChatMessage>()
  for (const message of messages) if (message.action) {
    const first = latestAction.get(message.action.actionId)
    latestAction.set(message.action.actionId, { ...message, action: { ...message.action, askedAt: message.action.askedAt ?? first?.action?.askedAt ?? first?.at ?? message.at } })
  }
  const foldedActions = new Set(messages.filter((message) => message.expiredActionSchedule && message.action).map((message) => message.action!.actionId))
  const nudgeOf = (message: BotChatMessage) => Boolean(message.action && /^bm_action_.*_n[12]$/.test(message.id))
  const earlierLine = (message: BotChatMessage): Extract<BotChatRow, { kind: 'system' }> => ({
    kind: 'system',
    id: message.id,
    at: message.at,
    of: message.id,
    text: `${guardTextCharacters(message.action!.title).replace(/\s+/g, ' ')} · ${nudgeOf(message) ? 'Reminded' : 'Asked'} ${botGroupTime(message.at)}`,
  })
  for (const message of messages) {
    const nudge = nudgeOf(message)
    if (nudge && message.action && foldedActions.has(message.action.actionId)) continue
    if (!nudge && message.expiredActionSchedule) {
      if (expired?.schedule === message.expiredActionSchedule) expired.count++
      else {
        const line: Extract<BotChatRow, { kind: 'system' }> = { kind: 'system', id: message.id, at: message.at, text: 'Expired · not sent', of: message.id }
        expired = { schedule: message.expiredActionSchedule, count: 1, row: line }
        rows.push(line)
      }
      if (message.action) {
        const newest = latestAction.get(message.action.actionId) ?? message
        ;(expired.row.expiredReviews ??= []).push({ ...newest, action: { ...message.action, askedAt: message.action.askedAt ?? message.at } })
      }
      const reviews = expired.row.expiredReviews
      const names = reviews?.map((review) => guardTextCharacters(review.action!.title).replace(/\s+/g, ' '))
      const name = names?.length === expired.count && names.every((title) => title === names[0]) ? `: ${names[0]}` : ''
      expired.row.text = `${expired.count === 1 ? 'Expired' : `${expired.count} expired`} · not sent${name}`
      continue
    }
    if (!nudge) expired = undefined
    if (message.action && latestAction.get(message.action.actionId)?.id !== message.id) {
      rows.push(earlierLine(message))
      continue
    }
    if (message.author === 'owner') lastOwner = message.id
    if (message.author === 'owner' && message.answers?.tapped) {
      const question = message.replyTo && !message.replyTo.gone ? message.replyTo.text : ''
      rows.push({ kind: 'system', id: `${message.id}:answered`, at: message.at, text: tappedAnswerLine(message.text), of: message.id, mine: true, ...(question ? { title: question } : {}) })
      continue
    }
    if (message.systemLine) {
      const settings = message.cards?.find((card) => card.type === 'settings')
      // A `/secform` line shows as the form's chip (`secretShare`, its share id), never as the words the bot is told.
      rows.push({ kind: 'system', id: message.id, at: message.at, text: message.text, of: message.id, ...(message.author === 'owner' ? { mine: true } : {}), ...(message.systemTitle ? { title: message.systemTitle } : {}), ...(message.secretShare ? { secretShare: message.secretShare.shareId } : {}), ...(settings ? { settings } : {}) })
      continue
    }
    // A reply that only started background commands has nothing to show: a running one is listed above the
    // composer, as on the computer, so it never takes a row of the transcript.
    if (backgroundOnly(message)) continue
    const signals = workSignalsOf(message)
    if (signals) {
      const target = message.replyTo?.author === 'owner' ? message.replyTo.id : lastOwner
      const tip = signals.details.join('\n')
      if (target) {
        const mark = { ...marks.get(target) }
        if (signals.titles.length) mark.reaction = '👍'
        if (signals.noted) mark.passedOn = true
        if (tip) mark.title = tip
        marks.set(target, mark)
      }
      if (signals.titles.length) rows.push({ kind: 'system', id: `${message.id}:started`, at: message.at, text: startedLine(botName, signals.titles, signals.queued), ...(tip ? { title: tip } : {}) })
      if (signals.only) continue
    }
    if (askOnlyNotice(message, botName)) {
      if (message.ask!.status === 'open') {
        rows.push({ kind: 'message', message: { ...message, text: '' } })
        continue
      }
      const answered = askAnsweredLine(botName, message.ask!)
      if (answered) {
        rows.push({ kind: 'system', id: `${message.id}:answered`, at: message.at, text: answered, of: message.id })
        continue
      }
    }
    rows.push({ kind: 'message', message: message.action ? latestAction.get(message.action.actionId)! : message })
    const answered = message.ask ? askAnsweredLine(botName, message.ask) : undefined
    if (answered) rows.push({ kind: 'system', id: `${message.id}:answered`, at: message.at, text: answered })
  }
  return { rows, marks }
}

/** The one chat line whose Resume still works: the newest usage-limit line while the bot is paused. */
export function liveResumeLine(messages: readonly BotChatMessage[], bot: Pick<ListBot, 'state'>): string | undefined {
  if (bot.state !== 'paused') return undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]!.error?.action?.kind === 'resume') return messages[index]!.id
  }
  return undefined
}

/** A usage limit's line for the chat's own turn: the paused line says it while the pause holds, and then the answer comes. */
export const chatPauseLine = ({ error }: Pick<BotChatMessage, 'error'>): boolean => error?.chat === true && error.action?.kind === 'resume'

/** The two parts of a step's line: what the bot did, and what with ("Searched the web", "vacuum prices"). */
export function stepWords(chip: BotChip): { text: string; highlight?: string } {
  return { text: chip.text.charAt(0).toUpperCase() + chip.text.slice(1), ...(chip.highlight ? { highlight: chip.highlight } : {}) }
}

/** What an undone line of changed settings says of its Undo (the desktop's `settingsUndoneText`). */
export function settingsUndoneText({ changes, left = [] }: Pick<BotSettingsCard, 'changes' | 'left'>): string {
  if (!left.length) return 'Undone'
  return left.length === changes.length ? 'Not undone: changed since' : `Undone, except what changed since: ${left.join(', ')}`
}

export function runningFor(startedAt: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60_000))
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export type BotPresence = { kind: 'typing' | 'busy' | 'free' | 'offline' | 'paused'; text: string; lead?: BotWorkItem }

export function leadWork(work: readonly BotWorkItem[]): BotWorkItem | undefined {
  const running = work.filter((item) => item.status !== 'queued')
  const pool = running.length ? running : work
  return [...pool].sort((a, b) => a.startedAt.localeCompare(b.startedAt))[0]
}

export function botActiveThreads(bot: Pick<ListBot, 'threads'>): BotLaunchedThread[] {
  return (bot.threads ?? []).filter(launchedActive).sort(compareLaunched)
}

/**
 * `chat.offline` is the computer's own wait for the internet. `computerOffline` means the phone cannot reach the
 * computer: then that saved wait is stale, and the phone may well have internet, so it says the computer is offline.
 */
export function presenceOf(bot: Pick<ListBot, 'state' | 'work' | 'threads' | 'watchers'>, chat: { typing: boolean; offline: boolean; computerOffline?: boolean }): BotPresence {
  if (chat.computerOffline) return { kind: 'offline', text: 'computer offline' }
  if (bot.state === 'paused') return { kind: 'paused', text: 'paused' }
  if (chat.offline) return { kind: 'offline', text: 'waiting for internet' }
  if (chat.typing) return { kind: 'typing', text: 'typing…' }
  const work = bot.work ?? []
  const threads = botActiveThreads(bot)
  const watchers = bot.watchers ?? []
  const lead = leadWork(work)
  if (lead) {
    const more = work.length - 1 + threads.length + watchers.length
    return { kind: 'busy', text: more > 0 ? `${lead.title} +${more}` : lead.title, lead }
  }
  const more = watchers.length ? ` +${watchers.length}` : ''
  if (threads.length === 1) return { kind: 'busy', text: `Managing ${threads[0]!.title}${more}` }
  if (threads.length) return { kind: 'busy', text: `Managing ${threads.length} threads${more}` }
  if (watchers.length === 1) return { kind: 'free', text: `Waiting on ${watchers[0]!.title}` }
  if (watchers.length) return { kind: 'free', text: `Waiting on ${watchers.length} things` }
  return { kind: 'free', text: 'free' }
}

/** Whether the phone can reach the computer the bot runs on, for the chat header's status icon. */
/** `reconnecting`: a link that was open has been coming back for a while (`ComputerView.reconnecting`). */
export type BotHeaderLink = 'open' | 'connecting' | 'reconnecting' | 'lost' | 'removed'

/**
 * The header's link from the computer's link and lists. Lists saved from before a reconnect can
 * show while the link is already open: until live lists arrive the bot's state is old, so that
 * still counts as connecting.
 */
export function botHeaderLink(link: LinkState, listsState: LiveState): BotHeaderLink {
  if (link === 'removed') return 'removed'
  if (link === 'closed' || link === 'error') return 'lost'
  if (link === 'open' && listsState === 'live') return 'open'
  return 'connecting'
}

/**
 * Whether a bot is writing a chat reply now, or held up waiting for the internet, as its header
 * face and status show it. Older computers send no chat, work or threads: for them a working bot
 * counts as typing.
 */
export function botChatActivity(bot: Pick<ListBot, 'state' | 'chat' | 'work' | 'threads' | 'waiting'> | undefined): { typing: boolean; offline: boolean } {
  if (!bot) return { typing: false, offline: false }
  const legacy = bot.chat === undefined && bot.work === undefined && bot.threads === undefined
  const working = Boolean(bot.chat) || (legacy && bot.state === 'working')
  // Either flag: a reply can be queued (a chat record without offline) while all running work waits.
  const offline = Boolean(bot.chat?.offline) || bot.waiting === 'internet'
  return { typing: working && !offline, offline }
}

export type BotHeaderStatusKind = 'free' | 'busy' | 'typing' | 'needs' | 'paused' | 'offline' | 'connecting' | 'disconnected'

/**
 * The small status icon beside a bot's name in its chat header, and the words read out and shown
 * as its tooltip. The computer's link comes first: a bot on an unreachable computer is never "free".
 * A removed phone shows no status: the screen says what happened.
 */
export function botHeaderStatus(
  bot: Pick<ListBot, 'state' | 'stateText' | 'needsOwner' | 'work' | 'threads' | 'watchers'> | undefined,
  chat: { typing: boolean; offline: boolean },
  link: BotHeaderLink = 'open',
): { kind: BotHeaderStatusKind; label: string } | undefined {
  if (link === 'removed') return undefined
  if (link === 'lost') return { kind: 'disconnected', label: 'Computer offline' }
  if (link === 'connecting') return { kind: 'connecting', label: 'Connecting…' }
  if (link === 'reconnecting') return { kind: 'connecting', label: 'Reconnecting…' }
  if (!bot) return undefined
  if (bot.state === 'paused') return { kind: 'paused', label: pausedText(bot) }
  // Only these states' text is about what the bot needs; with the flag alone it describes other work.
  if (bot.state === 'needs_you' || bot.state === 'stuck') return { kind: 'needs', label: bot.stateText || (bot.state === 'stuck' ? 'Stuck' : 'Needs you') }
  if (bot.needsOwner) return { kind: 'needs', label: 'Needs you' }
  const presence = presenceOf(bot, chat)
  if (presence.kind === 'offline') return { kind: 'offline', label: 'Waiting for internet' }
  if (presence.kind === 'typing') return { kind: 'typing', label: 'Typing…' }
  if (presence.kind === 'busy') return { kind: 'busy', label: `Busy: ${presence.text}` }
  if (bot.state === 'working') return { kind: 'busy', label: bot.stateText ? `Busy: ${bot.stateText}` : 'Busy' }
  return { kind: 'free', label: presence.text === 'free' ? 'Free' : `Free: ${presence.text}` }
}

/** A paused bot's state: the computer's "Paused until 14:00" when a usage limit paused it, else "Paused". */
export function pausedText(bot: Pick<ListBot, 'stateText'>): string {
  return bot.stateText.startsWith('Paused') ? bot.stateText.replace(/\.$/, '') : 'Paused'
}

export type BotRowTone = 'working' | 'needs' | 'idle'

/**
 * The line under a bot's name in the Bots list (#1404), in words coloured by `tone`.
 * `resting` is true only for "Idle": its face sleeps at full colour.
 */
export function botRowLine(bot: Pick<ListBot, 'state' | 'stateText' | 'needsOwner' | 'waiting' | 'chat' | 'work' | 'threads' | 'watchers'>, computerOffline = false): { tone: BotRowTone; text: string; resting: boolean } {
  const line = (tone: BotRowTone, text: string, resting = false) => ({ tone, text, resting })
  if (computerOffline) return line('idle', 'Computer offline')
  if (bot.state === 'paused') return line('idle', pausedText(bot))
  if (bot.needsOwner || bot.state === 'needs_you' || bot.state === 'stuck') return line('needs', bot.stateText || 'Needs you')
  const offline = Boolean(bot.chat?.offline) || bot.waiting === 'internet'
  const presence = presenceOf(bot, { typing: Boolean(bot.chat) && !offline, offline })
  if (presence.kind === 'offline') return line('idle', 'Waiting for internet')
  if (presence.kind === 'typing') return line('working', 'Typing…')
  if (presence.kind === 'busy') return line('working', presence.text)
  if (bot.state === 'working') return line('working', bot.stateText || 'Working…')
  if (presence.text !== 'free') return line('idle', presence.text)
  return line('idle', 'Idle', true)
}

export type LaunchedTone = 'working' | 'waiting' | 'idle' | 'done' | 'failed'

export function launchedLook(status: BotLaunchedThread['status']): { tone: LaunchedTone; label: string } {
  if (status === 'needs_input' || status === 'on_hold') return { tone: 'waiting', label: 'waiting on you' }
  if (status === 'queued') return { tone: 'working', label: 'queued' }
  if (status === 'paused') return { tone: 'working', label: 'held' }
  if (status === 'subagents') return { tone: 'working', label: 'waiting on subagents' }
  if (status === 'idle') return { tone: 'idle', label: 'idle' }
  if (status === 'done') return { tone: 'done', label: 'done' }
  if (status === 'failed') return { tone: 'failed', label: 'failed' }
  if (status === 'stopped') return { tone: 'failed', label: 'stopped' }
  return { tone: 'working', label: 'working' }
}

export function launchedGroups(threads: readonly BotLaunchedThread[], now: number): { going: BotLaunchedThread[]; ended: BotLaunchedThread[] } {
  const ordered = [...threads].sort(compareLaunched)
  return { going: ordered.filter(launchedGoing), ended: ordered.filter((thread) => !launchedGoing(thread) && launchedRecent(thread, now)) }
}

export type BotStickerKind = 'typing' | 'browser' | 'web' | 'search' | 'command' | 'file' | 'schedule' | 'memory' | 'working' | 'paused'

export function stickerOf(presence: BotPresence, chip: BotChip | undefined): BotStickerKind | undefined {
  if (presence.kind === 'typing') return 'typing'
  if (presence.kind === 'paused') return 'paused'
  if (presence.kind !== 'busy') return undefined
  if (!chip || presence.lead?.status !== 'running') return 'working'
  if (/browser/.test(chip.text)) return 'browser'
  if (/command/.test(chip.text)) return 'command'
  if (chip.icon === 'search') return 'search'
  if (chip.icon === 'web') return 'web'
  if (chip.icon === 'read' || chip.icon === 'edit') return 'file'
  if (chip.icon === 'schedule') return 'schedule'
  if (chip.icon === 'memory') return 'memory'
  return 'working'
}

/** One voice chat's questions of the bot's own accord: those that waited `before` it, and the last one `said` in it. */
export interface AskedAloud { before: ReadonlySet<string>; said?: string }

/**
 * Which of the messages that wait on the owner a voice chat says next: nobody reads a list while they talk. One at a
 * time, the next once the last one said is answered (one still waiting never came into the chat: it is tried again);
 * what waited before the voice chat stays on the list.
 */
export function nextAloud({ before, said }: AskedAloud, open: readonly BotChatMessage[]): string | undefined {
  if (open.some((message) => message.id === said && !message.waiting)) return undefined
  return open.find((message) => message.waiting && !before.has(message.id))?.id
}
