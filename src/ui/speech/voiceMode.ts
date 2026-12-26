// Voice chat on the phone, as on the desktop (renderer/voice/VoiceSession): a spoken conversation
// with a thread or a bot. The phone listens; a pause sends what it heard as a message; the reply is
// read aloud with the computer's voice sentence by sentence as it is written; then it listens
// again. Tapping while a reply speaks cuts the voice short (the reply itself goes on). Speaking over
// it pauses the voice until the words decide (bargeIn): it plays on after noise or one stray word.
import { fencedBlocks, type FencedBlock } from '../../connection/chatOnly'
import type { HeardPart } from '../../connection/heardReply'
import type { VoiceAsk, VoiceValues } from '../../connection/voiceAsk'
import { isLinkDown, isUnreachable } from '../../connection/types'
import { OUTBOX_GIVE_UP_MS } from '../../connection/outbox'
import { SpeechError, finalRecordingError, splitSpeakParts, type ComputerSpeech, type SpeakOptions, type SpeechClip, type SpeechKind, type SentWords } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { downloadingText, firstDictationModel } from './firstModel'
import { bargeInOutcome, withoutEcho } from './bargeIn'
import { bytesPerCharacter, countHeard, heardNote, heardWhole, spokenSentences, type ClipPlayed, type SpokenPiece, type SpokenSentence } from './heardReply'
import { Endpointer, VOICE_TICK_MS, type EndpointerOptions } from './voiceActivity'
import { VoiceCues, type CueTiming } from './voiceCues'
import type { VoiceMic } from './voiceMic'
import { microphoneError, NO_SPEECH_MESSAGE } from './useDictation'
import { steadyInterval } from '../lib/steadyTimer'
import { setVoiceValues, voiceValues } from '../lib/voicePrefs'

/** `ended`: it stopped by itself after a long quiet, and says so until it is closed or started again. */
export type VoicePhase = 'off' | 'starting' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'ended' | 'error'

export interface VoiceState {
  phase: VoicePhase
  muted: boolean
  /** True once the person started speaking in this listening turn. */
  heard: boolean
  /** The words of this turn so far, from the first one on. */
  partial: string
  /** What the person said last, as sent. */
  said: string
  /** A short note that goes away (nothing heard, nothing to read aloud). */
  notice: string | null
  /** `notice` without the computer's own words: what the notification shows, as anyone can read it on the lock screen. */
  shortNotice: string | null
  /** Why voice chat stopped, in words for the person. */
  error: string | null
  /** A model is missing on the computer: the chooser for it is open. */
  chooser: SpeechKind | null
  /** While starting: the computer downloads its first dictation model (what, and how far). */
  preparing: string | null
}

/** One message of the conversation, in order; `text` is the full text so far. */
export interface VoiceMessage {
  id: string
  text: string
  /** Written (or spoken) by the person, not a reply. */
  mine?: boolean
  /** Written to its end: its words do not change any more. Never of a reply cut short, or of one that may be out of date. */
  final?: true
  /** A notice from Mousse to the agent (a subagent's result, a background command's end): no one's message, never read. */
  notice?: boolean
}

/** The conversation voice chat speaks in: a thread or a bot chat. */
export interface VoiceConversation {
  /** True while a reply is being made. */
  working: boolean
  /** The reply cannot go on by itself: it waits for the person (an approval, a question), or is paused. */
  waiting?: boolean
  /** The person's messages and the replies so far, oldest first. */
  messages: readonly VoiceMessage[]
  /** `mark`: what `mark()` said as the turn's words were given to voice chat to send, before any wait for a note. */
  send(text: string, mark?: number): Promise<boolean>
  /** Marks whose words these are as a turn is sent (a thread: its computer's handover count), handed back to `send`. */
  mark?(): number
  /** Stops the reply being made. */
  stop(): void
  /** Tells the agent's computer what was not heard of its replies; the agent reads it with the next words. */
  noteHeard?(parts: readonly HeardPart[]): Promise<void>
  /**
   * Gets the agent ready on its computer for the next words, without running anything (`warm`). Best effort: whatever
   * it answers is never shown, and a `forbidden` stops voice chat asking again until it is opened again. `current` says
   * whether it is still wanted: false by the time it would be sent (voice chat ended, or was refused meanwhile), it is not.
   */
  prepare?(current: () => boolean): Promise<void>
  /** Hears what the agent asks of this voice chat (`VoiceModeController.takeAsk`). */
  onVoiceAsk?(listener: (ask: VoiceAsk) => void): () => void
  /** Tells the agent how voice chat is set on this phone now, as the answer to such an ask. */
  voiceAnswer?(askId: string, values: VoiceValues): Promise<void>
}

export interface VoicePlayer {
  /** Queues a clip; it starts at least `gapMs` after the clip before it ended. */
  push(clip: SpeechClip, gapMs?: number): void
  end(): void
  /** Holds the audio where it is; clips still coming wait. */
  pause(): void
  resume(): void
  stop(): void
  /** Lowers the sound to nothing over `ms`; false where it cannot, and nothing changes. */
  fadeOut?(ms: number): boolean
  /** How much of each clip has played, in the order they were pushed; readable after `stop` too. */
  played?(): readonly ClipPlayed[]
}

export interface VoiceModeDeps {
  speech: ComputerSpeech
  /** Opens the microphone; `onError` hears of a recorder that fails later, `onWords` gets the words of the turn so far. */
  openMic(onError: (error: unknown) => void, onWords: (words: SentWords) => void): Promise<VoiceMic>
  /** `volume`: of the full volume, for a softer sound (phones that let the page set it). */
  /** Called as voice chat starts, in the person's tap where there is one: lets the fillers' sound play (iOS). */
  unlockAudio?(): void
  /** `cue`: for a filler while a reply is awaited, not for the reply. */
  createPlayer(events: { playing(): void; done(): void; failed(error: Error): void }, options?: { volume?: number; cue?: boolean }): VoicePlayer
  now?(): number
  /** How often the microphone is checked. */
  tickMs?: number
  /** When a spoken turn starts and ends. */
  endpointer?: Partial<EndpointerOptions>
  /** How loud and long the person must speak over a reply to cut it short. */
  bargeIn?: Partial<EndpointerOptions>
  /** How long the conversation must stay idle before a reply counts as finished. */
  settleMs?: number
  /** Words not taken by the computer this long still wait on the phone: listen again meanwhile. */
  sendWaitMs?: number
  /** With no sign of the sent message this long (and nothing else running), listen again. */
  replyTimeoutMs?: number
  /** A turn that ended with no reply yet waits this long after sending for the reply to arrive. */
  emptyGraceMs?: number
  /** A reply's last sentence is read once nobody added to it for this long. */
  lineWholeMs?: number
  /** When spoken updates play while a reply is awaited; false for none. */
  cues?: CueTiming | false
  /** While a reply speaks, the microphone starts a fresh take this often. */
  heldTakeMs?: number
  /** Voice chat ends by itself after this long with nothing going on. */
  quietEndMs?: number
}

const NOTICE_VISIBLE_MS = 4000

/**
 * A line that ends a sentence and that nobody has added to for this long is whole, and is read to its end (as on the
 * desktop). While its message is still open nothing else tells: a tool, a thought or a wait for a command shows no
 * message, and can take minutes. A message written to its end (`final`) needs no wait.
 */
const LINE_WHOLE_MS = 1000

/** The person's words wait this long at most for the note of what they heard, then go without it (as on the desktop). */
export const NOTE_HEARD_WAIT_MS = 1500

/**
 * Voice chat stops waiting for words the computer has not taken after this long: a computer out of reach gets them once it
 * is back, however long that takes. A little longer than a connected one has to answer, so a send that fails is heard of
 * first.
 */
export const SEND_WAIT_MS = OUTBOX_GIVE_UP_MS + 2_000

/** What voice chat says of words that still wait on the phone, as the chat shows them. */
const WAITING_MESSAGE = 'Waiting to send'

/** Stop reply waits this long at most for words still on their way, so it does not overtake them; then it goes anyway. */
export const STOP_WAIT_MS = 2000

/** The desktop's default pause that ends a spoken turn (pill.voice.endOfTurnMs), until the person asks for another. */
export const END_OF_TURN_MS = 800

/**
 * Voice chat ends by itself after this long with nothing said and no reply on its way, so a forgotten one does not keep
 * the microphone on. Muting it does not hold it open.
 */
export const QUIET_END_MS = 10 * 60_000

/** Speech over a reply must be louder and last longer than a turn's start, so the phone's own voice rarely trips it. */
const BARGE_IN: Partial<EndpointerOptions> = { speechLevel: 0.35, speechStartMs: 250, noSpeechMs: Number.POSITIVE_INFINITY, maxUtteranceMs: Number.POSITIVE_INFINITY }

/**
 * While a reply speaks, the microphone records in takes this long, so speech over it keeps its first word
 * while little of the reply's own voice comes before it.
 */
const HELD_TAKE_MS = 1500

const OFF: VoiceState = { phase: 'off', muted: false, heard: false, partial: '', said: '', notice: null, shortNotice: null, error: null, chooser: null, preparing: null }

/** The longest piece read in one request, in UTF-8 bytes: short pieces start sooner and stay far inside the 40 KiB limit. */
export const MAX_PIECE_BYTES = 3000

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * Where the message sent for this turn is: the first new message of the person's with the words
 * sent (`exact`), or failing that their first new message or notice, a guess. Null until it shows.
 */
export function findSentMessage(messages: readonly VoiceMessage[], seen: ReadonlySet<string>, said: string): { at: number; exact: boolean } | null {
  const wanted = normalize(said)
  let fallback: number | null = null
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (!(message.mine || message.notice) || seen.has(message.id)) continue
    if (message.mine && normalize(message.text) === wanted) return { at: index, exact: true }
    // A guess stops where it always did (repliesAfter): a notice shown first is guessed, as one of the person's was.
    fallback ??= index
  }
  return fallback === null ? null : { at: fallback, exact: false }
}

/**
 * The replies to the message at `anchor`: what follows it, up to the person's next message. A notice from Mousse is
 * never read; what the agent writes after it is the same reply when `pastNotices` (the message is surely the one
 * sent), and otherwise ends it.
 */
export function repliesAfter(messages: readonly VoiceMessage[], anchor: number, pastNotices = false): VoiceMessage[] {
  const replies: VoiceMessage[] = []
  for (let index = anchor + 1; index < messages.length; index++) {
    const message = messages[index]
    if (message.notice && pastNotices) continue
    if (message.mine || message.notice) break
    replies.push(message)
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

/** Whether `at` is inside one of the fenced `blocks` of `text`, or inside a fence indented deeper, as in a nested list. */
function insideFence(text: string, blocks: readonly FencedBlock[], at: number): boolean {
  if (blocks.some((block) => block.start < at && at < (block.closed ? text.slice(0, block.end).trimEnd().length : block.end))) return true
  const deep = [...text.slice(0, at).matchAll(/^(?: {4}| {0,3}\t)[ \t]*(?:```|~~~)/gm)].filter(({ index }) => !blocks.some((block) => block.start < index && index < block.end))
  return deep.length % 2 === 1
}

/**
 * Where the part of `text` after `from` that can be read now ends, and how: after the last finished sentence or
 * paragraph, or after a clause once the sentence runs long. A break counts only once the next word has started or a
 * blank line follows, so its kind is known and a dot in "3.5" is not one. Never mid-word, and never inside a code block,
 * a code span, a link or bold text not yet closed. Null when nothing more can be read yet.
 */
export function speakableEnd(text: string, from: number): { end: number; pause: SpeechBreak } | null {
  const blocks = fencedBlocks(text)
  let best: { end: number; pause: SpeechBreak } | null = null
  let run = from
  for (const space of text.slice(from).matchAll(/\s+(?=\S)|\s*\n[ \t]*\r?\n\s*$/g)) {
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
    if (insideFence(text, blocks, end) || openInline(line)) continue
    best = { end, pause }
    run = end
  }
  return best
}

/** Whether `text` ends a sentence, outside a code block, a code span, a link or bold text still being written. */
export function wholeLine(text: string): boolean {
  const whole = text.trimEnd()
  const line = whole.slice(whole.lastIndexOf('\n') + 1)
  if (!/[.!?…:。！？]["'”’)\]*_`]*$/.test(line) || NOT_A_SENTENCE.test(line) || openInline(line)) return false
  const blocks = fencedBlocks(text)
  return blocks.every((block) => block.closed) && !insideFence(text, blocks, text.length)
}

/** The reply of one spoken turn, read aloud as it grows. */
interface ReplyTurn {
  /** The computer's models were warmed once this turn's voice ended: once is enough. */
  warmed?: boolean
  /** Messages there before sending: none of them is this turn's. */
  seen: Set<string>
  said: string
  /** The computer took the words; until then they may still wait on the phone. */
  sent: boolean
  /** True once the sent message shows in the conversation. */
  admitted: boolean
  sawWorking: boolean
  sentAt: number
  settled: boolean
  /** Its words wait for the note of what was heard before them: until they go, nothing is an answer to them. */
  waiting: boolean
  /** It plays on after the words said over it were refused. */
  resumed: boolean
  settle: ReturnType<typeof setTimeout> | null
  timeout: ReturnType<typeof setTimeout> | null
  /** The replies' text as it last changed, and the wait for more of it. */
  text: string
  line: ReturnType<typeof setTimeout> | null
  /** The text of each reply already queued to be read. */
  taken: Map<string, string>
  /** Pieces still to read. */
  queue: SpokenPiece[]
  /** Every piece given to the voice or still to read, and the sentences in them, for what was heard of the reply. */
  pieces: SpokenPiece[]
  sentences: SpokenSentence[]
  /** The sentence a piece stopped in the middle of, at a comma; the reply's next piece goes on with it. */
  unfinished: { reply: string; sentence: SpokenSentence } | null
  /** Clips given to the player so far. */
  clips: number
  /** The pause before the next clip: the one after the piece read last. */
  gapMs: number
  inFlight: boolean
  player: VoicePlayer | null
  controller: AbortController
}

function replyTurn(said: string, now: number): ReplyTurn {
  return {
    seen: new Set(), said, sent: false, admitted: false, sawWorking: false, sentAt: now, settled: false, waiting: false, resumed: false, settle: null, timeout: null, text: '', line: null,
    taken: new Map(), queue: [], pieces: [], sentences: [], unfinished: null, clips: 0, gapMs: 0, inFlight: false, player: null, controller: new AbortController(),
  }
}

export class VoiceModeController {
  private state: VoiceState
  private readonly listeners = new Set<() => void>()
  private readonly endpointer: Endpointer
  private readonly bargeIn: Endpointer
  private readonly now: () => number
  private mic: VoiceMic | null = null
  /** Stops reading the microphone. */
  private ticker: (() => void) | null = null
  private noticeTimer: ReturnType<typeof setTimeout> | null = null
  private conversation: VoiceConversation | null = null
  private transcription: AbortController | null = null
  /** The first use's model download on the computer, while voice chat starts. */
  private preparation: AbortController | null = null
  private turn: ReplyTurn | null = null
  /** Bumped on every start and exit; async work of an older session does nothing. */
  private session = 0
  /** The agent's computer refused this phone getting the agent ready (`forbidden`): not asked again until voice chat opens again. */
  private prepareRefused = false
  /** The reply paused by speech over it, until the words decide. */
  private held: ReplyTurn | null = null
  /** The turn being heard began over a reply: its words decide whether the reply plays on. */
  private verifying = false
  /** When the take recorded over the reply began. */
  private takeAt = 0
  /** When something last went on: a reply was made or spoken, or the person tapped a control. */
  private activeAt = 0
  /** When the person last stopped speaking (or tapped Send now): cues count their first pause from here. */
  private inputEndedAt = 0
  private readonly cues: VoiceCues | null
  /** The voice the computer reads with, once voice chat started. */
  private voice: readonly string[] = []
  /** The agent closes voice chat (`takeAsk`): nothing more is heard, and it ends once the reply is spoken. */
  private endAfterReply = false
  /** Replies whose voice stopped, until the agent's computer is told what was not heard of them. */
  private stopped: ReplyTurn[] = []
  /** The reply the words being transcribed cut off: it plays on if they are refused. */
  private spokenOver: ReplyTurn | null = null
  /** The computer was told that nothing more of the reply being written is read aloud. */
  private toldRest = false
  /** Notes on their way, and when words stop waiting for them. One wait at a time: words said meanwhile share it. */
  private telling: { open: number; until: number } | null = null
  /** Notes that never left the phone, as its link was down: they go once more with the next words. */
  private untold: (readonly HeardPart[])[] = []
  /** Sends the words that wait for `telling`. */
  private sendWaiting: (() => void) | null = null
  /** The latest words on their way to the computer, until it answered. */
  private sending: Promise<unknown> | null = null
  /** Sends the Stop that waits for `sending`. */
  private stopWaitingForWords: (() => void) | null = null

  constructor(private readonly deps: VoiceModeDeps) {
    this.endpointer = new Endpointer({ silenceEndMs: END_OF_TURN_MS, ...deps.endpointer })
    this.bargeIn = new Endpointer({ ...BARGE_IN, ...deps.bargeIn })
    this.now = deps.now ?? (() => Date.now())
    this.state = OFF
    this.cues = deps.cues === false
      ? null
      : new VoiceCues({
        speak: this.speak,
        createPlayer: deps.createPlayer,
        // A reply that waits for the person (an approval, a question, a missing voice) is not a wait to fill.
        genuine: () => !this.conversation?.waiting && !this.state.chooser,
        timing: deps.cues,
        now: this.now,
      })
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get = (): VoiceState => this.state

  /** Every word of voice chat is asked for at the person's own speed, or the computer's when they have none. */
  private readonly speak = (text: string, options: SpeakOptions): Promise<void> => this.deps.speech.speak(text, { ...options, speed: voiceValues().speed })

  /** The microphone's band levels, for the wave. */
  get levels() {
    return this.mic?.levels ?? null
  }

  private set(change: Partial<VoiceState>): void {
    // The quiet starts once a reply is over, however long it took.
    if (this.replying) this.activeAt = this.now()
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  /** A reply is being made or spoken, and does not wait for the person. */
  private get replying(): boolean {
    const { phase, chooser } = this.state
    return phase === 'speaking' || (phase === 'thinking' && !chooser && !this.conversation?.waiting)
  }

  private showNotice(message: string, short = message): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.set({ notice: message, shortNotice: short })
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null
      this.set({ notice: null, shortNotice: null })
    }, NOTICE_VISIBLE_MS)
  }

  /** The conversation changed: a reply started, grew or ended. */
  update(conversation: VoiceConversation): void {
    // A reply that stops to wait for the person was going on until now, and one they answered goes on from now.
    if (this.conversation && !!this.conversation.waiting !== !!conversation.waiting) this.activeAt = this.now()
    this.conversation = conversation
    this.followReply()
  }

  /**
   * Starts voice chat: makes sure the computer has both models, opens the microphone, then listens.
   * With no dictation model chosen on the computer yet, picks one as the desktop does on first use
   * (firstDictationModel) and asks only when there is none to pick.
   */
  start = async (): Promise<void> => {
    if (this.state.phase !== 'off' && this.state.phase !== 'ended' && this.state.phase !== 'error') return
    const id = ++this.session
    this.deps.unlockAudio?.()
    this.set({ ...OFF, phase: 'starting' })
    // A refusal holds for the whole voice chat, also across reconnects: opening it again asks again.
    this.prepareRefused = false
    // The voice, speed or model may have changed on the computer since: every voice chat voices its cues afresh.
    this.cues?.forget()
    try {
      const [dictation, readAloud] = await Promise.all([this.deps.speech.options('dictation'), this.deps.speech.options('readAloud')])
      if (id !== this.session) return
      // The computer loads its models while the phone gets ready, so the first turn does not wait for them. After the
      // options, which say whether the computer can warm a model without cutting off a recording on another one.
      this.warm()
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
      const { source, providerId, modelId } = readAloud.selection
      this.voice = [source, providerId ?? '', modelId, readAloud.voice ?? '']
      this.followValues()
    } catch (cause) {
      if (id === this.session) this.fail(errorMessage(cause))
      return
    }
    try {
      const mic = await this.deps.openMic(
        (error) => { if (id === this.session) this.fail(microphoneError(error)) },
        ({ settled, open }) => {
          const { phase, heard } = this.state
          if (id === this.session && ((phase === 'listening' && heard) || phase === 'transcribing')) this.set({ partial: settled + open })
        },
      )
      if (id !== this.session) {
        mic.close()
        return
      }
      this.mic = mic
    } catch (cause) {
      if (id === this.session) this.fail(microphoneError(cause))
      return
    }
    this.activeAt = this.now()
    this.ticker = steadyInterval(() => this.tick(), this.deps.tickMs ?? VOICE_TICK_MS)
    this.listen()
  }

  /**
   * Asks the computer to keep its dictation and read aloud models loaded. A warm restarts the computer's unload timer,
   * so one when voice chat opens and one when each reply is over keep them ready until five minutes after the last.
   */
  private warm(): void {
    const session = this.session
    try {
      this.deps.speech.warm?.({ current: () => session === this.session })
    } catch {
      // Best effort only.
    }
    this.prepareAgent()
  }

  /** Asks the agent's computer to get the agent ready too, at the same moments; nothing it answers changes voice chat. */
  private prepareAgent(): void {
    const { conversation, session } = this
    if (!conversation?.prepare || this.prepareRefused) return
    const current = () => session === this.session && !this.prepareRefused
    void (async () => conversation.prepare!(current))().catch((cause: unknown) => {
      if (session === this.session && (cause as { code?: unknown } | null)?.code === 'forbidden') this.prepareRefused = true
    })
  }

  /** Warms the models once `turn`'s voice ended, however often the end is noticed (a cue can hold it open). */
  private warmAfter(turn: ReplyTurn): void {
    if (turn.warmed) return
    turn.warmed = true
    this.warm()
  }

  /** Counts link-backs, so only the latest one's options lead to a warm. */
  private linkBacks = 0

  /**
   * The link to the computer came back while voice chat is open. The computer may have let its models go, and may run
   * another version of Mousse now, so what the old link said about warming dictation counts no more: the dictation
   * options are read again first, then the models are warmed. An answer that comes after voice chat ended, or after the
   * link came back once more, warms nothing; a failed read warms nothing.
   */
  linkBack = (): void => {
    if (!this.mic) return
    const session = this.session
    const asked = ++this.linkBacks
    // Only what the computer says now, not a choice: the chooser keeps its computer.
    const { speech } = this.deps
    void (async () => (speech.recheck ? speech.recheck() : speech.options('dictation')))().then(
      () => {
        if (session === this.session && asked === this.linkBacks && this.mic) this.warm()
      },
      () => undefined,
    )
  }

  /** Takes over how the person asked voice chat to speak and listen, also in the turn going on. */
  private followValues(): void {
    const { speed, endOfTurnMs, processingCues = true } = voiceValues()
    this.endpointer.silenceEndMs = endOfTurnMs ?? this.deps.endpointer?.silenceEndMs ?? END_OF_TURN_MS
    this.cues?.setVoice(JSON.stringify([...this.voice, speed ?? '']))
    if (!processingCues) {
      this.cues?.stop()
      this.cues?.stopPreparing()
    } else if (this.state.phase === 'thinking' && this.turn && !this.turn.waiting) this.awaitReply(this.turn)
  }

  /** Spoken updates fill the wait for `turn`'s reply. A reply already being voiced (it came before the send was confirmed) needs none. */
  private awaitReply(turn: ReplyTurn): void {
    if (!turn.player && !this.endAfterReply && (voiceValues().processingCues ?? true)) this.cues?.wait(this.inputEndedAt)
  }

  /**
   * Does what the agent's voice tool asks of this voice chat, kept on this phone, and answers with how it is set now.
   * Without voice chat, or when it cannot be kept, nothing is answered and the agent hears that.
   */
  takeAsk = async ({ askId, set, end }: VoiceAsk): Promise<void> => {
    const { conversation } = this
    if (!this.mic || !conversation?.voiceAnswer) return
    if (set) {
      setVoiceValues(set)
      this.followValues()
    }
    if (end) this.requestEnd()
    const { speed, processingCues = true, endOfTurnMs = END_OF_TURN_MS } = voiceValues()
    await conversation.voiceAnswer(askId, { speed: speed ?? (await this.deps.speech.options('readAloud')).speed ?? 1, processingCues, endOfTurnMs })
  }

  /** Voice chat ends once the reply is spoken. What the person is saying now still goes, and is answered first. */
  private requestEnd(): void {
    this.endAfterReply = true
    this.cues?.stop()
    this.cues?.stopPreparing()
    if (this.state.phase === 'listening') {
      if (this.state.heard) void this.endTurn()
      else this.exit()
    } else if (this.state.phase === 'speaking') this.mic?.discard()
  }

  /** The chooser for a missing model was closed with nothing chosen. */
  closeChooser = (): void => {
    if (!this.state.chooser) return
    this.activeAt = this.now()
    this.set({ chooser: null })
    if (this.state.phase === 'starting') this.exit()
    else this.listen()
  }

  /** A model was chosen in the chooser: carry on where voice chat stopped for it. */
  chosen = (): void => {
    const kind = this.state.chooser
    this.activeAt = this.now()
    this.set({ chooser: null })
    if (this.state.phase === 'starting') {
      this.set({ phase: 'off' })
      void this.start()
      return
    }
    // Cues voiced by the voice used until now would not match the one chosen.
    if (kind === 'readAloud') this.cues?.forget()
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
    const mic = this.mic
    if (!mic) return
    if (this.endAfterReply) return this.exit()
    this.held = null
    this.spokenOver = null
    this.verifying = false
    this.cues?.stop()
    // Nothing is being voiced while voice chat listens: the computer voices the cues the next wait may need.
    if (voiceValues().processingCues ?? true) this.cues?.prepare()
    this.releaseWords()
    this.stopReplyVoice()
    this.tellUnheard()
    this.transcription?.abort()
    this.transcription = null
    this.endpointer.reset()
    this.set({ phase: 'listening', heard: false, partial: '' })
    if (this.state.muted) return
    try {
      // A take recorded over the reply holds its sound: the turn starts a fresh one.
      mic.discard()
      mic.record()
    } catch (cause) {
      this.fail(microphoneError(cause))
    }
  }

  /**
   * The reply's voice is heard: the microphone records in short takes kept on the phone, so speech
   * over the reply keeps its first word.
   */
  private armBargeIn(): void {
    const mic = this.mic
    this.bargeIn.reset()
    if (!mic || this.state.muted || this.endAfterReply) return
    try {
      mic.discard()
      mic.record()
      this.takeAt = this.now()
    } catch (cause) {
      this.fail(microphoneError(cause))
    }
  }

  /** Speech started over the reply at `speechAt`: the reply pauses and the take recorded over it is sent. */
  private holdReply(speechAt: number): void {
    const turn = this.turn
    const mic = this.mic
    if (!turn || !mic) return
    turn.player?.pause()
    this.held = turn
    this.verifying = true
    this.endpointer.startSpeech(speechAt)
    this.set({ phase: 'listening', heard: true, partial: '' })
    try {
      mic.record()
      mic.commit()
    } catch (cause) {
      this.fail(microphoneError(cause))
    }
  }

  /** The speech over the paused reply was not an interruption: it plays on from where it paused. */
  private resumeHeld(): boolean {
    const turn = this.held
    this.held = null
    this.verifying = false
    if (!turn || this.turn !== turn) return false
    this.set({ phase: 'speaking', heard: false, partial: '' })
    this.armBargeIn()
    turn.player?.resume()
    return true
  }

  /** The reply's voice ended by itself (all read, or it failed): listen, unless speech over it is being heard. */
  private replyVoiceEnded(turn: ReplyTurn): void {
    if (this.turn !== turn) return
    this.warmAfter(turn)
    if (this.held !== turn) return this.listenAfterCue(turn)
    this.held = null
    this.stopReplyVoice()
  }

  /**
   * `turn` is over with nothing more to say: listen once a cue that has begun has ended, so it is not cut mid-word and its
   * sound is not heard as the person's. Nobody asked to stop, so nothing is cut short.
   */
  private listenAfterCue(turn: ReplyTurn): void {
    const { cues } = this
    if (!cues) return this.listen()
    cues.replyComing()
    cues.whenQuiet(() => { if (this.turn === turn) this.listen() })
  }

  /** Nothing went on for a long time: voice chat lets the microphone go and says why. */
  private endedByQuiet(now: number): boolean {
    if (this.replying || now - this.activeAt < (this.deps.quietEndMs ?? QUIET_END_MS)) return false
    // Someone may be talking right now: the words decide first. Noise without words does not hold it open.
    if (this.transcription || (this.state.phase === 'listening' && this.state.heard)) return false
    this.teardown()
    this.set({ ...OFF, phase: 'ended' })
    return true
  }

  private tick(): void {
    const mic = this.mic
    if (!mic) return
    const now = this.now()
    if (this.telling && now >= this.telling.until) this.stopWaiting(this.telling)
    if (this.endedByQuiet(now) || this.state.muted || this.endAfterReply) return
    const level = mic.loudness()
    if (this.state.phase === 'listening') {
      const event = this.endpointer.push(level, now)
      if (event === 'speech-start') {
        // The computer hears these words next: no cue is voiced alongside them.
        this.cues?.stopPreparing()
        mic.commit()
        this.set({ heard: true })
      }
      else if (event === 'speech-end') void this.endTurn()
      else if (event === 'no-speech') {
        // Nobody spoke: start a fresh recording so the upload stays small.
        mic.discard()
        this.listen()
      }
    } else if (this.state.phase === 'speaking') {
      if (this.bargeIn.push(level, now) === 'speech-start') this.holdReply(now - (this.deps.bargeIn?.speechStartMs ?? BARGE_IN.speechStartMs ?? 0))
      else if (!this.bargeIn.pending && now - this.takeAt >= (this.deps.heldTakeMs ?? HELD_TAKE_MS)) this.armBargeIn()
    }
  }

  /** The person finished speaking: transcribe and send what they said. */
  private async endTurn(): Promise<void> {
    const mic = this.mic
    if (!mic || this.state.phase !== 'listening') return
    const id = this.session
    const verifying = this.verifying
    // What the reply was saying, so its own voice at the start of the recording is not taken for the person's.
    const replyText = verifying && this.held ? [...this.held.taken.values()].join(' ') : ''
    this.inputEndedAt = this.now()
    const controller = new AbortController()
    this.transcription = controller
    const mine = () => id === this.session && this.transcription === controller && !controller.signal.aborted
    this.set({ phase: 'transcribing' })
    try {
      const utterance = await mic.finish()
      if (!mine()) return utterance?.cancel()
      controller.signal.addEventListener('abort', () => utterance?.cancel(), { once: true })
      let text = utterance ? (await utterance.finish()).trim() : ''
      if (!mine()) return
      this.transcription = null
      if (verifying) {
        this.verifying = false
        text = withoutEcho(text, replyText)
        const outcome = bargeInOutcome(text)
        if (outcome === 'resume') {
          if (!this.resumeHeld()) this.listen()
          return
        }
        // Real speech, or a stop phrase: the reply's voice stops for good.
        this.spokenOver = outcome === 'send' && this.held === this.turn ? this.held : null
        this.held = null
        this.stopReplyVoice()
        if (outcome === 'stop') return this.listen()
      }
      if (!text) {
        this.showNotice(NO_SPEECH_MESSAGE)
        this.listen()
        return
      }
      // The quiet starts again here, also when the reply still waits for the person.
      this.activeAt = this.now()
      await this.send(text, id)
    } catch (cause) {
      if (!mine()) return
      this.transcription = null
      // A recording the computer will not take any more says why in its own words (whose device this is changed); voice
      // chat listens for the next turn, and nothing of it is sent.
      const said = finalRecordingError(cause) ? errorMessage(cause) : `Dictation failed: ${errorMessage(cause)}`
      if (verifying && this.resumeHeld()) {
        this.showNotice(said, 'Dictation failed')
        return
      }
      if (cause instanceof SpeechError && cause.code === 'no_model') {
        this.set({ chooser: 'dictation', partial: '' })
        return
      }
      this.showNotice(said, 'Dictation failed')
      this.listen()
    }
  }

  private async send(text: string, id: number): Promise<void> {
    if (!this.conversation) return
    const mark = this.conversation.mark?.()
    const spokenOver = this.spokenOver
    this.spokenOver = null
    this.tellUnheard(true)
    this.toldRest = false
    const turn = replyTurn(text, this.now())
    this.turn = turn
    turn.waiting = this.telling !== null
    this.set({ phase: 'thinking', said: text, partial: '' })
    turn.timeout = setTimeout(() => {
      turn.timeout = null
      // The words stay in the chat and go by themselves: voice chat only stops waiting for them.
      if (this.turn !== turn || turn.sent || turn.taken.size) return
      this.showNotice(WAITING_MESSAGE)
      this.listenAfterCue(turn)
    }, this.deps.sendWaitMs ?? SEND_WAIT_MS)
    // Runs up to the conversation's own send at once, so words let go as voice chat ends still go to this conversation.
    const go = async (): Promise<boolean> => {
      const conversation = this.conversation!
      // A Stop tapped before these words were said is never for them.
      this.stopWaitingForWords?.()
      turn.waiting = false
      turn.seen = new Set(conversation.messages.map((message) => message.id))
      turn.sentAt = this.now()
      const sending = conversation.send(text, mark)
      this.sending = sending
      const settled = () => { if (this.sending === sending) this.sending = null }
      sending.then(settled, settled)
      return sending
    }
    let sent = false
    try {
      sent = await (turn.waiting ? new Promise<boolean>((resolve) => { this.sendWaiting = () => resolve(go()) }) : go())
    } catch {
      sent = false
    }
    if (id !== this.session || this.turn !== turn) return
    if (!sent) {
      this.showNotice('The message could not be sent.')
      if (!spokenOver || !this.playOn(spokenOver)) this.listen()
      return
    }
    turn.sent = true
    if (turn.timeout) clearTimeout(turn.timeout)
    this.watchAdmission(turn)
    this.awaitReply(turn)
    this.followReply()
  }

  /**
   * The words said over `older` were refused, so nothing else answers it: it is read on from the first sentence not heard
   * whole. False when nothing of it is left.
   */
  private playOn(older: ReplyTurn): boolean {
    if (older.settled && older.sentences.every(heardWhole)) return false
    const first = older.pieces.findIndex((piece) => piece.spans.some(({ sentence }) => !heardWhole(sentence)))
    const left = first < 0 ? [] : older.pieces.slice(first)
    const queue = left.map((piece, index): SpokenPiece => {
      const fresh = { ...piece, clips: [], whole: false }
      const spans = index ? piece.spans : piece.spans.slice(piece.spans.findIndex(({ sentence }) => !heardWhole(sentence)))
      if (spans.length === piece.spans.length) return fresh
      const text = spans.flatMap((span) => span.text ?? []).map((sentence) => (/[.!?…。！？]["'”’)\]]*$/.test(sentence) ? sentence : `${sentence}.`)).join(' ')
      return { ...fresh, spans, text }
    }).filter((piece) => piece.text)
    for (const { spans } of queue) for (const { sentence } of spans) sentence.heard = 0
    this.stopReplyVoice()
    const turn: ReplyTurn = {
      ...replyTurn(older.said, older.sentAt),
      seen: older.seen, sent: older.sent, admitted: older.admitted, sawWorking: older.sawWorking, taken: older.taken, unfinished: older.unfinished,
      sentences: older.sentences, resumed: true, queue, pieces: [...queue],
    }
    this.turn = turn
    this.set({ phase: 'thinking', said: older.said, partial: '' })
    this.followReply()
    this.pump()
    return true
  }

  /**
   * Tells the agent's computer what was not heard of the replies whose voice stopped, once for each. `next`: words are
   * about to be sent, and whatever the reply still writes before the agent reads them is not read aloud either.
   */
  private tellUnheard(next = false): void {
    const { conversation, stopped } = this
    this.stopped = []
    if (!conversation?.noteHeard) return
    // What never left the phone goes again as it was: the computer takes the same note only once.
    const notes = next ? this.untold.splice(0) : []
    // Only a reply still being written has more to come.
    const writing = stopped.some((turn) => !turn.settled && turn.taken.size > 0)
    const more = !this.toldRest && conversation.working && (writing || next)
    if (more) this.toldRest = true
    const parts = heardNote(stopped.flatMap((turn) => turn.sentences), more)
    if (parts.length) notes.push(parts)
    for (const note of notes) this.tell(conversation.noteHeard, note, !next)
  }

  private tell(noteHeard: NonNullable<VoiceConversation['noteHeard']>, parts: readonly HeardPart[], again: boolean): void {
    const telling = (this.telling ??= { open: 0, until: this.now() + NOTE_HEARD_WAIT_MS })
    telling.open++
    const { session } = this
    // A note that does not arrive costs only itself: the words go without it.
    void (async () => noteHeard(parts))().catch((cause: unknown) => {
      if (again && this.mic && session === this.session && (isLinkDown(cause) || isUnreachable(cause))) this.untold.push(parts)
    }).then(() => { if (--telling.open === 0) this.stopWaiting(telling) })
  }

  /** The notes arrived, or took too long: the words that waited for them go. */
  private stopWaiting(telling: { open: number; until: number }): void {
    if (this.telling !== telling) return
    this.telling = null
    this.releaseWords()
  }

  /** Words waiting for a note go now, whatever became of it. */
  private releaseWords(): void {
    const send = this.sendWaiting
    this.sendWaiting = null
    send?.()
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
      this.listenAfterCue(turn)
    }, this.deps.replyTimeoutMs ?? 20_000)
  }

  /** Queues what the reply has finished saying, and notices when it has ended. */
  private followReply(): void {
    const turn = this.turn
    const conversation = this.conversation
    if (!turn || !conversation || turn.settled || turn.waiting) return
    const anchor = findSentMessage(conversation.messages, turn.seen, turn.said)
    // Until the sent message shows, whatever runs or replies belongs to something else.
    if (anchor === null) return
    turn.admitted = true
    if (conversation.working) turn.sawWorking = true
    // Once the conversation is idle, what the replies say so far is whole: read it all now. A part that follows later
    // is read when it comes; the turn ends only once the conversation stays idle (settleTurn). So is a message written to
    // its end, unless it closed in the middle of a sentence: the next message may go on with it. Not after a guess at
    // which message was sent: it can be the answer to an earlier one.
    const replies = repliesAfter(conversation.messages, anchor.at, anchor.exact)
    const last = replies.at(-1)
    this.collect(replies, !conversation.working || (anchor.exact && last?.final === true && wholeLine(last.text)))
    const text = replies.map((reply) => reply.text).join('\n')
    if (text !== turn.text) {
      turn.text = text
      if (turn.line) clearTimeout(turn.line)
      turn.line = setTimeout(() => {
        if (this.turn === turn && !turn.settled && wholeLine(replies.at(-1)?.text ?? '')) this.collect(replies, true)
      }, this.deps.lineWholeMs ?? LINE_WHOLE_MS)
    }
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
    const replies = repliesAfter(latest.messages, anchor.at, anchor.exact)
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
      const pieces = splitSpeakParts(reply.text.slice(before.length, release.end), MAX_PIECE_BYTES)
      pieces.forEach((text, at) => {
        const last = at === pieces.length - 1
        this.take(turn, reply.id, { text, pauseMs: PAUSE_MS[last ? release.pause : 'sentence'], clips: [], whole: false }, last && release.pause === 'clause')
      })
    })
    this.pump()
  }

  /** Queues a piece of `reply`, with the sentences in it. `midway`: it stops at a comma, and the next goes on. */
  private take(turn: ReplyTurn, reply: string, piece: Omit<SpokenPiece, 'spans'>, midway: boolean): void {
    const found = spokenSentences(piece.text)
    const spans = found.map((sentence) => ({ sentence, text: sentence.text, weight: sentence.weight }))
    const { unfinished } = turn
    const [first] = spans
    if (unfinished?.reply === reply && first && unfinished.sentence.text !== null && first.sentence.text !== null) {
      // The clause read before and this one are one sentence, as the chat shows it.
      unfinished.sentence.text += ` ${first.sentence.text}`
      unfinished.sentence.weight += first.weight
      first.sentence = unfinished.sentence
      found.shift()
    }
    turn.sentences.push(...found)
    const ending = spans.at(-1)?.sentence
    turn.unfinished = midway && ending ? { reply, sentence: ending } : null
    const spoken: SpokenPiece = { ...piece, spans }
    turn.pieces.push(spoken)
    turn.queue.push(spoken)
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
        // A bot chat shows words that still wait as sent: no reply came to them yet.
        if (!turn.resumed) this.showNotice(turn.sent ? 'The reply had nothing to read aloud.' : WAITING_MESSAGE)
        this.warmAfter(turn)
        this.listenAfterCue(turn)
      }
      return
    }
    const player = turn.player ?? this.replyPlayer(turn)
    turn.inFlight = true
    // The reply is ready: no new cue starts.
    this.cues?.replyComing()
    const { signal } = turn.controller
    this.speak(piece.text, {
      onClip: (clip) => {
        if (this.turn !== turn) return
        this.cues?.noteRate(clip.rate)
        piece.clips.push({ at: turn.clips++, bytes: clip.bytes.length })
        player.push(clip, turn.gapMs)
        turn.gapMs = 0
        // The reply's sound is ready: a cue still playing gives way to it.
        if (this.cues?.audible) this.cues.yieldToReply()
      },
      signal,
    }).then(
      () => {
        if (this.turn !== turn) return
        turn.inFlight = false
        piece.whole = true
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
        this.showNotice(`Read aloud failed: ${errorMessage(cause)}`, 'Read aloud failed')
        this.replyVoiceEnded(turn)
      },
    )
  }

  /** The player for `turn`'s voice. A cue that has begun ends first: the reply is never spoken over it, nor cuts it mid-word. */
  private replyPlayer(turn: ReplyTurn): VoicePlayer {
    const player = turn.player = this.deps.createPlayer({
      playing: () => {
        if (this.turn !== turn || this.held === turn || this.state.phase === 'speaking') return
        this.cues?.stop()
        this.set({ phase: 'speaking' })
        this.armBargeIn()
      },
      done: () => this.replyVoiceEnded(turn),
      failed: (error) => {
        if (this.turn !== turn) return
        this.showNotice(errorMessage(error), 'Read aloud failed')
        this.replyVoiceEnded(turn)
      },
    })
    const cues = this.cues
    if (cues?.audible) {
      player.pause()
      cues.whenQuiet(() => { if (this.turn === turn && this.held !== turn) player.resume() })
    }
    return player
  }

  /** Stops reading the reply; the reply itself goes on in the conversation. */
  private stopReplyVoice(): void {
    const turn = this.turn
    this.turn = null
    if (!turn) return
    if (turn.settle) clearTimeout(turn.settle)
    if (turn.timeout) clearTimeout(turn.timeout)
    if (turn.line) clearTimeout(turn.line)
    turn.controller.abort()
    turn.player?.stop()
    const played = turn.player?.played?.() ?? []
    const pace = bytesPerCharacter(turn.pieces)
    for (const piece of turn.pieces) countHeard(piece, played, pace)
    this.stopped.push(turn)
  }

  /** Sends what was heard now, without waiting for the pause. */
  sendNow = (): void => {
    if (this.state.phase === 'listening' && this.state.heard) {
      // Send now is the person's choice: a paused reply stops, and every word goes.
      if (this.held) {
        this.spokenOver = this.held === this.turn ? this.held : null
        this.held = null
        this.stopReplyVoice()
      }
      this.verifying = false
      void this.endTurn()
    } else if (this.state.phase === 'speaking') this.interrupt()
  }

  /** Cuts the reply's voice short and listens; the reply goes on in the conversation. */
  interrupt = (): void => {
    if (this.state.phase === 'speaking' || this.state.phase === 'thinking' || this.state.phase === 'transcribing') this.listen()
  }

  /** Stops the reply being made, then listens. */
  stopReply = (): void => {
    if (this.state.phase !== 'thinking' && this.state.phase !== 'speaking') return
    // Words still waiting for their note were said before Stop.
    this.releaseWords()
    this.stopAfterWords()
    this.listen()
  }

  /** Stops the reply once the words said before the tap have reached the computer: a Stop ahead of them would leave them to be answered. */
  private stopAfterWords(): void {
    const { conversation, sending, session } = this
    if (!sending) return conversation?.stop()
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      if (this.stopWaitingForWords !== stop) return
      this.stopWaitingForWords = null
      clearTimeout(timer)
      // Voice chat may have ended meanwhile, and another conversation be open.
      ;(session === this.session ? this.conversation : conversation)?.stop()
    }
    this.stopWaitingForWords = stop
    timer = setTimeout(stop, STOP_WAIT_MS)
    sending.then(stop, stop)
  }

  toggleMute = (): void => {
    this.activeAt = this.now()
    const muted = !this.state.muted
    this.mic?.setMuted(muted)
    this.set({ muted })
    if (this.state.phase === 'speaking') {
      if (muted) this.mic?.discard()
      else this.armBargeIn()
      return
    }
    if (this.state.phase !== 'listening') return
    // As on the desktop, muting throws away the turn being spoken; a reply it paused plays on.
    if (muted) {
      this.mic?.discard()
      if (this.resumeHeld()) return
      this.set({ heard: false })
    } else this.listen()
  }

  private teardown(): void {
    this.session++
    // Leaving while the computer downloads its first model cancels the download there.
    this.preparation?.abort()
    this.preparation = null
    this.held = null
    this.spokenOver = null
    this.verifying = false
    this.endAfterReply = false
    this.cues?.stop()
    this.cues?.stopPreparing()
    // Words still waiting for their note go before anything here ends.
    this.releaseWords()
    this.stopReplyVoice()
    this.tellUnheard()
    this.untold = []
    this.toldRest = false
    this.telling = null
    this.transcription?.abort()
    this.transcription = null
    this.ticker?.()
    this.ticker = null
    this.mic?.close()
    this.mic = null
  }

  /** Leaves voice chat. A reply still being made goes on in the conversation. */
  exit = (): void => {
    this.teardown()
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.noticeTimer = null
    this.set(OFF)
  }
}
