// Voice chat on the phone, as on the desktop (renderer/voice/VoiceSession): a spoken conversation
// with a thread or a bot. The phone listens; a pause sends what it heard as a message; the reply is
// read aloud with the computer's voice sentence by sentence as it is written; then it listens
// again. Tapping while a reply speaks cuts the voice short (the reply itself goes on), and with
// "interrupt by voice" on, speaking over it does the same.
import { SpeechError, type ComputerSpeech, type SpeechClip, type SpeechKind } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { downloadingText, firstDictationModel } from './firstModel'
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
  /** While starting: the computer downloads its first dictation model (what, and how far). */
  preparing: string | null
  /** Speaking over a reply cuts it short. */
  interruptByVoice: boolean
}

/** One message of the conversation, in order; `text` is the full text so far. */
export interface VoiceMessage {
  id: string
  text: string
  /** Written (or spoken) by the person, not a reply. */
  mine?: boolean
}

/** The conversation voice chat speaks in: a thread or a bot chat. */
export interface VoiceConversation {
  /** True while a reply is being made. */
  working: boolean
  /** The person's messages and the replies so far, oldest first. */
  messages: readonly VoiceMessage[]
  send(text: string): Promise<boolean>
  /** Stops the reply being made. */
  stop(): void
}

export interface VoicePlayer {
  /** Queues a clip; it starts at least `gapMs` after the clip before it ended. */
  push(clip: SpeechClip, gapMs?: number): void
  end(): void
  stop(): void
}

export interface VoiceModeDeps {
  speech: ComputerSpeech
  /** Opens the microphone; `onError` hears of a recorder that fails later. */
  openMic(onError: (error: unknown) => void): Promise<VoiceMic>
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
  /** With no sign of the sent message this long (and nothing else running), listen again. */
  replyTimeoutMs?: number
  /** A turn that ended with no reply yet waits this long after sending for the reply to arrive. */
  emptyGraceMs?: number
  interruptByVoice?: boolean
}

const NOTICE_VISIBLE_MS = 4000

/** The desktop's default pause that ends a spoken turn (pill.voice.endOfTurnMs). */
export const END_OF_TURN_MS = 800

/** Speech over a reply must be louder and last longer than a turn's start, so the phone's own voice rarely trips it. */
const BARGE_IN: Partial<EndpointerOptions> = { speechLevel: 0.35, speechStartMs: 250, noSpeechMs: Number.POSITIVE_INFINITY, maxUtteranceMs: Number.POSITIVE_INFINITY }

const OFF: Omit<VoiceState, 'interruptByVoice'> = { phase: 'off', muted: false, heard: false, partial: '', said: '', notice: null, error: null, chooser: null, preparing: null }

/** The longest piece read in one request: short pieces start sooner and stay far inside the 40 KiB limit. */
export const MAX_PIECE_CHARS = 3000

/** Splits text into pieces of at most `max` characters, at sentence ends or spaces where it can. */
export function splitSpeech(text: string, max = MAX_PIECE_CHARS): string[] {
  const pieces: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const window = rest.slice(0, max)
    const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '), window.lastIndexOf('\n'))
    const space = window.lastIndexOf(' ')
    const cut = sentence > max / 3 ? sentence + 1 : space > max / 3 ? space : max
    pieces.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) pieces.push(rest)
  return pieces
}

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * Where the message sent for this turn is: the first new message of the person's with the words
 * sent, or failing that their first new message. Null until it shows.
 */
export function findSentMessage(messages: readonly VoiceMessage[], seen: ReadonlySet<string>, said: string): number | null {
  const wanted = normalize(said)
  let fallback: number | null = null
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (!message.mine || seen.has(message.id)) continue
    if (normalize(message.text) === wanted) return index
    fallback ??= index
  }
  return fallback
}

/** The replies to the message at `anchor`: what follows it, up to the person's next message. */
export function repliesAfter(messages: readonly VoiceMessage[], anchor: number): VoiceMessage[] {
  const replies: VoiceMessage[] = []
  for (let index = anchor + 1; index < messages.length; index++) {
    if (messages[index].mine) break
    replies.push(messages[index])
  }
  return replies
}

/** How a piece of a reply ends, which sets the pause before the next piece. */
export type SpeechBreak = 'paragraph' | 'sentence' | 'clause'

/**
 * The pause after each kind of break. The computer voices each piece on its own and drops the pause after its last
 * part, so the phone puts it back between pieces.
 */
export const PAUSE_MS: Record<SpeechBreak, number> = { paragraph: 700, sentence: 450, clause: 200 }

/** A sentence still going after this many words is read up to its last comma, semicolon or colon. */
export const CLAUSE_WORDS = 12

/** A dot that ends a list number ("1.") or a short abbreviation ("e.g.", "Dr."), not a sentence. */
const NOT_A_SENTENCE = /(?:^|\s)(?:\d+|[A-Za-z]\.[A-Za-z]|Mr|Mrs|Ms|Dr|St|vs)\.$/

/** Inside an inline code span, link, or bold run that the line has not closed yet. */
function openInline(line: string): boolean {
  return (line.match(/`/g)?.length ?? 0) % 2 === 1 || /\[[^\]]*$/.test(line) || /\]\([^)]*$/.test(line) || (line.match(/\*\*/g)?.length ?? 0) % 2 === 1
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length

/**
 * Where the part of `text` after `from` that can be read now ends, and how: after the last finished sentence or
 * paragraph, or after a clause once the sentence runs long. A break counts only once the next word has started, so
 * its kind is known and a dot in "3.5" is not one. Never mid-word, and never inside a code block, a code span, a link
 * or bold text not yet closed. Null when nothing more can be read yet.
 */
export function speakableEnd(text: string, from: number): { end: number; pause: SpeechBreak } | null {
  const fences = [...text.matchAll(/^[ \t]*(?:```|~~~)/gm)].map((match) => match.index)
  let fenced = 0
  let best: { end: number; pause: SpeechBreak } | null = null
  let run = from
  for (const space of text.slice(from).matchAll(/\s+(?=\S)/g)) {
    const end = from + space.index
    if (end <= from) continue
    const gap = space[0]
    const line = text.slice(text.lastIndexOf('\n', end - 1) + 1, end)
    // The mark before any closing quote, bracket or emphasis: `"Done!"`, `**Done.**`.
    const mark = line.replace(/["'”’)\]*_]+$/, '').at(-1) ?? ''
    const pause: SpeechBreak | null = /\n[ \t]*\n/.test(gap) ? 'paragraph'
      : gap.includes('\n') || (/[.!?]/.test(mark) && !NOT_A_SENTENCE.test(line)) ? 'sentence'
        : /[,;:]/.test(mark) && words(text.slice(run, end)) >= CLAUSE_WORDS ? 'clause'
          : null
    if (!pause) continue
    while (fenced < fences.length && fences[fenced]! < end) fenced++
    if (fenced % 2 === 1 || openInline(line)) continue
    best = { end, pause }
    run = end
  }
  return best
}

/** The reply of one spoken turn, read aloud as it grows. */
interface ReplyTurn {
  /** Messages there before sending: none of them is this turn's. */
  seen: Set<string>
  said: string
  /** True once the sent message shows in the conversation. */
  admitted: boolean
  sawWorking: boolean
  sentAt: number
  settled: boolean
  settle: ReturnType<typeof setTimeout> | null
  timeout: ReturnType<typeof setTimeout> | null
  /** The text of each reply already queued to be read. */
  taken: Map<string, string>
  /** Pieces to read, each with the pause that follows it. */
  queue: { text: string; pauseMs: number }[]
  /** The pause before the next clip: the one after the piece read last. */
  gapMs: number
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
  /** The first use's model download on the computer, while voice chat starts. */
  private preparation: AbortController | null = null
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

  /**
   * Starts voice chat: makes sure the computer has both models, opens the microphone, then listens.
   * With no dictation model chosen on the computer yet, picks one as the desktop does on first use
   * (firstDictationModel) and asks only when there is none to pick.
   */
  start = async (): Promise<void> => {
    if (this.state.phase !== 'off' && this.state.phase !== 'error') return
    const id = ++this.session
    this.set({ ...OFF, phase: 'starting' })
    // The computer loads its models while the phone gets ready, so the first turn does not wait for them.
    try {
      this.deps.speech.warm?.()
    } catch {
      // Best effort only.
    }
    try {
      const [dictation, readAloud] = await Promise.all([this.deps.speech.options('dictation'), this.deps.speech.options('readAloud')])
      if (id !== this.session) return
      if (!dictation.selection) {
        const controller = new AbortController()
        this.preparation = controller
        const picked = await firstDictationModel(this.deps.speech, dictation, {
          signal: controller.signal,
          onDownloading: (label, state) => { if (id === this.session) this.set({ preparing: downloadingText(label, state) }) },
        })
        if (this.preparation === controller) this.preparation = null
        if (id !== this.session) return
        this.set({ preparing: null })
        if (!picked) return this.set({ chooser: 'dictation' })
      }
      if (!readAloud.selection) return this.set({ chooser: 'readAloud' })
    } catch (cause) {
      if (id === this.session) this.fail(errorMessage(cause))
      return
    }
    try {
      const mic = await this.deps.openMic((error) => { if (id === this.session) this.fail(microphoneError(error)) })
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

  /**
   * Listens for the next spoken turn. `speechAt` carries speech already heard over a reply, so a
   * short "wait" still makes a turn.
   */
  private listen(speechAt?: number): void {
    const mic = this.mic
    if (!mic) return
    this.stopReplyVoice()
    this.transcription?.abort()
    this.transcription = null
    if (speechAt === undefined) this.endpointer.reset()
    else this.endpointer.startSpeech(speechAt)
    this.set({ phase: 'listening', heard: speechAt !== undefined, partial: '' })
    if (this.state.muted) return
    try {
      mic.record()
      if (speechAt !== undefined) mic.commit()
    } catch (cause) {
      this.fail(microphoneError(cause))
    }
  }

  private tick(): void {
    const mic = this.mic
    if (!mic || this.state.muted) return
    const level = mic.loudness()
    const now = this.now()
    if (this.state.phase === 'listening') {
      const event = this.endpointer.push(level, now)
      if (event === 'speech-start') {
        mic.commit()
        this.set({ heard: true })
      }
      else if (event === 'speech-end') void this.endTurn()
      else if (event === 'no-speech') {
        // Nobody spoke: start a fresh recording so the upload stays small.
        mic.discard()
        this.listen()
      }
    } else if (this.state.phase === 'speaking' && this.state.interruptByVoice) {
      if (this.bargeIn.push(level, now) === 'speech-start') this.listen(now - (this.deps.bargeIn?.speechStartMs ?? BARGE_IN.speechStartMs ?? 0))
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
      seen: new Set(conversation.messages.map((message) => message.id)),
      said: text,
      admitted: false,
      sawWorking: false,
      sentAt: this.now(),
      settled: false,
      settle: null,
      timeout: null,
      taken: new Map(),
      queue: [],
      gapMs: 0,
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
    this.watchAdmission(turn)
    this.followReply()
  }

  /**
   * A message that never shows (a held queue, an older computer) must not leave voice chat waiting
   * for ever. While another reply runs, the message may be queued behind it: keep waiting.
   */
  private watchAdmission(turn: ReplyTurn): void {
    turn.timeout = setTimeout(() => {
      turn.timeout = null
      if (this.turn !== turn || turn.admitted) return
      if (this.conversation?.working) {
        this.watchAdmission(turn)
        return
      }
      this.showNotice('No reply came back.')
      this.listen()
    }, this.deps.replyTimeoutMs ?? 20_000)
  }

  /** Queues what the reply has finished saying, and notices when it has ended. */
  private followReply(): void {
    const turn = this.turn
    const conversation = this.conversation
    if (!turn || !conversation || turn.settled) return
    const anchor = findSentMessage(conversation.messages, turn.seen, turn.said)
    // Until the sent message shows, whatever runs or replies belongs to something else.
    if (anchor === null) return
    turn.admitted = true
    if (conversation.working) turn.sawWorking = true
    // Once the conversation is idle, what the replies say so far is whole: read it all now. A part that follows later
    // is read when it comes; the turn ends only once the conversation stays idle (settleTurn).
    this.collect(repliesAfter(conversation.messages, anchor), !conversation.working)
    if (turn.settle) clearTimeout(turn.settle)
    turn.settle = null
    if (conversation.working) return
    // A reply can end and another part follow at once: the turn has ended once the conversation stays idle.
    turn.settle = setTimeout(() => this.settleTurn(turn), this.deps.settleMs ?? 600)
  }

  private settleTurn(turn: ReplyTurn): void {
    turn.settle = null
    const latest = this.conversation
    if (this.turn !== turn || !latest || latest.working) return
    const anchor = findSentMessage(latest.messages, turn.seen, turn.said)
    if (anchor === null) return
    const replies = repliesAfter(latest.messages, anchor)
    // A bot's reply can come a moment after it goes idle, with the next page of its chat: wait a little for it.
    const waited = this.now() - turn.sentAt
    const grace = this.deps.emptyGraceMs ?? 5000
    if (!replies.some((reply) => reply.text.trim()) && !turn.taken.size && waited < grace) {
      turn.settle = setTimeout(() => this.settleTurn(turn), Math.min(grace - waited, 1000))
      return
    }
    turn.settled = true
    this.collect(replies, true)
    this.pump()
  }

  private collect(replies: readonly VoiceMessage[], final: boolean): void {
    const turn = this.turn
    if (!turn) return
    const fresh = replies.filter((reply) => !turn.seen.has(reply.id))
    fresh.forEach((reply, index) => {
      const before = turn.taken.get(reply.id) ?? ''
      // As on the desktop, only a reply that grows is read; one rewritten in place is left alone.
      if (!reply.text.startsWith(before)) return
      const release = final || index < fresh.length - 1 ? { end: reply.text.length, pause: 'paragraph' as const } : speakableEnd(reply.text, before.length)
      if (!release || release.end <= before.length) return
      turn.taken.set(reply.id, reply.text.slice(0, release.end))
      const pieces = splitSpeech(reply.text.slice(before.length, release.end))
      pieces.forEach((text, at) => turn.queue.push({ text, pauseMs: PAUSE_MS[at === pieces.length - 1 ? release.pause : 'sentence'] }))
    })
    this.pump()
  }

  /**
   * Reads queued pieces one request at a time, so their audio plays in order; the next is asked for once the one before
   * has all its clips, while they still play. The first clip of each piece waits the pause the piece before ended with.
   */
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
    this.deps.speech.speak(piece.text, {
      onClip: (clip) => {
        if (this.turn !== turn) return
        player.push(clip, turn.gapMs)
        turn.gapMs = 0
      },
      signal,
    }).then(
      () => {
        if (this.turn !== turn) return
        turn.inFlight = false
        // A piece that gave no audio leaves the pause before it in place.
        turn.gapMs = Math.max(turn.gapMs, piece.pauseMs)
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
    // Leaving while the computer downloads its first model cancels the download there.
    this.preparation?.abort()
    this.preparation = null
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
