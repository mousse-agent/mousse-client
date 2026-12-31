// A sound that pauses a reply's voice and whose words never come back (noise, a hung transcription) must not keep the reply
// silent for ever. As on the desktop (VoiceSession syncLate, voiceTurn 'late'): once the person has said nothing for
// `heldUndecidedMs` since their last sound ended, the reply plays on from where it paused. Words that come back later
// still count: real ones stop the voice and are sent (a bare "stop" only stops it); noise or one stray word changes
// nothing more.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeComputerSpeech, FAKE_TRANSCRIPT } from '../../src/ui/dev/fakeSpeech'
import { FakeVoiceMic } from './fakeMicrophone'
import { MAYBE_SPEECH_HOLD_MS, VoiceModeController, type VoiceConversation, type VoiceMessage, type VoiceModeDeps, type VoicePlayer } from '../../src/ui/speech/voiceMode'
import type { SpeechClip } from '../../src/connection/speech'
import { resetVoicePrefs } from '../../src/ui/lib/voicePrefs'

/** How long a held reply waits for the person's words before it plays on, given to voice chat in every test. */
const HELD = 10_000

class FakePlayer implements VoicePlayer {
  clips: SpeechClip[] = []
  ended = false
  stopped = false
  paused = false
  /** Times it was paused and played on again. */
  pauses = 0
  resumes = 0
  /** Asked to play on after it was stopped: the old reply's voice would come back. */
  resumedAfterStop = false
  /** It played to its end; `cutShort`: it was stopped before that. */
  finished = false
  cutShort = false
  constructor(private readonly events: { playing(): void; idle?(): void; done(): void; failed(error: Error): void }) {}
  push(clip: SpeechClip) { this.clips.push(clip); if (!this.paused) this.events.playing() }
  /** All pushed so far has played and more may come, as ClipPlayer tells it between clips. */
  drain() { this.events.idle?.() }
  end() { this.ended = true; if (!this.paused) this.finish() }
  pause() { if (!this.paused) this.pauses++; this.paused = true }
  resume() {
    if (this.stopped) this.resumedAfterStop = true
    if (!this.paused) return
    this.paused = false
    this.resumes++
    this.events.playing()
    if (this.ended) this.finish()
  }
  stop() { this.stopped = true; if (!this.finished) this.cutShort = true }
  played() { return this.clips.map(() => ({ share: 0 })) }
  private finish() { setTimeout(() => { if (!this.paused && !this.stopped) { this.finished = true; this.events.done() } }, 5) }
}

/** Words the test gives back when it chooses. */
function later() {
  let resolve!: (text: string) => void
  const promise = new Promise<string>((done) => { resolve = done })
  return { promise, resolve }
}
const never = () => new Promise<string>(() => undefined)

function setup(options: { localVoice?: boolean } = {}) {
  const speech = new FakeComputerSpeech(1)
  // What the computer hears in each recording, in order (an Error fails it); FAKE_TRANSCRIPT once these run out.
  const transcripts: Array<string | Error | Promise<string>> = []
  const startRecording = speech.startRecording.bind(speech)
  speech.startRecording = (...args) => {
    const upload = startRecording(...args)
    const { finish } = upload
    return Object.assign(upload, {
      finish: async () => {
        const text = await finish()
        const next = transcripts.length ? transcripts.shift()! : text
        if (next instanceof Error) throw next
        return next
      },
    })
  }
  speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe' }
  speech.selections.readAloud = options.localVoice
    ? { source: 'local', modelId: 'kokoro', label: 'Kokoro' }
    : { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
  const mic = new FakeVoiceMic()
  const players: FakePlayer[] = []
  const sent: string[] = []
  const conversation: VoiceConversation & { messages: VoiceMessage[] } = {
    working: false,
    messages: [{ id: 'old-q', text: 'Earlier question', mine: true }, { id: 'old', text: 'An earlier reply.' }],
    send: vi.fn(async (text: string) => {
      sent.push(text)
      change({ messages: [...conversation.messages, { id: `u${sent.length}`, text, mine: true }] })
      return true
    }),
    stop: vi.fn(),
  }
  // Typed apart, so the file also compiles before voice chat knows `heldUndecidedMs`.
  const deps: VoiceModeDeps & { heldUndecidedMs?: number } = {
    speech,
    openMic: async (events) => mic.open(speech, events),
    createPlayer: (events) => {
      const player = new FakePlayer(events)
      players.push(player)
      return player
    },
    settleMs: 10,
    emptyGraceMs: 500,
    // Far beyond the cutoff: a reply is never given up on while a test waits for it to play on.
    replyTimeoutMs: 60 * 60_000,
    lineWholeMs: 60 * 60_000,
    heldUndecidedMs: HELD,
    now: () => Date.now(),
  }
  const voice = new VoiceModeController(deps)
  voice.update(conversation)
  function change(next: Partial<VoiceConversation>) {
    Object.assign(conversation, next)
    voice.update({ ...conversation })
  }
  const reply = (id: string, text: string, working?: boolean) => {
    const messages = conversation.messages.some((message) => message.id === id)
      ? conversation.messages.map((message) => (message.id === id ? { ...message, text } : message))
      : [...conversation.messages, { id, text }]
    change({ messages, ...(working === undefined ? {} : { working }) })
  }
  return { speech, mic, players, sent, conversation, voice, change, reply, transcripts }
}
type Ctx = ReturnType<typeof setup>

/** Moves the clock and every timer on to `at` (a `Date.now()` value). */
async function advanceTo(at: number) {
  const left = at - Date.now()
  if (left > 0) await vi.advanceTimersByTimeAsync(left)
}

/** Voice chat is open and the person's first turn is sent. */
async function opened(options: Parameters<typeof setup>[0] = {}) {
  const ctx = setup(options)
  await ctx.voice.start()
  ctx.mic.speak()
  await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
  ctx.mic.pause()
  await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT]))
  return ctx
}

/** The reply's first paragraph speaks, and the rest is still being written. */
async function speaking(ctx: Ctx) {
  ctx.reply('r1', 'One.\n\nTwo', true)
  await vi.waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
  expect(ctx.speech.spoken).toEqual(['One.'])
}

/** A sound over the speaking reply pauses it; its words come back as `words` says. Returns when the sound ended. */
async function soundOver(ctx: Ctx, words: string | Error | Promise<string>, player = ctx.players[0]!) {
  const recordings = ctx.speech.recordings.length
  ctx.transcripts.push(words)
  ctx.mic.speak()
  await vi.waitFor(() => expect(player.paused).toBe(true))
  ctx.mic.pause()
  const endedAt = Date.now()
  await vi.waitFor(() => expect(ctx.speech.recordings.length).toBe(recordings + 1))
  return endedAt
}

/** Every piece was given to the voice once, in order, by one player. */
function voicedOnce(ctx: Ctx, pieces: string[]) {
  expect(ctx.speech.spoken).toEqual(pieces)
  expect(ctx.players).toHaveLength(1)
  expect(ctx.players[0]!.clips).toHaveLength(pieces.length)
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  resetVoicePrefs()
})

describe('a reply held over a sound whose words never come back', () => {
  it('plays on from where it paused once the person has said nothing for the cutoff', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const endedAt = await soundOver(ctx, never())
    // The reply goes on being written while its voice waits: that piece queues behind the paused one.
    ctx.reply('r1', 'One.\n\nTwo and three.', false)
    await vi.waitFor(() => expect(ctx.speech.spoken).toEqual(['One.', 'Two and three.']))

    await advanceTo(endedAt + HELD - 1500)
    expect(ctx.players[0]).toMatchObject({ paused: true, stopped: false, resumes: 0 })

    await advanceTo(endedAt + HELD + 500)
    // Played on by the same player, from the paused clip, to its end: nothing voiced again, nothing left out, nothing sent.
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1, finished: true, cutShort: false }))
    voicedOnce(ctx, ['One.', 'Two and three.'])
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    expect(ctx.voice.get().notice).toBeNull()
    ctx.voice.exit()
  })

  it('B2: plays on as soon as the sound that came just before the reply\'s first clip ends, without waiting for its words', async () => {
    const ctx = await opened()
    ctx.mic.speak(96) // three frames: maybe a word, not yet the person speaking
    expect(ctx.mic.maybeSpeech).toBe(true)
    ctx.transcripts.push(never())
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    expect(ctx.players[0]!.paused).toBe(true)
    ctx.mic.pause()
    // A reply not heard yet waits no longer than the sound (MAYBE_SPEECH_HOLD_MS).
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1, finished: true, cutShort: false }))
    voicedOnce(ctx, ['Hello! How can I help?'])
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    ctx.voice.exit()
  })

  it('plays on once the sound ends when it came just before the opening voiced before its first sentence ends (#553)', async () => {
    const ctx = await opened({ localVoice: true })
    ctx.mic.speak(96)
    expect(ctx.mic.maybeSpeech).toBe(true)
    ctx.transcripts.push(never())
    ctx.reply('r1', 'First of all, the cache was stale ', true)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    expect(ctx.speech.spoken).toEqual(['First of all,'])
    expect(ctx.players[0]!.paused).toBe(true)
    ctx.mic.pause()
    const reply = 'First of all, the cache was stale. Then I cleared it.'
    ctx.reply('r1', reply, false)
    await vi.waitFor(() => expect(ctx.speech.spoken.join(' ')).toBe(reply))
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1, finished: true, cutShort: false }))
    // The opening is not voiced again, and the rest of its sentence follows it.
    expect(ctx.speech.spoken[0]).toBe('First of all,')
    expect(ctx.speech.spoken.join(' ')).toBe(reply)
    voicedOnce(ctx, [...ctx.speech.spoken])
    ctx.voice.exit()
  })
})

describe('a reply not heard yet waits for a sound no longer than it must (option 2)', () => {
  it('plays after MAYBE_SPEECH_HOLD_MS of a sound that may only be speech, while the sound goes on', async () => {
    const ctx = await opened()
    ctx.mic.speak(96) // maybe a word, never the person speaking
    ctx.transcripts.push(never())
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    const heldAt = Date.now()
    expect(ctx.players[0]!.paused).toBe(true)
    await advanceTo(heldAt + MAYBE_SPEECH_HOLD_MS - 500)
    expect(ctx.players[0]!.paused).toBe(true)
    await advanceTo(heldAt + MAYBE_SPEECH_HOLD_MS + 500)
    expect(ctx.mic.maybeSpeech).toBe(true)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    voicedOnce(ctx, ['Hello! How can I help?'])
    ctx.voice.exit()
  })

  it('never starts over the person while they speak, however long, and plays once they stop', async () => {
    const ctx = await opened()
    const words = later()
    ctx.transcripts.push(words.promise)
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    await advanceTo(Date.now() + MAYBE_SPEECH_HOLD_MS * 4)
    expect(ctx.players[0]!.paused).toBe(true)
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    // Only noise after all: it plays on, nothing is sent.
    words.resolve('')
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ finished: true, cutShort: false }))
    voicedOnce(ctx, ['Hello! How can I help?'])
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    ctx.voice.exit()
  })

  it('plays a reply held between its clips as soon as the sound ends, though its next clip came meanwhile', async () => {
    const ctx = await opened()
    // Each read gives its clip and ends when the test says.
    const reads: Array<{ text: string; clip(): void; finish(): void }> = []
    ctx.speech.speak = vi.fn((text: string, options: { onClip: (clip: SpeechClip) => void }) => new Promise<void>((resolve) => {
      reads.push({ text, clip: () => options.onClip({ index: 0, bytes: new Uint8Array(1), mimeType: 'audio/wav', rate: 1 }), finish: resolve })
    }))
    ctx.reply('r1', 'One. Two', true)
    await vi.waitFor(() => expect(reads).toHaveLength(1))
    reads[0]!.clip()
    await vi.waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.reply('r1', 'One. Two three. Four', true)
    reads[0]!.finish()
    await vi.waitFor(() => expect(reads).toHaveLength(2))
    // All it gave so far has played while the next piece is still being voiced.
    ctx.players[0]!.drain()
    // The person speaks between the clips (its words never come back), and the next clip arrives meanwhile.
    ctx.transcripts.push(never())
    ctx.mic.speak()
    reads[1]!.clip()
    await vi.waitFor(() => expect(ctx.players[0]!.paused).toBe(true))
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    ctx.voice.exit()
  })

  it('lets a reply read on after refused words go after MAYBE_SPEECH_HOLD_MS of a sound that may only be speech, not before', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    let refuse!: (sent: boolean) => void
    const send = vi.fn(() => new Promise<boolean>((resolve) => { refuse = resolve }))
    ctx.change({ send })
    // Words over the reply wait to be written down while the late ones are refused: what reads it on is held for them.
    await soundOver(ctx, never())
    // A sound that may only be speech starts as the late words go out: what reads the reply on is held for the words
    // still being written down, with that sound going on.
    ctx.mic.speak(96)
    first.resolve('Tell me more')
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    refuse(false)
    await vi.waitFor(() => expect(ctx.players).toHaveLength(2))
    const t0 = Date.now()
    await advanceTo(t0 + MAYBE_SPEECH_HOLD_MS - 500)
    expect(ctx.players[1]!.paused).toBe(true)
    await advanceTo(t0 + MAYBE_SPEECH_HOLD_MS + 500)
    expect(ctx.mic.maybeSpeech).toBe(true)
    await vi.waitFor(() => expect(ctx.players[1]!.paused).toBe(false))
    ctx.voice.exit()
  })

  it('ignores a sound tag that comes after the reply, released when the sound ended, has played', async () => {
    const ctx = await opened()
    const words = later()
    ctx.transcripts.push(words.promise)
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ finished: true, cutShort: false }))
    words.resolve('[music]')
    await advanceTo(Date.now() + 500)
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    voicedOnce(ctx, ['Hello! How can I help?'])
    ctx.voice.exit()
  })

  it('still lets a reply already playing wait for the words of a sound over it, then play on from where it paused', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const words = later()
    await soundOver(ctx, words.promise)
    // Heard already: the sound's end does not release it, its words decide (as before this change).
    await advanceTo(Date.now() + 3000)
    expect(ctx.players[0]!.paused).toBe(true)
    words.resolve('')
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1, cutShort: false }))
    ctx.reply('r1', 'One.\n\nTwo and three.', false)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ finished: true }))
    voicedOnce(ctx, ['One.', 'Two and three.'])
    ctx.voice.exit()
  })

  it('does nothing with words that come after voice chat ended', async () => {
    const ctx = await opened()
    const words = later()
    ctx.transcripts.push(words.promise)
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.players[0]!.paused).toBe(false))
    ctx.voice.exit()
    words.resolve('Tell me more')
    await advanceTo(Date.now() + 500)
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
  })
})

describe('a reply stays held while the person may be speaking', () => {
  it('while they go on talking past the cutoff', async () => {
    const ctx = await opened()
    await speaking(ctx)
    ctx.transcripts.push('')
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.players[0]!.paused).toBe(true))
    const heldAt = Date.now()
    // No pause yet: they are still talking, however long the cutoff is behind them.
    await advanceTo(heldAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ paused: true, stopped: false, resumes: 0 })
    expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true })
    // It was only a sound: the reply plays on at once.
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    ctx.voice.exit()
  })

  it('while a new sound may be a word, and counts the cutoff again from where that sound ends', async () => {
    const ctx = await opened()
    await speaking(ctx)
    await soundOver(ctx, never())
    ctx.transcripts.push(never())
    ctx.mic.speak(96)
    expect(ctx.mic.maybeSpeech).toBe(true)
    const startedAt = Date.now()
    await advanceTo(startedAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ paused: true, resumes: 0 })

    ctx.mic.pause()
    const endedAt = Date.now()
    await advanceTo(endedAt + HELD - 1500)
    expect(ctx.players[0]).toMatchObject({ paused: true, resumes: 0 })
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 1 }))
    ctx.voice.exit()
  })
})

describe('real words still interrupt', () => {
  it.each([
    { heard: 'Tell me more', outcome: 'send' },
    { heard: 'Stop.', outcome: 'stop' },
  ])('"$heard" back before the cutoff makes the reply $outcome, and it never plays on', async ({ heard, outcome }) => {
    const ctx = await opened()
    await speaking(ctx)
    const words = later()
    const endedAt = await soundOver(ctx, words.promise)
    await advanceTo(endedAt + HELD - 2000)
    words.resolve(heard)
    await vi.waitFor(() => expect(ctx.players[0]!.stopped).toBe(true))
    if (outcome === 'send') await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, heard]))
    else expect(ctx.voice.get().phase).toBe('listening')

    await advanceTo(endedAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ resumes: 0, resumedAfterStop: false })
    expect(ctx.sent).toEqual(outcome === 'send' ? [FAKE_TRANSCRIPT, heard] : [FAKE_TRANSCRIPT])
    expect(ctx.conversation.stop).not.toHaveBeenCalled()
    ctx.voice.exit()
  })

  it.each([
    { heard: 'Tell me more', outcome: 'send' },
    { heard: 'stop and check the tests', outcome: 'send' },
    { heard: 'Stop.', outcome: 'stop' },
    { heard: '', outcome: 'play on' },
    { heard: 'um', outcome: 'play on' },
    { heard: 'Yeah.', outcome: 'play on' },
  ])('"$heard" back after the reply played on makes it $outcome', async ({ heard, outcome }) => {
    const ctx = await opened()
    await speaking(ctx)
    const words = later()
    const endedAt = await soundOver(ctx, words.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))

    words.resolve(heard)
    if (outcome === 'play on') {
      await vi.advanceTimersByTimeAsync(50)
      expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 1 })
      expect(ctx.voice.get().phase).toBe('speaking')
      expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    } else {
      await vi.waitFor(() => expect(ctx.players[0]!.stopped).toBe(true))
      if (outcome === 'send') await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, heard]))
      else {
        await vi.waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
        expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
      }
    }
    // The reply itself goes on in the conversation either way.
    expect(ctx.conversation.stop).not.toHaveBeenCalled()
    ctx.voice.exit()
  })
})

describe('no stale voice once the person moved on during the hold', () => {
  it.each<[string, (ctx: Ctx) => void]>([
    ['the person taps to stop the voice', (ctx) => ctx.voice.interrupt()],
    ['voice chat ends', (ctx) => ctx.voice.exit()],
  ])('when %s, the old reply never plays on at the cutoff or with late words', async (_, act) => {
    const ctx = await opened()
    await speaking(ctx)
    const words = later()
    const endedAt = await soundOver(ctx, words.promise)
    act(ctx)
    expect(ctx.players[0]!.stopped).toBe(true)
    await advanceTo(endedAt + HELD + 500)
    words.resolve('um')
    await advanceTo(endedAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ resumes: 0, resumedAfterStop: false })
    expect(ctx.players).toHaveLength(1)
    expect(ctx.speech.spoken).toEqual(['One.'])
    expect(ctx.voice.get().phase).not.toBe('speaking')
    ctx.voice.exit()
  })

  it('on Send now, the old reply never plays on and the words go once', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const words = later()
    ctx.transcripts.push(words.promise)
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.players[0]!.paused).toBe(true))
    ctx.voice.sendNow()
    expect(ctx.players[0]!.stopped).toBe(true)
    const tappedAt = Date.now()
    await advanceTo(tappedAt + HELD + 500)
    expect(ctx.players[0]).toMatchObject({ resumes: 0, resumedAfterStop: false })
    words.resolve('Lids')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Lids']))
    await advanceTo(tappedAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ resumes: 0, resumedAfterStop: false })
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Lids'])
    ctx.voice.exit()
  })

  it('on Mute, the reply plays on once (as today) and neither the cutoff nor the dropped words touch it again', async () => {
    const ctx = await opened()
    await speaking(ctx)
    ctx.transcripts.push('Tell me more')
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.players[0]!.paused).toBe(true))
    const mutedAt = Date.now()
    ctx.voice.toggleMute()
    expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 1 })
    await advanceTo(mutedAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 1, pauses: 1 })
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    expect(ctx.speech.spoken).toEqual(['One.'])
    ctx.voice.exit()
  })

  it('once words held over it started a new turn, the old reply never plays on and the new one is not held', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const endedAt = await soundOver(ctx, 'Tell me more')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more']))
    expect(ctx.players[0]!.stopped).toBe(true)
    ctx.reply('r2', 'Here is more.', false)
    await vi.waitFor(() => expect(ctx.players[1]?.clips).toHaveLength(1))
    expect(ctx.players[1]!.paused).toBe(false)
    // The new reply plays to its end without a pause, and voice chat listens.
    await vi.waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    await advanceTo(endedAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ resumes: 0, resumedAfterStop: false })
    expect(ctx.players[1]).toMatchObject({ pauses: 0, resumes: 0 })
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.speech.spoken).toEqual(['One.', 'Here is more.'])
    ctx.voice.exit()
  })
})

it('holds again on a second sound after playing on, and plays on again at a cutoff counted from that sound', async () => {
  const ctx = await opened()
  await speaking(ctx)
  const firstEnded = await soundOver(ctx, never())
  await advanceTo(firstEnded + HELD + 500)
  await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))

  const secondEnded = await soundOver(ctx, never())
  expect(ctx.players[0]).toMatchObject({ paused: true, pauses: 2 })
  // The first cutoff is long gone; the second one counts from the second sound.
  await advanceTo(secondEnded + HELD - 1500)
  expect(ctx.players[0]).toMatchObject({ paused: true, resumes: 1 })
  await advanceTo(secondEnded + HELD + 500)
  await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 2 }))

  ctx.reply('r1', 'One.\n\nTwo and three.', false)
  await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ finished: true, cutShort: false, resumes: 2 }))
  voicedOnce(ctx, ['One.', 'Two and three.'])
  expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
  ctx.voice.exit()
})

describe('words found empty inside the cutoff', () => {
  it.each<[string, string | Error]>([
    ['an empty transcript', ''],
    ['a failed transcription', new Error('The computer could not write it down.')],
  ])('play the reply on at once after %s, as before', async (_, words) => {
    const ctx = await opened()
    await speaking(ctx)
    const endedAt = await soundOver(ctx, words)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 1 }))
    expect(Date.now() - endedAt).toBeLessThan(HELD / 2)
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    // Nothing plays it on a second time at the cutoff.
    await advanceTo(endedAt + 3 * HELD)
    expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 1 })
    ctx.voice.exit()
  })

  it('plays the reply on at once when the sound before its first clip is found empty', async () => {
    const ctx = await opened()
    ctx.mic.speak(96)
    ctx.transcripts.push('')
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    expect(ctx.players[0]!.paused).toBe(true)
    ctx.mic.pause()
    const endedAt = Date.now()
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    expect(Date.now() - endedAt).toBeLessThan(HELD / 2)
    await vi.waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    voicedOnce(ctx, ['Hello! How can I help?'])
    ctx.voice.exit()
  })
})

describe('words still being written down when the reply played on decide alone', () => {
  it('real words said after it are sent, though its words never come', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const endedAt = await soundOver(ctx, never())
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    // The reply speaks again, with its tap-to-stop, not "transcribing" behind the words that never came.
    expect(ctx.voice.get().phase).toBe('speaking')

    await soundOver(ctx, 'Tell me more')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more']))
    expect(ctx.players[0]).toMatchObject({ stopped: true, resumes: 1 })
    ctx.voice.exit()
  })

  it('a sound tag that comes after the reply ended is not sent as a message', async () => {
    const ctx = await opened()
    const words = later()
    ctx.mic.speak(96)
    ctx.transcripts.push(words.promise)
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    ctx.mic.pause()
    const endedAt = Date.now()
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ finished: true, cutShort: false }))

    words.resolve('[BLANK_AUDIO]')
    await advanceTo(Date.now() + 1000)
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    expect(ctx.players).toHaveLength(1)
    ctx.voice.exit()
  })

  it('a late sound tag and a stray word said after it are not joined into a message', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))

    const second = later()
    await soundOver(ctx, second.promise)
    first.resolve('[BLANK_AUDIO]')
    await advanceTo(Date.now() + 100)
    expect(ctx.players[0]).toMatchObject({ paused: true, stopped: false })
    second.resolve('Yeah.')
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 2 }))

    ctx.reply('r1', 'One.\n\nTwo and three.', false)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ finished: true, cutShort: false }))
    voicedOnce(ctx, ['One.', 'Two and three.'])
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    ctx.voice.exit()
  })

  it('late real words said while the person speaks again are sent, and no answer sounds while the person speaks', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))

    ctx.transcripts.push('and the tests too')
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.players[0]!.paused).toBe(true))
    first.resolve('Check the build')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Check the build']))
    expect(ctx.players[0]).toMatchObject({ stopped: true })
    // Its answer starts while the person still speaks: it waits for them.
    ctx.reply('r2', 'On it.', false)
    await vi.waitFor(() => expect(ctx.players[1]?.clips).toHaveLength(1))
    expect(ctx.players[1]!.paused).toBe(true)
    await advanceTo(Date.now() + 5000)
    expect(ctx.players[1]!.paused).toBe(true)
    // Once they stop speaking it plays, and their words, real, stop it when they come.
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Check the build', 'and the tests too']))
    expect(ctx.players[1]).toMatchObject({ stopped: true, resumes: 1 })
    ctx.voice.exit()
  })

  it('real words said before the cutoff are sent, though a sound before them never comes back', async () => {
    const ctx = await opened()
    await speaking(ctx)
    await soundOver(ctx, never())
    await advanceTo(Date.now() + 4000)
    const words = later()
    ctx.transcripts.push(words.promise)
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.mic.pause()
    const endedAt = Date.now()
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))

    words.resolve('Tell me more')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more']))
    expect(ctx.players[0]).toMatchObject({ stopped: true })
    ctx.voice.exit()
  })

  it('late real words are sent while a newer sound holds the reply and never comes back', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    await soundOver(ctx, never())

    first.resolve('Tell me more')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more']))
    expect(ctx.players[0]).toMatchObject({ stopped: true })
    ctx.voice.exit()
  })

  it('a late "stop" said over one reply never stops the next', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    ctx.reply('r1', 'One.\n\nTwo and three.', false)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ finished: true, cutShort: false }))

    ctx.transcripts.push('Next question please')
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Next question please']))
    ctx.reply('r2', 'Bee one.\n\nBee two', true)
    await vi.waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))

    first.resolve('Stop.')
    await advanceTo(Date.now() + 500)
    expect(ctx.players[1]).toMatchObject({ stopped: false, paused: false })
    expect(ctx.voice.get().phase).toBe('speaking')
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Next question please'])
    ctx.voice.exit()
  })

  it('a "stop" said over a reply never stops the answer that late words started meanwhile', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))

    const stop = later()
    await soundOver(ctx, stop.promise)
    first.resolve('Tell me more')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more']))
    ctx.reply('r2', 'Bee one.\n\nBee two', true)
    await vi.waitFor(() => expect(ctx.players[1]?.clips).toHaveLength(1))
    // Not held: nobody speaks now, and the "stop" still being written down was said over the reply before.
    expect(ctx.players[1]!.paused).toBe(false)
    stop.resolve('Stop.')
    await advanceTo(Date.now() + 500)
    expect(ctx.players[1]).toMatchObject({ paused: false, stopped: false })
    expect(ctx.voice.get().phase).toBe('speaking')
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more'])
    ctx.voice.exit()
  })

  it('a "stop" over a reply, written down only after the cutoff, never stops the answer started meanwhile', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))

    const stop = later()
    const stopEnded = await soundOver(ctx, stop.promise)
    first.resolve('Tell me more')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more']))
    ctx.reply('r2', 'Bee one.\n\nBee two', true)
    await vi.waitFor(() => expect(ctx.players[1]?.clips).toHaveLength(1))
    await advanceTo(stopEnded + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[1]).toMatchObject({ paused: false }))
    stop.resolve('Stop.')
    await advanceTo(Date.now() + 500)
    expect(ctx.players[1]).toMatchObject({ paused: false, stopped: false })
    expect(ctx.voice.get().phase).toBe('speaking')
    ctx.voice.exit()
  })

  it('words never written down do not block what comes next once a late "stop" ended the reply', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const first = later()
    const endedAt = await soundOver(ctx, first.promise)
    await advanceTo(endedAt + HELD + 500)
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
    const hungEnded = await soundOver(ctx, never())
    first.resolve('Stop.')
    await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ stopped: true }))

    await advanceTo(hungEnded + HELD + 500)
    ctx.transcripts.push('Tell me more')
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.mic.pause()
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Tell me more']))
    ctx.voice.exit()
  })

  it('one word said while the reply was still to come is sent when it is written down late, as it would be in time', async () => {
    const ctx = await opened()
    const words = later()
    ctx.transcripts.push(words.promise)
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.mic.pause()
    const endedAt = Date.now()
    ctx.reply('r1', 'Hello! How can I help?', false)
    await vi.waitFor(() => expect(ctx.players[0]?.clips).toHaveLength(1))
    // The sound ended before the reply came: it plays at once.
    expect(ctx.players[0]!.paused).toBe(false)
    await advanceTo(endedAt + HELD + 500)

    words.resolve('Lids')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Lids']))
    ctx.voice.exit()
  })

  it.each(['before', 'after', 'after another cutoff'] as const)(
    'a "stop" said over a reply stops it when late words over it are refused and it is read on, the stop written down %s that',
    async (when) => {
      const ctx = await opened()
      await speaking(ctx)
      const first = later()
      const endedAt = await soundOver(ctx, first.promise)
      await advanceTo(endedAt + HELD + 500)
      await vi.waitFor(() => expect(ctx.players[0]).toMatchObject({ paused: false, resumes: 1 }))
      let refuse!: (sent: boolean) => void
      const send = vi.fn(() => new Promise<boolean>((resolve) => { refuse = resolve }))
      ctx.change({ send })

      const stop = later()
      const stopEnded = await soundOver(ctx, stop.promise)
      first.resolve('Tell me more')
      // The words wait for the note of what was heard of the reply, at most NOTE_HEARD_WAIT_MS.
      await advanceTo(Date.now() + 2000)
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
      if (when === 'before') {
        stop.resolve('Stop.')
        // The stop is decided first, while the words over the same reply are still on their way.
        await advanceTo(Date.now() + 500)
      }
      refuse(false)
      if (when !== 'before') await vi.waitFor(() => expect(ctx.players).toHaveLength(2))
      if (when === 'after') stop.resolve('Stop.')
      if (when === 'after another cutoff') {
        await advanceTo(stopEnded + HELD + 500)
        stop.resolve('Stop.')
      }
      await advanceTo(Date.now() + 500)
      // The reply the stop was said over never plays again: it is not read on, or what reads it on is stopped.
      expect(ctx.players.slice(1).every((player) => player.stopped)).toBe(true)
      expect(ctx.voice.get().phase).not.toBe('speaking')
      ctx.voice.exit()
    },
  )

  it('words sent with Send now over a reply are sent when written down after the cutoff, even only an "okay"', async () => {
    const ctx = await opened()
    await speaking(ctx)
    const words = later()
    ctx.transcripts.push(words.promise)
    ctx.mic.speak()
    await vi.waitFor(() => expect(ctx.players[0]!.paused).toBe(true))
    ctx.voice.sendNow()
    const endedAt = Date.now()
    await advanceTo(endedAt + HELD + 500)
    words.resolve('Okay.')
    await vi.waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Okay.']))
    ctx.voice.exit()
  })
})
