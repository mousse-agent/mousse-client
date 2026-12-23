import { describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import { FakeComputerSpeech, FAKE_TRANSCRIPT } from '../../src/ui/dev/fakeSpeech'
import { Endpointer, frameLevel } from '../../src/ui/speech/voiceActivity'
import type { VoiceMic } from '../../src/ui/speech/voiceMic'
import { CUE_PHRASES, type CueTiming } from '../../src/ui/speech/voiceCues'
import { MAX_PIECE_BYTES, PAUSE_MS, QUIET_END_MS, speakableEnd, VoiceModeController, type VoiceConversation, type VoiceMessage, type VoicePlayer } from '../../src/ui/speech/voiceMode'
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

/** A microphone whose loudness the test sets; a take uploads to the fake computer once committed. */
class FakeMic implements VoiceMic {
  level = 0
  muted = false
  closed = false
  takes = 0
  discards = 0
  uploads = 0
  failRecord = false
  private take: { upload: ReturnType<FakeComputerSpeech['startRecording']> | null } | null = null
  readonly levels = null
  constructor(private readonly speech: FakeComputerSpeech) {}
  loudness() { return this.muted ? 0 : this.level }
  get recording() { return this.take !== null }
  record() {
    if (this.failRecord) throw Object.assign(new Error('recorder'), { name: 'NotSupportedError' })
    if (this.take) return
    this.takes++
    this.take = { upload: null }
  }
  commit() {
    if (!this.take || this.take.upload) return
    this.uploads++
    this.take.upload = this.speech.startRecording()
    this.take.upload.add(new Uint8Array(100))
  }
  async finish() {
    this.commit()
    const upload = this.take?.upload ?? null
    this.take = null
    return upload ? { upload, mimeType: 'audio/webm' } : null
  }
  discard() {
    if (this.take) this.discards++
    this.take = null
  }
  setMuted(muted: boolean) { this.muted = muted }
  close() { this.closed = true; this.take = null }
}

class FakePlayer implements VoicePlayer {
  clips: SpeechClip[] = []
  /** The pause asked for before each clip. */
  gaps: number[] = []
  ended = false
  stopped = false
  paused = false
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
  fail(error: Error) { this.events.failed(error) }
  private finish() { setTimeout(() => { if (!this.paused && !this.stopped && !this.lasting) this.events.done() }, 5) }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function setup(options: { models?: boolean; admit?: boolean; replyTimeoutMs?: number; cues?: CueTiming; lasting?: boolean; heldTakeMs?: number; settleMs?: number } = {}) {
  const speech = new FakeComputerSpeech(1)
  // What the computer hears in each recording, in order (an Error fails it); FAKE_TRANSCRIPT once these run out.
  const transcripts: Array<string | Error> = []
  const startRecording = speech.startRecording.bind(speech)
  speech.startRecording = () => {
    const upload = startRecording()
    const transcribe = upload.transcribe.bind(upload)
    return Object.assign(upload, {
      transcribe: async (...args: Parameters<typeof transcribe>) => {
        const text = await transcribe(...args)
        const next = transcripts.shift() ?? text
        if (next instanceof Error) throw next
        return next
      },
    })
  }
  if (options.models !== false) {
    speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe' }
    speech.selections.readAloud = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS' }
  }
  const mic = new FakeMic(speech)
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
    speech,
    openMic: async () => mic,
    createPlayer: (events) => { const player = new FakePlayer(events); player.lasting = !!options.lasting; players.push(player); return player },
    tickMs: 2,
    endpointer: { speechLevel: 0.5, speechStartMs: 0, silenceEndMs: 20 },
    bargeIn: { speechLevel: 0.5, speechStartMs: 0 },
    settleMs: options.settleMs ?? 10,
    emptyGraceMs: 500,
    replyTimeoutMs: options.replyTimeoutMs ?? 60,
    cues: options.cues ?? false,
    heldTakeMs: options.heldTakeMs,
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
  return { speech, mic, players, sent, conversation, voice, change, reply, transcripts, clock }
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
    // Silence stays on the phone: nothing goes to the computer before speech is heard.
    expect(ctx.mic.uploads).toBe(0)

    await speakTurn(ctx)
    expect(ctx.mic.uploads).toBe(1)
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
    // What was recorded while the reply spoke stayed on the phone.
    expect(ctx.mic.uploads).toBe(1)
    expect(ctx.mic.recording).toBe(true)

    ctx.voice.exit()
    expect(ctx.voice.get().phase).toBe('off')
    expect(ctx.mic.closed).toBe(true)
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

    const failing = setup()
    failing.speech.warm = () => { throw new Error('older computer') }
    await failing.voice.start()
    expect(failing.voice.get().phase).toBe('listening')
    failing.voice.exit()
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

  it('pauses a reply the person speaks over, sending what was recorded since it began, and plays it on after an empty transcript', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    // The microphone records over the reply from the start, kept on the phone.
    const takes = ctx.mic.takes
    expect(ctx.mic.recording).toBe(true)
    expect(ctx.mic.uploads).toBe(1)

    ctx.transcripts.push('')
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true }))
    expect(ctx.players[0]).toMatchObject({ paused: true, stopped: false })
    // That same take goes to the computer, with the first word in it: no new recording starts late.
    expect(ctx.mic.takes).toBe(takes)
    expect(ctx.mic.uploads).toBe(2)

    // Only the phone's own voice was heard: the reply plays on from where it paused, with no note.
    ctx.mic.level = 0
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
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.level = 0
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
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.voice.toggleMute()
    expect(ctx.voice.get()).toMatchObject({ phase: 'speaking', muted: true })
    expect(ctx.players[0]).toMatchObject({ paused: false, stopped: false })
    ctx.voice.toggleMute()

    ctx.transcripts.push('Yes')
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.voice.sendNow()
    expect(ctx.players[0].stopped).toBe(true)
    await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'Yes']))
    ctx.voice.exit()
  })

  it('plays a cue while the reply is awaited and stops it the moment the reply speaks', async () => {
    const ctx = setup({ cues: { initialDelayMs: 5, followUpMs: [10_000], longAfterMs: 60_000 }, lasting: true })
    await ctx.voice.start()
    await speakTurn(ctx)
    await waitFor(() => expect(ctx.speech.spoken).toHaveLength(1))
    expect(CUE_PHRASES.thinking).toContain(ctx.speech.spoken[0])
    const cue = ctx.players[0]
    expect(cue.stopped).toBe(false)
    ctx.reply('r1', 'Here it is.', false)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    expect(cue.stopped).toBe(true)
    expect(ctx.players).toHaveLength(2)
    ctx.voice.exit()
  })

  it('does not take the reply\'s own words at the start of the recording for the person\'s', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'The build failed on the login test.\n\nNext', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    // Only the speaker was heard: the reply plays on.
    ctx.transcripts.push('on the login test')
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.level = 0
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    expect(ctx.players[0].stopped).toBe(false)
    // The speaker, then one word of the person's: still not an interruption.
    ctx.transcripts.push('login test. Yes')
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.level = 0
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    // The speaker, then real speech: only the person's words are sent.
    ctx.transcripts.push('failed on the login test what broke it')
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.level = 0
    await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT, 'what broke it']))
    expect(ctx.players[0].stopped).toBe(true)
    ctx.voice.exit()
  })

  it('plays a paused reply on with a note when the words could not be transcribed', async () => {
    const ctx = setup()
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    ctx.transcripts.push(new Error('The computer is busy.'))
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.mic.level = 0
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
    ctx.mic.level = 0.9
    await waitFor(() => expect(ctx.players[0].paused).toBe(true))
    ctx.players[0].fail(new Error('The audio from the computer could not be played.'))
    expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: true })
    ctx.mic.level = 0
    await waitFor(() => expect(ctx.speech.recordings).toHaveLength(2))
    await waitFor(() => expect(ctx.voice.get()).toMatchObject({ phase: 'listening', heard: false }))
    expect(ctx.sent).toEqual([FAKE_TRANSCRIPT])
    ctx.voice.exit()
  })

  it('keeps only a short take on the phone while the reply speaks, and sends none of it unless spoken over', async () => {
    const ctx = setup({ heldTakeMs: 10 })
    await ctx.voice.start()
    await speakTurn(ctx)
    ctx.reply('r1', 'One.\n\nTwo', true)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    const takes = ctx.mic.takes
    await pause(60)
    expect(ctx.mic.takes).toBeGreaterThan(takes + 1)
    expect(ctx.mic.uploads).toBe(1)
    ctx.voice.exit()
  })

  it('plays no cue over a reply that is already speaking when the send is confirmed', async () => {
    const ctx = setup({ cues: { initialDelayMs: 5, followUpMs: [10], longAfterMs: 60_000 }, lasting: true })
    // The computer takes the message and its reply starts before the send says it is done.
    ctx.conversation.send = vi.fn(async (text: string) => {
      ctx.sent.push(text)
      ctx.change({ working: true, messages: [...ctx.conversation.messages, { id: 'u1', text, mine: true }, { id: 'r1', text: 'Here it is.\n\nMore' }] })
      await pause(20)
      return true
    })
    ctx.voice.update(ctx.conversation)
    await ctx.voice.start()
    await speakTurn(ctx).catch(() => undefined)
    await waitFor(() => expect(ctx.voice.get().phase).toBe('speaking'))
    await pause(60)
    expect(ctx.speech.spoken).toEqual(['Here it is.'])
    ctx.voice.exit()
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
    await pause(40)
    expect(ctx.sent).toEqual([])
    ctx.voice.toggleMute()
    expect(ctx.mic.takes).toBe(2)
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
    expect(ctx.mic.takes).toBe(0)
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
    expect(ctx.mic.takes).toBe(0)
  })

  it('explains a denied microphone, and stops cleanly when the recorder fails', async () => {
    const ctx = setup()
    const voice = new VoiceModeController({
      speech: ctx.speech,
      openMic: () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })),
      createPlayer: (events) => new FakePlayer(events),
    })
    await voice.start()
    expect(voice.get().phase).toBe('error')
    expect(voice.get().error).toMatch(/Microphone access was denied/)

    ctx.mic.failRecord = true
    await ctx.voice.start()
    expect(ctx.voice.get().phase).toBe('error')
    expect(ctx.mic.closed).toBe(true)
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
      ctx.change({ waiting: true })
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
      ctx.mic.level = 0.9
      await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
      // Real words at the last moment: they are sent.
      ctx.clock.ahead = QUIET_END_MS
      ctx.mic.level = 0
      await waitFor(() => expect(ctx.sent).toEqual([FAKE_TRANSCRIPT]))
      ctx.reply('r1', 'Fine.', false)
      await waitFor(() => expect(ctx.voice.get().phase).toBe('listening'))

      ctx.clock.ahead += QUIET_END_MS - 5000
      ctx.transcripts.push('')
      ctx.mic.level = 0.9
      await waitFor(() => expect(ctx.voice.get().heard).toBe(true))
      ctx.mic.level = 0
      await waitFor(() => expect(ctx.voice.get().notice).toMatch(/No speech/))
      ctx.clock.ahead += 5000
      await ended(ctx)
    })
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
