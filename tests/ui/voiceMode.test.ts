import { describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import { FakeComputerSpeech, FAKE_TRANSCRIPT } from '../../src/ui/dev/fakeSpeech'
import { Endpointer, frameLevel } from '../../src/ui/speech/voiceActivity'
import type { VoiceMic } from '../../src/ui/speech/voiceMic'
import { speakableEnd, VoiceModeController, type VoiceConversation, type VoicePlayer, type VoiceReply } from '../../src/ui/speech/voiceMode'
import type { SpeechClip } from '../../src/connection/speech'

describe('end of speech', () => {
  it('starts after sustained speech, ends after the pause, and reports each event once', () => {
    const endpointer = new Endpointer({ speechLevel: 0.5, speechStartMs: 100, silenceEndMs: 300 })
    expect(endpointer.push(0.9, 0)).toBeNull()
    expect(endpointer.push(0.1, 50)).toBeNull()
    // A click is not speech: loudness must last speechStartMs.
    expect(endpointer.push(0.9, 100)).toBeNull()
    expect(endpointer.push(0.9, 200)).toBe('speech-start')
    expect(endpointer.speaking).toBe(true)
    expect(endpointer.push(0.1, 250)).toBeNull()
    // A short breath does not end the turn.
    expect(endpointer.push(0.9, 400)).toBeNull()
    expect(endpointer.push(0.1, 500)).toBeNull()
    expect(endpointer.push(0.1, 799)).toBeNull()
    expect(endpointer.push(0.1, 800)).toBe('speech-end')
    expect(endpointer.push(0.1, 2000)).toBeNull()
  })

  it('gives up when nobody speaks, and caps a long turn', () => {
    const quiet = new Endpointer({ noSpeechMs: 1000 })
    expect(quiet.push(0, 0)).toBeNull()
    expect(quiet.push(0, 1000)).toBe('no-speech')
    const long = new Endpointer({ speechLevel: 0.5, speechStartMs: 0, maxUtteranceMs: 500 })
    expect(long.push(1, 0)).toBe('speech-start')
    expect(long.push(1, 499)).toBeNull()
    expect(long.push(1, 500)).toBe('speech-end')
  })

  it('maps a frame to loudness', () => {
    expect(frameLevel(new Float32Array(64))).toBe(0)
    expect(frameLevel(new Float32Array(64).fill(1))).toBe(1)
    const mid = frameLevel(new Float32Array(64).fill(0.01))
    expect(mid).toBeGreaterThan(0.3)
    expect(mid).toBeLessThan(0.5)
  })
})

describe('speakable text', () => {
  it('reads finished paragraphs and holds back an open code block', () => {
    expect(speakableEnd('First paragraph', 0)).toBe(0)
    expect(speakableEnd('First.\n\nSecond, still being writ', 0)).toBe(6)
    const text = 'Intro.\n\n```ts\nconst a = 1\n\nconst b = 2'
    expect(speakableEnd(text, 0)).toBe(6)
    expect(speakableEnd(text, 7)).toBe(7)
  })
})

/** A microphone whose loudness the test sets; it records to the fake computer. */
class FakeMic implements VoiceMic {
  level = 0
  muted = false
  closed = false
  takes = 0
  discards = 0
  private upload: ReturnType<FakeComputerSpeech['startRecording']> | null = null
  readonly levels = null
  constructor(private readonly speech: FakeComputerSpeech) {}
  loudness() { return this.muted ? 0 : this.level }
  get recording() { return this.upload !== null }
  record() {
    if (this.upload) return
    this.takes++
    this.upload = this.speech.startRecording()
    this.upload.add(new Uint8Array(100))
  }
  async finish() {
    const upload = this.upload
    this.upload = null
    return upload ? { upload, mimeType: 'audio/webm' } : null
  }
  discard() {
    if (this.upload) this.discards++
    this.upload = null
  }
  setMuted(muted: boolean) { this.muted = muted }
  close() { this.closed = true; this.upload = null }
}

class FakePlayer implements VoicePlayer {
  clips: SpeechClip[] = []
  ended = false
  stopped = false
  constructor(private readonly events: { playing(): void; done(): void; failed(error: Error): void }) {}
  push(clip: SpeechClip) { this.clips.push(clip); this.events.playing() }
  end() { this.ended = true; setTimeout(() => this.events.done(), 5) }
  stop() { this.stopped = true }
}

function setup(options: { interruptByVoice?: boolean; models?: boolean } = {}) {
  const speech = new FakeComputerSpeech(1)
  if (options.models !== false) {
    speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe' }
    speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
  }
  const mic = new FakeMic(speech)
  const players: FakePlayer[] = []
  const sent: string[] = []
  const conversation: VoiceConversation & { replies: VoiceReply[] } = {
    working: false,
    replies: [{ id: 'old', text: 'An earlier reply.' }],
    send: vi.fn(async (text: string) => { sent.push(text); return true }),
    stop: vi.fn(),
  }
  const voice = new VoiceModeController({
    speech,
    openMic: async () => mic,
    createPlayer: (events) => { const player = new FakePlayer(events); players.push(player); return player },
    tickMs: 2,
    endpointer: { speechLevel: 0.5, speechStartMs: 0, silenceEndMs: 20 },
    bargeIn: { speechLevel: 0.5, speechStartMs: 0 },
    settleMs: 10,
    interruptByVoice: options.interruptByVoice ?? false,
  })
  voice.update(conversation)
  const change = (next: Partial<VoiceConversation>) => {
    Object.assign(conversation, next)
    voice.update({ ...conversation })
  }
  return { speech, mic, players, sent, conversation, voice, change }
}

async function speakTurn(ctx: ReturnType<typeof setup>) {
  ctx.mic.level = 0.9
  await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
  ctx.mic.level = 0
  await waitFor(() => expect(ctx.voice.get().phase).toBe('thinking'))
}

describe('voice chat', () => {
  it('listens, sends what it heard after a pause, reads the reply paragraph by paragraph, then listens again', async () => {
    const ctx = setup()
    await ctx.voice.start()
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.mic.takes).toBe(1)

    await speakTurn(ctx)
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    expect(ctx.voice.get().said).toBe(FAKE_TRANSCRIPT)

    // The reply streams: a finished paragraph is read while the rest is written; the earlier reply never is.
    ctx.change({ working: true, replies: [...ctx.conversation.replies, { id: 'r1', text: 'Sure.\n\nFirst I will' }] })
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Sure.']))
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.change({ replies: [ctx.conversation.replies[0], { id: 'r1', text: 'Sure.\n\nFirst I will check the file.' }] })
    expect(ctx.players[0].ended).toBe(false)
    ctx.change({ working: false })
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Sure.', 'First I will check the file.']))
    expect(ctx.players).toHaveLength(1)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    expect(ctx.players[0].ended).toBe(true)
    expect(ctx.mic.takes).toBe(2)

    ctx.voice.exit()
    expect(ctx.voice.get().phase).toBe('off')
    expect(ctx.mic.closed).toBe(true)
  })

  it('reads every reply of a turn, including the text between tool calls', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.change({ working: true, replies: [...ctx.conversation.replies, { id: 'r1', text: 'Let me look.' }] })
    ctx.change({ replies: [...ctx.conversation.replies, { id: 'r2', text: 'Found it' }] })
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Let me look.']))
    ctx.change({ working: false, replies: [...ctx.conversation.replies.slice(0, 2), { id: 'r2', text: 'Found it: the token expired.' }] })
    await waitFor(() => expect(ctx.speech.spoken).toEqual(['Let me look.', 'Found it: the token expired.']))
  })

  it('stops the voice on tap while the reply goes on, and Stop reply stops the reply too', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.change({ working: true, replies: [...ctx.conversation.replies, { id: 'r1', text: 'One.\n\nTwo' }] })
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.voice.interrupt()
    expect(ctx.voice.get().phase).toBe('listening')
    expect(ctx.players[0].stopped).toBe(true)
    expect(ctx.conversation.stop).not.toHaveBeenCalled()
    // The rest of that reply is no longer read.
    ctx.change({ working: false, replies: [ctx.conversation.replies[0], { id: 'r1', text: 'One.\n\nTwo and three.' }] })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(ctx.speech.spoken).toEqual(['One.'])

    await speakTurn(ctx)
    ctx.change({ working: true })
    ctx.voice.stopReply()
    expect(ctx.conversation.stop).toHaveBeenCalledTimes(1)
    expect(ctx.voice.get().phase).toBe('listening')
  })

  it('cuts a reply short when the person speaks over it, only with interrupt by voice on', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.change({ working: true, replies: [...ctx.conversation.replies, { id: 'r1', text: 'One.\n\nTwo' }] })
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.mic.level = 0.9
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ctx.voice.get().phase).toBe('speaking')

    ctx.voice.setInterruptByVoice(true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))
    expect(ctx.players[0].stopped).toBe(true)
  })

  it('throws away the turn being spoken on mute, and listens afresh on unmute', async () => {
    const ctx = setup()
    await ctx.voice.start()
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.voice.toggleMute()
    expect(ctx.voice.get()).toMatchObject({ muted: true, heard: false, phase: 'listening' })
    expect(ctx.mic.muted).toBe(true)
    expect(ctx.mic.discards).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(ctx.sent).toEqual([])
    ctx.voice.toggleMute()
    expect(ctx.mic.takes).toBe(2)
  })

  it('asks for the missing models before it starts, and ends when the chooser is closed', async () => {
    const ctx = setup({ models: false })
    await ctx.voice.start()
    expect(ctx.voice.get()).toMatchObject({ phase: 'starting', chooser: 'dictation' })
    ctx.speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'x' }
    ctx.voice.chosen()
    await waitFor(() => expect(ctx.voice.get().chooser).toBe('readAloud'))
    ctx.voice.closeChooser()
    expect(ctx.voice.get().phase).toBe('off')
    expect(ctx.mic.takes).toBe(0)
  })

  it('explains a denied microphone', async () => {
    const ctx = setup()
    const voice = new VoiceModeController({
      speech: ctx.speech,
      openMic: () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })),
      createPlayer: (events) => new FakePlayer(events),
    })
    await voice.start()
    expect(voice.get().phase).toBe('error')
    expect(voice.get().error).toMatch(/Microphone access was denied/)
  })

  it('listens again with a note when nothing was recognized or the message could not be sent', async () => {
    const ctx = setup()
    ctx.conversation.send = vi.fn(async () => false)
    ctx.voice.update(ctx.conversation)
    await ctx.voice.start()
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
    ctx.mic.level = 0
    await waitFor(() => expect(ctx.voice.get().notice).toBe('The message could not be sent.'))
    expect(ctx.voice.get().phase).toBe('listening')
    ctx.voice.exit()
  })
})
