import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dragConversation, installMatchMedia } from './helpers'
import {
  botActionRefusal,
  botActionRefusalText,
  BotGoneError,
  BotsNotSharedError,
  parseBot,
  parseBotMessage,
  parseDetail,
  SessionBots,
  type BotChatMessage,
  type BotDetail,
  type BotMemoryItem,
  type ComputerBots,
  type ListBot,
} from '../../src/connection/bots'
import { LinkDownError, type ComputerLists } from '../../src/connection/types'
import { botChatCache } from '../../src/connection/botChatCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { fakeFollow, refreshChats } from '../../src/ui/dev/fakeFollow'
import { BotPage } from '../../src/ui/bots/BotPage'
import { BotActionCard } from '../../src/ui/bots/BotActionCard'
import { BotAskReplies } from '../../src/ui/bots/BotAskReplies'
import { resetBotChecklistSettingForTests, setBotChecklistHidden } from '../../src/ui/bots/botChecklistSetting'
import { BotCards } from '../../src/ui/bots/BotCards'
import { BotChat } from '../../src/ui/bots/BotChat'
import { BotHeader } from '../../src/ui/bots/BotHeader'
import { BotMemorySheet } from '../../src/ui/bots/BotMemorySheet'
import { BotMenuSheet } from '../../src/ui/bots/BotMenuSheet'
import { BotPresenceList } from '../../src/ui/bots/BotPresenceSheet'
import { BotQuestions } from '../../src/ui/bots/BotQuestionReplies'
import { BotReminderReplies } from '../../src/ui/bots/BotReminderReplies'
import { BotSteps } from '../../src/ui/bots/BotSteps'
import { BotTasksButton, BotTasksList } from '../../src/ui/bots/BotTasksSheet'
import { BotThreadHeader } from '../../src/ui/bots/BotThreadHeader'
import { Mascot, mascotEyeOffset } from '../../src/ui/bots/Mascot'
import { botChatActivity, botHeaderLink, botHeaderStatus, botRowLine, chatRows, presenceOf } from '../../src/ui/bots/botChatShape'
import { parseBotCommand, statusText } from '../../src/ui/bots/botCommands'
import { botMessageFrom } from '../../src/ui/bots/botMessages'
import { botRetryOf } from '../../src/ui/bots/botRetry'
import { shuffleLook } from '../../src/ui/bots/face/BotLookPicker'
import { BOT_EYES, BOT_KINDS, botEyesOf, botKindOf, DEFAULT_BOT_LOOK } from '../../src/ui/bots/look'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { Sidebar, type RowComputer } from '../../src/ui/sidebar/Sidebar'
import { botWorkJobs } from '../../src/ui/bots/botWorkJobs'
import { jobLabel } from '../../src/ui/components/BackgroundRail'

const EMPTY_LISTS: ComputerLists = { status: {}, receivedAt: 0, projects: [], threads: [], chats: [], bots: [] }

function stubBot(overrides: Partial<ListBot> = {}): ListBot {
  return {
    id: 'bot-1',
    name: 'Pip',
    description: 'Sorts your inbox.',
    look: { kind: 'blob', colour: 'amber', eyes: 'round', accessory: 'none' },
    state: 'idle',
    stateText: '',
    unread: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function stubMessage(overrides: Partial<BotChatMessage> = {}): BotChatMessage {
  return {
    seq: 1,
    id: 'm1',
    at: '2026-11-12T10:00:00.000Z',
    author: 'bot',
    kind: 'text',
    text: 'Hello',
    chips: [],
    ...overrides,
  }
}

function stubBots(overrides: Partial<ComputerBots> = {}): ComputerBots {
  return {
    ...fakeFollow,
    chat: vi.fn(async () => ({ messages: [] })),
    send: vi.fn(async (_botId, text) => stubMessage({ seq: 99, id: 'sent-1', author: 'owner', text })),
    stop: vi.fn(async () => undefined),
    stopWork: vi.fn(async () => undefined),
    markRead: vi.fn(async () => undefined),
    answer: vi.fn(async () => stubMessage()),
    answerAction: vi.fn(async () => null),
    answerQuestion: vi.fn(async (_botId, questionId, answer) => ({
      message: stubMessage({ seq: 50, id: 'ans-1', author: 'owner', text: 'choice' in answer ? answer.choice : answer.text, answers: { questionId, tapped: true } }),
    })),
    snoozeReminder: vi.fn(async (_botId, messageId) => stubMessage({
      id: messageId,
      reminder: { snoozedUntil: '2026-11-12T11:00:00.000Z' },
    })),
    get: vi.fn(async (): Promise<BotDetail> => ({
      summary: stubBot(),
      permissions: [],
      runs: [],
      reminders: [],
    })),
    cancelReminder: vi.fn(async () => ({ summary: stubBot(), permissions: [], runs: [], reminders: [] })),
    memory: vi.fn(async () => []),
    forgetMemory: vi.fn(async () => undefined),
    editMemory: vi.fn(async (_botId, id, text): Promise<BotMemoryItem> => ({ id, kind: 'owner', text })),
    attachment: vi.fn(async () => ({ mimeType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) })),
    removeSchedule: vi.fn(async () => ({ summary: stubBot(), permissions: [], runs: [], reminders: [] })),
    setSchedulePaused: vi.fn(async () => ({ summary: stubBot(), permissions: [], runs: [], reminders: [] })),
    restoreReminder: vi.fn(async () => ({ summary: stubBot(), permissions: [], runs: [], reminders: [] })),
    setPermission: vi.fn(async () => ({ summary: stubBot(), permissions: [], runs: [], reminders: [] })),
    revokePermission: vi.fn(async () => ({ summary: stubBot(), permissions: [], runs: [], reminders: [] })),
    pause: vi.fn(async () => stubBot({ state: 'paused', stateText: 'Paused' })),
    resume: vi.fn(async () => stubBot({ state: 'idle', stateText: '' })),
    create: vi.fn(async () => stubBot()),
    update: vi.fn(async (_botId, patch) => stubBot({ name: patch.name ?? 'Pip', look: patch.look ?? DEFAULT_BOT_LOOK })),
    ...overrides,
  }
}

function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  resetBotChecklistSettingForTests()
  installMatchMedia()
})
afterEach(() => vi.unstubAllGlobals())

/**
 * Inside the calling describe, runs a fake clock that still moves on its own (so findBy/waitFor work), so a test can
 * jump past BotChat's save delay with {@link passSaveDelay} instead of sleeping it out.
 */
function fakeSaveClock(): void {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())
}

/** Lets BotChat's save delay run out. */
const passSaveDelay = () => act(() => vi.advanceTimersByTimeAsync(1300))

describe('connection bot protocol parsing and RPC wiring', () => {
  it('parses rich bot summary, detail, action, question, cards, reminder and memory fields', () => {
    const bot = parseBot({
      id: 'b1',
      name: 'Pip',
      createdAt: '2026-11-01T00:00:00.000Z',
      look: { kind: 'cat', colour: 'rose', eyes: 'happy', eyeColour: 'sage', accessory: 'hat' },
      state: 'working',
      stateText: 'Checking mail',
      needsOwner: true,
      lastReply: 'All caught up.',
      tasks: [{ id: 't1', text: 'Read bills', status: 'in_progress' }, { id: 't2', text: 'Draft reply', status: 'completed' }],
      watchers: [{ id: 'w1', title: 'Wait for CI', command: 'gh run watch', startedAt: '2026-11-12T09:40:00.000Z', until: 'done' }],
      threads: [{ threadId: 'th-1', title: 'CI fix', status: 'running', startedAt: '2026-11-12T09:40:00.000Z', updatedAt: '2026-11-12T09:55:00.000Z' }],
    })
    expect(bot?.look.eyeColour).toBe('sage')
    expect(bot?.needsOwner).toBe(true)
    expect(bot?.lastReply).toBe('All caught up.')
    expect(bot?.tasks).toHaveLength(2)
    expect(bot?.watchers?.[0]?.title).toBe('Wait for CI')
    expect(bot?.threads?.[0]?.threadId).toBe('th-1')

    const msg = parseBotMessage({
      seq: 7,
      id: 'm7',
      at: '2026-11-12T10:00:00.000Z',
      author: 'bot',
      kind: 'text',
      text: 'Summary\nFallback text',
      plainFrom: 7,
      reaction: '👍',
      chips: [{ icon: 'think', text: 'started CI fix', thread: 'th-1', said: 'Check tests', title: 'Opus' }],
      action: {
        actionId: 'a1',
        digest: 'd1',
        title: 'Send email',
        serverName: 'Gmail',
        args: { to: 'sam@example.com' },
        hasHiddenValues: true,
        hiddenPaths: [['headers', 'auth']],
        status: 'open',
        previous: { status: 'failed', at: '2026-11-12T09:59:00.000Z' },
      },
      question: {
        questionId: 'q1',
        choices: [{ label: 'Flat A', detail: 'Near park' }, { label: 'Flat B' }],
        status: 'open',
        defaultLabel: 'Flat A',
      },
      reminder: { expiresAt: '2026-11-12T12:00:00.000Z' },
      pictures: { 'plan.png': { width: 1200, height: 800, hash: 'a' }, 'odd.png': { width: 0, height: 'x' } },
      cards: [
        { type: 'facts', title: 'Invoice', rows: [{ label: 'Total', value: '$42' }] },
        { type: 'progress', done: 2, total: 4, label: 'Halfway' },
      ],
    })
    expect(msg?.plainFrom).toBe(7)
    expect(msg?.reaction).toBe('👍')
    expect(msg?.chips[0]?.thread).toBe('th-1')
    expect(msg?.action?.previous?.status).toBe('failed')
    expect(msg?.questions?.[0]?.choices[0]?.detail).toBe('Near park')
    expect(msg?.reminder?.expiresAt).toBe('2026-11-12T12:00:00.000Z')
    expect(msg?.cards).toHaveLength(2)
    expect(msg?.pictures).toEqual({ 'plan.png': { width: 1200, height: 800 } })

    const detail = parseDetail({
      summary: { id: 'b1', name: 'Pip', state: 'idle', createdAt: '2026-11-01T00:00:00.000Z' },
      permissions: [{ id: 'p1', title: 'search the web', note: '', grantedAt: '2026-11-01T00:00:00.000Z', enabled: true, builtIn: true, under: 'Web' }],
      runs: [{ id: 'r1', label: 'every day · 08:00', kind: 'schedule', name: 'Morning sweep', lastOutcome: 'ok' }],
      reminders: [{ id: 'rem1', text: 'Check PR', dueAt: '2026-11-12T12:00:00.000Z', wake: 'checks PR' }],
      context: { used: 10_000, window: 100_000, lastRequestAt: 1000, cacheTtlMs: 300_000, turn: { cacheRead: 8000, cacheWrite: 1000, fresh: 1000 } },
      usage: { turns: 5, inputPerTurn: 9000, outputPerTurn: 400, cachedShare: 0.8 },
    })
    expect(detail?.permissions[0]?.enabled).toBe(true)
    expect(detail?.permissions[0]?.builtIn).toBe(true)
    expect(detail?.runs[0]?.name).toBe('Morning sweep')
    expect(detail?.reminders?.[0]?.wake).toBe('checks PR')
    expect(detail?.context?.used).toBe(10_000)
    expect(detail?.usage?.turns).toBe(5)
  })

  it('wires new remote RPC methods and parses action refusals', async () => {
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'bots.actions.answer') throw { code: 'conflict', reason: 'bot_action_changed' }
      if (method === 'bots.questions.answer') return { message: stubMessage({ id: 'o1', author: 'owner', text: 'Yes' }) }
      if (method === 'bots.reminders.snooze') return stubMessage({ id: 'r1', reminder: { snoozedUntil: '2026-11-12T11:00:00.000Z' } })
      if (method === 'bots.update') return { bot: stubBot({ name: String(params?.name ?? 'Pip') }) }
      if (method === 'bots.permissions.set') {
        return {
          summary: stubBot(),
          permissions: [{ id: 'p1', title: 'web', note: '', grantedAt: '2026-11-01T00:00:00.000Z', enabled: false }],
          runs: [],
          reminders: [],
        }
      }
      if (method === 'bots.memory.edit') return { entry: { id: 'm1', ref: 'm1v2', kind: 'owner', text: 'Updated' } }
      return {}
    })
    const api = new SessionBots(request)

    const refusal = await api.answerAction('b1', 'a1', 'd1', 'send', { botName: 'Pip', serverName: 'Gmail' })
    expect(refusal?.reason).toBe('bot_action_changed')
    expect(refusal?.text).toContain('This changed since you saw it')
    expect(botActionRefusal({ code: 'bot_action_paused' }, { botName: 'Pip' })?.text).toContain('Resume Pip')
    expect(botActionRefusalText('bot_action_unreachable', { serverName: 'Gmail' })).toContain('Gmail')

    await api.answerQuestion('b1', 'q1', { choice: 'Yes' }, 'req-1')
    expect(request).toHaveBeenCalledWith(
      'bots.questions.answer',
      { botId: 'b1', questionId: 'q1', choice: 'Yes', clientRequestId: 'req-1' },
      expect.objectContaining({ idem: expect.any(String) }),
    )

    await api.snoozeReminder('b1', 'r1', '10m')
    expect(request).toHaveBeenCalledWith(
      'bots.reminders.snooze',
      { botId: 'b1', messageId: 'r1', choice: '10m' },
      expect.objectContaining({ idem: expect.any(String) }),
    )

    const updatedBot = await api.update('b1', { name: 'Pippa' })
    expect(updatedBot.name).toBe('Pippa')

    const updatedDetail = await api.setPermission('b1', 'p1', false)
    expect(updatedDetail.permissions[0]?.enabled).toBe(false)

    const edited = await api.editMemory('b1', 'm1v1', 'Updated')
    expect(edited?.text).toBe('Updated')
  })
})

describe('mascot (#1579) and shuffle look (#1609)', () => {
  it('renders the mascot, cheers on tap, and clamps eye tracking offsets', () => {
    render(<Mascot />)
    const root = screen.getByRole('button')
    expect(root).toHaveAttribute('data-state', 'idle')
    fireEvent.click(root)
    expect(root).toHaveAttribute('data-state', 'happy')

    const box = { left: 100, top: 100, width: 100, height: 100 }
    const farRight = mascotEyeOffset(box, 1000, 150)
    expect(farRight.x).toBeGreaterThan(2)
    expect(Math.hypot(farRight.x, farRight.y)).toBeLessThanOrEqual(4.1)
    const center = mascotEyeOffset(box, 150, 150)
    expect(center).toEqual({ x: 0, y: 0 })
  })

  it('shuffles character kind and eyes as well as colour and accessory', () => {
    const kinds = new Set<string>()
    const eyes = new Set<string>()
    for (let i = 0; i < 120; i += 1) {
      const next = shuffleLook(DEFAULT_BOT_LOOK)
      kinds.add(botKindOf(next))
      eyes.add(botEyesOf(next))
    }
    expect(kinds.size).toBeGreaterThan(1)
    expect(eyes.size).toBeGreaterThan(1)
    for (const k of kinds) expect(BOT_KINDS).toContain(k)
    for (const e of eyes) expect(BOT_EYES).toContain(e)
  })
})

describe('sidebar bots list (#1404, #915, #1579)', () => {
  it('shows empty mascot when there are no bots or chats', () => {
    render(
      <Sidebar
        lists={EMPTY_LISTS}
        tab="chats"
        order="recent"
        onOpenThread={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenBot={vi.fn()}
        onNewBot={vi.fn()}
        canMakeBots
      />,
    )
    expect(screen.getByText('No bots yet')).toBeInTheDocument()
    expect(screen.getByText('The bots on your computers show here.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New bot' })).toBeInTheDocument()
    expect(document.querySelector('.bot-mascot')).not.toBeNull()
  })

  it('says where bots show when this phone cannot make one', () => {
    render(
      <Sidebar
        lists={EMPTY_LISTS}
        tab="chats"
        order="recent"
        onOpenThread={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenBot={vi.fn()}
      />,
    )
    expect(screen.getByText('No bots yet')).toBeInTheDocument()
    expect(screen.getByText('Bots show here from the computers where you have Full.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New bot' })).toBeNull()
  })

  it('lists bots as rows with sleeping idle faces, active tint, unread dot, and foldable sections', () => {
    const activeBot = stubBot({ id: 'b-active', name: 'Pip', state: 'working', stateText: 'Checking mail', unread: 2 })
    const idleBot = stubBot({
      id: 'b-idle',
      name: 'Juno',
      state: 'idle',
      stateText: '',
      unread: 1,
      lastReply: 'CI is green.',
    })
    render(
      <Sidebar
        lists={{ ...EMPTY_LISTS, bots: [idleBot, activeBot] }}
        tab="chats"
        order="recent"
        selectedBotId="b-active"
        onOpenThread={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenBot={vi.fn()}
      />,
    )
    const roster = screen.getByRole('region', { name: 'Bots' })
    const pipRow = within(roster).getByRole('button', { name: 'Message Pip' })
    const junoRow = within(roster).getByRole('button', { name: 'Message Juno' })

    expect(pipRow).toHaveClass('is-active')
    expect(pipRow).toHaveAttribute('aria-current', 'true')
    expect(within(pipRow).queryByLabelText('2 unread')).not.toBeInTheDocument()

    expect(junoRow.querySelector('.bot-row-dot')).not.toBeNull()
    expect(within(junoRow).getByLabelText('1 unread')).toBeInTheDocument()
    expect(within(junoRow).getByText('CI is green.')).toBeInTheDocument()
    expect(junoRow.querySelector('.bot-row-face.is-resting')).not.toBeNull()

    // Section folds and unfolds, persisting to localStorage.
    const foldBtn = screen.getByRole('button', { name: /Bots/i })
    expect(foldBtn).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(foldBtn)
    expect(foldBtn).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Message Pip' })).not.toBeInTheDocument()
    expect(localStorage.getItem('mousse.sidebar.chatsCollapsed')).toContain('"bots":true')
  })

  it('puts the computer on a line of its own under the message, with an icon for what it runs', () => {
    const where: Record<string, RowComputer> = {
      'b-mac': { name: 'Studio Mac', system: 'mac' },
      'b-win': { name: 'Office PC', system: 'windows' },
      'b-linux': { name: 'workshop-tower', system: 'linux' },
      'b-none': { name: 'Attic computer' },
    }
    const bots = Object.keys(where).map((id) => stubBot({ id, name: id, lastReply: `Reply of ${id}.` }))
    render(<Sidebar lists={{ ...EMPTY_LISTS, bots }} tab="chats" order="recent" computerOf={(id) => where[id]} onOpenThread={vi.fn()} onOpenChat={vi.fn()} onOpenBot={vi.fn()} />)
    const drawn = Object.keys(where).map((id) => {
      const row = screen.getByRole('button', { name: `Message ${id}` })
      // The message has its line to itself.
      expect(row.querySelector('.bot-row-state')).toHaveTextContent(new RegExp(`^Reply of ${id}\\.$`))
      const line = row.querySelector('.bot-row-state')!.nextElementSibling!
      expect(line).toHaveTextContent(new RegExp(`^${where[id]!.name}$`))
      return line.querySelector('svg')!.innerHTML
    })
    // A Mac and a Windows PC have marks of their own; Linux and a computer that never said share the monitor.
    expect(new Set(drawn).size).toBe(3)
    expect(drawn[2]).toBe(drawn[3])
  })

  it('says Offline beside the computer, and keeps the last reply in the message line', () => {
    const at = { name: 'Studio Mac', system: 'mac' as const, offline: true }
    const bots = [
      stubBot({ id: 'b-said', name: 'Pip', state: 'working', stateText: 'Checking mail', lastReply: 'CI is green.' }),
      stubBot({ id: 'b-new', name: 'Otto', lastReply: undefined }),
    ]
    render(<Sidebar lists={{ ...EMPTY_LISTS, bots }} tab="chats" order="recent" computerOf={() => at} onOpenThread={vi.fn()} onOpenChat={vi.fn()} onOpenBot={vi.fn()} />)
    const pip = screen.getByRole('button', { name: 'Message Pip' })
    expect(within(pip).getByText('CI is green.')).toHaveAttribute('data-tone', 'idle')
    expect(within(pip).getByText('Offline')).toHaveClass('bot-row-computer__offline')
    // A bot that never replied has nothing else to say there.
    expect(within(screen.getByRole('button', { name: 'Message Otto' })).getByText('Computer offline')).toBeInTheDocument()
  })

  it('has no computer line where rows do not name theirs', () => {
    render(<Sidebar lists={{ ...EMPTY_LISTS, bots: [stubBot({ name: 'Pip' })] }} tab="chats" order="recent" onOpenThread={vi.fn()} onOpenChat={vi.fn()} onOpenBot={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Message Pip' }).querySelector('.bot-row-computer')).toBeNull()
  })

  it('derives row state text and presence cleanly', () => {
    expect(botRowLine(stubBot({ state: 'paused', stateText: 'Paused' })).text).toBe('Paused')
    expect(botRowLine(stubBot({ state: 'working', stateText: 'Drafting notes' })).tone).toBe('working')
    expect(botRowLine(stubBot({ needsOwner: true, stateText: 'Waiting for you' })).tone).toBe('needs')
    expect(presenceOf(stubBot({ state: 'idle' }), { typing: false, offline: false }).kind).toBe('free')
  })

  it('never says the phone waits for internet when only the computer is out of reach', () => {
    // Saved lists still carry the computer's last "waiting for internet".
    const stale = stubBot({ state: 'working', waiting: 'internet' })
    expect(botRowLine(stale, true).text).toBe('Computer offline')
    expect(presenceOf(stale, { typing: false, offline: true, computerOffline: true })).toEqual({ kind: 'offline', text: 'computer offline' })
    expect(botHeaderStatus(stale, { typing: false, offline: true }, 'lost')).toEqual({ kind: 'disconnected', label: 'Computer offline' })
    // The computer reached and saying it waits for internet still shows.
    expect(botRowLine(stale).text).toBe('Waiting for internet')
  })

  it('gives the chat header a status icon and label for every state', () => {
    const quiet = { typing: false, offline: false }
    const running = [{ id: 'wk-1', title: 'Audit inbox', status: 'running' as const, startedAt: '2026-11-12T09:50:00.000Z' }]
    expect(botHeaderStatus(stubBot({ state: 'idle' }), quiet)).toEqual({ kind: 'free', label: 'Free' })
    expect(botHeaderStatus(stubBot({ state: 'idle', watchers: [{ id: 'w1', title: 'Deploy', command: 'gh run watch', startedAt: '2026-11-12T09:50:00.000Z', until: '2026-11-12T10:50:00.000Z' }] }), quiet)).toEqual({ kind: 'free', label: 'Free: Waiting on Deploy' })
    expect(botHeaderStatus(stubBot({ state: 'working', work: running }), quiet)).toEqual({ kind: 'busy', label: 'Busy: Audit inbox' })
    expect(botHeaderStatus(stubBot({ state: 'working', stateText: 'Drafting notes' }), quiet)).toEqual({ kind: 'busy', label: 'Busy: Drafting notes' })
    expect(botHeaderStatus(stubBot({ state: 'working' }), { typing: true, offline: false })).toEqual({ kind: 'typing', label: 'Typing…' })
    expect(botHeaderStatus(stubBot({ state: 'working' }), { typing: false, offline: true })).toEqual({ kind: 'offline', label: 'Waiting for internet' })
    expect(botHeaderStatus(stubBot({ state: 'needs_you', stateText: '' }), quiet)).toEqual({ kind: 'needs', label: 'Needs you' })
    expect(botHeaderStatus(stubBot({ state: 'stuck', stateText: 'Stuck on a login' }), quiet)).toEqual({ kind: 'needs', label: 'Stuck on a login' })
    expect(botHeaderStatus(stubBot({ state: 'paused', needsOwner: true }), quiet)).toEqual({ kind: 'paused', label: 'Paused' })
    // The computer's link wins: a bot on a lost computer is never shown as free.
    expect(botHeaderStatus(stubBot({ state: 'idle' }), quiet, 'lost')).toEqual({ kind: 'disconnected', label: 'Computer offline' })
    expect(botHeaderStatus(undefined, quiet, 'connecting')).toEqual({ kind: 'connecting', label: 'Connecting…' })
    expect(botHeaderStatus(undefined, quiet, 'open')).toBeUndefined()
    // The flag alone: the state's text is about other work, so it is not the label.
    expect(botHeaderStatus(stubBot({ state: 'working', needsOwner: true, stateText: 'Working…' }), quiet)).toEqual({ kind: 'needs', label: 'Needs you' })
    expect(botHeaderStatus(stubBot({ state: 'stuck', stateText: '' }), quiet)).toEqual({ kind: 'needs', label: 'Stuck' })
    // A removed phone shows no status: the screen says what happened.
    expect(botHeaderStatus(stubBot({ state: 'idle' }), quiet, 'removed')).toBeUndefined()
  })

  it('counts lists that are not live after a reconnect as connecting', () => {
    expect(botHeaderLink('open', 'live')).toBe('open')
    expect(botHeaderLink('open', 'catching_up')).toBe('connecting')
    expect(botHeaderLink('open', 'loading')).toBe('connecting')
    expect(botHeaderLink('idle', 'loading')).toBe('connecting')
    expect(botHeaderLink('connecting', 'live')).toBe('connecting')
    expect(botHeaderLink('closed', 'catching_up')).toBe('lost')
    expect(botHeaderLink('error', 'offline')).toBe('lost')
    expect(botHeaderLink('removed', 'loading')).toBe('removed')
  })

  it('reads a bot waiting for internet from its flag, with or without a chat turn', () => {
    const running = [{ id: 'wk-1', title: 'Audit inbox', status: 'running' as const, startedAt: '2026-11-12T09:50:00.000Z' }]
    const background = stubBot({ state: 'working', work: running, waiting: 'internet' })
    expect(botChatActivity(background)).toEqual({ typing: false, offline: true })
    expect(botHeaderStatus(background, botChatActivity(background))).toEqual({ kind: 'offline', label: 'Waiting for internet' })
    expect(botChatActivity(stubBot({ state: 'working', chat: { activationId: 'a1', offline: true } }))).toEqual({ typing: false, offline: true })
    expect(botChatActivity(stubBot({ state: 'working', chat: { activationId: 'a1' } }))).toEqual({ typing: true, offline: false })
    // A queued reply's chat record doesn't hide the flag while all running work waits.
    expect(botChatActivity(stubBot({ state: 'working', chat: { activationId: 'a1' }, waiting: 'internet' }))).toEqual({ typing: false, offline: true })
    // Older computers send no chat, work or threads: working means typing.
    expect(botChatActivity(stubBot({ state: 'working' }))).toEqual({ typing: true, offline: false })
    expect(botChatActivity(undefined)).toEqual({ typing: false, offline: false })
  })

  it('shows the status as an icon beside the name, with no status or computer pill under it', () => {
    const onAbout = vi.fn()
    const onPresence = vi.fn()
    const idle = stubBot({ state: 'idle' })
    const { container, rerender } = render(<BotHeader bot={idle} name="Pip" link="open" onAbout={onAbout} onPresence={onPresence} />)
    expect(screen.getByRole('status')).toHaveTextContent('Pip: Free')
    const icon = container.querySelector('.bot-header__status')!
    expect(icon).toHaveAttribute('data-kind', 'free')
    expect(icon).toHaveAttribute('title', 'Free')
    expect(screen.queryByText('free')).not.toBeInTheDocument()
    expect(container.querySelector('.bot-header__presence, .bot-header__computer')).toBeNull()
    // With nothing to show, a tap on the icon opens About like the rest of the name.
    expect(screen.queryByRole('button', { name: /^Activity/ })).not.toBeInTheDocument()
    fireEvent.click(icon)
    expect(onAbout).toHaveBeenCalledTimes(1)

    // With work running the icon is the Activity button.
    const busy = stubBot({ state: 'working', work: [{ id: 'wk-1', title: 'Audit inbox', status: 'running', startedAt: '2026-11-12T09:50:00.000Z' }] })
    rerender(<BotHeader bot={busy} name="Pip" link="open" onAbout={onAbout} onPresence={onPresence} />)
    fireEvent.click(screen.getByRole('button', { name: 'Activity: Busy: Audit inbox' }))
    expect(onPresence).toHaveBeenCalledTimes(1)
    expect(onAbout).toHaveBeenCalledTimes(1)

    // Without a way to open Activity (no live session) the icon stays a plain icon.
    rerender(<BotHeader bot={busy} name="Pip" link="open" onAbout={onAbout} />)
    expect(screen.queryByRole('button', { name: /^Activity/ })).not.toBeInTheDocument()

    rerender(<BotHeader bot={idle} name="Pip" link="lost" onAbout={onAbout} onPresence={onPresence} />)
    expect(screen.getByRole('status')).toHaveTextContent('Pip: Computer offline')
    expect(container.querySelector('.bot-header__status')).toHaveAttribute('data-kind', 'disconnected')
  })

  it('shows a dropdown arrow after the name only when tapping the name opens About', () => {
    const idle = stubBot({ state: 'idle' })
    const { container, rerender } = render(<BotHeader bot={idle} name="Pip" link="open" onAbout={vi.fn()} />)
    const about = screen.getByRole('button', { name: 'About Pip' })
    expect(about.querySelector('.bot-header__name .bot-header__chevron')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('heading', { name: 'Pip' })).toBeInTheDocument()
    rerender(<BotHeader bot={idle} name="Pip" link="open" />)
    expect(container.querySelector('.bot-header__chevron')).toBeNull()
  })

  it('hides the face sticker until live lists arrive, as saved activity is old', () => {
    const busy = stubBot({ state: 'working', work: [{ id: 'wk-1', title: 'Audit inbox', status: 'running', startedAt: '2026-11-12T09:50:00.000Z' }] })
    const { container, rerender } = render(<BotHeader bot={busy} name="Pip" link="open" />)
    expect(container.querySelector('.bot-sticker')).not.toBeNull()
    rerender(<BotHeader bot={busy} name="Pip" link="connecting" />)
    expect(container.querySelector('.bot-sticker')).toBeNull()
  })
})

describe('held action cards (#1390, #1556, #1545), quick replies, cards and steps', () => {
  it('renders a held action card with masked args, previous notice, and refusal text', async () => {
    const onAnswer = vi.fn(async () => ({ reason: 'bot_action_changed', text: 'This changed since you saw it.' }))
    render(
      <BotActionCard
        botName="Pip"
        onAnswer={onAnswer}
        card={{
          actionId: 'a1',
          digest: 'd1',
          title: 'Send email',
          serverName: 'Gmail',
          args: { to: 'sam@example.com', body: 'Hello \u202Eworld' },
          hasHiddenValues: true,
          hiddenPaths: [['headers', 'token']],
          status: 'open',
          previous: { status: 'failed', at: '2026-11-12T09:58:00.000Z' },
        }}
      />,
    )
    expect(screen.getByText('Send email')).toBeInTheDocument()
    expect(screen.getByText(/Gmail/)).toBeInTheDocument()
    expect(screen.getByText(/already tried exactly this/i)).toBeInTheDocument()
    expect(screen.getByText(/Hidden values will be sent/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onAnswer).toHaveBeenCalledWith('send')
    expect(await screen.findByRole('status')).toHaveTextContent('This changed since you saw it.')
  })

  it('disables Send on tooLarge actions with a computer-only note', () => {
    render(
      <BotActionCard
        botName="Pip"
        onAnswer={vi.fn(async () => null)}
        card={{
          actionId: 'a2',
          digest: 'd2',
          title: 'Upload archive',
          serverName: 'Drive',
          args: null,
          hasHiddenValues: false,
          hiddenPaths: [],
          status: 'open',
          tooLarge: true,
        }}
      />,
    )
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(screen.getByText(/too large/i)).toBeInTheDocument()
  })

  it('handles BotAskReplies details toggle and refusal', async () => {
    const onAnswer = vi.fn(async () => 'Allow this on the computer.')
    render(
      <BotAskReplies
        botName="Pip"
        onAnswer={onAnswer}
        ask={{
          askId: 'ask1',
          title: 'use Terminal',
          note: 'Needs shell access.',
          details: { summary: 'Commands', items: ['npm test'] },
          status: 'open',
        }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByText('Needs shell access.')).toBeInTheDocument()
    expect(screen.getByText('Commands: npm test')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    expect(await screen.findByRole('note')).toHaveTextContent('Allow this on the computer.')
  })

  it('a question answers with a tap, and one the bot went ahead on still does', () => {
    const onAnswer = vi.fn(async () => true)
    const question = { questionId: 'q1', choices: [{ label: 'Morning', detail: '08:00' }, { label: 'Evening' }], other: true, status: 'open' as const }
    const { rerender } = render(<BotQuestions onAnswer={onAnswer} questions={[question]} />)
    fireEvent.click(screen.getByRole('button', { name: /Morning/ }))
    expect(onAnswer).toHaveBeenCalledWith('q1', { choice: 'Morning' })

    rerender(<BotQuestions onAnswer={onAnswer} questions={[{ ...question, status: 'defaulted', answer: 'Morning' }]} />)
    expect(screen.getByText('No answer · went with Morning')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Evening' })).toBeInTheDocument()
  })

  it('handles BotReminderReplies snooze choices and snoozed display', () => {
    const onSnooze = vi.fn(async () => true)
    const future = new Date(Date.now() + 60 * 60_000).toISOString()
    const { rerender } = render(
      <BotReminderReplies reminder={{ expiresAt: future }} onSnooze={onSnooze} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'In 10 min' }))
    expect(onSnooze).toHaveBeenCalledWith('10m')

    rerender(<BotReminderReplies reminder={{ snoozedUntil: future }} onSnooze={onSnooze} />)
    expect(screen.getByRole('note')).toHaveTextContent(/Snoozed until/)
  })

  it('renders BotCards (facts, checklist, progress, automation; not watcher) and BotSteps open thread', () => {
    const onOpenThread = vi.fn()
    render(
      <>
        <BotCards
          bots={stubBots()}
          botId="b1"
          messageId="m1"
          cards={[
            { type: 'facts', title: 'Status', rows: [{ label: 'Build', value: 'Green' }] },
            { type: 'checklist', title: 'Ship', items: [{ text: 'Tests', state: 'done' }, { text: 'Tag', state: 'todo' }] },
            { type: 'progress', done: 3, total: 5, label: '3 of 5' },
            { type: 'watcher', watcherId: 'w1', title: 'Wait for deploy', command: 'gh run watch' },
            { type: 'automation', jobId: 'j1', name: 'Daily digest', label: 'every day · 08:00' },
          ]}
        />
        <BotSteps chips={[{ icon: 'think', text: 'started Deploy fix', thread: 'th-9', said: 'Investigate' }]} onOpenThread={onOpenThread} />
      </>,
    )
    expect(screen.getByText('Green')).toBeInTheDocument()
    expect(screen.getByText('Tests')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3')
    // A background command is not a card in the transcript (it is listed above the composer).
    expect(screen.queryByText('Wait for deploy')).toBeNull()
    expect(screen.queryByTestId('bot-watcher-card')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Reminders' })).getByText('Daily digest')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(onOpenThread).toHaveBeenCalledWith('th-9')
  })
})

describe('BotChat parity: inter-bot bubbles (#1543), working dots (#1275), retry (#1630), slash commands (#1266), find', () => {
  it('parses inter-bot headers, retry payload, and slash commands', () => {
    const interBot = stubMessage({
      id: 'bm_botmsg_bot_juno_12345678-1234-1234-1234-1234567890ab',
      text: '**Message from your bot Juno**\n\n> The release is ready.',
    })
    expect(botMessageFrom(interBot)).toEqual({ name: 'Juno', botId: 'bot_juno', message: 'The release is ready.' })

    const ownerMsg = stubMessage({ seq: 1, id: 'o1', author: 'owner', text: 'Check PR 42', activationId: 'act-retry' })
    const failMsg = stubMessage({ seq: 2, id: 'e1', author: 'bot', kind: 'error', text: '', activationId: 'act-retry', error: { text: 'Timed out' } })
    expect(botRetryOf([ownerMsg, failMsg], failMsg)).toEqual({ text: 'Check PR 42' })
    // Two messages of one turn go again as one: the second's quotes are counted on from the first's.
    const place = { part: 0, start: 4, end: 19 }
    const first = stubMessage({ seq: 1, id: 'o1', author: 'owner', text: '> retry the build\n\nthis?', activationId: 'act-retry', quotes: [{ quote: 0, messageId: 'm7', ...place }] })
    const second = stubMessage({ seq: 2, id: 'o2', author: 'owner', text: '> retry the build\n\nor this?', activationId: 'act-retry', quotes: [{ quote: 0, messageId: 'm9', ...place }] })
    expect(botRetryOf([first, second, { ...failMsg, seq: 3 }], { ...failMsg, seq: 3 })?.quotes).toEqual([{ quote: 0, messageId: 'm7', ...place }, { quote: 1, messageId: 'm9', ...place }])
    // The length limit falls inside the second message's quote: its words are no longer the ones at its place.
    const long = { ...second, text: `${'x'.repeat(32 * 1024 - first.text.length - '\n\n\n\n> retry'.length)}\n\n> retry the build` }
    expect(botRetryOf([first, long, { ...failMsg, seq: 3 }], { ...failMsg, seq: 3 })?.quotes).toEqual([{ quote: 0, messageId: 'm7', ...place }])
    // The computer sent the message without its end, where its quote was.
    expect(botRetryOf([{ ...second, text: 'or this?\n\n… (the rest is on the computer)' }, { ...failMsg, seq: 3 }], { ...failMsg, seq: 3 })).not.toHaveProperty('quotes')

    expect(parseBotCommand('/status')).toEqual({ kind: 'status' })
    expect(parseBotCommand('/clear')).toEqual({ kind: 'desktop_only', name: 'clear' })
    expect(parseBotCommand('/nope')).toEqual({ kind: 'unknown', name: 'nope' })
    expect(statusText(stubBot({ state: 'idle' }), { summary: stubBot({ state: 'idle' }), permissions: [], runs: [], reminders: [] })).toContain('Work: none')
  })

  it('renders inter-bot bubble, typing dots, retry button, slash commands and Find in chat', async () => {
    const juno = stubBot({ id: 'bot_juno', name: 'Juno', look: { kind: 'cat', colour: 'sage', eyes: 'round', accessory: 'none' } })
    const pip = stubBot({
      id: 'bot_pip',
      name: 'Pip',
      state: 'working',
      chat: { activationId: 'act-1' },
      activity: { icon: 'read', text: 'Reading your inbox' },
      status: 'Sorting the newsletters',
    })
    const send = vi.fn(async (_botId: string, text: string) => stubMessage({ seq: 20, id: 'o20', author: 'owner', text }))
    const pause = vi.fn(async () => ({ ...pip, state: 'paused' as const, stateText: 'Paused' }))
    const onOpenMemory = vi.fn()
    const messages: BotChatMessage[] = [
      stubMessage({ seq: 1, id: 'm1', author: 'owner', text: 'Summarize bills', activationId: 'act-fail' }),
      stubMessage({
        seq: 2,
        id: 'bm_botmsg_bot_juno_12345678-1234-1234-1234-1234567890ab',
        author: 'bot',
        text: '**Message from your bot Juno**\n\n> Electricity bill is paid.',
      }),
      stubMessage({ seq: 3, id: 'm3', author: 'bot', kind: 'error', text: '', activationId: 'act-fail', error: { text: 'The provider timed out.' } }),
    ]
    const bots = stubBots({
      chat: vi.fn(async () => ({ messages })),
      send,
      pause,
    })

    const { rerender, container } = render(
      <BotChat
        bot={pip}
        allBots={[pip, juno]}
        bots={bots}
        findSignal={0}
        onOpenMemory={onOpenMemory}
      />,
    )

    // Inter-bot bubble folds behind its line, as on the computer; opened, it renders the sender's name & text.
    fireEvent.click(await screen.findByRole('button', { name: 'Juno sent a message' }))
    expect(await screen.findByText('Electricity bill is paid.')).toBeInTheDocument()
    expect(screen.getByText('Juno')).toBeInTheDocument()
    // Only another bot's message shows a face and name; Pip's own replies and its typing bubble use the full width.
    const faces = container.querySelectorAll('.bot-msg__face')
    expect(faces).toHaveLength(1)
    expect(faces[0]!.closest('.bot-msg')).toHaveClass('is-from-bot')
    expect(container.querySelector('.bot-msg--bot:not(.is-from-bot) .bot-msg__gutter')).toBeNull()
    expect(container.querySelector('.bot-msg--bot:not(.is-from-bot) .bot-msg__meta strong')).toBeNull()

    // Working dots show what the bot says it is doing, not Mousse's chip, as on the desktop (#1275).
    expect(container.querySelector('.bot-typing-status')).toHaveTextContent('Sorting the newsletters')

    // Failed turn shows Retry button and resends the owner's prompt (#1630).
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(send).toHaveBeenCalledWith('bot_pip', 'Summarize bills', undefined, expect.any(String), [], expect.anything()))

    // Slash commands execute locally or show computer-only note (#1266).
    const input = screen.getByPlaceholderText('Message Pip')
    fireEvent.change(input, { target: { value: '/pause' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    expect(await screen.findByText(/Paused: schedules and wake-ups are off/)).toBeInTheDocument()
    expect(pause).toHaveBeenCalledWith('bot_pip')

    fireEvent.change(input, { target: { value: '/memory' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(onOpenMemory).toHaveBeenCalled())

    fireEvent.change(input, { target: { value: '/clear' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    expect(await screen.findByText(/\/clear runs on the computer/)).toBeInTheDocument()

    // Find in chat searches transcript messages.
    rerender(
      <BotChat
        bot={pip}
        allBots={[pip, juno]}
        bots={bots}
        findSignal={1}
        onOpenMemory={onOpenMemory}
      />,
    )
    const search = screen.getByRole('searchbox', { name: 'Find in chat' })
    fireEvent.change(search, { target: { value: 'Electricity' } })
    expect(await screen.findByText('1 of 1')).toBeInTheDocument()
    // Another bot's message is searched by what it says, not the header around it.
    fireEvent.change(search, { target: { value: 'Message from your bot' } })
    expect(await screen.findByText('No matches')).toBeInTheDocument()
  })

  it('folds expired schedule action reviews into a collapsed details row', () => {
    const expired = stubMessage({
      seq: 1,
      id: 'exp1',
      expiredActionSchedule: 'sched-1',
      action: {
        actionId: 'a1',
        digest: 'd1',
        title: 'Post update',
        serverName: 'Slack',
        args: { channel: '#ops' },
        hasHiddenValues: false,
        hiddenPaths: [],
        status: 'expired',
        at: '2026-11-12T10:05:00.000Z',
      },
    })
    const { rows } = chatRows([expired], 'Pip')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe('system')
    if (rows[0]?.kind === 'system') {
      expect(rows[0].expiredReviews).toHaveLength(1)
    }
  })
})

describe('sheets and chrome: About (#1140), Memory, Presence, Tasks, Menu, Header, ThreadHeader', () => {
  it('toggles per-permission switches, hides Remove on built-in permissions, and shows Context & cache', async () => {
    const setPermission = vi.fn(async (): Promise<BotDetail> => ({
      summary: stubBot(),
      permissions: [
        { id: 'p-builtin', title: 'search the web', note: '', grantedAt: '2026-11-01T00:00:00.000Z', enabled: false, builtIn: true },
        { id: 'p-extra', title: 'read Gmail', note: '', grantedAt: '2026-11-01T00:00:00.000Z', enabled: true, under: 'Gmail' },
      ],
      runs: [],
      reminders: [],
      context: { used: 25_000, window: 100_000, lastRequestAt: Date.now() - 10_000, cacheTtlMs: 300_000, turn: { cacheRead: 20_000, cacheWrite: 2000, fresh: 3000 } },
      usage: { turns: 4, inputPerTurn: 10_000, outputPerTurn: 500, cachedShare: 0.75 },
    }))
    const bots = stubBots({
      get: vi.fn(async (): Promise<BotDetail> => ({
        summary: stubBot(),
        permissions: [
          { id: 'p-builtin', title: 'search the web', note: '', grantedAt: '2026-11-01T00:00:00.000Z', enabled: true, builtIn: true },
          { id: 'p-extra', title: 'read Gmail', note: '', grantedAt: '2026-11-01T00:00:00.000Z', enabled: true, under: 'Gmail' },
        ],
        runs: [],
        reminders: [],
        context: { used: 25_000, window: 100_000, lastRequestAt: Date.now() - 10_000, cacheTtlMs: 300_000, turn: { cacheRead: 20_000, cacheWrite: 2000, fresh: 3000 } },
        usage: { turns: 4, inputPerTurn: 10_000, outputPerTurn: 500, cachedShare: 0.75 },
      })),
      setPermission,
    })

    const props = { bots, live: true, onTab: vi.fn(), onClose: vi.fn(), onError: vi.fn(), onStopWork: vi.fn(), onOpenMemory: vi.fn() }
    const { rerender: rerenderAbout } = render(<BotPage {...props} bot={stubBot()} tab="settings" status={{ kind: 'typing', label: 'Typing…' }} />)
    // The page says the header's status, so a tap through from its icon never contradicts it.
    expect(document.querySelector('.bot-about__doing')).toHaveTextContent('Typing…')
    rerenderAbout(<BotPage {...props} bot={stubBot()} tab="settings" />)
    const webSwitch = await screen.findByRole('switch', { name: 'search the web' })
    expect(webSwitch).toHaveAttribute('aria-checked', 'true')
    // Built-in permission has no Remove button; extra permission does.
    expect(screen.queryByRole('button', { name: 'Remove search the web' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove read Gmail' })).toBeInTheDocument()

    fireEvent.click(webSwitch)
    await waitFor(() => expect(setPermission).toHaveBeenCalledWith('bot-1', 'p-builtin', false))

    // Context and cache is on the Models and usage tab.
    rerenderAbout(<BotPage {...props} bot={stubBot()} tab="models" />)
    expect(await screen.findByTestId('bot-about-context')).toHaveTextContent('25%')
    expect(screen.getByTestId('bot-about-usage')).toHaveTextContent('75% cached')
  })

  it('searches, edits, forgets and asks about entries in BotMemorySheet', async () => {
    const editMemory = vi.fn(async (_botId: string, _id: string, text: string): Promise<BotMemoryItem> => ({
      id: 'mem-1',
      ref: 'mem-1v2',
      kind: 'owner',
      text,
    }))
    const onAskAbout = vi.fn()
    const bots = stubBots({
      memory: vi.fn(async () => [
        { id: 'mem-1', ref: 'mem-1v1', kind: 'owner', text: 'Keep summaries short.', learnedAt: '2026-11-10T09:00:00.000Z' },
        { id: 'mem-2', kind: 'note', text: 'Bank emails arrive on Fridays.' },
      ]),
      editMemory,
    })

    render(<BotMemorySheet open bot={stubBot()} bots={bots} onClose={vi.fn()} onAskAbout={onAskAbout} />)
    expect(await screen.findByText('Keep summaries short.')).toBeInTheDocument()
    expect(screen.getByText('Bank emails arrive on Fridays.')).toBeInTheDocument()

    // Edit entry inline.
    const wishRow = screen.getByText('Keep summaries short.').closest('li')!
    fireEvent.click(within(wishRow).getByRole('button', { name: 'Edit' }))
    fireEvent.change(within(wishRow).getByLabelText('Memory text'), { target: { value: 'Keep summaries under 3 lines.' } })
    fireEvent.click(within(wishRow).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(editMemory).toHaveBeenCalledWith('bot-1', 'mem-1v1', 'Keep summaries under 3 lines.'))
    expect(await screen.findByText('Keep summaries under 3 lines.')).toBeInTheDocument()

    // Ask Pip about an entry.
    const noteRow = screen.getByText('Bank emails arrive on Fridays.').closest('li')!
    fireEvent.click(within(noteRow).getByRole('button', { name: 'Ask Pip' }))
    expect(onAskAbout).toHaveBeenCalledWith('Bank emails arrive on Fridays.')
  })

  it('says how long the bot worked for a reply, not how long after the message it answers it came', async () => {
    const reply = (seq: number, more: object) => ({ seq, id: `b${seq}`, at: '2026-11-12T17:30:35.000Z', author: 'bot', kind: 'run_report', text: `Report ${seq}`, chips: [{ icon: 'read', text: 'read the log' }], replyTo: { id: 'o1', author: 'owner', text: 'No' }, ...more })
    const asked = { seq: 1, id: 'o1', at: '2026-11-12T10:00:00.000Z', author: 'owner', kind: 'text', text: 'No', chips: [] }
    const messages = [asked, reply(2, { workedMs: 36_000 }), reply(3, { workedMs: 3_725_000 }), reply(4, {})].map((sent) => parseBotMessage(sent)!)
    const { container } = render(<BotChat bot={stubBot()} bots={stubBots({ chat: vi.fn(async () => ({ messages })) })} />)
    await screen.findByText('Report 4')
    expect([...container.querySelectorAll('.bot-worked')].map((line) => line.textContent)).toEqual(['Worked for 36s', 'Worked for 1h 2m', 'Steps'])
  })

  it('leaves background commands out of the transcript: running ones are chips of the background rail above the composer', async () => {
    const stopWork = vi.fn(async () => undefined)
    const onOpenWork = vi.fn()
    const watcherCard = { type: 'watcher' as const, watcherId: 'w1', title: 'Wait for deploy', command: 'gh run watch' }
    const messages: BotChatMessage[] = [
      stubMessage({ seq: 1, id: 'o1', author: 'owner', text: 'Tell me when the deploy is done' }),
      // A reply that only started the command: no row at all.
      stubMessage({ seq: 2, id: 'b-launch', text: 'Background: Wait for deploy · gh run watch', plainFrom: 0, cards: [watcherCard] }),
      // A reply with words keeps them; the command is one of its steps.
      stubMessage({ seq: 3, id: 'b-words', text: 'Watching it now.\n\nBackground: Wait for deploy · gh run watch', plainFrom: 16, cards: [watcherCard] }),
    ]
    const bot = stubBot({
      work: [{ id: 'wk-1', title: 'Mascot mockups', status: 'running', startedAt: '2026-11-12T09:50:00.000Z', subagents: [{ title: 'Designer', model: 'Opus' }] }],
      watchers: [{ id: 'w1', title: 'Wait for deploy', command: 'gh run watch', startedAt: '2026-11-12T10:00:00.000Z', until: 'done' }],
    })
    const { container } = render(<BotChat bot={bot} bots={stubBots({ chat: vi.fn(async () => ({ messages })), stopWork })} onOpenWork={onOpenWork} />)
    expect(await screen.findByText('Watching it now.')).toBeInTheDocument()
    const transcript = container.querySelector('.bot-transcript')!
    expect(transcript.querySelector('[data-message-id="b-launch"]')).toBeNull()
    expect(within(transcript as HTMLElement).queryByText(/Wait for deploy/)).toBeNull()
    fireEvent.click(within(transcript as HTMLElement).getByRole('button', { name: 'Steps' }))
    expect(within(transcript as HTMLElement).getByText('Ran in the background · Wait for deploy')).toBeInTheDocument()

    // The thread's rail, in the composer's area: one chip per piece of work, and none of them stops anything.
    const rail = screen.getByRole('region', { name: 'Background work' })
    expect(container.querySelector('.bot-chat__composer')?.contains(rail)).toBe(true)
    const chips = within(rail).getAllByRole('button')
    expect(chips.map((chip) => chip.querySelector('.m-bg-pill__title')?.textContent)).toEqual(['Mascot mockups', 'Wait for deploy'])
    expect(chips[0]).toHaveAccessibleName(/^Work: Mascot mockups, running/)
    expect(chips[1]).toHaveAccessibleName(/^Command: Wait for deploy, running/)
    expect(within(rail).queryByRole('button', { name: /^Stop/ })).toBeNull()
    expect(container.querySelector('.bot-work')).toBeNull()

    // A tap opens the bot's page, where Stop is; it stops nothing and opens no sheet of its own.
    fireEvent.click(chips[0]!)
    expect(onOpenWork).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull()
    expect(stopWork).not.toHaveBeenCalled()
  })

  it('says held or queued, never running, on the chip of work that does not run', () => {
    const jobs = botWorkJobs([
      { id: 'q', title: 'Digest', status: 'queued', startedAt: '2026-11-12T10:00:00.000Z' },
      { id: 'p', title: 'Tidy', status: 'paused', startedAt: '2026-11-12T10:00:00.000Z' },
      { id: 'r', title: 'Audit', status: 'running', startedAt: '2026-11-12T10:00:00.000Z' },
    ], [])
    const now = Date.parse('2026-11-12T10:05:00.000Z')
    expect(jobs.map((job) => job.title)).toEqual(['Tidy', 'Audit', 'Digest'])
    expect(jobLabel(jobs[0]!, now)).toBe('Work: Tidy, held, 5m 00s')
    expect(jobLabel(jobs[1]!, now)).toBe('Work: Audit, running, 5m 00s')
    expect(jobLabel(jobs[2]!, now)).toBe('Work: Digest, queued')
  })

  it('colours the chip of work that waits on an answer for attention, keeping its time', async () => {
    const bot = stubBot({ work: [{ id: 'a', title: 'Inbox sort', status: 'paused', waitsFor: 'answer', startedAt: new Date(Date.now() - 60_000).toISOString() }] })
    render(<BotChat bot={bot} bots={stubBots()} onOpenWork={vi.fn()} />)
    const chip = within(await screen.findByRole('region', { name: 'Background work' })).getByRole('button')
    expect(chip).toHaveAccessibleName(/^Work: Inbox sort, waiting on you, 1m 0\ds$/)
    expect(chip.querySelector('.m-bg-pill__face')).toHaveAttribute('data-tone', 'attention')
    expect(chip.querySelector('.m-bg-pill__meta')?.textContent).toMatch(/^1m 0\ds$/)
  })

  it('shows no rail while the bot runs nothing', async () => {
    render(<BotChat bot={stubBot()} bots={stubBots()} onOpenWork={vi.fn()} />)
    await screen.findByPlaceholderText('Message Pip')
    expect(screen.queryByRole('region', { name: 'Background work' })).toBeNull()
  })

  it('lists background commands with Stop on the bot’s page', () => {
    const onStopWork = vi.fn()
    const bot = stubBot({ watchers: [{ id: 'w1', title: 'Wait for deploy', command: 'gh run watch', startedAt: '2026-11-12T10:00:00.000Z', until: 'done' }] })
    render(<BotPresenceList bot={bot} onStopWork={onStopWork} />)
    fireEvent.click(within(screen.getByRole('region', { name: 'Background commands' })).getByRole('button', { name: 'Stop Wait for deploy' }))
    expect(onStopWork).toHaveBeenCalledWith('w1')
  })

  it('hides the checklist pill until the owner chooses Show checklist, and remembers the choice', async () => {
    const onOpenTasks = vi.fn()
    const busyBot = stubBot({ tasks: [{ id: 't1', text: 'Read bills', status: 'completed' }, { id: 't2', text: 'Reply to Sam', status: 'pending' }] })
    const { container, unmount } = render(<BotChat bot={busyBot} bots={stubBots()} onOpenTasks={onOpenTasks} />)
    await screen.findByPlaceholderText('Message Pip')
    expect(screen.queryByRole('button', { name: 'Checklist, 1 open' })).toBeNull()
    expect(container.querySelector('.bot-transcript')).not.toHaveAttribute('data-tasks-pill')
    unmount()

    // The menu opens the checklist while the pill is hidden, and offers to show the pill.
    const onClose = vi.fn()
    const menu = render(<BotMenuSheet open bot={busyBot} bots={stubBots()} onClose={onClose} onOpenTasks={onOpenTasks} />)
    fireEvent.click(screen.getByRole('menuitem', { name: /Checklist\s*1 open/ }))
    expect(onOpenTasks).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show checklist' }))
    expect(JSON.parse(localStorage.getItem('mousse.bots.checklistShown') ?? '[]')).toEqual(['bot-1'])
    menu.unmount()

    // A restart reads the choice back.
    resetBotChecklistSettingForTests()
    render(<BotChat bot={busyBot} bots={stubBots()} onOpenTasks={onOpenTasks} />)
    expect(await screen.findByRole('button', { name: 'Checklist, 1 open' })).toBeInTheDocument()
  })

  it('counts only open tasks on the pill and hides it when none are open', async () => {
    const finishedBot = stubBot({ tasks: [{ id: 't1', text: 'Read bills', status: 'completed' }, { id: 't2', text: 'Old ask', status: 'cancelled' }] })
    setBotChecklistHidden(finishedBot.id, false)
    const { container } = render(<BotChat bot={finishedBot} bots={stubBots()} onOpenTasks={vi.fn()} />)
    await screen.findByPlaceholderText('Message Pip')
    expect(screen.queryByRole('button', { name: /^Checklist/ })).toBeNull()
    expect(container.querySelector('.bot-transcript')).not.toHaveAttribute('data-tasks-pill')
  })

  it('lists open tasks first and folds finished ones under a closed Done section', () => {
    const { container } = render(<BotTasksList tasks={[
      { id: 't1', text: 'Read bills', status: 'completed' },
      { id: 't2', text: 'Reply to Sam', status: 'pending' },
      { id: 't3', text: 'Old ask', status: 'cancelled' },
      { id: 't4', text: 'Fix the bug', status: 'in_progress' },
    ]} />)
    expect(screen.getByText('2 open')).toBeInTheDocument()
    const done = container.querySelector('details.bot-tasks-done') as HTMLDetailsElement
    expect(done.open).toBe(false)
    expect(within(done).getByText('Done')).toBeInTheDocument()
    expect(within(done).getByText('Read bills')).toBeInTheDocument()
    expect(within(done).getByText('Old ask')).toBeInTheDocument()
    expect(done.contains(screen.getByText('Reply to Sam'))).toBe(false)
    expect(done.contains(screen.getByText('Fix the bug'))).toBe(false)
  })

  it('floats the checklist pill above the composer instead of in the header', async () => {
    const onOpenTasks = vi.fn()
    const busyBot = stubBot({ tasks: [{ id: 't1', text: 'Read bills', status: 'completed' }, { id: 't2', text: 'Reply to Sam', status: 'pending' }] })
    setBotChecklistHidden(busyBot.id, false)
    const { container } = render(
      <>
        <BotHeader bot={busyBot} name={busyBot.name} trailing={<button type="button">Menu</button>} />
        <BotChat bot={busyBot} bots={stubBots()} onOpenTasks={onOpenTasks} />
      </>,
    )
    const pill = await screen.findByRole('button', { name: 'Checklist, 1 open' })
    expect(pill).toHaveTextContent('1')
    expect(pill).not.toHaveTextContent('/')
    expect(pill.closest('.bot-chat__composer')).not.toBeNull()
    expect(container.querySelector('.bot-header')?.contains(pill)).toBe(false)
    // The end of the transcript leaves room for the pill.
    expect(container.querySelector('.bot-transcript')).toHaveAttribute('data-tasks-pill', 'true')
    fireEvent.click(pill)
    expect(onOpenTasks).toHaveBeenCalledTimes(1)
  })

  it('renders Presence, Tasks, Menu, Header and ThreadHeader sheets/controls', async () => {
    const onOpenThread = vi.fn()
    const onStopWork = vi.fn()
    const onBackToBot = vi.fn()
    const update = vi.fn(async (_botId: string, patch: { name?: string }) => stubBot({ name: patch.name ?? 'Pip' }))
    const bots = stubBots({ update })
    const busyBot = stubBot({
      state: 'working',
      work: [{ id: 'wk-1', title: 'Audit inbox', status: 'running', startedAt: '2026-11-12T09:50:00.000Z' }],
      threads: [{ threadId: 'th-42', title: 'Fix billing', status: 'running', startedAt: '2026-11-12T09:50:00.000Z', updatedAt: '2026-11-12T09:55:00.000Z' }],
      tasks: [{ id: 't1', text: 'Read bills', status: 'completed' }, { id: 't2', text: 'Reply to Sam', status: 'in_progress' }],
    })
    setBotChecklistHidden(busyBot.id, false)

    render(
      <>
        <BotHeader
          bot={busyBot}
          name={busyBot.name}
          onAbout={vi.fn()}
          onPresence={vi.fn()}
          trailing={<button type="button">Menu</button>}
        />
        <BotTasksButton botId={busyBot.id} tasks={busyBot.tasks} onOpen={vi.fn()} />
        <BotPresenceList bot={busyBot} status="Busy: Audit inbox +1" onStopWork={onStopWork} onOpenThread={onOpenThread} />
        <BotTasksList tasks={busyBot.tasks} />
        <BotMenuSheet open bot={busyBot} bots={bots} onClose={vi.fn()} onAbout={vi.fn()} onFind={vi.fn()} />
        <BotThreadHeader bot={busyBot} onBackToBot={onBackToBot} />
      </>,
    )

    // The header leaves the checklist to the pill above the composer, so only the standalone button shows.
    expect(screen.getAllByRole('button', { name: 'Checklist, 1 open' })).toHaveLength(1)
    expect(screen.getByText('Reply to Sam')).toBeInTheDocument()

    // Now says the header's status in words, as a touch can't show the icon's tooltip.
    expect(screen.getByText('Busy: Audit inbox +1')).toBeInTheDocument()

    // Now opens a thread and stops running work.
    fireEvent.click(screen.getByRole('button', { name: /Fix billing/ }))
    expect(onOpenThread).toHaveBeenCalledWith('th-42')
    fireEvent.click(screen.getByRole('button', { name: 'Stop Audit inbox' }))
    expect(onStopWork).toHaveBeenCalledWith('wk-1')

    // Menu sheet renames bot via bots.update.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    fireEvent.change(screen.getByLabelText('Bot name'), { target: { value: 'Pippa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('bot-1', { name: 'Pippa' }))

    // BotThreadHeader navigates back to the bot.
    fireEvent.click(screen.getByRole('button', { name: /Back to Pip/i }))
    expect(onBackToBot).toHaveBeenCalled()
  })
})

describe('BotChat saved copy', () => {
  it('shows the saved chat after a restart while the computer answers, then saves what it answered', async () => {
    const backend = memoryThreadCacheBackend()
    const before = botChatCache(backend)
    before.scope('acct', 'studio').write('bot-1', { messages: [stubMessage({ seq: 1, id: 'm1', text: 'Saved hello' })], hasMore: false, savedAt: 1 })
    await before.settle()
    // The app restarted: nothing in memory, the copy is in storage.
    const cache = botChatCache(backend)
    const saved = cache.scope('acct', 'studio')
    let answer!: (value: { messages: BotChatMessage[] }) => void
    const chat = vi.fn(() => new Promise<{ messages: BotChatMessage[] }>((resolve) => (answer = resolve)))
    render(<BotChat bot={stubBot()} bots={{ ...stubBots({ chat }), saved }} />)
    expect(await screen.findByText('Saved hello')).toBeInTheDocument()
    answer({ messages: [stubMessage({ seq: 1, id: 'm1', text: 'Saved hello' }), stubMessage({ seq: 2, id: 'm2', text: 'Fresh' })] })
    expect(await screen.findByText('Fresh')).toBeInTheDocument()
    await waitFor(() => expect(saved.peek('bot-1')?.messages.map((message) => message.text)).toEqual(['Saved hello', 'Fresh']), { timeout: 3000 })
  })

  it('forgets the saved chat when the computer no longer shares its bots', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const saved = cache.scope('acct', 'studio')
    saved.write('bot-1', { messages: [stubMessage({ text: 'Saved hello' })], hasMore: false, savedAt: 1 })
    const chat = vi.fn(async () => { throw new BotsNotSharedError() })
    render(<BotChat bot={stubBot()} bots={{ ...stubBots({ chat }), saved }} />)
    await waitFor(() => expect(screen.queryByText('Saved hello')).not.toBeInTheDocument())
    expect(saved.peek('bot-1')).toBeUndefined()
  })
})

describe('BotChat saved copy follows the shown bot and the computer', () => {
  fakeSaveClock()

  it('reopens on the newest shown message when the chat closes during a delayed save', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    const bot = stubBot()
    const before = stubMessage()
    saved.write(bot.id, { messages: [before], hasMore: false, savedAt: 1 })
    const first = { ...stubBots({ chat: async () => ({ messages: [before, stubMessage({ id: 'm2', seq: 2, text: 'Just arrived' })] }) }), saved }
    const { unmount } = render(<BotChat nodeId="studio" bot={bot} bots={first} />)
    expect(await screen.findByText('Just arrived')).toBeInTheDocument()
    unmount()
    const next = { ...stubBots({ chat: () => new Promise<never>(() => {}) }), saved }
    render(<BotChat nodeId="studio" bot={bot} bots={next} />)
    expect(screen.getByText('Just arrived')).toBeInTheDocument()
    expect(screen.queryByText('Loading messages…')).not.toBeInTheDocument()
  })

  it('drops an open page and its pending save when access ends before the chat reopens', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    const bot = stubBot()
    saved.write(bot.id, { messages: [stubMessage()], hasMore: false, savedAt: 1 })
    const first = { ...stubBots({ chat: async () => ({ messages: [stubMessage({ text: 'Before removal' })] }) }), saved }
    const { unmount } = render(<BotChat nodeId="studio" bot={bot} bots={first} />)
    expect(await screen.findByText('Before removal')).toBeInTheDocument()
    await saved.refused(saved.begin())
    unmount()
    render(<BotChat nodeId="studio" bot={bot} bots={{ ...stubBots({ chat: () => new Promise<never>(() => {}) }), saved }} />)
    expect(screen.queryByText('Before removal')).not.toBeInTheDocument()
    expect(await saved.read(bot.id)).toBeUndefined()
  })

  it('drops a late page of the previous bot instead of saving it under the next one', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    let lateA!: (value: { messages: BotChatMessage[] }) => void
    const chat = vi.fn((botId: string) => botId === 'bot-a'
      ? new Promise<{ messages: BotChatMessage[] }>((resolve) => (lateA = resolve))
      : Promise.resolve({ messages: [stubMessage({ seq: 1, id: 'b1', text: 'From B' })] }))
    const bots = { ...stubBots({ chat }), saved }
    const { rerender } = render(<BotChat key="bot-a" bot={stubBot({ id: 'bot-a', name: 'A' })} bots={bots} />)
    rerender(<BotChat key="bot-b" bot={stubBot({ id: 'bot-b', name: 'B' })} bots={bots} />)
    expect(await screen.findByText('From B')).toBeInTheDocument()
    lateA({ messages: [stubMessage({ seq: 9, id: 'a9', text: 'From A' })] })
    await passSaveDelay()
    expect(screen.queryByText('From A')).not.toBeInTheDocument()
    expect(saved.peek('bot-b')?.messages.map((message) => message.text)).toEqual(['From B'])
    expect(saved.peek('bot-a')).toBeUndefined()
  })

  it('clears the copy when the computer answers an empty chat', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    saved.write('bot-1', { messages: [stubMessage({ text: 'Old hello' })], hasMore: false, savedAt: 1 })
    render(<BotChat bot={stubBot()} bots={{ ...stubBots({ chat: vi.fn(async () => ({ messages: [] })) }), saved }} />)
    await waitFor(() => expect(screen.queryByText('Old hello')).not.toBeInTheDocument())
    await waitFor(() => expect(saved.peek('bot-1')).toBeUndefined(), { timeout: 3000 })
  })

  it('forgets every saved chat of the computer when bots are switched off for this phone, and a gone bot', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    saved.write('bot-1', { messages: [stubMessage({ text: 'Saved hello' })], hasMore: false, savedAt: 1 })
    saved.write('bot-2', { messages: [stubMessage({ text: 'Other' })], hasMore: false, savedAt: 1 })
    const off = { ...stubBots({ chat: vi.fn(async () => { throw new BotsNotSharedError() }) }), saved }
    const { unmount } = render(<BotChat bot={stubBot()} bots={off} />)
    await waitFor(() => expect(saved.peek('bot-2')).toBeUndefined())
    unmount()
    saved.write('bot-3', { messages: [stubMessage({ text: 'Gone soon' })], hasMore: false, savedAt: 1 })
    render(<BotChat bot={stubBot({ id: 'bot-3' })} bots={{ ...stubBots({ chat: vi.fn(async () => { throw new BotGoneError() }) }), saved }} />)
    await waitFor(() => expect(saved.peek('bot-3')).toBeUndefined())
  })
})

describe('BotChat saves only under the access it read with', () => {
  fakeSaveClock()

  it('never saves an answer that arrives after the computer was forgotten', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    const saved = cache.scope('acct', 'studio')
    let answer!: (value: { messages: BotChatMessage[] }) => void
    const chat = vi.fn(() => new Promise<{ messages: BotChatMessage[] }>((resolve) => (answer = resolve)))
    render(<BotChat bot={stubBot()} bots={{ ...stubBots({ chat }), saved }} />)
    await waitFor(() => expect(chat).toHaveBeenCalled())
    await cache.clearComputer('acct', 'studio')
    answer({ messages: [stubMessage({ text: 'Late hello' })] })
    expect(await screen.findByText('Late hello')).toBeInTheDocument()
    await passSaveDelay()
    await cache.settle()
    expect(saved.peek('bot-1')).toBeUndefined()
    expect(backend.data.size).toBe(0)
  })

  it('never saves a shown chat once access was lost before its save timer ran', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    const saved = cache.scope('acct', 'studio')
    render(<BotChat bot={stubBot()} bots={{ ...stubBots({ chat: vi.fn(async () => ({ messages: [stubMessage({ text: 'Shown hello' })] })) }), saved }} />)
    expect(await screen.findByText('Shown hello')).toBeInTheDocument()
    await saved.clear()
    await passSaveDelay()
    await cache.settle()
    expect(backend.data.size).toBe(0)
  })

  it('purges the copy of a chat cleared on the computer at once, even when the chat closes right away', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    const saved = cache.scope('acct', 'studio')
    saved.write('bot-1', { messages: [stubMessage({ text: 'Old hello' })], hasMore: false, savedAt: 1 })
    await cache.settle()
    let answer!: (value: { messages: BotChatMessage[] }) => void
    const chat = vi.fn(() => new Promise<{ messages: BotChatMessage[] }>((resolve) => (answer = resolve)))
    const { unmount } = render(<BotChat bot={stubBot()} bots={{ ...stubBots({ chat }), saved }} />)
    await waitFor(() => expect(chat).toHaveBeenCalled())
    answer({ messages: [] })
    await waitFor(() => expect(saved.peek('bot-1')).toBeUndefined())
    unmount()
    await cache.settle()
    expect(backend.data.size).toBe(0)
  })
})

/** The reader scrolls a chat longer than its view to its start (jsdom gives everything a height of 0). */
function scrollToStart(container: HTMLElement) {
  const view = container.querySelector('.m-thread__scroll')!
  Object.defineProperty(view, 'scrollHeight', { value: 900, configurable: true })
  fireEvent.scroll(view, { target: { scrollTop: 0 } })
}

describe('BotChat asks for earlier messages', () => {
  it('the offline notice moving a short chat to its end does not, the reader pulling it down does', async () => {
    const chat = vi.fn((_botId: string, page?: { beforeSeq?: number }) => page?.beforeSeq === undefined
      ? Promise.resolve({ messages: [stubMessage({ seq: 5, id: 'm5', text: 'Hello' })] })
      : new Promise<never>(() => {}))
    const { container } = render(<BotChat bot={stubBot()} bots={stubBots({ chat })} />)
    await screen.findByText('Hello')
    const view = container.querySelector('.m-thread__scroll')!
    Object.defineProperties(view, { scrollHeight: { value: 574 }, clientHeight: { value: 500 } })
    fireEvent.scroll(view, { target: { scrollTop: 74 } })
    expect(screen.queryByText('Loading earlier messages…')).not.toBeInTheDocument()
    fireEvent.scroll(view, { target: { scrollTop: 44 } })
    expect(await screen.findByText('Loading earlier messages…')).toBeInTheDocument()
    expect(screen.getByText('Loading earlier messages…').closest('[role="status"]')).not.toBeNull()
  })

  it('asks once while a page is on its way, and after a failed page only Retry asks again', async () => {
    let fail!: (reason: Error) => void
    let older = 0
    const chat = vi.fn((_botId: string, page?: { beforeSeq?: number }) => {
      if (page?.beforeSeq === undefined) return Promise.resolve({ messages: [stubMessage({ seq: 5, id: 'm5', text: 'Hello' })] })
      older += 1
      return older === 1 ? new Promise<never>((_resolve, reject) => { fail = reject }) : Promise.resolve({ messages: [stubMessage({ seq: 4, id: 'm4', text: 'Earlier' })] })
    })
    const { container } = render(<BotChat bot={stubBot()} bots={stubBots({ chat })} />)
    await screen.findByText('Hello')
    const view = container.querySelector('.m-thread__scroll')!
    Object.defineProperties(view, { scrollHeight: { value: 574 }, clientHeight: { value: 500 } })
    fireEvent.scroll(view, { target: { scrollTop: 44 } })
    fireEvent.scroll(view, { target: { scrollTop: 30 } })
    await screen.findByText('Loading earlier messages…')
    expect(older).toBe(1)
    await act(async () => fail(new Error('offline')))
    expect(await screen.findByText(/Couldn’t load earlier messages/)).toBeInTheDocument()
    fireEvent.scroll(view, { target: { scrollTop: 20 } })
    fireEvent.scroll(view, { target: { scrollTop: 10 } })
    expect(older).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Earlier')).toBeInTheDocument()
    expect(older).toBe(2)
    expect(screen.queryByText(/Couldn’t load earlier messages/)).not.toBeInTheDocument()
    // Once a page came, scrolling up asks by itself again.
    fireEvent.scroll(view, { target: { scrollTop: 40 } })
    await waitFor(() => expect(older).toBe(3))
  })

  it('leaves a link that is down to the connection notice, and goes on asking as the reader scrolls', async () => {
    let older = 0
    const chat = vi.fn((_botId: string, page?: { beforeSeq?: number }) => {
      if (page?.beforeSeq === undefined) return Promise.resolve({ messages: [stubMessage({ seq: 5, id: 'm5', text: 'Hello' })] })
      older += 1
      return older === 1 ? Promise.reject(new LinkDownError()) : new Promise<never>(() => {})
    })
    const { container } = render(<BotChat bot={stubBot()} bots={stubBots({ chat })} />)
    await screen.findByText('Hello')
    const view = container.querySelector('.m-thread__scroll')!
    Object.defineProperties(view, { scrollHeight: { value: 574 }, clientHeight: { value: 500 } })
    fireEvent.scroll(view, { target: { scrollTop: 44 } })
    await waitFor(() => expect(older).toBe(1))
    await waitFor(() => expect(screen.queryByText('Loading earlier messages…')).not.toBeInTheDocument())
    expect(screen.queryByText(/Couldn’t load earlier messages/)).not.toBeInTheDocument()
    fireEvent.scroll(view, { target: { scrollTop: 30 } })
    await waitFor(() => expect(older).toBe(2))
  })

  it('a Retry that meets a link that is down takes the Retry line away and lets scrolling ask again', async () => {
    let older = 0
    const chat = vi.fn((_botId: string, page?: { beforeSeq?: number }) => {
      if (page?.beforeSeq === undefined) return Promise.resolve({ messages: [stubMessage({ seq: 5, id: 'm5', text: 'Hello' })] })
      older += 1
      return older === 1 ? Promise.reject(new Error('offline')) : older === 2 ? Promise.reject(new LinkDownError()) : new Promise<never>(() => {})
    })
    const { container } = render(<BotChat bot={stubBot()} bots={stubBots({ chat })} />)
    await screen.findByText('Hello')
    const view = container.querySelector('.m-thread__scroll')!
    Object.defineProperties(view, { scrollHeight: { value: 574 }, clientHeight: { value: 500 } })
    fireEvent.scroll(view, { target: { scrollTop: 44 } })
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(older).toBe(2))
    await waitFor(() => expect(screen.queryByText(/Couldn’t load earlier messages/)).not.toBeInTheDocument())
    fireEvent.scroll(view, { target: { scrollTop: 30 } })
    await waitFor(() => expect(older).toBe(3))
  })
})

describe('BotChat drops answers asked for before the chat changed', () => {
  fakeSaveClock()

  it('drops an older page asked for before the chat was cleared on the computer', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    const saved = cache.scope('acct', 'studio')
    let latest: BotChatMessage[] = [stubMessage({ seq: 5, id: 'm5', text: 'Before clear' })]
    let olderAnswer!: (value: { messages: BotChatMessage[] }) => void
    const chat = vi.fn((_botId: string, page?: { beforeSeq?: number }) => page?.beforeSeq !== undefined
      ? new Promise<{ messages: BotChatMessage[] }>((resolve) => (olderAnswer = resolve))
      : Promise.resolve({ messages: latest }))
    const bots = { ...stubBots({ chat }), saved }
    const { container } = render(<BotChat bot={stubBot()} bots={bots} />)
    expect(await screen.findByText('Before clear')).toBeInTheDocument()
    scrollToStart(container)
    await waitFor(() => expect(olderAnswer).toBeDefined())
    // Cleared on the computer: its chat is empty.
    latest = []
    await act(refreshChats)
    expect(screen.queryByText('Before clear')).not.toBeInTheDocument()
    // Then a new message.
    latest = [stubMessage({ seq: 6, id: 'm6', text: 'After clear' })]
    await act(refreshChats)
    expect(screen.getByText('After clear')).toBeInTheDocument()
    olderAnswer({ messages: [stubMessage({ seq: 1, id: 'm1', text: 'Deleted long ago' })] })
    await passSaveDelay()
    await cache.settle()
    expect(screen.queryByText('Deleted long ago')).not.toBeInTheDocument()
    expect(saved.peek('bot-1')?.messages.map((message) => message.text) ?? []).not.toContain('Deleted long ago')
  })
})

describe('BotChat access refusals and closed views', () => {
  it('a refusal while loading older messages purges the saved copy', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const saved = cache.scope('acct', 'studio')
    let refuse!: (error: Error) => void
    let shared = true
    const chat = vi.fn((_botId: string, page?: { beforeSeq?: number }) => page?.beforeSeq !== undefined
      ? new Promise<{ messages: BotChatMessage[] }>((_resolve, reject) => (refuse = reject))
      : shared ? Promise.resolve({ messages: [stubMessage({ seq: 5, id: 'm5', text: 'Shown' })] }) : Promise.reject(new BotsNotSharedError()))
    const { container } = render(<><BotChat bot={stubBot()} bots={{ ...stubBots({ chat }), saved }} /><ToastHost /></>)
    expect(await screen.findByText('Shown')).toBeInTheDocument()
    await waitFor(() => expect(saved.peek('bot-1')).toBeDefined(), { timeout: 3000 })
    scrollToStart(container)
    await waitFor(() => expect(refuse).toBeDefined())
    // The computer ends the chat's view as it refuses the page: the chat goes, with no toast about the page.
    shared = false
    refuse(new BotsNotSharedError())
    await act(refreshChats)
    await waitFor(() => expect(saved.peek('bot-1')).toBeUndefined())
    expect(screen.queryByText('Shown')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('an empty answer for a closed view does not erase the reopened chat’s copy', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const saved = cache.scope('acct', 'studio')
    let first!: (value: { messages: BotChatMessage[] }) => void
    let calls = 0
    const chat = vi.fn(() => (++calls === 1
      ? new Promise<{ messages: BotChatMessage[] }>((resolve) => (first = resolve))
      : Promise.resolve({ messages: [stubMessage({ seq: 2, id: 'm2', text: 'Fresh' })] })))
    const bots = { ...stubBots({ chat }), saved }
    const closed = render(<BotChat bot={stubBot()} bots={bots} />)
    await waitFor(() => expect(first).toBeDefined())
    closed.unmount()
    render(<BotChat bot={stubBot()} bots={bots} />)
    expect(await screen.findByText('Fresh')).toBeInTheDocument()
    await waitFor(() => expect(saved.peek('bot-1')).toBeDefined(), { timeout: 3000 })
    first({ messages: [] })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(saved.peek('bot-1')?.messages[0]?.text).toBe('Fresh')
  })
})

describe('BotChat withdraws answers to requests older than a refusal', () => {
  it('older page: a refusal after it was asked drops it', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const saved = cache.scope('acct', 'studio')
    let olderAnswer!: (value: { messages: BotChatMessage[] }) => void
    let gone = false
    const chat = vi.fn((_botId: string, page?: { beforeSeq?: number }) => page?.beforeSeq !== undefined
      ? new Promise<{ messages: BotChatMessage[] }>((resolve) => (olderAnswer = resolve))
      : gone ? Promise.reject(new BotGoneError()) : Promise.resolve({ messages: [stubMessage({ seq: 5, id: 'm5', text: 'Shown' })] }))
    const { container } = render(<BotChat bot={stubBot()} bots={{ ...stubBots({ chat }), saved }} />)
    expect(await screen.findByText('Shown')).toBeInTheDocument()
    scrollToStart(container)
    await waitFor(() => expect(olderAnswer).toBeDefined())
    gone = true
    await act(refreshChats)
    expect(screen.queryByText('Shown')).not.toBeInTheDocument()
    await act(async () => olderAnswer({ messages: [stubMessage({ seq: 1, id: 'm1', text: 'Withdrawn older' })] }))
    expect(screen.queryByText('Withdrawn older')).not.toBeInTheDocument()
    expect(saved.peek('bot-1')).toBeUndefined()
  })
})

describe('BotChat CodeRabbit follow-ups', () => {
  it('sends no read receipt for a saved copy before the computer answers', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    saved.write('bot-1', { messages: [stubMessage({ seq: 12, id: 'm12', text: 'Saved' })], hasMore: false, savedAt: 1 })
    let answer!: (value: { messages: BotChatMessage[] }) => void
    const markRead = vi.fn(async () => undefined)
    const chat = vi.fn(() => new Promise<{ messages: BotChatMessage[] }>((resolve) => (answer = resolve)))
    render(<BotChat bot={stubBot({ unread: 2 })} bots={{ ...stubBots({ chat, markRead }), saved }} />)
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(markRead).not.toHaveBeenCalled()
    answer({ messages: [stubMessage({ seq: 13, id: 'm13', text: 'Live' })] })
    await waitFor(() => expect(markRead).toHaveBeenCalledWith('bot-1', 13))
  })
})

describe('BotChat message selection', () => {
  it('selects messages, copies them oldest first (another bot’s message as its words), and replies to one', async () => {
    const written: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (text: string) => { written.push(text) }) } })
    const pip = stubBot({ id: 'bot_pip', name: 'Pip' })
    const juno = stubBot({ id: 'bot_juno', name: 'Juno' })
    const messages: BotChatMessage[] = [
      stubMessage({ seq: 1, id: 'm1', author: 'owner', text: 'Summarize bills' }),
      stubMessage({ seq: 2, id: 'bm_botmsg_bot_juno_12345678-1234-1234-1234-1234567890ab', author: 'bot', text: '**Message from your bot Juno**\n\n> Electricity bill is paid.' }),
      stubMessage({ seq: 3, id: 'm3', author: 'bot', text: 'All paid.' }),
    ]
    const { container } = render(<BotChat bot={pip} allBots={[pip, juno]} bots={stubBots({ chat: vi.fn(async () => ({ messages })) })} />)
    await screen.findByText('All paid.')
    fireEvent.click(screen.getByRole('button', { name: 'Juno sent a message' }))
    const article = (id: string) => container.querySelector<HTMLElement>(`article[data-message-id="${id}"]`)!
    fireEvent.click(within(article('m3')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(article('m1'))
    fireEvent.click(article(messages[1]!.id))
    const bar = screen.getByRole('toolbar', { name: 'Selected messages' })
    expect(within(bar).getByText('3 selected')).toBeInTheDocument()
    fireEvent.click(within(bar).getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(written).toEqual(['Summarize bills\n\nElectricity bill is paid.\n\nAll paid.']))
    fireEvent.click(within(article('m3')).getByRole('button', { name: 'Select message' }))
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Reply' }))
    expect(screen.getByRole('status', { name: /Replying to Pip/ })).toBeInTheDocument()
  })
})

describe('BotChat selectable messages', () => {
  it('counts shown messages and expired reviews with words, not system lines', async () => {
    const { selectableBotIds } = await import('../../src/ui/bots/BotChat')
    const review = stubMessage({ id: 'r1', text: 'Send the report' })
    const rows: Parameters<typeof selectableBotIds>[0] = [
      { kind: 'message', message: stubMessage({ id: 'm1', text: 'Hi' }) },
      { kind: 'message', message: stubMessage({ id: 'm2', text: '  ' }) },
      { kind: 'system', id: 'm3', at: '2026-11-12T10:00:00.000Z', text: 'Expired · not sent', of: 'm3' },
      { kind: 'system', id: 'g1', at: '2026-11-12T10:00:00.000Z', text: '1 expired', expiredReviews: [review] },
      { kind: 'message', message: stubMessage({ id: 'o1', author: 'owner', text: '' }) },
    ]
    expect([...selectableBotIds(rows)]).toEqual(['m1', 'r1'])
    // Where the bot's messages take a reaction, one without words (a picture alone) can be held for it.
    expect([...selectableBotIds(rows, true)]).toEqual(['m1', 'm2', 'r1'])
  })
})

describe('BotChat keyboard selection', () => {
  it('offers Select message for a question whose shown words are all in its choices', async () => {
    const pip = stubBot({ id: 'bot_pip', name: 'Pip' })
    const asking = stubMessage({
      seq: 1,
      id: 'q-msg',
      text: 'Which flat?\n1. Flat A\n2. Flat B',
      plainFrom: 0,
      questions: [{ questionId: 'q1', choices: [{ label: 'Flat A' }, { label: 'Flat B' }], other: false, status: 'open' }],
    })
    const { container } = render(<BotChat bot={pip} allBots={[pip]} bots={stubBots({ chat: vi.fn(async () => ({ messages: [asking] })) })} />)
    await screen.findAllByRole('button', { name: 'Flat A' })
    const article = container.querySelector<HTMLElement>('article[data-message-id="q-msg"]')!
    fireEvent.click(within(article).getByRole('button', { name: 'Select message' }), { detail: 0 })
    expect(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByText('1 selected')).toBeInTheDocument()
  })
})

describe('BotChat shows a new reply from its top', () => {
  afterEach(() => vi.restoreAllMocks())

  /**
   * A chat whose view is 500 tall over 3000 of messages, scrolled by the test; a new reply `tall` px tall comes at the
   * end as the chat's live view brings it. jsdom draws nothing, so the reply's box is set here.
   */
  async function chatWithReply(tall: number, options: { backgroundFirst?: boolean } = {}) {
    const view = { top: 0, reply: false }
    const height = () => 3000 + (view.reply ? tall : 0)
    const original = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.matches('[data-message-id="m2"]')) return { top: 3000 - view.top, bottom: 3000 + tall - view.top, height: tall } as DOMRect
      return original.call(this)
    })
    let latest = [stubMessage({ seq: 1, id: 'm1', text: 'Earlier' })]
    const chat = vi.fn(async () => ({ messages: latest }))
    const bots = stubBots({ chat })
    const { container } = render(<BotChat bot={stubBot()} bots={bots} />)
    expect(await screen.findByText('Earlier')).toBeInTheDocument()
    const scroller = container.querySelector<HTMLElement>('.m-thread__scroll')!
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: height })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => view.top,
      set: (value: number) => { view.top = Math.max(0, Math.min(value, height() - 500)) },
    })
    const reply = async () => {
      // A reply that only started background work has no row; the one after it is the reply shown.
      const background = stubMessage({ seq: 2, id: 'bg', text: '', cards: [{ type: 'watcher', watcherId: 'w1', title: 'Wait for deploy', command: 'gh run watch' }] })
      latest = [...latest, ...(options.backgroundFirst ? [background] : []), stubMessage({ seq: 3, id: 'm2', text: 'A long answer' })]
      view.reply = true
      await act(refreshChats)
      expect(screen.getByText('A long answer')).toBeInTheDocument()
      fireEvent.scroll(scroller)
    }
    return { scroller, reply, end: () => height() - 500 }
  }

  it('puts the top of a reply taller than the view at the top, and offers Go to latest', async () => {
    const { scroller, reply } = await chatWithReply(1200)
    scroller.scrollTop = 2500
    fireEvent.scroll(scroller)
    await reply()
    expect(scroller.scrollTop).toBe(3000 - 8)
    expect(screen.getByRole('button', { name: 'Go to latest' })).toBeInTheDocument()
  })

  it('stops on the reply shown, past a reply that only started background work', async () => {
    const { scroller, reply } = await chatWithReply(1200, { backgroundFirst: true })
    scroller.scrollTop = 2500
    fireEvent.scroll(scroller)
    await reply()
    expect(scroller.scrollTop).toBe(3000 - 8)
  })

  it('goes to the end when the reply overruns it by no more than the chat counts as at the end', async () => {
    const { scroller, reply, end } = await chatWithReply(494)
    scroller.scrollTop = 2500
    fireEvent.scroll(scroller)
    await reply()
    expect(scroller.scrollTop).toBe(end())
    expect(screen.queryByRole('button', { name: /Go to latest|New message/ })).not.toBeInTheDocument()
  })

  it('shows a reply that fits at the end, as before', async () => {
    const { scroller, reply, end } = await chatWithReply(200)
    scroller.scrollTop = 2500
    fireEvent.scroll(scroller)
    await reply()
    expect(scroller.scrollTop).toBe(end())
    expect(screen.queryByRole('button', { name: /Go to latest|New message/ })).not.toBeInTheDocument()
  })

  it('leaves a reader who scrolled up a little where they are, with New message', async () => {
    const { scroller, reply } = await chatWithReply(1200)
    scroller.scrollTop = 2500
    dragConversation(scroller, 40)
    expect(screen.getByRole('button', { name: 'Go to latest' })).toBeInTheDocument()
    const up = scroller.scrollTop
    expect(up).toBeLessThan(2500)
    await reply()
    expect(scroller.scrollTop).toBe(up)
    expect(screen.getByRole('button', { name: 'New message' })).toBeInTheDocument()
  })
})

describe('BotChat keeps the reader’s place', () => {
  afterEach(() => vi.restoreAllMocks())

  const ROW = 100
  const page = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => stubMessage({ seq: from + index, id: `m${from + index}`, text: `Message ${from + index}` }))

  /**
   * A chat of rows 100 tall in a view 500 tall, laid out from what is drawn. As a phone's browser does, the view keeps
   * the row it holds on to where it is when content comes in above it, except at the very top.
   */
  async function laidOutChat(chat: ComputerBots['chat'], shown: string, extra: Partial<ComputerBots> = {}) {
    const bots = stubBots({ chat, ...extra })
    const draw = (bot: ListBot) => <BotChat bot={bot} bots={bots} />
    const { container, rerender } = render(draw(stubBot()))
    await screen.findByText(shown)
    const scroller = container.querySelector<HTMLElement>('.m-thread__scroll')!
    const rows = () => Array.from(scroller.querySelectorAll('[data-message-id]'))
    let top = 0
    let held: { row: Element; index: number } | undefined
    const hold = () => {
      const index = Math.floor(top / ROW)
      const row = rows()[index]
      held = top > 0 && row ? { row, index } : undefined
    }
    const layout = () => {
      const index = held ? rows().indexOf(held.row) : -1
      if (index >= 0 && index !== held!.index) top += (index - held!.index) * ROW
      hold()
      return rows().length * ROW
    }
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: layout })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => { layout(); return top },
      set: (value: number) => { top = Math.max(0, Math.min(value, layout() - 500)); hold() },
    })
    const original = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroller) return { top: 0, bottom: 500, height: 500 } as DOMRect
      const index = rows().indexOf(this)
      if (index < 0) return original.call(this)
      layout()
      return { top: index * ROW - top, bottom: (index + 1) * ROW - top, height: ROW } as DOMRect
    })
    return { scroller, update: (bot: ListBot) => rerender(draw(bot)), at: (id: string) => scroller.querySelector(`[data-message-id="${id}"]`)!.getBoundingClientRect().top }
  }

  /** Newest page 51–100; the 50 before it are answered when the test says. */
  async function chatWithOlder() {
    let answer!: () => void
    const chat = vi.fn((_botId: string, asked?: { beforeSeq?: number }) => asked?.beforeSeq === undefined
      ? Promise.resolve({ messages: page(51, 50) })
      : new Promise<{ messages: BotChatMessage[] }>((resolve) => { answer = () => resolve({ messages: page(1, 50) }) }))
    const view = await laidOutChat(chat, 'Message 100')
    view.scroller.scrollTop = 70
    const older = async () => {
      await waitFor(() => expect(answer).toBeDefined())
      await act(async () => answer())
      expect(screen.getByText('Message 1')).toBeInTheDocument()
    }
    return { ...view, older }
  }

  it('keeps the message being read where it is when older ones load in front of it', async () => {
    const { scroller, older, at } = await chatWithOlder()
    dragConversation(scroller, 40)
    const before = at('m51')
    expect(before).toBe(-30)
    await older()
    expect(at('m51')).toBe(before)
  })

  it('keeps it there also at the very top, where the browser holds on to nothing', async () => {
    const { scroller, older, at } = await chatWithOlder()
    dragConversation(scroller, 100)
    expect(at('m51')).toBe(0)
    await older()
    expect(at('m51')).toBe(0)
  })

  it('keeps the message being read when more than a page of new ones came while the phone was away', async () => {
    let count = 20
    const chat = vi.fn(async (_botId: string, asked?: { beforeSeq?: number; limit?: number }) => {
      const last = Math.min(count, (asked?.beforeSeq ?? Infinity) - 1)
      const first = Math.max(1, last - (asked?.limit ?? 50) + 1)
      return { messages: page(first, last - first + 1) }
    })
    const { scroller, at } = await laidOutChat(chat, 'Message 20')
    scroller.scrollTop = 1000
    dragConversation(scroller, 40)
    const before = at('m11')
    count = 130
    await act(refreshChats)
    await waitFor(() => expect(screen.getByText('Message 50')).toBeInTheDocument())
    expect(at('m11')).toBe(before)
    expect(Array.from(scroller.querySelectorAll('[data-message-id]'), (row) => row.getAttribute('data-message-id'))).toEqual(page(1, 130).map(({ id }) => id))
  })

  it('shows the end once what was read is gone, as after a clear on the computer', async () => {
    let held = page(1, 20)
    const chat = vi.fn(async (_botId: string, asked?: { beforeSeq?: number; limit?: number }) => ({
      messages: held.filter(({ seq }) => seq < (asked?.beforeSeq ?? Infinity)).slice(-(asked?.limit ?? 50)),
    }))
    const { scroller, at } = await laidOutChat(chat, 'Message 20')
    scroller.scrollTop = 1000
    dragConversation(scroller, 40)
    held = page(21, 60)
    await act(refreshChats)
    await waitFor(() => expect(screen.queryByText('Message 11')).not.toBeInTheDocument())
    expect(scroller.querySelectorAll('[data-message-id]')).toHaveLength(60)
    expect(at('m80')).toBe(400)
    expect(screen.queryByRole('button', { name: /Go to latest|New message/ })).not.toBeInTheDocument()
  })

  it('opens at the end, however much came since the copy on this phone was saved', async () => {
    let answer!: () => void
    const chat = vi.fn(() => new Promise<{ messages: BotChatMessage[] }>((resolve) => { answer = () => resolve({ messages: page(1, 40) }) }))
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    saved.write('bot-1', { messages: page(1, 20), hasMore: false, savedAt: 1 })
    const { at } = await laidOutChat(chat, 'Message 20', { saved })
    await act(async () => answer())
    expect(at('m40')).toBe(400)
    expect(screen.queryByRole('button', { name: /Go to latest|New message/ })).not.toBeInTheDocument()
  })

  it('leaves a reader a little above the end where they are as the bot works and replies, until they are back at the end', async () => {
    let messages = page(1, 20)
    const { scroller, update, at } = await laidOutChat(vi.fn(async () => ({ messages })), 'Message 20')
    scroller.scrollTop = 1500
    dragConversation(scroller, 40)
    const before = at('m20')
    expect(before).toBeGreaterThan(400)
    update(stubBot({ state: 'working', activity: { icon: 'read', text: 'Reading' }, status: 'Reading' }))
    expect(at('m20')).toBe(before)
    messages = page(1, 21)
    await act(refreshChats)
    expect(screen.getByText('Message 21')).toBeInTheDocument()
    expect(at('m20')).toBe(before)
    expect(screen.getByRole('button', { name: 'New message' })).toBeInTheDocument()
    dragConversation(scroller, -300)
    expect(screen.queryByRole('button', { name: /Go to latest|New message/ })).not.toBeInTheDocument()
    messages = page(1, 22)
    await act(refreshChats)
    expect(at('m22')).toBe(400)
  })
})

describe('BotChat folds messages from the owner’s other bots, as on the computer', () => {
  const pip = stubBot({ id: 'bot_pip', name: 'Pip' })
  const juno = stubBot({ id: 'bot_juno', name: 'Juno', look: { kind: 'mousse', colour: 'purple', eyes: 'star', accessory: 'goggles' } })
  const fromJuno = (seq: number, uuidTail: string, words: string, at = '2026-11-12T10:00:00.000Z') => stubMessage({
    seq,
    at,
    id: `bm_botmsg_bot_juno_12345678-1234-1234-1234-${uuidTail}`,
    author: 'bot',
    text: `**Message from your bot Juno**\n\n${words.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}`,
  })
  const LONG = ['Nightly is done.', '', '## Results', '', '- **2,814 tests** ran', '- 0 failures', '', 'Logs: [the nightly logs](https://example.com/nightly)', '', ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the report.`)].join('\n')
  const owner = (seq: number, id: string, text: string, extra: Partial<BotChatMessage> = {}) => stubMessage({ seq, id, author: 'owner', text, at: '2026-11-12T10:01:00.000Z', ...extra })
  const article = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`article[data-message-id="${id}"]`)

  it('finds runs of other bots’ messages, ended by any other row or a new day', async () => {
    const { botExchanges, namesLine } = await import('../../src/ui/bots/botChatShape')
    const rows = [
      fromJuno(1, '000000000001', 'One'),
      stubMessage({ seq: 2, id: 'bm_botmsg_bot_dot_12345678-1234-1234-1234-000000000002', text: '**Message from your bot Dotty**\n\n> Two' }),
      fromJuno(3, '000000000003', 'Three'),
      owner(4, 'o4', 'Mine'),
      stubMessage({ seq: 5, id: 'r5', text: 'Pip’s own reply' }),
      fromJuno(6, '000000000006', 'Six'),
      fromJuno(7, '000000000007', 'Seven'),
    ].map((message) => ({ kind: 'message' as const, message }))
    const days = rows.map((_, index) => (index === 6 ? { day: 'Today' } : {}))
    const runs = botExchanges(rows, days)
    expect(runs.map(({ start, end, senders }) => ({ start, end, senders: senders.map((sender) => sender.name) }))).toEqual([
      { start: 0, end: 3, senders: ['Juno', 'Dotty'] },
      { start: 5, end: 6, senders: ['Juno'] },
      { start: 6, end: 7, senders: ['Juno'] },
    ])
    expect(runs[0]!.id).toBe(rows[0]!.message.id)
    expect(runs[0]!.ids).toEqual(rows.slice(0, 3).map((row) => row.message.id))
    expect(namesLine(['Juno', 'Dotty', 'Max'])).toBe('Juno, Dotty and Max')
  })

  it('folds another bot’s long message behind its line and opens it in place, keeping its formatting and links', async () => {
    const juno1 = fromJuno(2, '000000000002', LONG)
    const messages = [owner(1, 'o1', 'Morning, Pip'), juno1, stubMessage({ seq: 3, id: 'r3', text: 'Pip’s own long reply.\n\n' + 'More words. '.repeat(200), at: '2026-11-12T10:02:00.000Z' })]
    const { container } = render(<BotChat bot={pip} allBots={[pip, juno]} bots={stubBots({ chat: vi.fn(async () => ({ messages })) })} />)
    const line = await screen.findByRole('button', { name: 'Juno sent a message' })
    expect(line).toHaveAttribute('aria-expanded', 'false')
    expect(line.querySelectorAll('.bot-exchange-faces > *')).toHaveLength(1)
    // Folded: none of its words are drawn. The owner's message and Pip's own reply are never folded.
    expect(article(container, juno1.id)).toBeNull()
    expect(screen.queryByText('Nightly is done.')).toBeNull()
    expect(screen.getByText('Morning, Pip')).toBeInTheDocument()
    expect(article(container, 'r3')).toHaveTextContent('More words.')
    expect(container.querySelectorAll('.bot-exchange-line')).toHaveLength(1)

    fireEvent.click(line)
    expect(line).toHaveAttribute('aria-expanded', 'true')
    const opened = article(container, juno1.id)!
    expect(opened).toHaveClass('is-from-bot')
    expect(within(opened).getByText('Juno')).toBeInTheDocument()
    expect(within(opened).getByRole('heading', { name: 'Results' })).toBeInTheDocument()
    expect(within(opened).getByText('2,814 tests').tagName).toBe('STRONG')
    expect(within(opened).getByRole('link', { name: 'the nightly logs' })).toHaveAttribute('href', 'https://example.com/nightly')
    expect(opened).toHaveTextContent('Line 30 of the report.')
    // The line stays where it was, the same button, so focus stays on it.
    expect(screen.getByRole('button', { name: 'Juno sent a message' })).toBe(line)

    fireEvent.click(line)
    expect(line).toHaveAttribute('aria-expanded', 'false')
    expect(article(container, juno1.id)).toBeNull()
  })

  it('keeps an opened run open as new messages arrive and the run grows, and folds a new run', async () => {
    let messages: BotChatMessage[] = [owner(1, 'o1', 'Morning, Pip'), fromJuno(2, '000000000002', LONG)]
    const chat = vi.fn(async () => ({ messages }))
    const bots = stubBots({ chat })
    const { container } = render(<BotChat bot={pip} allBots={[pip, juno]} bots={bots} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Juno sent a message' }))
    expect(article(container, messages[1]!.id)).not.toBeNull()

    // Juno writes again right after, then Pip replies, then Juno once more: the first run grows and stays open, the
    // new run folds.
    messages = [...messages, fromJuno(3, '000000000003', 'And one more thing.', '2026-11-12T10:03:00.000Z'), stubMessage({ seq: 4, id: 'r4', text: 'Thanks, Juno.', at: '2026-11-12T10:04:00.000Z' }), fromJuno(5, '000000000005', 'Later news.', '2026-11-12T10:05:00.000Z')]
    await act(refreshChats)
    expect(screen.getByText('Thanks, Juno.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Juno sent 2 messages' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('And one more thing.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Juno sent a message' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Later news.')).toBeNull()
  })

  it('folds the saved copy too, and an opened run stays open when the computer answers', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    const juno1 = fromJuno(2, '000000000002', LONG)
    saved.write('bot_pip', { messages: [owner(1, 'o1', 'Morning, Pip'), juno1], hasMore: false, savedAt: 1 })
    let answer!: (value: { messages: BotChatMessage[] }) => void
    const chat = vi.fn(() => new Promise<{ messages: BotChatMessage[] }>((resolve) => (answer = resolve)))
    const { container } = render(<BotChat bot={{ ...pip, last: { text: 'Fresh', at: '2026-11-12T10:09:00.000Z', author: 'bot' } }} allBots={[pip, juno]} bots={{ ...stubBots({ chat }), saved }} />)
    const line = await screen.findByRole('button', { name: 'Juno sent a message' })
    expect(article(container, juno1.id)).toBeNull()
    fireEvent.click(line)
    expect(article(container, juno1.id)).not.toBeNull()
    await act(async () => answer({ messages: [owner(1, 'o1', 'Morning, Pip'), juno1, stubMessage({ seq: 3, id: 'r3', text: 'Fresh', at: '2026-11-12T10:09:00.000Z' })] }))
    expect(await screen.findByText('Fresh')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Juno sent a message' })).toHaveAttribute('aria-expanded', 'true')
    expect(article(container, juno1.id)).not.toBeNull()
  })

  it('opens the run of a folded message Find in chat lands on', async () => {
    const juno1 = fromJuno(2, '000000000002', LONG)
    const messages = [owner(1, 'o1', 'Morning, Pip'), juno1]
    const bots = stubBots({ chat: vi.fn(async () => ({ messages })) })
    const { container, rerender } = render(<BotChat bot={pip} allBots={[pip, juno]} bots={bots} />)
    await screen.findByRole('button', { name: 'Juno sent a message' })
    rerender(<BotChat bot={pip} allBots={[pip, juno]} bots={bots} findSignal={1} />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find in chat' }), { target: { value: 'Line 30 of the report' } })
    expect(await screen.findByText('1 of 1')).toBeInTheDocument()
    await waitFor(() => expect(article(container, juno1.id)).not.toBeNull())
    expect(screen.getByRole('button', { name: 'Juno sent a message' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('opens the run of a folded message a reply quotes', async () => {
    const juno1 = fromJuno(2, '000000000002', 'Electricity bill is paid.')
    // Right under the folded run, the reply still shows what it answers: the message above it is folded away.
    const messages = [
      juno1,
      owner(4, 'o4', 'Which bill?', { at: '2026-11-12T10:02:00.000Z', replyTo: { id: juno1.id, author: 'bot', text: 'Electricity bill is paid.' } }),
    ]
    const { container } = render(<BotChat bot={pip} allBots={[pip, juno]} bots={stubBots({ chat: vi.fn(async () => ({ messages })) })} />)
    await screen.findByText('Which bill?')
    expect(article(container, juno1.id)).toBeNull()
    fireEvent.click(container.querySelector<HTMLButtonElement>(`article[data-message-id="o4"] .bot-reply-quote`)!)
    await waitFor(() => expect(article(container, juno1.id)).not.toBeNull())
    expect(screen.getByRole('button', { name: 'Juno sent a message' })).toHaveAttribute('aria-expanded', 'true')
    // Opened, the quoted message is right above again, so the quote goes, as before.
    expect(container.querySelector('article[data-message-id="o4"] .bot-reply-quote')).toBeNull()
  })

  it('a reply after a line of the same turn does not quote the question again; asked elsewhere, only the first of them quotes it', async () => {
    const asked = { id: 'o1', author: 'owner' as const, text: 'Write a guide' }
    const line = stubMessage({ seq: 2, id: 'l2', text: 'I’ll write it now.', activationId: 'act_1', replyTo: asked, at: '2026-11-12T10:01:00.000Z' })
    const reply = stubMessage({ seq: 3, id: 'r3', text: 'It takes a minute.', activationId: 'act_1', replyTo: asked, at: '2026-11-12T10:01:05.000Z' })
    const quotes = (container: HTMLElement) => [...container.querySelectorAll('.bot-reply-quote')].map((quote) => quote.closest('article')!.getAttribute('data-message-id'))
    const show = async (messages: BotChatMessage[]) => {
      const { container, unmount } = render(<BotChat bot={pip} allBots={[pip]} bots={stubBots({ chat: vi.fn(async () => ({ messages })) })} />)
      await screen.findByText('It takes a minute.')
      const found = quotes(container)
      unmount()
      return found
    }
    const question = owner(1, 'o1', 'Write a guide', { at: '2026-11-12T10:00:00.000Z' })
    expect(await show([question, line, reply])).toEqual([])
    // The owner wrote again before the line: it says what it answers, and the reply under it does not say it twice.
    expect(await show([question, owner(1.5, 'o2', 'And a list', { at: '2026-11-12T10:00:30.000Z' }), line, reply])).toEqual(['l2'])
    // The owner wrote between the two: the reply says it again.
    expect(await show([question, line, owner(2.5, 'o2', 'And a list', { at: '2026-11-12T10:01:02.000Z' }), reply])).toEqual(['r3'])
    // The same turn read the owner's next message too and answers that: the line between them answers something else.
    const next = owner(1.5, 'o2', 'And a list', { at: '2026-11-12T10:00:30.000Z' })
    expect(await show([question, next, line, { ...reply, replyTo: { id: 'o2', author: 'owner' as const, text: 'And a list' } }])).toEqual(['l2', 'r3'])
  })

  it('says under a reply cut off in the middle that it was stopped', async () => {
    const messages = [owner(1, 'o1', 'Tell me all'), stubMessage({ seq: 2, id: 'r2', text: 'First of', cut: true }), stubMessage({ seq: 3, id: 'r3', text: 'All of it.' })]
    const { container } = render(<BotChat bot={pip} allBots={[pip]} bots={stubBots({ chat: vi.fn(async () => ({ messages })) })} />)
    await screen.findByText('All of it.')
    expect(within(article(container, 'r2')!).getByText('Stopped')).toBeInTheDocument()
    expect(within(article(container, 'r3')!).queryByText('Stopped')).toBeNull()
  })

  it('leaves a reader who opened a run at the end where they are when the chat updates', async () => {
    const view = { top: 0, open: false }
    const height = () => 3000 + (view.open ? 1000 : 0)
    const messages = [owner(1, 'o1', 'Morning, Pip'), fromJuno(2, '000000000002', LONG)]
    const bots = stubBots({ chat: vi.fn(async () => ({ messages })) })
    const { container, rerender } = render(<BotChat bot={pip} allBots={[pip, juno]} bots={bots} />)
    const line = await screen.findByRole('button', { name: 'Juno sent a message' })
    const scroller = container.querySelector<HTMLElement>('.m-thread__scroll')!
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: height })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => view.top,
      set: (value: number) => { view.top = Math.max(0, Math.min(value, height() - 500)) },
    })
    scroller.scrollTop = 2500
    fireEvent.scroll(scroller)
    // Opening the run adds its words under the line; the chat does not scroll for it.
    view.open = true
    fireEvent.click(line)
    expect(scroller.scrollTop).toBe(2500)
    // Pip starts working: an ordinary update leaves the reader in the message they opened.
    rerender(<BotChat bot={{ ...pip, state: 'working', activity: { icon: 'read', text: 'Reading' }, status: 'Reading' }} allBots={[pip, juno]} bots={bots} />)
    expect(await screen.findByText('Reading')).toBeInTheDocument()
    expect(scroller.scrollTop).toBe(2500)
    expect(line).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Go to latest' })).toBeInTheDocument()
  })
})
