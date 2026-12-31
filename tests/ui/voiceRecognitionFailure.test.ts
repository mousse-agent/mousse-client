// A reply held by a sound the person made, when the computer's transcript of that sound is empty, only a sound tag,
// fails, or comes after voice chat or the reply moved on. The reply is never silently lost: it plays on from where it
// paused unless real words (or a bare stop) were decided, and an answer that comes too late plays nothing.
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const { waitFor } = vi
import { FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { FakeVoiceMic } from './fakeMicrophone'
import { VoiceModeController, type VoiceConversation, type VoiceMessage, type VoicePlayer } from '../../src/ui/speech/voiceMode'
import { CHANGED_HANDS, SpeechError, type SpeechClip } from '../../src/connection/speech'
import { LinkDownError } from '../../src/connection/types'

class FakePlayer implements VoicePlayer {
  clips: SpeechClip[] = []
  paused = false
  stopped = false
  /** Times it was asked to play on after a pause. */
  resumes = 0
  constructor(private readonly events: { playing(): void; done(): void; failed(error: Error): void }) {}
  push(clip: SpeechClip) { this.clips.push(clip); if (!this.paused) this.events.playing() }
  end() {}
  pause() { this.paused = true }
  resume() {
    if (!this.paused) return
    this.resumes++
    this.paused = false
    this.events.playing()
  }
  stop() { this.stopped = true }
  played() { return this.clips.map(() => ({ share: 0, seconds: 0 })) }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A transcript the test gives (or fails) whenever it likes. */
function later() {
  let give!: (text: string) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<string>((resolve, reject) => { give = resolve; fail = reject })
  return { promise, give, fail }
}

function setup() {
  const speech = new FakeComputerSpeech(1)
  speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe' }
  speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
  // What the computer hears in each recording, in order: a text, a failure, or one the test gives later.
  const transcripts: Array<string | Error | Promise<string>> = []
  const startRecording = speech.startRecording.bind(speech)
  speech.startRecording = (...args) => {
    const upload = startRecording(...args)
    const { finish } = upload
    return Object.assign(upload, {
      finish: async () => {
        const next = transcripts.shift()
        if (next instanceof Promise) return next
        const text = await finish()
        if (next instanceof Error) throw next
        return next ?? text
      },
    })
  }
  const mic = new FakeVoiceMic()
  const players: FakePlayer[] = []
  const sent: string[] = []
  const conversation: VoiceConversation & { messages: VoiceMessage[] } = {
    working: false,
    messages: [],
    send: vi.fn(async (text: string) => {
      sent.push(text)
      change({ messages: [...conversation.messages, { id: `u${sent.length}`, text, mine: true }] })
      return true
    }),
    stop: vi.fn(),
  }
  const voice = new VoiceModeController({
    speech,
    openMic: async (events) => mic.open(speech, events),
    createPlayer: (events) => {
      const player = new FakePlayer(events)
      players.push(player)
      return player
    },
    settleMs: 10,
    emptyGraceMs: 500,
    replyTimeoutMs: 60_000,
  })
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
  return { speech, mic, players, sent, conversation, voice, reply, transcripts }
}

/**
 * A reply that speaks, held by a sound whose transcript is `heard`: the person asked something, the reply's first
 * paragraph plays, then a sound over it pauses it. Returns once the sound ended (its transcript is asked for).
 */
async function heldBy(heard: string | Error | Promise<string>, prepare?: (ctx: ReturnType<typeof setup>) => void) {
  const ctx = setup()
  onTestFinished(() => ctx.voice.exit())
  await ctx.voice.start()
  ctx.transcripts.push('Look at the build')
  ctx.mic.speak()
  ctx.mic.pause()
  await waitFor(() => expect(ctx.sent).toEqual(['Look at the build']))
  ctx.reply('r1', 'One.\n\nTwo', true)
  await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
  ctx.transcripts.push(heard)
  prepare?.(ctx)
  ctx.mic.speak()
  await waitFor(() => expect(ctx.players[0].paused).toBe(true))
  ctx.mic.pause()
  return ctx
}

/** The held reply played on from where it paused, by the same player, and nothing more was sent. */
async function playsOn(ctx: ReturnType<typeof setup>) {
  await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
  expect(ctx.players).toHaveLength(1)
  expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false, resumes: 1 })
  expect(ctx.sent).toEqual(['Look at the build'])
  expect(ctx.conversation.stop).not.toHaveBeenCalled()
}

describe('a reply held by a sound, when its transcript', () => {
  it.each(['', '   ', '[music]', '[Music]', '(noise)', '(coughs)', 'Mm-hmm.'])('is %j, plays on', async (heard) => {
    const ctx = await heldBy(heard)
    await playsOn(ctx)
    expect(ctx.voice.get().notice).toBeNull()
  })

  // Speech recognizers write silence and noise as a tag of two words or more: a sound, not the person's words.
  it.each(['[BLANK_AUDIO]', '[Music playing]', '(background noise)', '[inaudible] [music]'])('is the sound tag %j, plays on', async (heard) => {
    const ctx = await heldBy(heard)
    await playsOn(ctx)
  })

  it('is a short phrase a recognizer makes up for a breath, stops the voice and sends it, as any two words do', async () => {
    // Today's outcome, the same as the desktop's (bargeInOutcome): two words over a reply are an interruption.
    const ctx = await heldBy('Thank you.')
    await waitFor(() => expect(ctx.sent).toEqual(['Look at the build', 'Thank you.']))
    expect(ctx.players[0].stopped).toBe(true)
  })

  it('is a bare stop, stops the voice and sends nothing', async () => {
    const ctx = await heldBy('Stop.')
    await waitFor(() => expect(ctx.players[0].stopped).toBe(true))
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.sent).toEqual(['Look at the build'])
  })

  it('fails, plays on with a note', async () => {
    const ctx = await heldBy(new SpeechError('failed', 'The computer is busy.'))
    await playsOn(ctx)
    expect(ctx.voice.get().notice).toBe('Dictation failed: The computer is busy.')
  })

  it('fails as the link to the computer broke, plays on with a note', async () => {
    const ctx = await heldBy(new LinkDownError())
    await playsOn(ctx)
    expect(ctx.voice.get().shortNotice).toBe('Dictation failed')
  })

  it('fails for good from the computer (the recording may not go any more), plays on with its own words', async () => {
    const ctx = await heldBy(new SpeechError('failed', CHANGED_HANDS, true))
    await playsOn(ctx)
    expect(ctx.voice.get().notice).toBe(CHANGED_HANDS)
  })

  it('cannot be asked for as the phone changed hands while the sound was held here, plays on and sends none of it', async () => {
    let asked = 0
    const ctx = await heldBy('Tell me more', ({ speech }) => {
      // Whose the phone is, as the sound began, then from its first word on: somebody else's.
      Object.assign(speech, { handoverKey: () => (asked++ === 0 ? 'one' : 'two') })
    })
    await playsOn(ctx)
    expect(ctx.voice.get().notice).toBe(CHANGED_HANDS)
    // Nothing of what the one person said went to the computer as the other's.
    expect(ctx.speech.recordingOptions).toHaveLength(1)
    expect(ctx.transcripts).toEqual(['Tell me more'])
  })
})

describe('a transcript that comes too late', () => {
  it('after voice chat ended, sends and plays nothing', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.exit()
    expect(ctx.players[0].stopped).toBe(true)
    transcript.give('Tell me more')
    await pause(20)
    expect(ctx.sent).toEqual(['Look at the build'])
    expect(ctx.players[0]).toMatchObject({ paused: true, resumes: 0 })
    expect(ctx.voice.get()).toMatchObject({ phase: 'off', notice: null })
  })

  it('after voice chat started again, sends and plays nothing, and the new voice chat goes on', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.exit()
    await ctx.voice.start()
    expect(ctx.voice.get().phase).toBe('listening')
    transcript.give('Tell me more')
    await pause(20)
    expect(ctx.sent).toEqual(['Look at the build'])
    expect(ctx.players).toHaveLength(1)
    expect(ctx.players[0].resumes).toBe(0)
    expect(ctx.voice.get()).toMatchObject({ phase: 'listening', partial: '', notice: null })
  })

  it('failing after voice chat ended, says nothing', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.exit()
    transcript.fail(new SpeechError('failed', 'The computer is busy.'))
    await pause(20)
    expect(ctx.voice.get()).toMatchObject({ phase: 'off', notice: null })
  })

  it('after the person cut the voice short, plays nothing of the old reply', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.interrupt()
    expect(ctx.players[0].stopped).toBe(true)
    transcript.give('[music]')
    await pause(20)
    expect(ctx.players[0].resumes).toBe(0)
    expect(ctx.sent).toEqual(['Look at the build'])
    expect(ctx.voice.get().phase).toBe('listening')
  })

  it('after the person cut the voice short, still sends real words, and only the new reply is read', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.interrupt()
    transcript.give('Tell me more')
    await waitFor(() => expect(ctx.sent).toEqual(['Look at the build', 'Tell me more']))
    expect(ctx.players[0].resumes).toBe(0)
    ctx.reply('r2', 'More.', false)
    await waitFor(() => expect(ctx.players[1]?.clips).toHaveLength(1))
    expect(ctx.speech.spoken).toEqual(['One.', 'More.'])
  })
})

describe('a reply held by a sound, while its transcript is on its way', () => {
  it('when the microphone stops (its permission taken away), plays nothing afterwards', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.mic.fail()
    expect(ctx.voice.get().phase).toBe('error')
    expect(ctx.players[0].stopped).toBe(true)
    transcript.give('Tell me more')
    await pause(20)
    expect(ctx.sent).toEqual(['Look at the build'])
    expect(ctx.players[0]).toMatchObject({ paused: true, resumes: 0 })
    expect(ctx.voice.get().phase).toBe('error')
  })

  it('when the link comes back, stays held until the transcript decides, then plays on', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.linkBack()
    await pause(20)
    expect(ctx.players[0]).toMatchObject({ paused: true, stopped: false })
    transcript.give('')
    await playsOn(ctx)
  })

  it('when the link comes back and the transcript then fails, plays on with a note', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.linkBack()
    transcript.fail(new LinkDownError())
    await playsOn(ctx)
    expect(ctx.voice.get().shortNotice).toBe('Dictation failed')
  })

  it('when the link comes back and the transcript is real words, sends them and stops the old voice', async () => {
    const transcript = later()
    const ctx = await heldBy(transcript.promise)
    ctx.voice.linkBack()
    transcript.give('Tell me more')
    await waitFor(() => expect(ctx.sent).toEqual(['Look at the build', 'Tell me more']))
    expect(ctx.players[0]).toMatchObject({ stopped: true, resumes: 0 })
  })
})
