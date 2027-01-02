import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest'
import { waitFor } from '@testing-library/react'
import { FakeComputerSpeech, FAKE_TRANSCRIPT } from '../../src/ui/dev/fakeSpeech'
import { FakeVoiceMic } from './fakeMicrophone'
import { frameLevel } from '../../src/ui/speech/audioLevels'
import { MAX_PIECE_BYTES, PAUSE_MS, NOTE_HEARD_WAIT_MS, QUIET_END_MS, STOP_WAIT_MS, speakableEnd, speakableOpening, wholeLine, VoiceModeController, type VoiceConversation, type VoiceMessage, type VoiceModeDeps, type VoicePlayer } from '../../src/ui/speech/voiceMode'
import { SpeechError, type SentWords, type SpeechClip, type SpeechClipPart } from '../../src/connection/speech'
import { LinkDownError, type ChatItem } from '../../src/connection/types'
import { threadVoiceMessages } from '../../src/ui/speech/voiceTurn'
import type { HeardPart } from '../../src/connection/heardReply'
import { resetVoicePrefs, setVoiceValues } from '../../src/ui/lib/voicePrefs'
import { RealComputerSession } from '../../src/connection/computerSession'
import { EngineClient } from '../../src/net/engine/client'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import { FakeConnection } from '../net/engine/harness'
import { FULL } from '../access'
import { NetError } from '../../src/net/errors'
import { RoutedSpeech } from '../../src/connection/routedSpeech'
import { SPEAK_RETRY_DELAYS_MS } from '../../src/ui/speech/readAloud'

it('maps a frame to loudness', () => {
  expect(frameLevel(new Float32Array(64))).toBe(0)
  expect(frameLevel(new Float32Array(64).fill(1))).toBe(1)
  const mid = frameLevel(new Float32Array(64).fill(0.01))
  expect(mid).toBeGreaterThan(0.3)
  expect(mid).toBeLessThan(0.5)
})

describe('speakable text', () => {
  const long = 'One two three four five six seven eight nine ten eleven twelve'
  const fenced = 'Intro.\n\n```ts\nconst a = 1\n\nconst b = 2'
  // [text so far, already taken, what can be read now (or null), how it ends]
  const rows: Array<[string, number, string | null, string?]> = [
    ['First paragraph', 0, null],
    ['First.\n\nSecond, still being writ', 0, 'First.', 'paragraph'],
    ['Sure thing. And then', 0, 'Sure thing.', 'sentence'],
    // A blank line ends a paragraph, before anything follows it (a chat-only block does not show here).
    ['Here it is.\n', 0, null],
    ['Here it is.\n\n', 0, 'Here it is.', 'paragraph'],
    ['Here it is.\n\n', 11, null],
    ['Really? Yes! And', 0, 'Really? Yes!', 'sentence'],
    // A break counts once the next word starts: until then a dot may be a decimal point.
    ['Sure thing.', 0, null],
    ['It went up 3.5 percent', 0, null],
    ['"Done!" she said', 0, '"Done!"', 'sentence'],
    ['Steps:\n1. Open the app', 0, 'Steps:', 'sentence'],
    ['Use a short one, e.g. this', 0, null],
    ['One. Two. Three', 5, 'One. Two.', 'sentence'],
    ['One. Two. Three', 9, null],
    // A long run is read up to its last clause; a short one waits for the sentence's end.
    [`${long}, and the rest`, 0, `${long},`, 'clause'],
    [`Yes. ${long}; more`, 0, `Yes. ${long};`, 'clause'],
    ['One two three, four five', 0, null],
    // Never inside code, a link or bold text still open.
    [fenced, 0, 'Intro.', 'paragraph'],
    [fenced, 7, null],
    ['```\nx. y\n```\n\nAfter it. More', 0, '```\nx. y\n```\n\nAfter it.', 'sentence'],
    // A longer fence closes only on its own kind: the one inside it is part of the block.
    ['Intro.\n\n````md\n```\nx. y\n```\nMore. And', 0, 'Intro.', 'paragraph'],
    // A code block indented deeper, in a nested list, is not cut either.
    ['Steps.\n\n1. Run:\n\n    ```\n    x. y\n\n    z', 0, 'Steps.\n\n1. Run:', 'paragraph'],
    // A code block left open on a list item ends with the list.
    ['Steps.\n\n- ```\n  x. y\n\nAfter the list. More', 0, 'Steps.\n\n- ```\n  x. y\n\nAfter the list.', 'sentence'],
    ['Run `a. b` now', 0, null],
    ['Run `npm test`. Then', 0, 'Run `npm test`.', 'sentence'],
    ['See [the docs. Here](https://example.com) too', 0, null],
    ['See [docs](https://example.com/a.b). Next', 0, 'See [docs](https://example.com/a.b).', 'sentence'],
    ['**Note. This** is', 0, null],
    ['**Done.** Next', 0, '**Done.**', 'sentence'],
  ]
  it.each(rows)('%j from %i reads %j', (text, from, read, pause) => {
    const found = speakableEnd(text, from)
    expect(found && { read: text.slice(0, found.end), pause: found.pause }).toEqual(read === null ? null : { read, pause })
  })
})

describe('a reply\'s opening', () => {
  // [text so far, what can be read before the first sentence ends (or null), whether it ends at a break]
  const rows: Array<[string, string | null, boolean?]> = [
    // As on the desktop (streamingSpeaker's earlyOpening).
    ['First of all, the cache was stale ', 'First of all,', true],
    ['Sure so the main reason it failed ', null],
    ['One two three four five six and seven eight nine ten eleven twelve thirteen fourteen ', 'One two three four five six', false],
    ['One two three four five six seven eight nine ten eleven twelve thirteen fourteen ', 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen', false],
    // Only whole words: the last one may still grow.
    ['First of all,', null],
    ['Hi, there', null],
    ['Good morning — the build ', null],
    ['Good morning everyone — the build ', 'Good morning everyone —', true],
    ['Here is the plan: first ', 'Here is the plan:', true],
    // Never inside code, a link or bold text still open; a later break counts once it is closed.
    ['Run `a, b, c` now, then ', 'Run `a, b, c` now,', true],
    ['See [the docs, here and', null],
    ['**One two three, four', null],
    ['```\nconst a, b, c = 1\n', null],
    // A sentence that ends at the last word is read whole once the next word starts, not as an opening.
    ['One two three four five six seven eight nine ten eleven twelve thirteen fourteen. ', null],
    ['One two three four five six seven eight nine ten eleven twelve thirteen fourteen.\n', null],
    // Never longer than a piece the computer takes, in bytes: the words after it would be lost.
    [`See [docs](https://example.com/${'a'.repeat(41_000)}) today, please `, null],
    [`${'ü'.repeat(1600)} two three, four `, null],
  ]
  it.each(rows)('%j reads %j', (text, read, pause) => {
    const found = speakableOpening(text)
    expect(found && { read: text.slice(0, found.end), pause: found.pause }).toEqual(read === null ? null : { read, pause })
  })

  it('looks at a long word still being written in one pass, as the reply streams', () => {
    // Before, every update scanned it again from each of its characters: seconds for 40,000 of them.
    const started = performance.now()
    for (const length of [10_000, 20_000, 40_000, 200_000]) {
      expect(speakableOpening('x'.repeat(length))).toBeNull()
      expect(speakableOpening(`Look, ${'語'.repeat(length)}`)).toBeNull()
    }
    expect(performance.now() - started).toBeLessThan(250)
  })
})

describe('a line nobody adds to', () => {
  it.each([
    ['I will look at the log first.', true],
    ['Here is what I found:\n', true],
    ['It says **stop.**', true],
    ['```\nx. y\n```\n\nThat is all.', true],
    ['The build failed bec', false],
    ['Steps:\n1.', false],
    ['See [the docs.', false],
    ['Run this:\n\n```\nnpm test.', false],
    ['- Run:\n\n    ```\n    x.', false],
  ])('%j is whole: %j', (text, whole) => {
    expect(wholeLine(text)).toBe(whole)
  })
})

class FakePlayer implements VoicePlayer {
  clips: SpeechClip[] = []
  /** The pause asked for before each clip. */
  gaps: number[] = []
  ended = false
  stopped = false
  paused = false
  /** How much of each clip came out of the speaker; none unless a test says so. */
  heard: number[] = []
  /** Plays until stopped, as a long clip would. */
  lasting = false
  constructor(private readonly events: { playing(): void; done(): void; failed(error: Error): void }) {}
  push(clip: SpeechClip, gapMs = 0) { this.clips.push(clip); this.gaps.push(gapMs); if (!this.paused) this.events.playing() }
  end() { this.ended = true; if (!this.paused) this.finish() }
  pause() { this.paused = true }
  resume() {
    if (!this.paused) return
    this.paused = false
    this.events.playing()
    if (this.ended) this.finish()
  }
  stop() { this.stopped = true }
  played() { return this.clips.map((clip, index) => ({ share: this.heard[index] ?? 0, seconds: clip.bytes.length / 1000 })) }
  fail(error: Error) { this.events.failed(error) }
  private finish() { setTimeout(() => { if (!this.paused && !this.stopped && !this.lasting) this.events.done() }, 5) }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A promise settled by the test. */
function later() {
  let resolve!: (value: string) => void
  const promise = new Promise<string>((done) => { resolve = done })
  return { promise, resolve }
}

/** A player that starts clips from their pieces: what it got of each, in order. */
class StreamingFakePlayer extends FakePlayer {
  parts: Array<{ index: number; last: boolean; gapMs?: number }> = []
  pushPart(part: SpeechClipPart, gapMs?: number) {
    this.parts.push({ index: part.index, last: part.last, ...(gapMs === undefined ? {} : { gapMs }) })
    if (gapMs !== undefined) this.push({ index: part.index, bytes: part.bytes, mimeType: part.mimeType, rate: part.rate }, gapMs)
  }
}

function setup(options: { models?: boolean; admit?: boolean; replyTimeoutMs?: number; sendWaitMs?: number; lasting?: boolean; settleMs?: number; lineWholeMs?: number; localVoice?: boolean; pickedOffline?: boolean; streaming?: boolean } = {}) {
  const speech = new FakeComputerSpeech(1)
  // What the computer hears in each recording, in order (an Error fails it); FAKE_TRANSCRIPT once these run out.
  const transcripts: Array<string | Error | Promise<string>> = []
  /** Tells voice chat words of the latest recording as the computer finds them. */
  const heard = { words: (_words: SentWords) => undefined as void }
  const startRecording = speech.startRecording.bind(speech)
  speech.startRecording = (...args) => {
    const upload = startRecording(...args)
    heard.words = args[1]
    const { finish } = upload
    return Object.assign(upload, {
      finish: async () => {
        const text = await finish()
        const next = transcripts.shift() ?? text
        if (next instanceof Error) throw next
        return next
      },
    })
  }
  if (options.models !== false) {
    speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe' }
    speech.selections.readAloud = options.localVoice
      ? { source: 'local', modelId: 'kokoro', label: 'Kokoro' }
      : { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
  }
  const mic = new FakeVoiceMic()
  const players: FakePlayer[] = []
  const sent: string[] = []
  let voice!: VoiceModeController
  /** Moves voice chat's clock on without waiting. */
  const clock = { ahead: 0 }
  const conversation: VoiceConversation & { messages: VoiceMessage[] } = {
    working: false,
    messages: [{ id: 'old-q', text: 'Earlier question', mine: true }, { id: 'old', text: 'An earlier reply.' }],
    send: vi.fn(async (text: string) => {
      sent.push(text)
      // The computer takes the message: it shows in the conversation, as the thread's own row.
      if (options.admit !== false) change({ messages: [...conversation.messages, { id: `u${sent.length}`, text, mine: true }] })
      return true
    }),
    stop: vi.fn(),
  }
  voice = new VoiceModeController({
    // Another computer picked for speech, offline: the thread's computer speaks for it.
    speech: options.pickedOffline ? new RoutedSpeech({ preferred: () => Promise.reject(new NetError('peer_offline')), fallback: speech }) : speech,
    openMic: async (events) => mic.open(speech, events),
    createPlayer: (events) => {
      const player = options.streaming ? new StreamingFakePlayer(events) : new FakePlayer(events)
      player.lasting = !!options.lasting
      players.push(player)
      return player
    },
    settleMs: options.settleMs ?? 10,
    lineWholeMs: options.lineWholeMs,
    emptyGraceMs: 500,
    replyTimeoutMs: options.replyTimeoutMs ?? 60,
    sendWaitMs: options.sendWaitMs,
    now: () => Date.now() + clock.ahead,
  })
  voice.update(conversation)
  function change(next: Partial<VoiceConversation>) {
    Object.assign(conversation, next)
    voice.update({ ...conversation })
  }
  /** Sets the text of reply `id`, adding it at the end when new. */
  const reply = (id: string, text: string, working?: boolean) => {
    const messages = conversation.messages.some((message) => message.id === id)
      ? conversation.messages.map((message) => (message.id === id ? { ...message, text } : message))
      : [...conversation.messages, { id, text }]
    change({ messages, ...(working === undefined ? {} : { working }) })
  }
  return { speech, mic, players, sent, conversation, voice, change, reply, transcripts, heard, clock }
}

/**
 * Once voice chat gets there, told by voice chat itself, within the second that `waitFor` gives. A look every 50 ms, as
 * `waitFor` takes, misses what lasts for less.
 */
function reaches({ voice }: ReturnType<typeof setup>, there: (state: ReturnType<VoiceModeController['get']>) => boolean) {
  return new Promise<void>((resolve, reject) => {
    const end = () => { clearTimeout(late); stop() }
    const look = () => { if (there(voice.get())) { end(); resolve() } }
    const late = setTimeout(() => { end(); reject(new Error(`Voice chat did not get there in a second. It is ${voice.get().phase}.`)) }, 1000)
    const stop = voice.subscribe(look)
    look()
  })
}
async function speakTurn(ctx: ReturnType<typeof setup>) {
  ctx.mic.speak()
  await reaches(ctx, (state) => state.heard)
  ctx.mic.pause()
  await reaches(ctx, (state) => state.phase === 'thinking')
}

describe('voice chat', () => {
  it('listens, sends what it heard after a pause, reads the reply paragraph by paragraph, then listens again', async () => {
    const ctx = setup()
    await ctx.voice.start()
    expect(ctx.voice.get().phase).toBe('listening')
    // Silence stays on the phone: nothing goes to the computer before speech is heard.
    ctx.mic.pause()
    expect(ctx.speech.recordingOptions).toHaveLength(0)

    await speakTurn(ctx)
    expect(ctx.speech.recordingOptions).toEqual([{ voice: true }])
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    expect(ctx.voice.get().said).toBe(FAKE_TRANSCRIPT)

    // The reply streams: a finished paragraph is read while the rest is written; the earlier reply never is.
    ctx.reply('r1', 'Sure.\n\nFirst I will', true)
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Sure.']))
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.reply('r1', 'Sure.\n\nFirst I will check the file.')
    expect(ctx.players[0].ended).toBe(false)
    ctx.change({ working: false })
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Sure.', 'First I will check the file.']))
    expect(ctx.players).toHaveLength(1)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    expect(ctx.players[0].ended).toBe(true)
    // What was heard while the reply spoke stayed on the phone.
    expect(ctx.speech.recordingOptions).toHaveLength(1)

    ctx.voice.exit()
    expect(ctx.voice.get().phase).toBe('off')
    expect(ctx.mic.closed).toBe(true)
  })

  it('shows the words while the person speaks, and forgets them once the turn is sent', async () => {
    const ctx = setup()
    await ctx.voice.start()
    ctx.mic.speak()
    await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.heard.words({ settled: 'Open the', open: ' door' })
    expect(ctx.voice.get().partial).toBe('Open the door')
    ctx.mic.pause()
    await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT]))
    expect(ctx.voice.get().partial).toBe('')
    ctx.voice.exit()
  })

  it('reads every reply of a turn, including the text between tool calls', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'Let me look.', true)
    ctx.reply('r2', 'Found it')
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Let me look.']))
    ctx.reply('r2', 'Found it: the token expired.', false)
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Let me look.', 'Found it: the token expired.']))
  })

  describe('a notice from Mousse inside the reply', () => {
    const item = (id: string, role: ChatItem['role'], text: string, extra: Partial<ChatItem> = {}): ChatItem => ({ id, role, text, createdAt: 0, ...extra })
    const BACKGROUND = { notice: { background: [{ taskId: 'b1' }] } }
    /** The thread's rows as voice chat gets them: the earlier exchange and the turn just spoken, then `rest`. */
    const thread = (rest: ChatItem[]) => threadVoiceMessages([
      item('old-q', 'user', 'Earlier question'), item('old', 'assistant', 'An earlier reply.'), item('u1', 'user', FAKE_TRANSCRIPT), ...rest,
    ])

    // Work that finished in the background tells the agent while it writes; what it writes then is the same reply.
    it.each([
      ['carried structured', BACKGROUND],
      ['carried only as text', { text: '<mousse_notice kind="subagent_result">Subagent finished.</mousse_notice>' }],
    ])('reads the reply to its last paragraph past a notice %s', async (_how, notice) => {
      const ctx = setup()
      await ctx.voice.start()
      await speakTurn(ctx)
      const first = item('a1', 'assistant', 'First paragraph.\n\nSecond paragraph.')
      ctx.change({ working: true, messages: thread([first]) })
      await waitFor(() => expect(ctx.speech.spoken).toEqual(['First paragraph.']))
      const noticeRow = item('n1', 'user', 'Background task finished.', notice)
      ctx.change({ messages: thread([first, noticeRow, item('a2', 'assistant', 'Final paragraph.')]) })
      ctx.change({ working: false })
      await waitFor(() => expect(ctx.speech.spoken).toEqual(['First paragraph.', 'Second paragraph.', 'Final paragraph.']))
      await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
      expect(ctx.speech.spoken.join(' ')).not.toContain('Background task')
      ctx.voice.exit()
    })

    // Which message is the one just said is only guessed until its words show: a guess reads no more past a notice than before.
    it('reads nothing for a notice and another message of the person\'s that show before the one just said', async () => {
      const ctx = setup({ admit: false, replyTimeoutMs: 10_000 })
      await ctx.voice.start()
      ctx.change({ working: true })
      await speakTurn(ctx)
      const before = [...ctx.conversation.messages]
      ctx.change({ messages: [...before, ...threadVoiceMessages([
        item('n1', 'user', 'Background task finished.', BACKGROUND), item('other', 'user', 'Asked on the computer'), item('other-a', 'assistant', 'Earlier answer.\n\nMore.'),
      ])] })
      await pause(100)
      expect(ctx.speech.spoken).toEqual([])
      // The words just said show: their reply is read, past a notice too.
      ctx.change({ messages: [...ctx.conversation.messages, ...threadVoiceMessages([
        item('u1', 'user', FAKE_TRANSCRIPT), item('a1', 'assistant', 'Here is your answer.'), item('n2', 'user', 'Done.', BACKGROUND), item('a2', 'assistant', 'And the rest.'),
      ])] })
      ctx.change({ working: false })
      await waitFor(() => expect(ctx.speech.spoken).toEqual(['Here is your answer.', 'And the rest.']))
      ctx.voice.exit()
    })

    // Older rows can load above the ones voice chat knew; a guess among them reads no more than it did before.
    it('reads nothing of older history that loads above the thread while the message just said is on its way', async () => {
      const ctx = setup({ admit: false, replyTimeoutMs: 10_000 })
      await ctx.voice.start()
      ctx.change({ working: true })
      await speakTurn(ctx)
      const older = threadVoiceMessages([
        item('prev-q', 'user', 'Previous job'), item('n0', 'user', 'Background task finished.', BACKGROUND), item('prev', 'assistant', 'Old result.\n\nMore history.'),
      ])
      ctx.change({ messages: [...older, ...ctx.conversation.messages] })
      await pause(100)
      expect(ctx.speech.spoken).toEqual([])
      // Two older messages of the person's, then another device's question and its answer.
      ctx.change({ messages: [{ id: 'old-1', text: 'Oldest question', mine: true }, { id: 'old-2', text: 'Older question', mine: true }, ...ctx.conversation.messages,
        { id: 'desk', text: 'Asked on the computer', mine: true }, { id: 'desk-a', text: 'Desktop answer.\n\nMore.' }] })
      await pause(100)
      expect(ctx.speech.spoken).toEqual([])
      // The sent message shows after all: its reply is read.
      ctx.change({ working: false, messages: [...ctx.conversation.messages, { id: 'u1', text: FAKE_TRANSCRIPT, mine: true }, { id: 'a1', text: 'Here is your answer.' }] })
      await waitFor(() => expect(ctx.speech.spoken).toEqual(['Here is your answer.']))
      ctx.voice.exit()
    })

    // A message sent from another device can show first; a notice after it ends what is read for that guess, as before.
    it('reads nothing past a notice for a message of the person\'s that is not the one just said', async () => {
      const ctx = setup({ admit: false, replyTimeoutMs: 10_000 })
      await ctx.voice.start()
      ctx.change({ working: true })
      await speakTurn(ctx)
      const before = [...ctx.conversation.messages]
      ctx.change({ messages: [...before, ...threadVoiceMessages([
        item('other', 'user', 'Asked on another device'), item('n0', 'user', 'Background task finished.', BACKGROUND), item('other-a', 'assistant', 'Earlier answer.\n\nMore.'),
      ])] })
      await pause(100)
      expect(ctx.speech.spoken).toEqual([])
      ctx.voice.exit()
    })

    it('keeps the end of what was there when the thread held only a notice and older history loads above it', async () => {
      const ctx = setup({ admit: false, replyTimeoutMs: 10_000 })
      ctx.change({ messages: threadVoiceMessages([item('n-only', 'user', 'Background task finished.', BACKGROUND)]) })
      await ctx.voice.start()
      ctx.change({ working: true })
      await speakTurn(ctx)
      ctx.change({ messages: [...threadVoiceMessages([
        item('prev-q', 'user', 'Previous job'), item('n0', 'user', 'Done.', BACKGROUND), item('prev', 'assistant', 'Older answer.\n\nOlder still.'),
      ]), ...ctx.conversation.messages] })
      await pause(100)
      expect(ctx.speech.spoken).toEqual([])
      ctx.voice.exit()
    })

    it('reads on past the notice when Mute is tapped while the reply plays, and records nothing while muted', async () => {
      const ctx = setup({ lasting: true })
      await ctx.voice.start()
      await speakTurn(ctx)
      const first = item('a1', 'assistant', 'First paragraph.\n\nMore')
      ctx.change({ working: true, messages: thread([first]) })
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      ctx.voice.toggleMute()
      ctx.mic.speak()
      ctx.mic.pause()
      ctx.change({ working: false, messages: thread([{ ...first, text: 'First paragraph.\n\nMore to say.' }, item('n1', 'user', 'Done.', BACKGROUND), item('a2', 'assistant', 'Final paragraph.')]) })
      await waitFor(() => expect(ctx.speech.spoken).toEqual(['First paragraph.', 'More to say.', 'Final paragraph.']))
      expect(ctx.speech.recordingOptions).toHaveLength(1)
      // Unmuted halfway, the reply plays on, and speech over it is heard again.
      ctx.voice.toggleMute()
      expect(ctx.voice.get().phase).toBe('speaking')
      expect(ctx.players[0].stopped).toBe(false)
      ctx.mic.speak()
      expect(ctx.players[0].paused).toBe(true)
      ctx.voice.exit()
    })
  })

  // Voice chat is the app's only sound that follows a live view; a first load or a catch-up must not set it off.
  it('says nothing of what a thread catches up on, only the reply to what was just said', async () => {
    const ctx = setup({ replyTimeoutMs: 10_000 })
    ctx.change({ messages: [] })
    await ctx.voice.start()
    // The thread's whole state comes while voice chat listens: on first load, and again after the link was away.
    const history = [{ id: 'q1', text: 'Earlier question', mine: true }, { id: 'a1', text: 'An earlier reply.' }]
    ctx.change({ messages: history })
    ctx.change({ messages: [...history, { id: 'q2', text: 'Asked on the computer', mine: true }, { id: 'a2', text: 'Answered meanwhile.' }] })
    await pause(40)
    expect(ctx.speech.spoken).toEqual([])
    expect(ctx.voice.get().phase).toBe('listening')
    // The link drops after the person spoke; the state it comes back with holds the finished reply.
    await speakTurn(ctx)
    ctx.reply('r1', 'Here is the answer.', false)
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Here is the answer.']))
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    ctx.change({ messages: [...ctx.conversation.messages] })
    await pause(40)
    expect(ctx.speech.spoken).toEqual(['Here is the answer.'])
  })

  it('reads only the replies to its own message, not an earlier turn it was queued behind or older history', async () => {
    const ctx = setup({ admit: false, replyTimeoutMs: 10_000 })
    await ctx.voice.start()
    // Another turn is running when the spoken message goes out: the message waits in the queue.
    ctx.change({ working: true })
    await speakTurn(ctx)
    ctx.reply('other', 'The earlier turn finishes.', false)
    // An older page of history loads in front as well.
    ctx.change({ messages: [{ id: 'older', text: 'A much older reply.' }, ...ctx.conversation.messages] })
    await pause(40)
    expect(ctx.speech.spoken).toEqual([])
    expect(ctx.voice.get().phase).toBe('thinking')

    // Now the queued message runs and gets its reply.
    ctx.change({ working: true, messages: [...ctx.conversation.messages, { id: 'mine', text: FAKE_TRANSCRIPT, mine: true }] })
    ctx.reply('r1', 'Here is the answer.', false)
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Here is the answer.']))
  })

  it('reads the last sentence while the agent works on without writing, once, and what it writes after it', async () => {
    const ctx = setup({ lineWholeMs: 30 })
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'I will look at the build log first.', true)
    await vi.waitFor(() => expect(ctx.speech.spoken).toEqual(['I will look at the build log first.']))
    ctx.reply('r1', 'I will look at the build log first. The disk was full', true)
    // It stopped in the middle of a sentence: that one waits for its end.
    await new Promise((resolve) => setTimeout(resolve, 90))
    expect(ctx.speech.spoken).toHaveLength(1)
    ctx.reply('r1', 'I will look at the build log first. The disk was full.', false)
    await vi.waitFor(() => expect(ctx.speech.spoken.map((text) => text.trim())).toEqual(['I will look at the build log first.', 'The disk was full.']))
    ctx.voice.exit()
  })

  describe('a message written to its end', () => {
    // Neither wait ends in time here: what is read is read because the message is finished.
    const SLOW = { lineWholeMs: 60_000, settleMs: 60_000 }
    const words = 'I will look at the build log first.'
    const start = async (options: Parameters<typeof setup>[0] = SLOW) => {
      const ctx = setup(options)
      await ctx.voice.start()
      await speakTurn(ctx)
      /** Sets the message `id`, as the conversation has it now, while the agent works on. */
      const write = (id: string, text: string, final?: true) => ctx.change({ working: true, messages: [...ctx.conversation.messages.filter((message) => message.id !== id), { id, text, ...(final ? { final } : {}) }] })
      return { ...ctx, write }
    }

    it('is read at once while the agent works on, and only once', async () => {
      const ctx = await start()
      ctx.write('r1', words)
      await pause(30)
      expect(ctx.speech.spoken).toEqual([])
      // Its words stay the same: only that they are all there is new.
      ctx.write('r1', words, true)
      await vi.waitFor(() => expect(ctx.speech.spoken).toEqual([words]))
      ctx.write('r1', words, true)
      ctx.write('r2', 'It is fixed.', true)
      await vi.waitFor(() => expect(ctx.speech.spoken).toEqual([words, 'It is fixed.']))
      await pause(30)
      expect(ctx.speech.spoken).toHaveLength(2)
      ctx.voice.exit()
    })

    it('waits when it closes in the middle of a sentence, as the next message may go on with it', async () => {
      const ctx = await start()
      ctx.write('r1', 'The build failed bec', true)
      await pause(30)
      expect(ctx.speech.spoken).toEqual([])
      ctx.voice.exit()
    })

    it('is read past a notice from Mousse', async () => {
      const ctx = await start()
      ctx.write('r1', words, true)
      ctx.change({ messages: [...ctx.conversation.messages, { id: 'n1', text: '', notice: true }] })
      ctx.write('r2', 'It is fixed.', true)
      await vi.waitFor(() => expect(ctx.speech.spoken).toEqual([words, 'It is fixed.']))
      ctx.voice.exit()
    })

    // Queued words show only once the turn before them is over: until then a notice is taken for them, as a guess.
    it('is not read when which message is the one just said is only guessed, as it can be the answer to an earlier one', async () => {
      const ctx = await start({ ...SLOW, admit: false, replyTimeoutMs: 60_000 })
      ctx.change({ working: true, messages: [...ctx.conversation.messages, { id: 'n1', text: '', notice: true }] })
      ctx.write('r0', 'The answer to the turn before.', true)
      await pause(30)
      expect(ctx.speech.spoken).toEqual([])
      ctx.change({ messages: [...ctx.conversation.messages, { id: 'mine', text: FAKE_TRANSCRIPT, mine: true }] })
      ctx.write('r1', words, true)
      await vi.waitFor(() => expect(ctx.speech.spoken).toEqual([words]))
      ctx.voice.exit()
    })

    it('says nothing more when it was rewritten after its first words were read', async () => {
      const ctx = await start()
      ctx.write('r1', 'Yes. It')
      await vi.waitFor(() => expect(ctx.speech.spoken).toEqual(['Yes.']))
      ctx.write('r1', 'No.', true)
      await pause(30)
      expect(ctx.speech.spoken).toEqual(['Yes.'])
      ctx.voice.exit()
    })

    it('is not read as the answer when it was there before the words just said', async () => {
      const ctx = await start()
      ctx.change({ working: true, messages: ctx.conversation.messages.map((message) => (message.id === 'old' ? { ...message, final: true as const } : message)) })
      await pause(30)
      expect(ctx.speech.spoken).toEqual([])
      ctx.voice.exit()
    })
  })

  describe('with a voice of the computer\'s own, the opening of a reply', () => {
    /** Voice chat with a local voice, and a turn said; each read waits until the test lets it give its clip. */
    const start = async (options: Parameters<typeof setup>[0] = {}) => {
      const ctx = setup({ localVoice: true, settleMs: 60_000, lineWholeMs: 60_000, ...options })
      const reads: Array<{ text: string; signal?: AbortSignal; finish(): void; fail(cause: Error): void }> = []
      ctx.speech.speak = vi.fn((text: string, options: { onClip: (clip: SpeechClip) => void; signal?: AbortSignal }) => new Promise<void>((resolve, reject) => {
        reads.push({
          text,
          signal: options.signal,
          finish: () => { options.onClip({ index: 0, bytes: new Uint8Array(text.length), mimeType: 'audio/wav', rate: 1 }); resolve() },
          fail: reject,
        })
      }))
      await ctx.voice.start()
      await speakTurn(ctx)
      return { ...ctx, reads, texts: () => reads.map((read) => read.text) }
    }
    afterEach(() => resetVoicePrefs())

    it('is read before its first sentence ends, and the rest of it once it does, with no word left out or said twice', async () => {
      const ctx = await start()
      const reply = 'First of all, the cache was stale. Then I cleared it and ran the tests again.'
      // The reply comes word by word, as it streams.
      const words = reply.split(' ')
      let firstAsked = -1
      let finished = 0
      for (let count = 1; count <= words.length; count++) {
        ctx.reply('r1', `${words.slice(0, count).join(' ')}${count < words.length ? ' ' : ''}`, count < words.length)
        if (firstAsked < 0 && ctx.reads.length) firstAsked = count
        // Each read gives its clip once, as soon as it is asked for.
        while (finished < ctx.reads.length) ctx.reads[finished++]!.finish()
        await pause(0)
      }
      await vi.waitFor(() => expect(ctx.texts()).toHaveLength(3))
      while (finished < ctx.reads.length) ctx.reads[finished++]!.finish()
      // Asked for once "all," is whole (a space follows it): not after the seventh word, where the sentence ends.
      expect(firstAsked).toBe(3)
      await vi.waitFor(() => expect(ctx.texts()).toHaveLength(3))
      expect(ctx.texts()).toEqual(['First of all,', 'the cache was stale.', 'Then I cleared it and ran the tests again.'])
      expect(ctx.texts().join(' ')).toBe(reply)
      // The rest of the sentence follows the opening at once, as on the desktop, then a sentence's pause.
      expect(ctx.players[0]!.gaps).toEqual([0, 0, PAUSE_MS.sentence])
      expect(ctx.players).toHaveLength(1)
      ctx.voice.exit()
    })

    it('runs on without a pause when it is cut before an "and", and is read once per reply', async () => {
      const ctx = await start()
      const opening = 'I looked at the logs on the build machine from this morning'
      ctx.reply('r1', `${opening} and found nothing `, true)
      expect(ctx.texts()).toEqual([opening])
      // More words of the same sentence read nothing more until it ends.
      ctx.reply('r1', `${opening} and found nothing unusual in them at all `, true)
      ctx.reads[0]!.finish()
      await pause(10)
      expect(ctx.texts()).toEqual([opening])
      ctx.reply('r1', `${opening} and found nothing unusual in them at all. Next`, true)
      await vi.waitFor(() => expect(ctx.texts()).toEqual([opening, 'and found nothing unusual in them at all.']))
      ctx.reads[1]!.finish()
      // A reply that follows a tool call starts sooner too, once the one before it is voiced.
      ctx.reply('r2', 'Now the tests, which take ', true)
      await vi.waitFor(() => expect(ctx.texts()).toEqual([opening, 'and found nothing unusual in them at all.', 'Next']))
      ctx.reads[2]!.finish()
      await vi.waitFor(() => expect(ctx.texts().slice(3)).toEqual(['Now the tests,']))
      ctx.reads[3]!.finish()
      // No pause where the run was cut; the earlier reply ends a paragraph before the next one.
      await vi.waitFor(() => expect(ctx.players[0]!.gaps).toEqual([0, 0, PAUSE_MS.sentence, PAUSE_MS.paragraph]))
      ctx.voice.exit()
    })

    it('is told as one sentence with the rest of it in what was heard when the voice stops', async () => {
      const ctx = await start()
      const notes: HeardPart[][] = []
      ctx.change({ noteHeard: async (parts) => { notes.push([...parts]) } })
      ctx.reply('r1', 'First of all, the cache ', true)
      ctx.reads[0]!.finish()
      ctx.reply('r1', 'First of all, the cache was stale. Then', true)
      await vi.waitFor(() => expect(ctx.texts()).toHaveLength(2))
      ctx.reads[1]!.finish()
      // All of the opening came out of the speaker, and half of the rest of its sentence.
      ctx.players[0]!.heard = [1, 0.5]
      ctx.voice.interrupt()
      expect(notes).toEqual([[{ cut: 'First of all, the cache was stale.', more: true }]])
      ctx.voice.exit()
    })

    it('leaves a fourteen-word sentence that has ended to be read whole, with a sentence\'s pause after it', async () => {
      const ctx = await start()
      const first = 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen.'
      ctx.reply('r1', `${first} `, true)
      await pause(10)
      expect(ctx.texts()).toEqual([])
      ctx.reply('r1', `${first} Next one`, true)
      expect(ctx.texts()).toEqual([first])
      ctx.reads[0]!.finish()
      ctx.reply('r1', `${first} Next one is here.`, false)
      await vi.waitFor(() => expect(ctx.texts()).toEqual([first, 'Next one is here.']))
      ctx.reads[1]!.finish()
      await vi.waitFor(() => expect(ctx.players[0]!.gaps).toEqual([0, PAUSE_MS.sentence]))
      ctx.voice.exit()
    })

    it('follows the voice chosen when the computer had none: not early with a provider\'s', async () => {
      const ctx = await start()
      // The computer has no voice any more: the chooser opens, and a provider's is chosen.
      ctx.reply('r1', 'First of all, the cache ', true)
      ctx.reads[0]!.fail(new SpeechError('no_model', 'Choose a voice.'))
      await vi.waitFor(() => expect(ctx.voice.get().chooser).toBe('readAloud'))
      ctx.voice.chosen({ source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' })
      // The opening asked for before is read with it.
      await vi.waitFor(() => expect(ctx.texts()).toEqual(['First of all,', 'First of all,']))
      ctx.reads[1]!.finish()
      // A reply that comes now waits for its first sentence, as a provider's voice does.
      await speakTurn(ctx)
      ctx.reply('r2', 'All right then, so the ', true)
      await pause(20)
      expect(ctx.texts()).toHaveLength(2)
      ctx.reply('r2', 'All right then, so the build passed. Next', true)
      await vi.waitFor(() => expect(ctx.texts().slice(2)).toEqual(['All right then, so the build passed.']))
      ctx.voice.exit()
    })

    it('pauses less between pieces at a faster speed, as on the desktop', async () => {
      setVoiceValues({ speed: 1.5 })
      onTestFinished(() => { globalThis.localStorage?.clear(); resetVoicePrefs() })
      const ctx = await start()
      ctx.reply('r1', 'Done. Next one ', true)
      await vi.waitFor(() => expect(ctx.texts()).toEqual(['Done.']))
      ctx.reads[0]!.finish()
      ctx.reply('r1', 'Done. Next one is here.', false)
      await vi.waitFor(() => expect(ctx.texts()).toHaveLength(2))
      ctx.reads[1]!.finish()
      await vi.waitFor(() => expect(ctx.players[0]!.gaps).toEqual([0, PAUSE_MS.sentence / 1.5]))
      ctx.voice.exit()
    })

    it('is not read early with a provider\'s voice, which waits for whole sentences', async () => {
      const ctx = setup({ settleMs: 60_000, lineWholeMs: 60_000 })
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.reply('r1', 'First of all, the cache was ', true)
      await pause(20)
      expect(ctx.speech.spoken).toEqual([])
      ctx.reply('r1', 'First of all, the cache was stale. Then', true)
      await vi.waitFor(() => expect(ctx.speech.spoken).toEqual(['First of all, the cache was stale.']))
      ctx.voice.exit()
    })

    it('says nothing more of a reply rewritten after its opening was asked for', async () => {
      const ctx = await start()
      ctx.reply('r1', 'First of all, the cache ', true)
      expect(ctx.texts()).toEqual(['First of all,'])
      ctx.reads[0]!.finish()
      ctx.reply('r1', 'Actually, never mind. Done.', false)
      await pause(20)
      expect(ctx.texts()).toEqual(['First of all,'])
      ctx.voice.exit()
    })

    it('stops on tap while it is still being voiced, and nothing late of it plays in the next turn', async () => {
      const ctx = await start()
      ctx.reply('r1', 'First of all, the cache ', true)
      expect(ctx.texts()).toEqual(['First of all,'])
      ctx.voice.interrupt()
      expect(ctx.reads[0]!.signal?.aborted).toBe(true)
      // Its clip comes after all, and the reply goes on: neither is heard.
      ctx.reads[0]!.finish()
      ctx.reply('r1', 'First of all, the cache was stale. Then', true)
      await pause(20)
      expect(ctx.texts()).toEqual(['First of all,'])
      expect(ctx.players[0]?.clips ?? []).toEqual([])

      await speakTurn(ctx)
      ctx.reply('r2', 'Yes of course, here it is ', true)
      await vi.waitFor(() => expect(ctx.texts()).toEqual(['First of all,', 'Yes of course,']))
      ctx.reads[1]!.finish()
      await vi.waitFor(() => expect(ctx.players.at(-1)!.clips).toHaveLength(1))
      expect(ctx.players.at(-1)!.clips[0]!.bytes.length).toBe('Yes of course,'.length)
      ctx.voice.exit()
    })

    it('fails as any read does when its voice fails, and the next turn starts early again', async () => {
      const ctx = await start()
      ctx.reply('r1', 'First of all, the cache ', true)
      ctx.reads[0]!.fail(new SpeechError('invalid', 'The model cannot read this.'))
      await vi.waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
      expect(ctx.voice.get().notice).toContain('Read aloud failed')
      await speakTurn(ctx)
      ctx.reply('r2', 'All right then, so the ', true)
      await vi.waitFor(() => expect(ctx.texts()).toEqual(['First of all,', 'All right then,']))
      ctx.voice.exit()
    })
  })

  describe('a part of a reply that the computer fails to read', () => {
    const delays = [...SPEAK_RETRY_DELAYS_MS]
    beforeEach(() => {
      SPEAK_RETRY_DELAYS_MS.fill(1)
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    })
    afterEach(() => {
      SPEAK_RETRY_DELAYS_MS.splice(0, delays.length, ...delays)
      vi.restoreAllMocks()
    })

    /**
     * Voice chat reads a reply of three parts, and all that comes of them is heard. `fails` says how the computer answers
     * each try of a text; `some` of its sound comes before a failure.
     */
    const read = async (fails: (text: string, attempt: number) => Error | undefined, some = false) => {
      const ctx = setup({ streaming: true })
      onTestFinished(() => ctx.voice.exit())
      const asked: string[] = []
      const notes: HeardPart[][] = []
      // A clip's length says which part it is.
      ctx.speech.speak = async (text, options) => {
        asked.push(text)
        for (const player of ctx.players) player.heard = [1, 1, 1]
        const error = fails(text, asked.filter((entry) => entry === text).length)
        const clip = { index: 0, bytes: new Uint8Array(text.length), mimeType: 'audio/wav', rate: 1 }
        if (!error || some) options.onClipPart?.({ ...clip, last: !error })
        if (error) throw error
        options.onClip(clip)
      }
      ctx.change({ noteHeard: async (parts) => { notes.push([...parts]) } })
      await ctx.voice.start()
      await speakTurn(ctx)
      // As it is written, sentence after sentence: each is a part of its own.
      ctx.reply('r1', 'The build passed. The', true)
      ctx.reply('r1', 'The build passed. The tests ran. All', true)
      ctx.reply('r1', 'The build passed. The tests ran. All is well.', false)
      await reaches(ctx, (state) => state.phase === 'listening')
      const { notice } = ctx.voice.get()
      const played = ctx.players.reduce((sum, player) => sum + (player as StreamingFakePlayer).parts.length, 0)
      await speakTurn(ctx)
      return { asked, notes, played, notice }
    }
    const [FIRST, SECOND, THIRD] = ['The build passed.', 'The tests ran.', 'All is well.']
    const crash = (...texts: string[]) => (text: string) => (texts.includes(text) ? new Error('The voice crashed.') : undefined)
    const TRIES = delays.length + 1

    it('is asked for again, and the reply is heard whole, each part once', async () => {
      const ctx = await read((text, attempt) => (text === SECOND && attempt <= 2 ? new Error('The link broke.') : undefined))
      expect(ctx).toEqual({ asked: [FIRST, SECOND, SECOND, SECOND, THIRD], played: 3, notice: null, notes: [] })
    })

    it.each([
      ['the first one', FIRST, [], [{ missed: `${FIRST} ${SECOND} ${THIRD}` }]],
      ['a later one', SECOND, [FIRST], [{ heard: FIRST, missed: `${SECOND} ${THIRD}` }]],
    ])('ends the reading, and says so, when it keeps failing: %s', async (_which, failing, before, note) => {
      const ctx = await read(crash(failing))
      expect(ctx).toEqual({ asked: [...before, ...Array(TRIES).fill(failing)], played: before.length, notice: 'Read aloud failed: The voice crashed.', notes: [note] })
    })

    it('ends the reading at once when the computer would only refuse it again', async () => {
      const ctx = await read((text) => (text === SECOND ? new SpeechError('invalid', 'There is nothing to read.') : undefined))
      expect(ctx).toMatchObject({ asked: [FIRST, SECOND], played: 1, notice: 'Read aloud failed: There is nothing to read.' })
    })

    it('has all its tries again after one that was read', async () => {
      const ctx = await read((text, attempt) => (text !== FIRST && attempt < TRIES ? new Error('The link broke.') : undefined))
      expect(ctx).toMatchObject({ asked: [FIRST, ...Array(TRIES).fill(SECOND), ...Array(TRIES).fill(THIRD)], played: 3, notice: null })
    })

    it('is not asked for again once some of its sound came: the reading ends, as the next try may say it another way', async () => {
      const ctx = await read(crash(SECOND), true)
      expect(ctx).toMatchObject({ asked: [FIRST, SECOND], played: 2, notice: 'Read aloud failed: The voice crashed.' })
    })

    it('is not asked for again once the person stops the reply', async () => {
      SPEAK_RETRY_DELAYS_MS.fill(30)
      const ctx = setup()
      ctx.speech.speak = vi.fn(async () => { throw new Error('The link broke.') })
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.reply('r1', FIRST, false)
      await vi.waitFor(() => expect(ctx.speech.speak).toHaveBeenCalledOnce())
      ctx.voice.interrupt()
      await pause(60)
      expect(ctx.speech.speak).toHaveBeenCalledOnce()
      expect(ctx.voice.get().notice).toBeNull()
      ctx.voice.exit()
    })
  })

  describe('with a player that starts a clip from its first piece', () => {
    /** Each read gives its clips in pieces, then each whole clip, as the computer's speech does. */
    const start = async (options: Parameters<typeof setup>[0] = {}) => {
      const ctx = setup({ streaming: true, settleMs: 60_000, ...options })
      const reads: Array<{ text: string; give(clips: number, pieces: number, size?: number): void; finish(): void }> = []
      ctx.speech.speak = vi.fn((text: string, options: { onClip: (clip: SpeechClip) => void; onClipPart?: (part: SpeechClipPart) => void; signal?: AbortSignal }) => new Promise<void>((resolve) => {
        reads.push({
          text,
          // `pieces` 0: one piece of each clip comes, and never the rest.
          give: (clips, pieces, size = 10) => {
            for (let index = 0; index < clips; index++) {
              if (pieces === 0) {
                options.onClipPart?.({ index, bytes: new Uint8Array(size), last: false, mimeType: 'audio/wav', rate: 1 })
                continue
              }
              for (let at = 0; at < pieces; at++) options.onClipPart?.({ index, bytes: new Uint8Array(10), last: at === pieces - 1, mimeType: 'audio/wav', rate: 1 })
              options.onClip({ index, bytes: new Uint8Array(10 * pieces), mimeType: 'audio/wav', rate: 1 })
            }
          },
          finish: resolve,
        })
      }))
      await ctx.voice.start()
      await speakTurn(ctx)
      return { ...ctx, reads }
    }
    const player = (ctx: { players: FakePlayer[] }) => ctx.players[0] as StreamingFakePlayer

    it('hands each piece to the player once, with the pause on a clip\'s first piece, and counts each clip once', async () => {
      const ctx = await start()
      ctx.reply('r1', 'Sure thing. More', true)
      await vi.waitFor(() => expect(ctx.reads).toHaveLength(1))
      ctx.reads[0]!.give(2, 3)
      expect(player(ctx).parts).toEqual([
        { index: 0, last: false, gapMs: 0 }, { index: 0, last: false }, { index: 0, last: true },
        { index: 1, last: false, gapMs: 0 }, { index: 1, last: false }, { index: 1, last: true },
      ])
      // The whole clips were not given again.
      expect(player(ctx).clips).toHaveLength(2)
      ctx.reads[0]!.finish()
      ctx.reply('r1', 'Sure thing. More of it.', false)
      await vi.waitFor(() => expect(ctx.reads).toHaveLength(2))
      ctx.reads[1]!.give(1, 2)
      expect(player(ctx).parts.slice(6)).toEqual([{ index: 0, last: false, gapMs: PAUSE_MS.sentence }, { index: 0, last: true }])
      ctx.voice.exit()
    })

    it('counts a clip cut off before its last piece came in what was heard of the reply', async () => {
      const ctx = await start({ lasting: true })
      const notes: HeardPart[][] = []
      ctx.change({ noteHeard: async (parts) => { notes.push([...parts]) } })
      ctx.reply('r1', 'One two three four. Five six', true)
      await vi.waitFor(() => expect(ctx.reads).toHaveLength(1))
      // The first piece of the clip only, 1.5 s of sound: the rest never comes.
      ctx.reads[0]!.give(1, 0, 1500)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      player(ctx).heard = [0.5]
      ctx.voice.interrupt()
      expect(notes).toEqual([[{ cut: 'One two three four.', more: true }]])
    })

    it('gives the player nothing of a turn that was stopped, even when its pieces come late', async () => {
      const ctx = await start()
      ctx.reply('r1', 'Sure thing. More', true)
      await vi.waitFor(() => expect(ctx.reads).toHaveLength(1))
      ctx.reads[0]!.give(1, 1)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      ctx.voice.interrupt()
      ctx.reads[0]!.give(2, 2)
      expect(player(ctx).parts).toHaveLength(1)
      expect(player(ctx).stopped).toBe(true)
      ctx.voice.exit()
    })
  })

  it('reads a one-paragraph reply sentence by sentence, in order, with the pause each break needs', async () => {
    // The turn settles only after a minute here, so whatever is read before that is read without waiting for it.
    const ctx = setup({ settleMs: 60_000 })
    // Each read waits until the test lets it finish, after giving one clip.
    const reads: Array<{ text: string; finish(): void }> = []
    ctx.speech.speak = vi.fn((text: string, options: { onClip: (clip: SpeechClip) => void }) => new Promise<void>((resolve) => {
      reads.push({ text, finish: () => { options.onClip({ index: 0, bytes: new Uint8Array(1), mimeType: 'audio/wav', rate: 1 }); resolve() } })
    }))
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'Sure, I can help. Let me', true)
    expect(reads.map((read) => read.text)).toEqual(['Sure, I can help.'])
    // More arrives while the first sentence is still being voiced: it waits its turn.
    ctx.reply('r1', 'Sure, I can help. Let me check the file.\n\nIt', true)
    expect(reads).toHaveLength(1)
    reads[0]!.finish()
    await vi.waitFor(() => expect(reads.map((read) => read.text)).toEqual(['Sure, I can help.', 'Let me check the file.']))
    // The rest is whole once the conversation is idle: read at once, without waiting for the turn to settle.
    ctx.reply('r1', 'Sure, I can help. Let me check the file.\n\nIt is fine', false)
    expect(reads).toHaveLength(2)
    reads[1]!.finish()
    await vi.waitFor(() => expect(reads.map((read) => read.text)).toEqual(['Sure, I can help.', 'Let me check the file.', 'It is fine']))
    reads[2]!.finish()
    await vi.waitFor(() => expect(ctx.players[0]!.gaps).toEqual([0, PAUSE_MS.sentence, PAUSE_MS.paragraph]))
    ctx.voice.exit()
  })

  it('asks the computer to warm its models when voice chat starts, and starts anyway when that fails', async () => {
    const ctx = setup()
    await ctx.voice.start()
    expect(ctx.speech.warmed).toBe(1)
    ctx.voice.exit()

    // Only once the options say whether the computer can warm without cutting off a recording.
    const ordered = setup()
    const asked: string[] = []
    const options = ordered.speech.options.bind(ordered.speech)
    ordered.speech.options = async (kind) => { const value = await options(kind); asked.push(`options:${kind}`); return value }
    ordered.speech.warm = () => { asked.push('warm') }
    await ordered.voice.start()
    expect(asked).toEqual(['options:dictation', 'options:readAloud', 'warm'])
    ordered.voice.exit()

    const failing = setup()
    failing.speech.warm = () => { throw new Error('older computer') }
    await failing.voice.start()
    expect(failing.voice.get().phase).toBe('listening')
    failing.voice.exit()
  })

  describe('keeping the computer\'s models ready', () => {
    it('warms them again once a reply has been read to its end, before listening', async () => {
      const ctx = setup()
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.reply('r1', 'Sure.\n\nFirst I will check the file.', true)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      // Nothing more while the reply is made and read.
      expect(ctx.speech.warmed).toBe(1)
      ctx.change({ working: false })
      await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
      expect(ctx.speech.warmed).toBe(2)

      await speakTurn(ctx)
      ctx.reply('r2', 'Done.', false)
      await waitFor(() => expect(ctx.speech.warmed).toBe(3))
      ctx.voice.exit()
    })

    it('warms them again when a reply has nothing to read, or its voice fails', async () => {
      const empty = setup()
      await empty.voice.start()
      await speakTurn(empty)
      empty.reply('r1', '   ', false)
      await waitFor(() => expect(empty.voice.get().notice).toBe('The reply had nothing to read aloud.'))
      expect(empty.voice.get().phase).toBe('listening')
      expect(empty.speech.warmed).toBe(2)
      empty.voice.exit()

      const failing = setup()
      await failing.voice.start()
      await speakTurn(failing)
      failing.reply('r1', 'One.\n\nTwo', true)
      await waitFor(() => expect(failing.voice.get().phase).toBe('speaking'))
      failing.players[0]!.fail(new Error('No sound.'))
      expect(failing.voice.get().phase).toBe('listening')
      expect(failing.speech.warmed).toBe(2)
      failing.voice.exit()
    })

    it('sends nothing more once voice chat has ended, even when the old reply\'s voice ends late', async () => {
      const ctx = setup()
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.reply('r1', 'One.\n\nTwo.', true)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      const player = ctx.players[0]! as unknown as { events: { done(): void; failed(error: Error): void } }
      ctx.voice.exit()
      player.events.done()
      player.events.failed(new Error('late'))
      await pause(20)
      expect(ctx.speech.warmed).toBe(1)
    })

    it('reads the dictation options again when the link comes back, then warms; nothing while voice chat is off', async () => {
      const ctx = setup()
      ctx.voice.linkBack()
      await pause(10)
      expect(ctx.speech.warmed).toBe(0)
      await ctx.voice.start()
      const asked: string[] = []
      const options = ctx.speech.options.bind(ctx.speech)
      ctx.speech.options = async (kind) => { asked.push(`options:${kind}`); return options(kind) }
      const warm = ctx.speech.warm.bind(ctx.speech)
      ctx.speech.warm = () => { asked.push('warm'); warm() }
      ctx.voice.linkBack()
      await waitFor(() => expect(asked).toEqual(['options:dictation', 'warm']))
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.voice.exit()
    })

    it('warms nothing for a link-back whose options come after voice chat ended, after another link-back, or fail', async () => {
      const ctx = setup()
      await ctx.voice.start()
      const answers: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
      const options = ctx.speech.options.bind(ctx.speech)
      ctx.speech.options = (kind) => new Promise((resolve, reject) => {
        answers.push({ resolve: () => resolve(options(kind)), reject })
      })
      // Two link-backs: the first one's late answer warms nothing, the latest one's does.
      ctx.voice.linkBack()
      ctx.voice.linkBack()
      await waitFor(() => expect(answers).toHaveLength(2))
      answers[0]!.resolve()
      await pause(10)
      expect(ctx.speech.warmed).toBe(1)
      answers[1]!.resolve()
      await waitFor(() => expect(ctx.speech.warmed).toBe(2))
      // A read that fails warms nothing, and voice chat goes on.
      ctx.voice.linkBack()
      await waitFor(() => expect(answers).toHaveLength(3))
      answers[2]!.reject(new Error('link down'))
      await pause(10)
      expect(ctx.speech.warmed).toBe(2)
      expect(ctx.voice.get().phase).toBe('listening')
      // Voice chat ends before the answer: nothing.
      ctx.voice.linkBack()
      await waitFor(() => expect(answers).toHaveLength(4))
      ctx.voice.exit()
      answers[3]!.resolve()
      await pause(10)
      expect(ctx.speech.warmed).toBe(2)
    })

    it('goes on listening when the computer cannot be asked to warm them mid-chat', async () => {
      const ctx = setup()
      await ctx.voice.start()
      ctx.speech.warm = () => { throw new Error('link down') }
      await speakTurn(ctx)
      ctx.reply('r1', 'Done.', false)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
      await speakTurn(ctx)
      expect(ctx.sent).toHaveLength(2)
      ctx.voice.exit()
    })
  })

  describe('getting the agent ready', () => {
    /** Gives the conversation a `prepare` that answers as `answer` does, and counts its calls. */
    function preparing(ctx: ReturnType<typeof setup>, answer: () => Promise<void> = async () => undefined) {
      const prepare = vi.fn(answer)
      ctx.change({ prepare })
      return prepare
    }

    it('asks when voice chat opens and once each reply\'s voice ends, never during a turn nor on leaving', async () => {
      const ctx = setup()
      const prepare = preparing(ctx)
      await ctx.voice.start()
      expect(prepare).toHaveBeenCalledTimes(1)
      await speakTurn(ctx)
      ctx.reply('r1', 'Sure.\n\nFirst I will check the file.', true)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      expect(prepare).toHaveBeenCalledTimes(1)
      ctx.change({ working: false })
      await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
      expect(prepare).toHaveBeenCalledTimes(2)

      // A reply with nothing to read is over at once.
      await speakTurn(ctx)
      expect(prepare).toHaveBeenCalledTimes(2)
      ctx.reply('r2', '   ', false)
      await waitFor(() => expect(prepare).toHaveBeenCalledTimes(3))
      ctx.voice.exit()
      await pause(20)
      expect(prepare).toHaveBeenCalledTimes(3)
    })

    it.each([
      ['forbidden', () => Promise.reject(new NetError('forbidden'))],
      ['stream_unknown', () => Promise.reject(new NetError('stream_unknown'))],
      ['bad_request', () => Promise.reject(new NetError('bad_request'))],
      ['a dropped link', () => Promise.reject(new LinkDownError())],
      ['a throw', () => { throw new Error('No session.') }],
    ] as Array<[string, () => Promise<void>]>)('goes on as before, and shows nothing, when asking fails with %s', async (_, answer) => {
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      try {
        const ctx = setup()
        const prepare = preparing(ctx, answer)
        await ctx.voice.start()
        expect(ctx.voice.get().phase).toBe('listening')
        await speakTurn(ctx)
        ctx.reply('r1', 'Done.', false)
        await waitFor(() => expect(ctx.speech.warmed).toBe(2))
        expect(ctx.voice.get().phase).toBe('listening')
        await speakTurn(ctx)
        expect(ctx.sent).toHaveLength(2)
        expect(ctx.voice.get().notice).toBeFalsy()
        expect(ctx.voice.get().error).toBeFalsy()
        ctx.reply('r2', 'Done again.', false)
        await waitFor(() => expect(ctx.speech.warmed).toBe(3))
        ctx.voice.linkBack()
        await waitFor(() => expect(ctx.speech.warmed).toBe(4))
        // Only `forbidden` says the phone may not: anything else is asked again when a reply is over or the link is back.
        expect(prepare).toHaveBeenCalledTimes(_ === 'forbidden' ? 1 : 4)
        expect(ctx.voice.get().phase).toBe('listening')
        ctx.voice.exit()
        await pause(20)
      } finally {
        process.off('unhandledRejection', unhandled)
      }
      expect(unhandled).not.toHaveBeenCalled()
    })

    it('asks no more once refused, also after the link comes back, while the models are still warmed', async () => {
      const ctx = setup()
      const prepare = preparing(ctx, () => Promise.reject(new NetError('forbidden')))
      await ctx.voice.start()
      await pause(10)
      // The computer may allow it now, but the refusal holds for the rest of this voice chat.
      prepare.mockImplementation(async () => undefined)
      ctx.voice.linkBack()
      await waitFor(() => expect(ctx.speech.warmed).toBe(2))
      ctx.voice.linkBack()
      await waitFor(() => expect(ctx.speech.warmed).toBe(3))
      await speakTurn(ctx)
      ctx.reply('r1', 'Done.', false)
      await waitFor(() => expect(ctx.speech.warmed).toBe(4))
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.voice.exit()
    })

    it('asks again in the next voice chat after a refusal, from when it opens', async () => {
      const ctx = setup()
      const prepare = preparing(ctx, () => Promise.reject(new NetError('forbidden')))
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.reply('r1', 'Done.', false)
      await waitFor(() => expect(ctx.speech.warmed).toBe(2))
      expect(prepare).toHaveBeenCalledTimes(1)
      ctx.voice.exit()

      prepare.mockImplementation(async () => undefined)
      await ctx.voice.start()
      expect(prepare).toHaveBeenCalledTimes(2)
      await speakTurn(ctx)
      ctx.reply('r2', 'Done again.', false)
      await waitFor(() => expect(prepare).toHaveBeenCalledTimes(3))
      ctx.voice.exit()
    })

    it('lets a refusal that comes back after voice chat ended stop nothing in the next one', async () => {
      const ctx = setup()
      let refuse!: () => void
      const prepare = preparing(ctx, () => new Promise<void>((_, reject) => { refuse = () => reject(new NetError('forbidden')) }))
      await ctx.voice.start()
      ctx.voice.exit()
      prepare.mockImplementation(async () => undefined)
      await ctx.voice.start()
      refuse()
      await pause(10)
      await speakTurn(ctx)
      ctx.reply('r1', 'Done.', false)
      await waitFor(() => expect(prepare).toHaveBeenCalledTimes(3))
      ctx.voice.exit()
    })

    it('asks nothing once voice chat has ended, even when the old reply\'s voice ends late', async () => {
      const ctx = setup()
      const prepare = preparing(ctx)
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.reply('r1', 'One.\n\nTwo.', true)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      const player = ctx.players[0]! as unknown as { events: { done(): void; failed(error: Error): void } }
      ctx.voice.exit()
      player.events.done()
      player.events.failed(new Error('late'))
      ctx.voice.linkBack()
      await pause(20)
      expect(prepare).toHaveBeenCalledTimes(1)
    })

    it('asks again with the models when the link comes back, once the dictation options are read again, and not when that read fails', async () => {
      const ctx = setup()
      const prepare = preparing(ctx)
      await ctx.voice.start()
      ctx.voice.linkBack()
      await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2))
      expect(ctx.speech.warmed).toBe(2)

      ctx.speech.options = async () => { throw new LinkDownError() }
      ctx.voice.linkBack()
      await pause(20)
      expect(prepare).toHaveBeenCalledTimes(2)
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.voice.exit()
    })

    /**
     * A link whose computer lists both prepare calls. `held` keeps its net.info answer until `giveInfo`; `refuse` answers a
     * prepare `forbidden` once `answer` is called (it waits until then).
     */
    function computerLink({ held = false, refuse = false } = {}) {
      const calls: string[] = []
      let giveInfo!: () => void
      const infoGiven = held ? new Promise<void>((resolve) => { giveInfo = resolve }) : Promise.resolve()
      const answers: Array<() => void> = []
      const connection = new FakeConnection((stream, { header }) => {
        if (header.t !== 'call') return
        const method = String(header.method)
        calls.push(method)
        const routed = method.startsWith('routed.')
        if (method === 'net.info') {
          void infoGiven.then(() => stream.send({ t: 'result', result: { remote: ['thread.prepare'], routed: {}, bots: { 'bots.chat.prepare': 1 } } }))
          return
        }
        answers.push(() => stream.send(refuse
          ? (routed ? { t: 'result', result: { ok: false, error: { code: 'forbidden', message: 'No.' } } } : { t: 'error', error: { code: 'forbidden' } })
          : { t: 'result', result: routed ? { ok: true, result: { ok: true } } : { ok: true } }))
      })
      const session = new RealComputerSession({ nodeId: 'node-1', leaf: new RoutedSessionLink(new EngineClient(connection), FULL) })
      return {
        session,
        prepares: () => calls.filter((method) => /prepare/.test(method)),
        asked: () => calls.includes('net.info'),
        giveInfo: () => giveInfo(),
        answer: () => answers.shift()?.(),
      }
    }

    const PREPARES = [['a thread', false], ['a bot chat', true]] as const
    const prepareOn = (link: ReturnType<typeof computerLink>, bot: boolean): VoiceConversation['prepare'] =>
      (current) => (bot ? link.session.bots!.prepare!('b1', current) : link.session.prepare('t1', current))

    it.each(PREPARES)('sends nothing for %s once voice chat ended while net.info was on its way', async (_, bot) => {
      const ctx = setup()
      const link = computerLink({ held: true })
      ctx.change({ prepare: prepareOn(link, bot) })
      await ctx.voice.start()
      await waitFor(() => expect(link.asked()).toBe(true))
      ctx.voice.exit()
      link.giveInfo()
      await pause(20)
      expect(link.prepares()).toEqual([])
      link.session.close()
    })

    it.each(PREPARES)('sends a prepare for %s whose net.info comes late while voice chat is still open', async (_, bot) => {
      const ctx = setup()
      const link = computerLink({ held: true })
      ctx.change({ prepare: prepareOn(link, bot) })
      await ctx.voice.start()
      await waitFor(() => expect(link.asked()).toBe(true))
      await pause(10)
      link.giveInfo()
      await waitFor(() => expect(link.prepares()).toEqual([bot ? 'bots.chat.prepare' : 'routed.thread.prepare']))
      ctx.voice.exit()
      link.session.close()
    })

    it.each(PREPARES)('sends nothing for %s that waits on net.info when a refusal lands meanwhile', async (_, bot) => {
      const ctx = setup()
      // The first link takes the prepare and refuses it late; the link after a reconnect is still reading net.info.
      const first = computerLink({ refuse: true })
      ctx.change({ prepare: prepareOn(first, bot) })
      await ctx.voice.start()
      await waitFor(() => expect(first.prepares()).toHaveLength(1))
      const second = computerLink({ held: true })
      ctx.change({ prepare: prepareOn(second, bot) })
      ctx.voice.linkBack()
      await waitFor(() => expect(second.asked()).toBe(true))
      first.answer()
      await pause(20)
      second.giveInfo()
      await pause(20)
      expect(second.prepares()).toEqual([])
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.voice.exit()
      first.session.close()
      second.session.close()
    })
  })

  it('reads a long reply in pieces the computer can read, with a code block always whole', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    const long = `${'word '.repeat(1500)}end.`
    const code = `\`\`\`js\n${'call(). '.repeat(600)}\n\`\`\``
    ctx.reply('r1', `${long}\n\n${code}`, false)
    await waitFor(() => expect(ctx.speech.spoken.at(-1)).toBe(code))
    const pieces = ctx.speech.spoken.slice(0, -1)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.every((piece) => piece.length <= MAX_PIECE_BYTES)).toBe(true)
    expect(pieces.join(' ')).toBe(long)
  })

  it('stops the voice on tap while the reply goes on, and Stop reply stops the reply too', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.voice.interrupt()
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.players[0].stopped).toBe(true)
    expect(ctx.conversation.stop).not.toHaveBeenCalled()
    // The rest of that reply is no longer read.
    ctx.reply('r1', 'One.\n\nTwo and three.', false)
    await pause(30)
    expect(ctx.speech.spoken).toEqual(['One.'])

    await speakTurn(ctx)
    ctx.change({ working: true })
    ctx.voice.stopReply()
    expect(ctx.conversation.stop).toHaveBeenCalledTimes(1)
    expect(ctx.voice.get().phase).toBe('listening')
  })

  it('pauses a reply the person speaks over, and plays it on after an empty transcript', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    expect(ctx.speech.recordingOptions).toHaveLength(1)

    ctx.transcripts.push('')
    ctx.mic.speak()
    await waitFor(() => expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true }))
    expect(ctx.players[0]).toMatchObject({ paused: true, stopped: false })
    expect(ctx.speech.recordingOptions).toHaveLength(2)

    // Only the phone's own voice was heard: the reply plays on from where it paused, with no note.
    ctx.mic.pause()
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false })
    expect(ctx.voice.get().notice).toBeNull()
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    // The rest of the reply is still read, by the same player, then voice chat listens.
    ctx.reply('r1', 'One.\n\nTwo and three.', false)
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['One.', 'Two and three.']))
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    expect(ctx.players).toHaveLength(1)
  })

  it.each([
    { heard: '', outcome: 'resume' },
    { heard: 'um', outcome: 'resume' },
    { heard: 'Yeah.', outcome: 'resume' },
    { heard: 'Stop.', outcome: 'stop' },
    { heard: 'okay wait please', outcome: 'stop' },
    { heard: 'Tell me more', outcome: 'send' },
    { heard: 'stop and check the tests', outcome: 'send' },
  ])('after speech over a reply, "$heard" makes it $outcome', async ({ heard, outcome }) => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.transcripts.push(heard)
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.pause()
    // The words over the reply are the second recording the computer transcribes.
    await waitFor(() => expect(ctx.speech.recordings).toHaveLength(2))
    await pause(10)
    if (outcome === 'resume') {
      expect(ctx.voice.get().phase).toBe('speaking')
      expect(ctx.players[0].stopped).toBe(false)
      expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    } else if (outcome === 'stop') {
      expect(ctx.voice.get().phase).toBe('listening')
      expect(ctx.players[0].stopped).toBe(true)
      expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    } else {
      expect(ctx.players[0].stopped).toBe(true)
      await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, heard]))
    }
    // The reply itself goes on in the conversation either way.
    expect(ctx.conversation.stop).not.toHaveBeenCalled()
    ctx.voice.exit()
  })

  it('sends one word heard over a paused reply on Send now, and plays the reply on when muted instead', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.voice.toggleMute()
    expect(ctx.voice.get()).toMatchObject({ phase: 'speaking', muted: true })
    expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false })
    ctx.voice.toggleMute()

    ctx.transcripts.push('Yes')
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.voice.sendNow()
    expect(ctx.players[0].stopped).toBe(true)
    await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Yes']))
    ctx.voice.exit()
  })

  describe('words said while a reply is awaited', () => {
    /** Said and sent, with the reply under way. */
    const thinking = async (options?: Parameters<typeof setup>[0]) => {
      const ctx = setup({ lineWholeMs: 5, ...options })
      onTestFinished(() => ctx.voice.exit())
      await ctx.voice.start()
      ctx.transcripts.push('Look at the build')
      await speakTurn(ctx)
      ctx.change({ working: true })
      return ctx
    }

    it('joins what is said while the words before are still written down, in one message', async () => {
      const ctx = setup()
      onTestFinished(() => ctx.voice.exit())
      await ctx.voice.start()
      ctx.transcripts.push('Look at the build', 'and the tests too')
      ctx.mic.speak()
      ctx.mic.pause()
      expect(ctx.voice.get().phase).toBe('transcribing')
      ctx.mic.speak()
      expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true })
      // The first part is written down, and waits: the person is not done.
      await waitFor(() => expect(ctx.voice.get().partial).toBe('Look at the build'))
      await pause(20)
      expect(ctx.sent).toEqual([])
      ctx.mic.pause()
      await waitFor(() => expect(ctx.sent).toEqual(['Look at the build and the tests too']))
      expect(ctx.voice.get()).toMatchObject({ phase: 'thinking', said: 'Look at the build and the tests too' })
    })

    it('sends what is said while the agent thinks right after it, and reads only the reply to both', async () => {
      const ctx = await thinking()
      const words = later()
      ctx.transcripts.push(words.promise)
      ctx.mic.speak()
      expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true })
      // The reply to the first words comes meanwhile: it does not start over the person's voice.
      ctx.reply('r1', 'The build is red.')
      await waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
      expect(ctx.players[0].paused).toBe(true)
      expect(ctx.voice.get().phase).toBe('listening')
      // Once they stop speaking it plays, without waiting for their words to be written down.
      ctx.mic.pause()
      await waitFor(() => expect(ctx.players[0].paused).toBe(false))
      // Their words are real: they are sent, and the reply to the first words stops.
      words.resolve('and the tests too')
      await waitFor(() => expect(ctx.sent).toEqual(['Look at the build', 'and the tests too']))
      expect(ctx.players[0]).toMatchObject({ stopped: true })
      ctx.reply('r2', 'Both are red.', false)
      await waitFor(() => expect(ctx.players[1]?.paused).toBe(false))
      expect(ctx.speech.spoken).toEqual(['The build is red.', 'Both are red.'])
      expect(ctx.conversation.stop).not.toHaveBeenCalled()
    })

    it.each(['', 'Okay.', 'Mm-hmm', '[music]'])('lets the reply come after %j', async (heard) => {
      const ctx = await thinking({ lasting: true })
      ctx.transcripts.push(heard)
      ctx.mic.speak()
      ctx.reply('r1', 'The build is red.', false)
      await waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
      expect(ctx.players[0].paused).toBe(true)
      ctx.mic.pause()
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false })
      expect(ctx.sent).toEqual(['Look at the build'])
    })

    it('holds a reply that is ready just as a word begins, and sends the word however short', async () => {
      const ctx = await thinking()
      ctx.transcripts.push('Wait')
      // Too short yet to tell whether the person speaks.
      ctx.mic.speak(96)
      expect(ctx.voice.get().phase).toBe('thinking')
      ctx.reply('r1', 'The build is red.')
      await waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
      expect(ctx.players[0].paused).toBe(true)
      ctx.mic.pause()
      await waitFor(() => expect(ctx.sent).toEqual(['Look at the build', 'Wait']))
      expect(ctx.players[0].stopped).toBe(true)
    })

    it('lets a click change nothing', async () => {
      const ctx = await thinking({ lasting: true })
      ctx.mic.speak(32)
      ctx.reply('r1', 'The build is red.', false)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      ctx.mic.pause()
      expect(ctx.players[0].paused).toBe(false)
      expect(ctx.speech.recordingOptions).toHaveLength(1)
    })
  })

  describe('the waiting sound', () => {
    it('sounds from the end of what is said until the reply is heard, and never while the person speaks', async () => {
      const ctx = setup({ lasting: true })
      await ctx.voice.start()
      ctx.mic.speak()
      expect(ctx.mic.waits).toBe(0)
      ctx.mic.pause()
      expect(ctx.voice.get().phase).toBe('transcribing')
      expect(ctx.mic.waiting).toBe(true)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('thinking'))
      // One wait, not a new one for each step of it.
      expect(ctx.mic).toMatchObject({ waiting: true, waits: 1 })
      ctx.transcripts.push('And the tests')
      ctx.mic.speak()
      expect(ctx.mic.waiting).toBe(false)
      ctx.mic.pause()
      await waitFor(() => expect(ctx.sent).toHaveLength(2))
      expect(ctx.mic).toMatchObject({ waiting: true, waits: 2 })
      ctx.reply('r1', 'Both are red.', false)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      expect(ctx.mic).toMatchObject({ waiting: false, waits: 2 })
      ctx.voice.exit()
    })

    it('stops when voice chat ends', async () => {
      const ctx = setup()
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.voice.exit()
      expect(ctx.mic.waiting).toBe(false)
    })

    it('is quiet while the agent waits for the person, and fills the wait once it goes on', async () => {
      const ctx = setup()
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.change({ working: true, waiting: true })
      expect(ctx.mic.waiting).toBe(false)
      ctx.change({ waiting: false })
      expect(ctx.mic.waiting).toBe(true)
      ctx.voice.exit()
    })
  })

  describe('what the agent asks', () => {
    afterEach(() => {
      localStorage.clear()
      resetVoicePrefs()
    })
    /** Voice chat with an agent that asks, and what it was answered. */
    const asked = async (options: Parameters<typeof setup>[0] = {}) => {
      const ctx = setup(options)
      const answers: unknown[] = []
      ctx.change({ voiceAnswer: async (askId, values) => { answers.push([askId, values]) } })
      await ctx.voice.start()
      return { ...ctx, answers }
    }

    it('says how it is set, with the computer\'s own speed until the person asks for another', async () => {
      const ctx = await asked()
      await ctx.voice.takeAsk({ askId: 'a1' })
      expect(ctx.answers).toEqual([['a1', { speed: 1, processingCues: true, endOfTurnMs: 800 }]])
      await speakTurn(ctx)
      ctx.reply('r1', 'Here it is.', false)
      await waitFor(() => expect(ctx.speech.speeds).toEqual([undefined]))
      ctx.voice.exit()
    })

    it('speaks and waits as asked from then on, also in the next voice chat', async () => {
      const ctx = await asked()
      await ctx.voice.takeAsk({ askId: 'a1', set: { speed: 1.5, endOfTurnMs: 1000 } })
      expect(ctx.answers).toEqual([['a1', { speed: 1.5, processingCues: true, endOfTurnMs: 1000 }]])
      ctx.mic.speak()
      await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
      ctx.mic.pause(900)
      // The pause was 800 ms before.
      expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true })
      ctx.mic.pause(200)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('thinking'))
      ctx.reply('r1', 'Here it is.', false)
      await waitFor(() => expect(ctx.speech.speeds).toEqual([1.5]))
      ctx.voice.exit()

      resetVoicePrefs()
      const next = await asked()
      await next.voice.takeAsk({ askId: 'a2' })
      expect(next.answers).toEqual([['a2', { speed: 1.5, processingCues: true, endOfTurnMs: 1000 }]])
      next.voice.exit()
    })

    it('turns its waiting sound off and on while a reply is awaited', async () => {
      const ctx = await asked()
      await speakTurn(ctx)
      expect(ctx.mic.waiting).toBe(true)
      await ctx.voice.takeAsk({ askId: 'a1', set: { processingCues: false } })
      expect(ctx.mic.waiting).toBe(false)
      await ctx.voice.takeAsk({ askId: 'a2', set: { processingCues: true } })
      expect(ctx.mic.waiting).toBe(true)
      ctx.voice.exit()
    })

    it('makes no waiting sound when the computer\'s switch is off, and says so', async () => {
      const ctx = setup()
      ctx.speech.processingCues = false
      const answers: unknown[] = []
      ctx.change({ voiceAnswer: async (askId, values) => { answers.push([askId, values]) } })
      await ctx.voice.start()
      await speakTurn(ctx)
      expect(ctx.voice.get().phase).toBe('thinking')
      expect(ctx.mic.waiting).toBe(false)
      expect(ctx.mic.waits).toBe(0)
      await ctx.voice.takeAsk({ askId: 'a1' })
      expect(answers).toEqual([['a1', { speed: 1, processingCues: false, endOfTurnMs: 800 }]])
      ctx.voice.exit()
    })

    it('makes the waiting sound when the person asks for it by voice, whatever the computer\'s switch says', async () => {
      const ctx = setup()
      ctx.speech.processingCues = false
      ctx.change({ voiceAnswer: async () => undefined })
      await ctx.voice.start()
      await speakTurn(ctx)
      expect(ctx.mic.waiting).toBe(false)
      await ctx.voice.takeAsk({ askId: 'a1', set: { processingCues: true } })
      expect(ctx.mic.waiting).toBe(true)
      ctx.voice.exit()
    })

    it('follows the computer\'s switch as it is when each voice chat starts, not an answer from an earlier one', async () => {
      const ctx = setup()
      const options = ctx.speech.options.bind(ctx.speech)
      const held: Array<() => void> = []
      // The first voice chat's answers say the switch is off, and come only after it was closed and another opened.
      ctx.speech.processingCues = false
      ctx.speech.options = (kind) => {
        const value = options(kind)
        return new Promise((resolve) => { held.push(() => resolve(value)) })
      }
      const first = ctx.voice.start()
      await waitFor(() => expect(held).toHaveLength(2))
      ctx.voice.exit()
      ctx.speech.options = options
      ctx.speech.processingCues = true
      await ctx.voice.start()
      for (const answer of held) answer()
      await first
      await speakTurn(ctx)
      expect(ctx.mic.waiting).toBe(true)
      ctx.voice.exit()
      // Switched off on the computer meanwhile: the next voice chat is quiet.
      ctx.speech.processingCues = false
      await ctx.voice.start()
      await speakTurn(ctx)
      expect(ctx.mic.waiting).toBe(false)
      ctx.voice.exit()
    })

    it('takes the thread\'s computer\'s switch over the speaking computer\'s, without waiting for it to start', async () => {
      const ctx = setup()
      // The speaking computer says on; the thread's computer, asked apart, says off once it answers.
      ctx.speech.processingCues = true
      let answer!: (cues: boolean | undefined) => void
      const thread = vi.fn(() => new Promise<boolean | undefined>((resolve) => { answer = resolve }))
      Object.assign(ctx.speech, { threadProcessingCues: thread })
      await ctx.voice.start()
      expect(ctx.voice.get().phase).toBe('listening')
      await speakTurn(ctx)
      // Unsaid so far: the sound plays as on any computer that does not say.
      expect(ctx.mic.waiting).toBe(true)
      answer(false)
      await waitFor(() => expect(ctx.mic.waiting).toBe(false))
      ctx.voice.exit()
      // A late answer for a voice chat that ended changes nothing in the next one.
      let late!: (cues: boolean | undefined) => void
      thread.mockImplementationOnce(() => new Promise((resolve) => { late = resolve }))
      await ctx.voice.start()
      ctx.voice.exit()
      thread.mockImplementationOnce(async () => true)
      await ctx.voice.start()
      late(false)
      await speakTurn(ctx)
      expect(ctx.mic.waiting).toBe(true)
      ctx.voice.exit()
    })

    it('asks the thread\'s computer once at the start when it speaks for a picked computer that is offline', async () => {
      const ctx = setup({ pickedOffline: true })
      ctx.speech.processingCues = false
      const options = ctx.speech.options.bind(ctx.speech)
      const asked: string[] = []
      let fail = true
      ctx.speech.options = async (kind) => {
        asked.push(kind)
        if (kind === 'readAloud' && fail) { fail = false; throw new NetError('disconnected') }
        return options(kind)
      }
      // Its one answer fails: voice chat says so, and does not play on as if the computer had no switch.
      await ctx.voice.start()
      expect(ctx.voice.get().phase).toBe('error')
      expect(asked.filter((kind) => kind === 'readAloud')).toHaveLength(1)
      // Its one answer comes: the switch is off for the whole voice chat.
      asked.length = 0
      await ctx.voice.start()
      expect(asked.filter((kind) => kind === 'readAloud')).toHaveLength(1)
      await speakTurn(ctx)
      expect(ctx.mic.waiting).toBe(false)
      expect(ctx.mic.waits).toBe(0)
      ctx.voice.exit()
    })

    it('answers the agent with the switch as it was asked, not as a later voice chat has it', async () => {
      const ctx = setup()
      ctx.speech.processingCues = false
      const answers: unknown[] = []
      ctx.change({ voiceAnswer: async (askId, values) => { answers.push([askId, values]) } })
      await ctx.voice.start()
      // The computer's speed is read for the answer, and comes only after another voice chat began.
      const options = ctx.speech.options.bind(ctx.speech)
      let release!: () => void
      ctx.speech.options = (kind) => new Promise((resolve) => { release = () => resolve(options(kind)) })
      const asked = ctx.voice.takeAsk({ askId: 'a1' })
      await waitFor(() => expect(release).toBeTypeOf('function'))
      const held = release
      ctx.voice.exit()
      ctx.speech.options = options
      ctx.speech.processingCues = true
      await ctx.voice.start()
      held()
      await asked
      expect(answers).toEqual([['a1', { speed: 1, processingCues: false, endOfTurnMs: 800 }]])
      ctx.voice.exit()
    })

    it('closes once the reply is spoken, and hears nothing more until then', async () => {
      const ctx = await asked({ lasting: true })
      await speakTurn(ctx)
      ctx.reply('r1', 'Closing voice', true)
      await ctx.voice.takeAsk({ askId: 'a1', end: true })
      ctx.reply('r1', 'Closing voice chat.', false)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      ctx.mic.speak()
      await pause(30)
      expect(ctx.players[0].paused).toBe(false)
      expect(ctx.mic.closed).toBe(false)
      ctx.players[0].lasting = false
      ctx.players[0].end()
      await waitFor(() => expect(ctx.voice.get().phase).toBe('off'))
      expect(ctx.mic.closed).toBe(true)
      expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
      // The next one is not closing.
      await ctx.voice.start()
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.voice.exit()
    })

    it('answers nothing without voice chat, or when the phone cannot keep it', async () => {
      const ctx = await asked()
      const full = vi.spyOn(Object.getPrototypeOf(localStorage) as Storage, 'setItem').mockImplementation(() => { throw new Error('full') })
      await expect(ctx.voice.takeAsk({ askId: 'a1', set: { speed: 2 } })).rejects.toThrow('full')
      full.mockRestore()
      await ctx.voice.takeAsk({ askId: 'a2' })
      ctx.voice.exit()
      await ctx.voice.takeAsk({ askId: 'a3', set: { speed: 2 } })
      expect(ctx.answers).toEqual([['a2', { speed: 1, processingCues: true, endOfTurnMs: 800 }]])
    })
  })

  it('does not take the reply\'s own words at the start of the recording for the person\'s', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'The build failed on the login test.\n\nNext', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    // Only the speaker was heard: the reply plays on.
    ctx.transcripts.push('on the login test')
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.pause()
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    expect(ctx.players[0].stopped).toBe(false)
    // The speaker, then one word of the person's: still not an interruption.
    ctx.transcripts.push('login test. Yes')
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.pause()
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    // The speaker, then real speech: only the person's words are sent.
    ctx.transcripts.push('failed on the login test what broke it')
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.pause()
    await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'what broke it']))
    expect(ctx.players[0].stopped).toBe(true)
    ctx.voice.exit()
  })

  it('says in the computer’s own words why a recording was stopped, sends nothing of it, and listens for the next turn', async () => {
    const stopped = 'This recording was stopped, because whose device this is has changed. Say it again.'
    const ctx = setup()
    await ctx.voice.start()
    ctx.transcripts.push(new SpeechError('failed', stopped, true))
    ctx.mic.speak()
    await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.mic.pause()
    await waitFor(() => expect(ctx.voice.get().notice).toBe(stopped))
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.sent).toEqual([])
    // What is said next goes as before.
    await speakTurn(ctx)
    await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT]))
    ctx.voice.exit()
  })

  it('plays a paused reply on with a note when the words could not be transcribed', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.transcripts.push(new Error('The computer is busy.'))
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.pause()
    await waitFor(() => expect(ctx.voice.get().notice).toBe('Dictation failed: The computer is busy.'))
    // The lock screen shows the note without the computer's own words.
    expect(ctx.voice.get().shortNotice).toBe('Dictation failed')
    expect(ctx.voice.get().phase).toBe('speaking')
    expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false })
    ctx.voice.exit()
  })

  it('keeps hearing the person when a paused reply fails, then listens', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.transcripts.push('')
    ctx.mic.speak()
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.players[0].fail(new Error('The audio from the computer could not be played.'))
    expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true })
    ctx.mic.pause()
    await waitFor(() => expect(ctx.speech.recordings).toHaveLength(2))
    await waitFor(() => expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: false }))
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    ctx.voice.exit()
  })

  it('throws away the turn being spoken on mute, and listens afresh on unmute', async () => {
    const ctx = setup()
    await ctx.voice.start()
    ctx.mic.speak()
    await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.voice.toggleMute()
    expect(ctx.voice.get()).toMatchObject({ muted: true, heard: false, phase: 'listening' })
    expect(ctx.mic.muted).toBe(true)
    ctx.mic.pause()
    await pause(40)
    expect(ctx.sent).toEqual([])
    ctx.voice.toggleMute()
    await speakTurn(ctx)
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    ctx.voice.exit()
  })

  it('asks for the missing models before it starts, and ends when the chooser is closed', async () => {
    const ctx = setup({ models: false })
    // Nothing the computer could pick for dictation: no provider model, and no recommended local one named.
    ctx.speech.providers.dictation.length = 0
    ctx.speech.recommendedDictation = null
    await ctx.voice.start()
    expect(ctx.voice.get()).toMatchObject({ phase: 'starting', chooser: 'dictation' })
    ctx.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'x' }
    ctx.voice.chosen()
    await waitFor(() => expect(ctx.voice.get().chooser).toBe('readAloud'))
    ctx.voice.closeChooser()
    expect(ctx.voice.get().phase).toBe('off')
    expect(ctx.mic.closed).toBe(false)
  })

  it('picks the first provider dictation model on first use without asking, as the desktop does', async () => {
    const ctx = setup({ models: false })
    ctx.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
    await ctx.voice.start()
    expect(ctx.voice.get()).toMatchObject({ phase: 'listening', chooser: null })
    expect(ctx.speech.selections.dictation).toMatchObject({ source: 'provider', modelId: 'gpt-4o-transcribe' })
    ctx.voice.exit()
  })

  it('downloads the recommended dictation model on first use, showing how far, then listens', async () => {
    const ctx = setup({ models: false })
    ctx.speech.providers.dictation.length = 0
    ctx.speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
    const shown: string[] = []
    const off = ctx.voice.subscribe(() => { const { preparing } = ctx.voice.get(); if (preparing && shown.at(-1) !== preparing) shown.push(preparing) })
    await ctx.voice.start()
    off()
    expect(shown[0]).toMatch(/Downloading Parakeet TDT 110M on the computer$/)
    expect(shown).toContain('50% · Downloading Parakeet TDT 110M on the computer')
    expect(ctx.voice.get()).toMatchObject({ phase: 'listening', chooser: null, preparing: null })
    expect(ctx.speech.selections.dictation).toMatchObject({ source: 'local', modelId: 'parakeet-tdt-110m' })
    ctx.voice.exit()
  })

  it('cancels the first-use download on the computer when voice chat ends while it runs', async () => {
    const ctx = setup({ models: false })
    ctx.speech.providers.dictation.length = 0
    // End (the bar's X) is tapped once the download is under way.
    const off = ctx.voice.subscribe(() => { if (ctx.voice.get().preparing?.startsWith('25%')) ctx.voice.exit() })
    await ctx.voice.start()
    off()
    expect(ctx.voice.get()).toMatchObject({ phase: 'off', chooser: null, preparing: null })
    expect(ctx.speech.states['parakeet-tdt-110m']).toEqual({ status: 'not-downloaded' })
    expect(ctx.speech.selections.dictation).toBeNull()
    expect(ctx.mic.closed).toBe(false)
  })

  it('explains a denied microphone, and one that stops by itself', async () => {
    const ctx = setup()
    const voice = new VoiceModeController({
      speech: ctx.speech,
      openMic: () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })),
      createPlayer: (events) => new FakePlayer(events),
    })
    await voice.start()
    expect(voice.get().phase).toBe('error')
    expect(voice.get().error).toMatch(/Microphone access was denied/)

    await ctx.voice.start()
    ctx.mic.fail()
    expect(ctx.voice.get().phase).toBe('error')
    expect(ctx.mic.closed).toBe(true)
  })

  it('lets go of a microphone that is still being opened when the person leaves', async () => {
    const openMic = vi.fn(() => new Promise<never>(() => undefined)) as unknown as Mock<VoiceModeDeps['openMic']>
    const voice = new VoiceModeController({ speech: setup().speech, openMic, createPlayer: (events) => new FakePlayer(events) })
    void voice.start()
    await vi.waitFor(() => expect(openMic).toHaveBeenCalledOnce())
    const [, leaving] = openMic.mock.calls[0]!
    expect(leaving?.aborted).toBe(false)
    voice.exit()
    expect(leaving?.aborted).toBe(true)
  })

  describe('ending by itself after a long quiet', () => {
    const ended = (ctx: ReturnType<typeof setup>) => waitFor(() => expect(ctx.voice.get().phase).toBe('ended'))
    /** Several checks of the microphone go by. */
    const ticks = () => pause(30)

    it('ends after ten minutes with nothing said, lets the microphone go, and starts again on request', async () => {
      const ctx = setup()
      await ctx.voice.start()
      ctx.clock.ahead = QUIET_END_MS - 5000
      await ticks()
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.clock.ahead = QUIET_END_MS
      await ended(ctx)
      expect(ctx.mic.closed).toBe(true)
      expect(ctx.voice.get().error).toBeNull()

      await ctx.voice.start()
      await ticks()
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.voice.exit()
    })

    it('ends while muted, counting from the last tap on Mute', async () => {
      const ctx = setup()
      await ctx.voice.start()
      ctx.clock.ahead = QUIET_END_MS - 5000
      ctx.voice.toggleMute()
      ctx.clock.ahead += QUIET_END_MS - 5000
      await ticks()
      expect(ctx.voice.get()).toMatchObject({ phase: 'listening', muted: true })
      ctx.clock.ahead += 5000
      await ended(ctx)
    })

    it('never cuts off a long reply, and counts from the end of it', async () => {
      const ctx = setup({ lasting: true })
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.change({ working: true })
      ctx.clock.ahead += 3 * QUIET_END_MS
      await ticks()
      expect(ctx.voice.get().phase).toBe('thinking')

      ctx.reply('r1', 'All done.', false)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      ctx.clock.ahead += 3 * QUIET_END_MS
      await ticks()
      expect(ctx.voice.get().phase).toBe('speaking')

      ctx.voice.interrupt()
      await ticks()
      expect(ctx.voice.get().phase).toBe('listening')
      ctx.clock.ahead += QUIET_END_MS
      await ended(ctx)
    })

    it('ends when the reply waits for an approval nobody gives, counting from when it began to wait', async () => {
      const ctx = setup()
      await ctx.voice.start()
      await speakTurn(ctx)
      ctx.change({ working: true })
      ctx.clock.ahead += 3 * QUIET_END_MS
      ctx.change({ waiting: true })
      ctx.clock.ahead += QUIET_END_MS - 5000
      await ticks()
      expect(ctx.voice.get().phase).toBe('thinking')
      // Answered: the reply goes on, for as long as it takes.
      ctx.change({ waiting: false })
      ctx.clock.ahead += 3 * QUIET_END_MS
      await ticks()
      expect(ctx.voice.get().phase).toBe('thinking')

      ctx.change({ waiting: true })
      ctx.clock.ahead += QUIET_END_MS
      await ended(ctx)
    })

    it('counts from what was just said, also while an approval still waits', async () => {
      const ctx = setup()
      // An approval is of a reply that is under way. Without one, voice chat would soon listen again, as no reply comes.
      ctx.change({ working: true, waiting: true })
      await ctx.voice.start()
      ctx.clock.ahead = QUIET_END_MS - 1000
      await speakTurn(ctx)
      ctx.clock.ahead += 5000
      await ticks()
      expect(ctx.voice.get().phase).toBe('thinking')
      ctx.clock.ahead += QUIET_END_MS
      await ended(ctx)
    })

    it('lets someone who is talking finish, and is not held open by noise without words', async () => {
      const ctx = setup()
      await ctx.voice.start()
      ctx.mic.speak()
      await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
      // Real words at the last moment: they are sent.
      ctx.clock.ahead = QUIET_END_MS
      ctx.mic.pause()
      await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT]))
      ctx.reply('r1', 'Fine.', false)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))

      ctx.clock.ahead += QUIET_END_MS - 5000
      ctx.transcripts.push('')
      ctx.mic.speak()
      await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
      ctx.mic.pause()
      await waitFor(() => expect(ctx.voice.get().notice).toMatch(/No speech/))
      ctx.clock.ahead += 5000
      await ended(ctx)
    })
  })

  it('stops waiting for words that still wait on the phone, says so, and says nothing more whatever becomes of them', async () => {
    const ctx = setup({ sendWaitMs: 40 })
    const settle: Array<(sent: boolean) => void> = []
    ctx.conversation.send = vi.fn(() => new Promise<boolean>((resolve) => { settle.push(resolve) }))
    ctx.change({ working: true })
    await ctx.voice.start()
    await speakTurn(ctx)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    expect(ctx.voice.get().notice).toBe('Waiting to send')
    // The next words go to the conversation too, behind the first; none is given to it twice.
    ctx.transcripts.push('And the lids?')
    await speakTurn(ctx)
    expect(ctx.conversation.send).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    settle[0]!(true)
    settle[1]!(false)
    await pause(100)
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.voice.get().notice).toBe('Waiting to send')
    expect(ctx.conversation.send).toHaveBeenCalledTimes(2)
    ctx.voice.exit()
  })

  it('listens again with a note when the message could not be sent or never shows', async () => {
    const ctx = setup()
    ctx.conversation.send = vi.fn(async () => false)
    ctx.voice.update(ctx.conversation)
    await ctx.voice.start()
    await speakTurn(ctx).catch(() => undefined)
    await waitFor(() => expect(ctx.voice.get().notice).toBe('The message could not be sent.'))
    expect(ctx.voice.get().phase).toBe('listening')
    ctx.voice.exit()

    const quiet = setup({ admit: false })
    await quiet.voice.start()
    await speakTurn(quiet)
    await waitFor(() => expect(quiet.voice.get().notice).toBe('No reply came back.'))
    expect(quiet.voice.get().phase).toBe('listening')
    quiet.voice.exit()
  })
})

// A fake computer that takes notes of what was not heard; the sentences are as long as each other, so a share of the
// sound says which one it is in.
describe('what was not heard of a reply', () => {
  const REPLY = 'The first box is red. The next box is blue. The third box is pink. The final box is grey.'
  const [FIRST, SECOND, THIRD, FOURTH] = REPLY.split(/(?<=\.) /) as [string, string, string, string]
  const contexts: ReturnType<typeof setup>[] = []
  afterEach(() => { for (const ctx of contexts.splice(0)) ctx.voice.exit() })

  /** `answer`: how the computer answers each note (at once unless a test says otherwise). */
  function computer(answer: () => Promise<void> = async () => undefined) {
    const ctx = setup({ lasting: true, replyTimeoutMs: 10_000 })
    contexts.push(ctx)
    const notes: HeardPart[][] = []
    /** What reached the computer, in order. */
    const log: string[] = []
    const refuse = { next: false }
    const send = ctx.conversation.send
    ctx.change({
      send: (text) => {
        log.push(text)
        if (!refuse.next) return send(text)
        refuse.next = false
        return Promise.resolve(false)
      },
      noteHeard: (parts) => {
        notes.push([...parts])
        log.push('note')
        return answer()
      },
    })
    /** Starts voice chat, says something, and lets the voice play `heard` of the reply. */
    const hearReply = async (heard: number, { text = REPLY, working = false } = {}) => {
      if (ctx.voice.get().phase === 'off') await ctx.voice.start()
      ctx.transcripts.push('Tell me about the boxes')
      await speakTurn(ctx)
      const before = ctx.players.length
      ctx.reply(`r${ctx.sent.length}`, text, working)
      await waitFor(() => expect(ctx.players.length).toBe(before + 1))
      await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
      ctx.players.at(-1)!.heard = [heard]
      log.length = 0
    }
    /** Says `text`, over the reply when one is speaking. */
    const say = async (text: string) => {
      ctx.transcripts.push(text)
      ctx.mic.speak()
      await waitFor(() => expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true }))
      ctx.mic.pause()
    }
    return { ...ctx, notes, log, refuse, hearReply, say }
  }
  const never = () => new Promise<void>(() => undefined)
  /** Stopped in the middle of the second of the four sentences. */
  const IN_SECOND = 0.375
  const CUT_IN_SECOND: HeardPart = { heard: FIRST, cut: SECOND, missed: `${THIRD} ${FOURTH}` }

  it.each<[string, (ctx: ReturnType<typeof computer>) => unknown]>([
    ['the person talks over it', (ctx) => ctx.say('And the lids?')],
    ['the person says stop', (ctx) => ctx.say('Stop.')],
    ['the person taps to stop the voice', (ctx) => ctx.voice.interrupt()],
    ['the person taps Stop reply', (ctx) => ctx.voice.stopReply()],
    ['voice chat ends', (ctx) => ctx.voice.exit()],
    ['the voice fails', (ctx) => ctx.players.at(-1)!.fail(new Error('No sound.'))],
  ])('tells which sentence was heard last, which was cut and which were not heard when %s', async (_, stop) => {
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    await stop(ctx)
    await waitFor(() => expect(ctx.notes).toEqual([[CUT_IN_SECOND]]))
  })

  it('tells it on Send now too', async () => {
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    ctx.transcripts.push('Lids')
    ctx.mic.speak()
    await waitFor(() => expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true }))
    ctx.voice.sendNow()
    ctx.mic.pause()
    await waitFor(() => expect(ctx.log).toEqual(['note', 'Lids']))
    expect(ctx.notes).toEqual([[CUT_IN_SECOND]])
  })

  it('goes by the sound that played, not by what was fetched or queued', async () => {
    const ctx = computer()
    // Everything was fetched, and nothing came out of the speaker yet.
    await ctx.hearReply(0)
    ctx.voice.interrupt()
    expect(ctx.notes).toEqual([[{ missed: REPLY }]])
  })

  it('sends nothing for a reply heard to its end, nor for Mute, nor for a sound that is no words', async () => {
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    ctx.voice.toggleMute()
    await pause(20)
    ctx.voice.toggleMute()
    await ctx.say('um')
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.players[0].heard = [1]
    ctx.players[0].lasting = false
    ctx.players[0].end()
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    await ctx.say('Thanks a lot')
    await waitFor(() => expect(ctx.log).toEqual(['Thanks a lot']))
    expect(ctx.notes).toEqual([])
  })

  it('says that a reply still being written is not read any further, and tells everything once', async () => {
    const ctx = computer()
    await ctx.hearReply(1, { text: `${FIRST} ${SECOND} And there`, working: true })
    ctx.voice.interrupt()
    expect(ctx.notes).toEqual([[{ heard: SECOND, more: true }]])
    // The reply goes on, unheard, and that was told: the next words need no note, nor do the ones after.
    ctx.reply('r1', REPLY)
    await ctx.say('What about lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'What about lids?']))
    expect(ctx.notes).toHaveLength(1)
  })

  it('does not tell the same again with the message after', async () => {
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
    ctx.reply('r2', 'They are round.', false)
    await waitFor(() => expect(ctx.players).toHaveLength(2))
    ctx.players[1].heard = [1]
    await waitFor(() => expect(ctx.players[1].ended).toBe(true))
    ctx.players[1].lasting = false
    ctx.players[1].end()
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    await ctx.say('Good to know')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?', 'Good to know']))
  })

  it('takes a sentence read in two pieces as one', async () => {
    const ctx = computer()
    const long = 'One two three four five six seven eight nine ten eleven twelve,'
    await ctx.hearReply(1, { text: `${long} and then`, working: true })
    ctx.reply('r1', `${long} and then the end.`, false)
    await waitFor(() => expect(ctx.speech.spoken).toEqual([long, 'and then the end.']))
    ctx.voice.interrupt()
    expect(ctx.notes).toEqual([[{ cut: `${long} and then the end.` }]])
  })

  it('holds the words until their note is answered, and sends them once', async () => {
    let answered!: () => void
    const ctx = computer(() => new Promise<void>((resolve) => { answered = resolve }))
    await ctx.hearReply(IN_SECOND)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note']))
    expect(ctx.voice.get()).toMatchObject({ phase: 'thinking', said: 'And the lids?' })
    await pause(30)
    expect(ctx.log).toEqual(['note'])
    answered()
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
    // The words are only the person's: the note is no part of them.
    expect(ctx.sent.at(-1)).toBe('And the lids?')
    ctx.clock.ahead += NOTE_HEARD_WAIT_MS * 2
    await pause(20)
    expect(ctx.log).toEqual(['note', 'And the lids?'])
  })

  it('sends the words without the note after 1.5 seconds, once', async () => {
    expect(NOTE_HEARD_WAIT_MS).toBe(1500)
    const ctx = computer(never)
    await ctx.hearReply(IN_SECOND)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note']))
    ctx.clock.ahead += 1300
    await pause(20)
    expect(ctx.log).toEqual(['note'])
    ctx.clock.ahead += 200
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
    await pause(20)
    expect(ctx.log).toEqual(['note', 'And the lids?'])
    // The reply to them is read as any other.
    ctx.reply('r2', 'They are round.', false)
    await waitFor(() => expect(ctx.speech.spoken.at(-1)).toBe('They are round.'))
  })

  it('starts no second wait for words said during one', async () => {
    const ctx = computer(never)
    await ctx.hearReply(0.5, { text: `${FIRST} ${SECOND} And there`, working: true })
    ctx.voice.interrupt()
    expect(ctx.notes).toHaveLength(1)
    ctx.clock.ahead += 1000
    await ctx.say('What about lids?')
    await waitFor(() => expect(ctx.voice.get().phase).toBe('thinking'))
    expect(ctx.log).toEqual(['note'])
    // 1.5 seconds after the note, not after the words.
    ctx.clock.ahead += 500
    await waitFor(() => expect(ctx.log).toEqual(['note', 'What about lids?']))
  })

  it('lets a second note share the wait of the first', async () => {
    const ctx = computer(never)
    await ctx.hearReply(IN_SECOND)
    ctx.voice.interrupt()
    // Meanwhile the agent began something new, which is not read aloud either.
    ctx.change({ working: true })
    ctx.clock.ahead += 1000
    await ctx.say('What about lids?')
    await waitFor(() => expect(ctx.voice.get().phase).toBe('thinking'))
    expect(ctx.notes).toEqual([[CUT_IN_SECOND], [{ more: true }]])
    ctx.clock.ahead += 500
    await waitFor(() => expect(ctx.log).toEqual(['note', 'note', 'What about lids?']))
  })

  it('plays no older answer while words wait, and reads the rest of it when they are refused', async () => {
    const ctx = computer(never)
    await ctx.hearReply(0.75, { text: `${FIRST} ${SECOND} The third`, working: true })
    ctx.refuse.next = true
    // The words of the question it answers, once more.
    await ctx.say('Tell me about the boxes')
    await waitFor(() => expect(ctx.log).toEqual(['note']))
    // The older answer ends while the words wait.
    ctx.reply('r1', REPLY, false)
    await pause(40)
    expect(ctx.speech.spoken).toEqual([`${FIRST} ${SECOND}`])
    expect(ctx.players).toHaveLength(1)

    ctx.clock.ahead += NOTE_HEARD_WAIT_MS
    await waitFor(() => expect(ctx.voice.get().notice).toBe('The message could not be sent.'))
    // From the sentence that was cut, then what was written since.
    await waitFor(() => expect(ctx.speech.spoken).toEqual([`${FIRST} ${SECOND}`, SECOND, `${THIRD} ${FOURTH}`]))
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    expect(ctx.players).toHaveLength(2)
    // It is a reply like any other: stopped again, what is still unheard is told.
    ctx.players[1].heard = [1, 0]
    ctx.voice.interrupt()
    expect(ctx.notes.at(-1)).toEqual([{ heard: SECOND, missed: `${THIRD} ${FOURTH}` }])
  })

  it('leaves a reply the person stopped quiet when their next words are refused', async () => {
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    ctx.voice.interrupt()
    ctx.refuse.next = true
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.voice.get().notice).toBe('The message could not be sent.'))
    await pause(20)
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.players).toHaveLength(1)
  })

  it('lets the words go when the note is refused, with nothing said about it', async () => {
    const ctx = computer(() => Promise.reject(new Error('unknown_method')))
    await ctx.hearReply(IN_SECOND)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
    expect(ctx.voice.get()).toMatchObject({ phase: 'thinking', notice: null, error: null })
    expect(ctx.notes).toHaveLength(1)
  })

  it('does not try a refused note again', async () => {
    const ctx = computer(() => Promise.reject(new Error('unknown_method')))
    await ctx.hearReply(IN_SECOND)
    ctx.voice.interrupt()
    await pause(10)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
  })

  it('works as before where nothing takes the note', async () => {
    const ctx = computer()
    ctx.change({ noteHeard: undefined })
    await ctx.hearReply(IN_SECOND)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['And the lids?']))
  })

  it('does not count what the chat only shows as missed', async () => {
    const ctx = computer()
    await ctx.hearReply(0.5, { text: `${FIRST}\n\n\`\`\`js\nopen(box)\n\`\`\`` })
    ctx.players[0].heard = [0.45]
    ctx.voice.interrupt()
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.notes).toEqual([])
  })

  it.each<[string, (ctx: ReturnType<typeof computer>) => void, string[]]>([
    // The app leaving the screen ends voice chat the same way where the phone cannot keep it going (VoiceChat.tsx).
    ['voice chat ends', (ctx) => ctx.voice.exit(), []],
    // They were said before the tap, so they go before the stop.
    ['Stop reply is tapped', (ctx) => ctx.voice.stopReply(), ['stop']],
  ])('loses no words that wait when %s', async (_, leave, after) => {
    const ctx = computer(never)
    ctx.change({ stop: () => ctx.log.push('stop') })
    await ctx.hearReply(IN_SECOND)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.voice.get().phase).toBe('thinking'))
    expect(ctx.log).toEqual(['note'])
    leave(ctx)
    // At once, to the conversation they were said in.
    expect(ctx.log).toEqual(['note', 'And the lids?'])
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?', ...after]))
    ctx.clock.ahead += NOTE_HEARD_WAIT_MS
    await pause(20)
    expect(ctx.log).toEqual(['note', 'And the lids?', ...after])
  })

  it.each([['a thread', false], ['a bot chat', true]])('stops the reply after the words said before the tap, as the connection of %s sees it', async (_, bot) => {
    const calls: string[] = []
    const connection = new FakeConnection((stream, { header }) => {
      if (header.t !== 'call') return
      const method = String(header.method).replace('routed.', '')
      calls.push(method)
      const info = { routed: { 'threads.noteHeard': 1, 'orchestrator.send': 99, 'orchestrator.abort': 1 }, bots: { 'bots.chat.heard': 1, 'bots.chat.send': 99, 'bots.chat.stop': 1 } }
      // The computer never answers the note, and takes a moment for everything else.
      if (/heard/i.test(method)) return
      const message = { seq: 1, id: 'm1', at: '2026-12-01T00:00:00.000Z', author: 'owner', kind: 'text', text: 'And the lids?', chips: [] }
      const value = method === 'net.info' ? info : method === 'bots.chat.send' ? { message } : { ok: true }
      setTimeout(() => stream.send({ t: 'result', result: String(header.method).startsWith('routed.') ? { ok: true, result: value } : value }), 10)
    })
    const session = new RealComputerSession({ nodeId: 'node-1', leaf: new RoutedSessionLink(new EngineClient(connection), FULL) })
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    ctx.change({
      noteHeard: (parts) => (bot ? session.bots!.noteHeard!('b1', parts) : session.noteHeard('t1', parts)),
      send: (text) => (bot ? session.bots!.send('b1', text, undefined, 'key-1', [], { spoken: true }) : session.send('t1', text, { spoken: true, clientRequestId: 'key-1', waitForAcceptance: true })).then(() => true),
      stop: () => void (bot ? session.bots!.stop('b1') : session.abort('t1')),
    })
    await ctx.say('And the lids?')
    await waitFor(() => expect(calls.filter((method) => /heard/i.test(method))).toHaveLength(1))
    ctx.voice.stopReply()
    expect(ctx.voice.get().phase).toBe('listening')
    await waitFor(() => expect(calls.filter((method) => method !== 'net.info')).toEqual(bot
      ? ['bots.chat.heard', 'bots.chat.send', 'bots.chat.stop']
      : ['threads.noteHeard', 'orchestrator.send', 'orchestrator.abort']))
    session.close()
  })

  it('stops the reply after 2 seconds when the words do not get through, once', async () => {
    expect(STOP_WAIT_MS).toBe(2000)
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    let arrive!: () => void
    // The note is through already, and the words are still on their way.
    ctx.change({ send: (text) => { ctx.log.push(text); return new Promise<boolean>((resolve) => { arrive = () => resolve(true) }) }, stop: () => ctx.log.push('stop') })
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
    ctx.voice.stopReply()
    await pause(STOP_WAIT_MS - 300)
    expect(ctx.log).toEqual(['note', 'And the lids?'])
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?', 'stop']))
    arrive()
    await pause(20)
    expect(ctx.log).toEqual(['note', 'And the lids?', 'stop'])
  })

  it('never lets a Stop that waits reach words said after it', async () => {
    const ctx = computer()
    await ctx.hearReply(IN_SECOND)
    ctx.change({ send: (text) => { ctx.log.push(text); return never().then(() => true) }, stop: () => ctx.log.push('stop') })
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
    ctx.voice.stopReply()
    await ctx.say('Tell me about hinges')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?', 'stop', 'Tell me about hinges']))
  })

  it('sends the words when the connection drops during the wait', async () => {
    let drop!: () => void
    const ctx = computer(() => new Promise<void>((_, reject) => { drop = () => reject(new LinkDownError()) }))
    await ctx.hearReply(IN_SECOND)
    await ctx.say('And the lids?')
    await waitFor(() => expect(ctx.log).toEqual(['note']))
    drop()
    await waitFor(() => expect(ctx.log).toEqual(['note', 'And the lids?']))
    expect(ctx.voice.get().notice).toBeNull()
  })

  it('tells once more, with the next words, what a dropped connection kept on the phone', async () => {
    let down = true
    const ctx = computer(() => (down ? Promise.reject(new LinkDownError()) : Promise.resolve()))
    await ctx.hearReply(IN_SECOND)
    ctx.players[0].fail(new Error('The connection was lost.'))
    await waitFor(() => expect(ctx.log).toEqual(['note']))
    down = false
    await ctx.say('Where were we?')
    await waitFor(() => expect(ctx.log).toEqual(['note', 'note', 'Where were we?']))
    expect(ctx.notes).toEqual([[CUT_IN_SECOND], [CUT_IN_SECOND]])
  })
})
