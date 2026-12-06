// Voice chat on the phone, as on the desktop (renderer/voice/VoiceSession): a spoken conversation
// with a thread or a bot. The phone listens; a pause sends what it heard as a message; the reply is
// read aloud with the computer's voice paragraph by paragraph as it is written; then it listens
// again. Tapping while a reply speaks cuts the voice short (the reply itself goes on), and with
// "interrupt by voice" on, speaking over it does the same.
import { SpeechError, type ComputerSpeech, type SpeechClip, type SpeechKind } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { Endpointer, type EndpointerOptions } from './voiceActivity'
import type { VoiceMic } from './voiceMic'
import { microphoneError, NO_SPEECH_MESSAGE } from './useDictation'

export type VoicePhase = 'off' | 'starting' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'error'

export interface VoiceState {
  phase: VoicePhase
  muted: boolean
  /** True once the person started speaking in this listening turn. */
  heard: boolean
  /** Text transcribed so far, while transcribing. */
  partial: string
  /** What the person said last, as sent. */
  said: string
  /** A short note that goes away (nothing heard, nothing to read aloud). */
  notice: string | null
  /** Why voice chat stopped, in words for the person. */
  error: string | null
  /** A model is missing on the computer: the chooser for it is open. */
  chooser: SpeechKind | null
  /** Speaking over a reply cuts it short. */
  interruptByVoice: boolean
}

/** One reply of the conversation, in order; `text` is the full text so far. */
export interface VoiceReply {
  id: string
  text: string
}

/** The conversation voice chat speaks in: a thread or a bot chat. */
export interface VoiceConversation {
  /** True while a reply is being made. */
  working: boolean
  /** Replies so far, oldest first. */
  replies: readonly VoiceReply[]
  send(text: string): Promise<boolean>
  /** Stops the reply being made. */
  stop(): void
}

export interface VoicePlayer {
  push(clip: SpeechClip): void
  end(): void
  stop(): void
}

export interface VoiceModeDeps {
  speech: ComputerSpeech
  openMic(): Promise<VoiceMic>
  createPlayer(events: { playing(): void; done(): void; failed(error: Error): void }): VoicePlayer
  now?(): number
  /** How often the microphone is checked. */
  tickMs?: number
  /** When a spoken turn starts and ends. */
  endpointer?: Partial<EndpointerOptions>
  /** How loud and long the person must speak over a reply to cut it short. */
  bargeIn?: Partial<EndpointerOptions>
  /** How long the conversation must stay idle before a reply counts as finished. */
  settleMs?: number
  /** With no sign of a reply this long after sending, listen again. */
  replyTimeoutMs?: number
  interruptByVoice?: boolean
}

const NOTICE_VISIBLE_MS = 4000

/** The desktop's default pause that ends a spoken turn (pill.voice.endOfTurnMs). */
export const END_OF_TURN_MS = 800

/** Speech over a reply must be louder and last longer than a turn's start, so the phone's own voice rarely trips it. */
const BARGE_IN: Partial<EndpointerOptions> = { speechLevel: 0.35, speechStartMs: 250, noSpeechMs: Number.POSITIVE_INFINITY, maxUtteranceMs: Number.POSITIVE_INFINITY }

const OFF: Omit<VoiceState, 'interruptByVoice'> = { phase: 'off', muted: false, heard: false, partial: '', said: '', notice: null, error: null, chooser: null }

/**
 * Where the part of `text` that can be read now ends: after its last finished paragraph that is not
 * inside a code block, and never before `from`.
 */
export function speakableEnd(text: string, from: number): number {
  let at = text.lastIndexOf('\n\n')
  while (at >= from) {
    const fences = text.slice(0, at).match(/^\s*(```|~~~)/gm)?.length ?? 0
    if (fences % 2 === 0) return at
    at = text.lastIndexOf('\n\n', at - 1)
  }
  return from
}

/** The reply of one spoken turn, read aloud as it grows. */
interface ReplyTurn {
  seen: Set<string>
  sawWorking: boolean
  sentAt: number
  settled: boolean
  settle: ReturnType<typeof setTimeout> | null
  timeout: ReturnType<typeof setTimeout> | null
  /** The text of each reply already queued to be read. */
  taken: Map<string, string>
  queue: string[]
  inFlight: boolean
  player: VoicePlayer | null
  controller: AbortController
}

export class VoiceModeController {
  private state: VoiceState
  private readonly listeners = new Set<() => void>()
  private readonly endpointer: Endpointer
  private readonly bargeIn: Endpointer
  private readonly now: () => number
  private mic: VoiceMic | null = null
  private ticker: ReturnType<typeof setInterval> | null = null
  private noticeTimer: ReturnType<typeof setTimeout> | null = null
  private conversation: VoiceConversation | null = null
  private transcription: AbortController | null = null
  private turn: ReplyTurn | null = null
  /** Bumped on every start and exit; async work of an older session does nothing. */
  private session = 0

  constructor(private readonly deps: VoiceModeDeps) {
    this.endpointer = new Endpointer({ silenceEndMs: END_OF_TURN_MS, ...deps.endpointer })
    this.bargeIn = new Endpointer({ ...BARGE_IN, ...deps.bargeIn })
    this.now = deps.now ?? (() => Date.now())
    this.state = { ...OFF, interruptByVoice: deps.interruptByVoice ?? false }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get = (): VoiceState => this.state

  /** The microphone's band levels, for the wave. */
  get levels() {
    return this.mic?.levels ?? null
  }

  private set(change: Partial<VoiceState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  private showNotice(message: string): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.set({ notice: message })
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null
      this.set({ notice: null })
    }, NOTICE_VISIBLE_MS)
  }

  /** The conversation changed: a reply started, grew or ended. */
  update(conversation: VoiceConversation): void {
    this.conversation = conversation
    this.followReply()
  }

  setInterruptByVoice = (on: boolean): void => {
    this.bargeIn.reset()
    this.set({ interruptByVoice: on })
  }

  /** Starts voice chat: makes sure the computer has both models, opens the microphone, then listens. */
  start = async (): Promise<void> => {
    if (this.state.phase !== 'off' && this.state.phase !== 'error') return
    const id = ++this.session
    this.set({ ...OFF, phase: 'starting' })
    try {
      const [dictation, readAloud] = await Promise.all([this.deps.speech.options('dictation'), this.deps.speech.options('readAloud')])
      if (id !== this.session) return
      if (!dictation.selection) return this.set({ chooser: 'dictation' })
      if (!readAloud.selection) return this.set({ chooser: 'readAloud' })
    } catch (cause) {
      if (id === this.session) this.fail(errorMessage(cause))
      return
    }
    try {
      const mic = await this.deps.openMic()
      if (id !== this.session) {
        mic.close()
        return
      }
      this.mic = mic
    } catch (cause) {
      if (id === this.session) this.fail(microphoneError(cause))
      return
    }
    this.ticker = setInterval(() => this.tick(), this.deps.tickMs ?? 50)
    this.listen()
  }

  /** The chooser for a missing model was closed with nothing chosen. */
  closeChooser = (): void => {
    if (!this.state.chooser) return
    this.set({ chooser: null })
    if (this.state.phase === 'starting') this.exit()
    else this.listen()
  }

  /** A model was chosen in the chooser: carry on where voice chat stopped for it. */
  chosen = (): void => {
    const kind = this.state.chooser
    this.set({ chooser: null })
    if (this.state.phase === 'starting') {
      this.set({ phase: 'off' })
      void this.start()
      return
    }
    if (kind === 'readAloud' && this.turn) {
      this.pump()
      return
    }
    this.listen()
  }

  private fail(message: string): void {
    this.teardown()
    this.set({ phase: 'error', error: message, heard: false, partial: '' })
  }

  /** Listens for the next spoken turn. */
  private listen(): void {
    if (!this.mic) return
    this.stopReplyVoice()
    this.transcription?.abort()
    this.transcription = null
    this.endpointer.reset()
    this.set({ phase: 'listening', heard: false, partial: '' })
    if (!this.state.muted) this.mic.record()
  }

  private tick(): void {
    const mic = this.mic
    if (!mic || this.state.muted) return
    const level = mic.loudness()
    const now = this.now()
    if (this.state.phase === 'listening') {
      const event = this.endpointer.push(level, now)
      if (event === 'speech-start') this.set({ heard: true })
      else if (event === 'speech-end') void this.endTurn()
      else if (event === 'no-speech') {
        // Nobody spoke: start a fresh recording so the upload stays small.
        mic.discard()
        this.listen()
      }
    } else if (this.state.phase === 'speaking' && this.state.interruptByVoice) {
      if (this.bargeIn.push(level, now) === 'speech-start') this.listen()
    }
  }

  /** The person finished speaking: transcribe and send what they said. */
  private async endTurn(): Promise<void> {
    const mic = this.mic
    if (!mic || this.state.phase !== 'listening') return
    const id = this.session
    const controller = new AbortController()
    this.transcription = controller
    const mine = () => id === this.session && this.transcription === controller && !controller.signal.aborted
    this.set({ phase: 'transcribing', partial: '' })
    try {
      const utterance = await mic.finish()
      if (!mine()) return
      const text = utterance
        ? (await utterance.upload.transcribe(utterance.mimeType, {
            signal: controller.signal,
            onPartial: (value) => { if (mine()) this.set({ partial: value }) },
          })).trim()
        : ''
      if (!mine()) return
      this.transcription = null
      if (!text) {
        this.showNotice(NO_SPEECH_MESSAGE)
        this.listen()
        return
      }
      await this.send(text, id)
    } catch (cause) {
      if (!mine()) return
      this.transcription = null
      if (cause instanceof SpeechError && cause.code === 'no_model') {
        this.set({ chooser: 'dictation', partial: '' })
        return
      }
      this.showNotice(`Dictation failed: ${errorMessage(cause)}`)
      this.listen()
    }
  }

  private async send(text: string, id: number): Promise<void> {
    const conversation = this.conversation
    if (!conversation) return
    const turn: ReplyTurn = {
      seen: new Set(conversation.replies.map((reply) => reply.id)),
      sawWorking: false,
      sentAt: this.now(),
      settled: false,
      settle: null,
      timeout: null,
      taken: new Map(),
      queue: [],
      inFlight: false,
      player: null,
      controller: new AbortController(),
    }
    this.turn = turn
    this.set({ phase: 'thinking', said: text, partial: '' })
    let sent = false
    try {
      sent = await conversation.send(text)
    } catch {
      sent = false
    }
    if (id !== this.session || this.turn !== turn) return
    if (!sent) {
      this.showNotice('The message could not be sent.')
      this.listen()
      return
    }
    // A message that starts nothing (a held queue, an older computer) must not leave voice chat waiting for ever.
    turn.timeout = setTimeout(() => {
      if (this.turn !== turn || turn.sawWorking || turn.taken.size) return
      this.showNotice('No reply came back.')
      this.listen()
    }, this.deps.replyTimeoutMs ?? 20_000)
    this.followReply()
  }

  /** Queues what the reply has finished saying, and notices when it has ended. */
  private followReply(): void {
    const turn = this.turn
    const conversation = this.conversation
    if (!turn || !conversation || turn.settled) return
    if (conversation.working) turn.sawWorking = true
    this.collect(conversation.replies, false)
    if (conversation.working) {
      if (turn.settle) clearTimeout(turn.settle)
      turn.settle = null
      return
    }
    if (!turn.sawWorking && !turn.taken.size && !conversation.replies.some((reply) => !turn.seen.has(reply.id))) return
    if (turn.settle) clearTimeout(turn.settle)
    // A reply can end and another part follow at once: the turn has ended once the conversation stays idle.
    turn.settle = setTimeout(() => {
      turn.settle = null
      const latest = this.conversation
      if (this.turn !== turn || !latest || latest.working) return
      turn.settled = true
      this.collect(latest.replies, true)
      this.pump()
    }, this.deps.settleMs ?? 600)
  }

  private collect(replies: readonly VoiceReply[], final: boolean): void {
    const turn = this.turn
    if (!turn) return
    const fresh = replies.filter((reply) => !turn.seen.has(reply.id))
    fresh.forEach((reply, index) => {
      const before = turn.taken.get(reply.id) ?? ''
      // As on the desktop, only a reply that grows is read; one rewritten in place is left alone.
      if (!reply.text.startsWith(before)) return
      const upto = final || index < fresh.length - 1 ? reply.text.length : speakableEnd(reply.text, before.length)
      if (upto <= before.length) return
      turn.taken.set(reply.id, reply.text.slice(0, upto))
      const piece = reply.text.slice(before.length, upto).trim()
      if (piece) turn.queue.push(piece)
    })
    this.pump()
  }

  /** Reads queued paragraphs one request at a time, so their audio plays in order. */
  private pump(): void {
    const turn = this.turn
    if (!turn || turn.inFlight || this.state.chooser) return
    const piece = turn.queue.shift()
    if (piece === undefined) {
      if (!turn.settled) return
      if (turn.player) turn.player.end()
      else {
        this.showNotice('The reply had nothing to read aloud.')
        this.listen()
      }
      return
    }
    const player = turn.player ?? (turn.player = this.deps.createPlayer({
      playing: () => {
        if (this.turn !== turn || this.state.phase === 'speaking') return
        this.bargeIn.reset()
        this.set({ phase: 'speaking' })
      },
      done: () => { if (this.turn === turn) this.listen() },
      failed: (error) => {
        if (this.turn !== turn) return
        this.showNotice(errorMessage(error))
        this.listen()
      },
    }))
    turn.inFlight = true
    const { signal } = turn.controller
    this.deps.speech.speak(piece, { onClip: (clip) => { if (this.turn === turn) player.push(clip) }, signal }).then(
      () => {
        if (this.turn !== turn) return
        turn.inFlight = false
        this.pump()
      },
      (cause: unknown) => {
        if (this.turn !== turn || signal.aborted) return
        turn.inFlight = false
        if (cause instanceof SpeechError && cause.code === 'no_model') {
          turn.queue.unshift(piece)
          this.set({ chooser: 'readAloud' })
          return
        }
        this.showNotice(`Read aloud failed: ${errorMessage(cause)}`)
        this.listen()
      },
    )
  }

  /** Stops reading the reply; the reply itself goes on in the conversation. */
  private stopReplyVoice(): void {
    const turn = this.turn
    this.turn = null
    if (!turn) return
    if (turn.settle) clearTimeout(turn.settle)
    if (turn.timeout) clearTimeout(turn.timeout)
    turn.controller.abort()
    turn.player?.stop()
  }

  /** Sends what was heard now, without waiting for the pause. */
  sendNow = (): void => {
    if (this.state.phase === 'listening' && this.state.heard) void this.endTurn()
    else if (this.state.phase === 'speaking') this.interrupt()
  }

  /** Cuts the reply's voice short and listens; the reply goes on in the conversation. */
  interrupt = (): void => {
    if (this.state.phase === 'speaking' || this.state.phase === 'thinking' || this.state.phase === 'transcribing') this.listen()
  }

  /** Stops the reply being made, then listens. */
  stopReply = (): void => {
    if (this.state.phase !== 'thinking' && this.state.phase !== 'speaking') return
    this.conversation?.stop()
    this.listen()
  }

  toggleMute = (): void => {
    const muted = !this.state.muted
    this.mic?.setMuted(muted)
    this.set({ muted })
    if (this.state.phase !== 'listening') return
    // As on the desktop, muting throws away the turn being spoken.
    if (muted) {
      this.mic?.discard()
      this.set({ heard: false })
    } else this.listen()
  }

  private teardown(): void {
    this.session++
    this.stopReplyVoice()
    this.transcription?.abort()
    this.transcription = null
    if (this.ticker) clearInterval(this.ticker)
    this.ticker = null
    this.mic?.close()
    this.mic = null
  }

  /** Leaves voice chat. A reply still being made goes on in the conversation. */
  exit = (): void => {
    this.teardown()
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.noticeTimer = null
    this.set({ ...OFF, interruptByVoice: this.state.interruptByVoice })
  }
}
