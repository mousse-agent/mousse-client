// Voice chat with a bot, from what its computer sends to what is said aloud: each answer as it is written, once, and only
// to the words it answers. The chat (`FollowedBot`), what voice chat is given of it and voice chat itself are the real ones.
//
// Inputs: when the owner speaks (after an answer, over it, while it still comes, as it ends), what the turn had read as it
// wrote a text, how a text ends (posted in order, late, rewritten, after a link drop, never), and what the bot waits for.
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotChatMessage } from '../../src/connection/bots'
import { FollowedBot, type BotChatShown } from '../../src/connection/followedBot'
import type { HeardPart } from '../../src/connection/heardReply'
import type { ComputerSpeech, SpeechClip } from '../../src/connection/speech'
import type { LiveBatch } from '../../src/net/live'
import { chatWaits } from '../../src/ui/bots/botChatShape'
import { botVoiceMessages } from '../../src/ui/bots/botVoiceMessages'
import type { VoiceMicEvents } from '../../src/ui/speech/voiceMic'
import { VoiceModeController, type VoicePlayer } from '../../src/ui/speech/voiceMode'

const at = '2026-12-28T10:00:00.000Z'
const row = (turn?: string, extra: object = {}) => ({ id: 'b1', name: 'Scout', state: 'idle', stateText: '', unread: 0, createdAt: at, work: [], threads: [], last: { text: 'x', at, author: 'bot' }, ...(turn ? { chat: { activationId: turn, ...extra } } : {}) })
const owner = (seq: number, text: string, extra: object = {}) => ({ seq, id: `m${seq}`, at, author: 'owner', kind: 'text', text, chips: [], activationId: 'a1', ...extra }) as unknown as BotChatMessage
const reply = (seq: number, text: string, answers: number, extra: object = {}) => ({ ...owner(seq, text), author: 'bot', replyTo: { id: `m${answers}`, author: 'owner', text: '' }, ...extra }) as BotChatMessage

/** Every character of a clip plays this long. */
const CHARACTER_MS = 20

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

async function talk(before: BotChatMessage[] = []) {
  const bot = new FollowedBot('b1')
  const said: string[] = []
  const notes: HeardPart[][] = []
  const sound = { waits: false }
  let shown!: BotChatShown
  let ears!: VoiceMicEvents
  let seq = before.length
  let as: object = {}
  const speech = {
    options: async () => ({ selection: { source: 'local', modelId: 'm' }, speed: 1 }),
    speak: async (text: string, { onClip }: { onClip(clip: SpeechClip): void }) => { said.push(text); onClip({ bytes: new Uint8Array(text.length) } as SpeechClip) },
  } as unknown as ComputerSpeech
  const createPlayer = (events: { playing(): void; idle(): void; done(): void }): VoicePlayer => {
    let left = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let ended = false
    const over = () => { left = 0; timer = undefined; if (ended) events.done(); else events.idle() }
    const play = () => { events.playing(); clearTimeout(timer); timer = setTimeout(over, left) }
    return {
      push: ({ bytes }) => { left += bytes.length * CHARACTER_MS; play() },
      end: () => { ended = true; if (!timer) events.done() },
      pause: () => clearTimeout(timer), resume: () => { if (left) play() }, stop: () => clearTimeout(timer),
    }
  }
  const voice = new VoiceModeController({
    speech, createPlayer, now: () => Date.now(),
    openMic: async (events) => {
      ears = events
      return { levels: () => [], maybeSpeech: false, setMuted: () => undefined, cut: () => undefined, close: () => undefined, waitingSound: () => { sound.waits = true; return () => { sound.waits = false } } }
    },
  })
  bot.add((next) => {
    shown = next
    const messages = next.messages ?? []
    voice.update({
      working: Boolean(next.bot?.chat && !next.bot.chat.fromBot), waiting: chatWaits(next.open ?? [], messages), messages: botVoiceMessages(messages, [], next.lines),
      send: async (text) => { posts(owner(seq + 1, text, as)); return true }, noteHeard: async (parts) => { notes.push([...parts]) }, stop: () => undefined,
    })
  })
  let number = 0
  const apply = (batch: object) => bot.apply({ at: { run: 'r', seq: ++number }, ...batch } as unknown as LiveBatch)
  const change = (type: string, data: object) => apply({ changes: [{ type, data: { botId: 'b1', ...data } }] })
  const full = (messages: BotChatMessage[], turn?: string, replies: object[] = []) => apply({ full: { bot: row(turn), page: { messages }, replies } })
  const posts = (message: BotChatMessage) => { seq = Math.max(seq, message.seq); change('bots.message', { message }) }
  full(before)
  await voice.start()
  const pass = (ms = 1_500) => vi.advanceTimersByTimeAsync(ms)
  /** The owner says `text`; what the computer made of it comes when the function it gives is called. */
  const starts = async (text: string) => {
    let words!: (text: string) => void
    const heard = new Promise<string>((resolve) => { words = resolve })
    const utterance = { words: text, overReply: ears.replyPlays(), text: () => heard, cancel: () => undefined }
    ears.onStart(utterance)
    ears.onEnd(utterance)
    await pass(1)
    return async () => { words(text); await pass(1) }
  }
  return {
    voice, said, notes, sound, full, posts, pass,
    lines: () => shown.lines ?? [],
    turn: (turn?: string, extra?: object) => change('bots.changed', { bot: row(turn, extra) }),
    writes: (messageId: string, text: string, answers: number, extra: object = {}) => change('bots.reply', { messageId, role: 'assistant', text, answers: `m${answers}`, added: false, ...extra }),
    starts,
    /** `kept`: what the computer's copy of them says. */
    says: async (text: string, kept: object = {}) => { as = kept; await (await starts(text))() },
  }
}

describe('an answer is said once', () => {
  it('as it is written, and not again once it is posted, changed, or followed by another turn', async () => {
    const { says, turn, writes, posts, pass, said } = await talk()
    await says('Coffee after four?')
    turn('a1')
    writes('t1', 'I would skip it. Go', 1)
    await pass()
    expect(said).toEqual(['I would skip it.'])
    writes('t1', 'I would skip it. Go for decaf.', 1)
    posts(reply(2, 'I would skip it. Go for decaf.', 1, { streamedAs: 't1' }))
    posts(reply(2, 'I would skip it. Go for decaf.', 1, { streamedAs: 't1', reaction: '👍' }))
    turn('a2')
    writes('t2', 'And it is late.', 1)
    await pass(5_000)
    expect(said).toEqual(['I would skip it.', 'Go for decaf.', 'And it is late.'])
  })

  it('also when the words before a step post only after the next ones began', async () => {
    const { says, turn, writes, posts, pass, said } = await talk()
    await says('Check the logs')
    turn('a1')
    writes('t1', 'I will check.', 1)
    writes('t2', 'Found the bug!', 1)
    posts(reply(2, 'I will check.', 1, { streamedAs: 't1' }))
    posts(reply(3, 'Found the bug! Here is the fix.', 1, { streamedAs: 't2' }))
    turn()
    await pass(5_000)
    expect(said.join(' ')).toBe('I will check. Found the bug! Here is the fix.')
  })

  it('also when it was posted while the link was down, and one that never streamed here is said whole', async () => {
    const { says, turn, writes, full, pass, said } = await talk()
    await says('Fix the threads')
    turn('a1')
    writes('t1', 'Started on it. Then', 1)
    await pass()
    full([owner(1, 'Fix the threads'), reply(2, 'Started on it. Then the tests.', 1, { streamedAs: 't1' }), reply(3, 'All fixed.', 1)])
    await pass(5_000)
    expect(said).toEqual(['Started on it.', 'Then the tests.', 'All fixed.'])
  })

  it('to its end as it was written, when posting changed its words', async () => {
    const { says, turn, writes, posts, pass, said } = await talk()
    await says('The plan?')
    turn('a1')
    writes('t1', 'It is in [plan.md](plan.md). Read', 1)
    await pass()
    writes('t1', 'It is in [plan.md](plan.md). Read it first.\n```chat-only\nDear Ana\n```', 1)
    posts(reply(2, 'It is in plan.md. Read it first.', 1, { streamedAs: 't1' }))
    turn()
    await pass(5_000)
    expect(said).toEqual(['It is in [plan.md](plan.md).', 'Read it first.'])
  })
})

describe('only what answers the words is said to them', () => {
  it('words that Retry took away are not, also while their stream is kept', () => {
    const lines = [{ id: 't1', text: 'Old cut words', answers: 'm1' }] as unknown as Parameters<typeof botVoiceMessages>[2]
    const cut = reply(2, 'Old cut words', 1, { streamedAs: 't1', cut: true })
    expect(botVoiceMessages([owner(1, 'Go'), cut], [], lines).map(({ text }) => text)).toEqual(['Go', 'Old cut words'])
    expect(botVoiceMessages([owner(1, 'Go'), { ...cut, text: '' }], [], lines).map(({ text }) => text)).toEqual(['Go'])
  })

  it('an older answer that goes on after them is not, and theirs is, also when it posts without having streamed', async () => {
    const { says, turn, writes, posts, pass, said } = await talk()
    await says('Check my flights')
    turn('a1')
    writes('t1', 'Your flight to Rome leaves at nine. It', 1)
    await pass(200)
    await says('Never mind, what time is it?')
    writes('t1', 'Your flight to Rome leaves at nine. It is on time.', 1)
    writes('t2', 'The gate is B4.', 1)
    await pass()
    posts(reply(3, 'The gate is B4.', 1, { streamedAs: 't2' }))
    posts(reply(4, 'It is eight.', 2, { streamedAs: 't3' }))
    turn()
    await pass(5_000)
    expect(said).toEqual(['Your flight to Rome leaves at nine.', 'It is eight.'])
  })

  it('an answer to them and to what the owner typed after them is', async () => {
    const { says, turn, writes, posts, pass, said } = await talk()
    await says('Flats near the park?')
    turn('a1')
    posts(owner(2, 'With parking'))
    writes('t1', 'Two of them.', 2)
    await pass(5_000)
    expect(said).toEqual(['Two of them.'])
  })

  it('what the bot writes to another bot is not, and a turn nobody started keeps nobody waiting', async () => {
    const { voice, says, turn, writes, posts, pass, said, sound } = await talk()
    await says('Coffee?')
    turn('a1')
    writes('x1', 'Hello, other bot.', 1, { botMessageActivationId: 'a9' })
    posts(reply(2, 'I would skip it.', 1, { streamedAs: 't1' }))
    turn('a9', { fromBot: true })
    await pass(5_000)
    expect(said).toEqual(['I would skip it.'])
    expect(voice.get().phase).toBe('listening')
    expect(sound.waits).toBe(false)
  })

  it.each<[string, (chat: Awaited<ReturnType<typeof talk>>) => void]>([
    ['a Stop', ({ turn }) => turn()],
    ['a failure', ({ posts }) => posts(reply(2, '', 1, { kind: 'error', error: { text: 'boom' } }))],
    ['a drop the computer remembers nothing of', ({ full }) => full([owner(1, 'Summarize this')])],
  ])('words that were never posted go with their turn at %s', async (_how, ends) => {
    const chat = await talk()
    await chat.says('Summarize this')
    chat.turn('a1')
    chat.writes('t1', 'Here is the', 1)
    ends(chat)
    await chat.pass(5_000)
    expect(chat.said).toEqual([])
    expect(chat.lines()).toEqual([])
  })

  it('words said while a question is open wait without a sound, and get their own answer, not the tap’s', async () => {
    const question = (status: string) => ({ ...reply(1, 'Which flat?', 0), questions: [{ questionId: 'q1', choices: [{ label: 'Flat B' }], other: true, status }] }) as unknown as BotChatMessage
    const { voice, says, turn, posts, pass, said, sound } = await talk([question('open')])
    await says('Also check the parking', { waitsForAnswer: true, activationId: 'a2' })
    await pass(20_000)
    expect(sound.waits).toBe(false)
    expect(voice.get().notice).toBeNull()
    posts(question('answered'))
    posts(owner(3, 'Flat B', { activationId: 'a3', answers: { questionId: 'q1', tapped: true } }))
    turn('a3')
    posts(owner(2, 'Also check the parking', { activationId: 'a2' }))
    posts(reply(4, 'Booked flat B.', 3))
    turn('a2')
    expect(sound.waits).toBe(true)
    await pass()
    expect(said).toEqual([])
    posts(reply(5, 'There is parking.', 2))
    turn()
    await pass(5_000)
    expect(said).toEqual(['There is parking.'])
  })
})

describe('what is shown and heard while they wait', () => {
  it('a first answer that ends just as they speak is told to the bot as not heard, and never said', async () => {
    const { says, turn, posts, pass, said, notes } = await talk()
    await says('What is on my calendar?')
    turn('a1')
    turn()
    await says('And the weather?')
    expect(notes).toEqual([[{ more: true }]])
    posts(reply(3, 'Dentist at nine.', 1, { streamedAs: 't1' }))
    turn('a2')
    posts(reply(4, 'Sunny.', 2))
    turn()
    await pass(5_000)
    expect(said).toEqual(['Sunny.'])
  })

  it('a turn that works on in silence is waited for, not shown as speaking', async () => {
    const { voice, says, turn, writes, posts, pass, said, sound } = await talk()
    await says('Check the server')
    turn('a1')
    writes('t1', 'Let me look.', 1)
    posts(reply(2, 'Let me look.', 1, { streamedAs: 't1' }))
    await pass(10)
    expect(voice.get().phase).toBe('speaking')
    expect(sound.waits).toBe(false)
    await pass(30_000)
    expect(voice.get().phase).toBe('thinking')
    expect(sound.waits).toBe(true)
    // One word is heard then, as over no reply.
    writes('t2', 'It is up.', 1)
    await pass(1_050)
    expect(voice.get().phase).toBe('speaking')
    expect(sound.waits).toBe(false)
    turn()
    await pass(5_000)
    expect(said).toEqual(['Let me look.', 'It is up.'])
    expect(voice.get().phase).toBe('listening')
  })

  it('a reply they speak over pauses without the waiting sound until their words decide', async () => {
    const { voice, says, starts, turn, writes, pass, sound } = await talk()
    await says('Explain it')
    turn('a1')
    writes('t1', 'Here is a long explanation of all that went wrong. It', 1)
    await pass(100)
    const decided = await starts('Mhm.')
    expect(voice.get().phase).toBe('transcribing')
    expect(sound.waits).toBe(false)
    await decided()
    expect(voice.get().phase).toBe('speaking')
  })
})
