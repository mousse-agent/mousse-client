// Voice chat on the phone, as on the desktop (renderer/voice/VoiceSession): a spoken conversation
// with a thread or a bot. The microphone stays open all the time. A pause sends what was said as a message; the reply is
// read aloud with the computer's voice sentence by sentence as it is written. What the person says while their words are
// written down or a reply is awaited belongs to the same turn: it joins what is not sent yet, or follows it, and a reply
// never starts over their voice. Tapping while a reply speaks cuts the voice short (the reply itself goes on). Speaking
// over it pauses the voice until the words decide (bargeIn): it plays on after noise or one stray word.
import { fencedBlocks, type FencedBlock } from '../../connection/chatOnly'
import type { HeardPart } from '../../connection/heardReply'
import type { VoiceAsk, VoiceValues } from '../../connection/voiceAsk'
import { isLinkDown, isUnreachable } from '../../connection/types'
import { OUTBOX_GIVE_UP_MS } from '../../connection/outbox'
import { SpeechError, finalRecordingError, splitSpeakParts, type ComputerSpeech, type SpeechClip, type SpeechClipPart, type SpeechKind, type SpeechSelection } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { downloadingText, firstDictationModel } from './firstModel'
import { bargeInOutcome, isListeningSound, withoutEcho } from './bargeIn'
import { bytesPerCharacter, countHeard, heardNote, heardWhole, spokenSentences, type ClipPlayed, type SpokenPiece, type SpokenSentence } from './heardReply'
import type { Utterance, VoiceMic, VoiceMicEvents } from './voiceMic'
import { microphoneError, NO_SPEECH_MESSAGE } from './useDictation'
import { FINAL_CODES, SPEAK_RETRY_DELAYS_MS } from './readAloud'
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
  /**
   * The person's message a reply answers, where the conversation says so (a bot's): it is no answer to one it was written
   * before, wherever it stands.
   */
  answers?: string
  /** A message of the person's the agent reads only once something it asked is answered: until then nothing answers it. */
  unread?: true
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
  /** How much of each clip has played, in the order they were pushed; readable after `stop` too. */
  played?(): readonly ClipPlayed[]
  /**
   * A piece of a clip as it arrives (`SpeechClipPart`), for a player that starts a clip before it is whole: the first
   * piece of a clip comes with the clip's `gapMs`. Such a player gets no `push` for a clip it had pieces of.
   */
  pushPart?(part: SpeechClipPart, gapMs?: number): void
}

export interface VoiceModeDeps {
  speech: ComputerSpeech
  /** `signal`: voice chat ended, also while the microphone is still being opened. */
  openMic(events: VoiceMicEvents, signal: AbortSignal): Promise<VoiceMic>
  /** `idle`: every clip pushed so far has played, and more may come. */
  createPlayer(events: { playing(): void; idle(): void; done(): void; failed(error: Error): void }): VoicePlayer
  now?(): number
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
  /** Voice chat ends by itself after this long with nothing going on. */
  quietEndMs?: number
  /** A reply held by a sound plays on this long after the sound ended, though its words are not written down yet. */
  heldUndecidedMs?: number
  /** A reply not heard yet waits at most this long for a sound that may only be speech (MAYBE_SPEECH_HOLD_MS). */
  maybeSpeechHoldMs?: number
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

/**
 * A reply paused by a sound waits at most this long after the sound for its words, then plays on from where it paused
 * (as on the desktop, HELD_UNDECIDED_MS): the computer can take minutes to write them down, or never answer. Words that
 * come later still stop the reply and are sent.
 */
export const HELD_UNDECIDED_MS = 10_000

/**
 * A reply not heard yet waits at most this long for a sound that may only be speech (a television, a voice in the room)
 * and that has not shown to be the person speaking. Once the sound ends it waits no more: what was said decides alone
 * once its words are written down (`decideLate`), and real words still stop the reply and are sent.
 */
export const MAYBE_SPEECH_HOLD_MS = 2_000

/** How often voice chat looks whether something it waits for took too long. */
const TICK_MS = 100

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
 * The replies to the message at `anchor`: those that say they answer it, or a message after it that was not there before
 * it was sent (`seen`); of the others, what follows it, up to the person's next message. A notice from Mousse is never
 * read; what the agent writes after it is the same reply when `pastNotices` (the message is surely the one sent), and
 * otherwise ends it.
 */
export function repliesAfter(messages: readonly VoiceMessage[], anchor: number, seen: ReadonlySet<string>, pastNotices = false): VoiceMessage[] {
  const answered = new Set(messages.slice(anchor).flatMap(({ id }, index) => (!index || !seen.has(id) ? [id] : [])))
  let over = false
  return messages.slice(anchor + 1).filter((message) => {
    if (message.mine || message.notice) {
      over ||= !message.notice || !pastNotices
      return false
    }
    return message.answers === undefined ? !over : answered.has(message.answers)
  })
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

const OPENING_CLAUSE_WORDS = 3
const OPENING_RUN_WORDS = 14
const OPENING_JOIN_AFTER = 6
const OPENING_JOIN = /^(?:and|but|or|so|because|which|that)$/i

/**
 * Where a reply's opening can be read before its first sentence ends, as on the desktop (streamingSpeaker's
 * earlyOpening), so its voice starts sooner: after three words or more that end at a comma, dash, semicolon or colon,
 * or after fourteen, cut before an "and", "but" or the like from the seventh word on. Only whole words, never inside a
 * code block, a code span, a link or bold text not yet closed, and never longer than a piece the computer takes. A
 * sentence that ends at the last word is left to speakableEnd, which reads it whole once the next word starts. `pause`
 * says whether it ends at a natural break.
 */
export function speakableOpening(text: string): { end: number; pause: boolean } | null {
  const blocks = fencedBlocks(text)
  const written = text.trimEnd().length
  let count = 0
  let joinAt: number | null = null
  // Each token is matched once, so a long one still being written costs a single pass.
  for (const match of text.matchAll(/\S+/g)) {
    const token = match[0]
    const end = match.index + token.length
    // The last word may still grow; and past a piece's size there is no opening (a character is a byte or more).
    if (end === text.length || end > MAX_PIECE_BYTES) return null
    if (end === written && /[.!?…]["'”’)\]*_]*$/.test(token)) return null
    // A spaced dash is a break, not a word.
    const word = /[\p{L}\p{N}]/u.test(token)
    if (word && count >= OPENING_JOIN_AFTER && OPENING_JOIN.test(token.replace(/[^\p{L}]/gu, ''))) joinAt ??= match.index
    if (word) count++
    const found = count >= OPENING_CLAUSE_WORDS && /[,—;:]$/.test(token) ? { end, pause: true }
      : word && count >= OPENING_RUN_WORDS ? { end: joinAt === null ? end : text.slice(0, joinAt).trimEnd().length, pause: false }
        : null
    if (found) {
      const line = text.slice(text.lastIndexOf('\n', found.end - 1) + 1, found.end)
      const fits = new TextEncoder().encode(text.slice(0, found.end)).length <= MAX_PIECE_BYTES
      if (found.end > 0 && fits && !insideFence(text, blocks, found.end) && !openInline(line)) return found
    }
    // From the fourteenth word on every word would do: one that cannot waits for the sentence's end.
    if (count >= OPENING_RUN_WORDS) return null
  }
  return null
}

/** Whether `text` ends a sentence, outside a code block, a code span, a link or bold text still being written. */
export function wholeLine(text: string): boolean {
  const whole = text.trimEnd()
  const line = whole.slice(whole.lastIndexOf('\n') + 1)
  if (!/[.!?…:。！？]["'”’)\]*_`]*$/.test(line) || NOT_A_SENTENCE.test(line) || openInline(line)) return false
  const blocks = fencedBlocks(text)
  return blocks.every((block) => block.closed) && !insideFence(text, blocks, text.length)
}

/** Something the person said, until it is sent. */
interface Said {
  utterance: Utterance
  /** What the reply it was said over had said, so its own voice in the recording is not taken for the person's; null for none. */
  over: string | null
  /** The person saw that they were heard. */
  shown: boolean
  /** Whose words these are (`VoiceConversation.mark`). */
  mark: number | undefined
  /** The words, once they are all written down. */
  text: string | null
  /** The reply there was as it was heard, which it holds until its words decide. */
  heardOver: ReplyTurn | null
  /** Its words were not written down in time (`unholdWhenLate`): they decide alone once they come. */
  late?: boolean
}

/** The person asked the replies these words were heard over to stop. */
function toldStop(said: readonly Said[]): void {
  for (const { heardOver } of said) if (heardOver) (heardOver.origin ?? heardOver).toldStop = true
}

/** Whether two turns read the same reply, one of them in place of the other (`ReplyTurn.origin`). */
function sameReply(one: ReplyTurn | null, other: ReplyTurn): boolean {
  return !!one && (one.origin ?? one) === (other.origin ?? other)
}

/** The reply of one spoken turn, read aloud as it grows. */
interface ReplyTurn {
  /** The computer's models were warmed once this turn's voice ended: once is enough. */
  warmed?: boolean
  /** How often the piece that is asked for now has failed. */
  failures: number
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
  /** The reply it plays on in place of (`playOn`): what was said over that one was said over this one. */
  origin?: ReplyTurn
  /** The person asked it to stop: it is never read on again (`playOn`). Kept on the first turn of the reply. */
  toldStop?: boolean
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
  /** Its voice is heard, not only waited for. */
  sounding: boolean
  /** All the clips given to the player have played. */
  played: boolean
  /** It waits, silent, until what the person says is decided. */
  held: boolean
  /** When it was held (`this.now()`). */
  heldAt?: number
  /**
   * It was not playing when held: nothing of it heard yet, or all of it so far heard and more to come. Taken when the
   * hold starts, as a clip arriving meanwhile changes `played` (unholdNotHeardYet).
   */
  heldQuiet?: boolean
  controller: AbortController
}

function replyTurn(said: string, now: number): ReplyTurn {
  return {
    seen: new Set(), said, sent: false, admitted: false, sawWorking: false, sentAt: now, settled: false, waiting: false, resumed: false, settle: null, timeout: null, text: '', line: null,
    taken: new Map(), queue: [], pieces: [], sentences: [], unfinished: null, clips: 0, gapMs: 0, inFlight: false, failures: 0, player: null, sounding: false, played: false, held: false, controller: new AbortController(),
  }
}

export class VoiceModeController {
  private state: VoiceState
  private readonly listeners = new Set<() => void>()
  private readonly now: () => number
  private mic: VoiceMic | null = null
  private ticker: (() => void) | null = null
  private noticeTimer: ReturnType<typeof setTimeout> | null = null
  private conversation: VoiceConversation | null = null
  /** What the person says now. */
  private speaking: Said | null = null
  /** When the person last stopped making a sound (`heard`). */
  private saidAt = 0
  /** What they said and is not sent yet, in order. */
  private unsent: Said[] = []
  /** Whether this voice chat's computer makes the waiting sound (its Settings switch); unknown from an older one. */
  private computerCues: boolean | undefined
  /** Stops the waiting sound, while there is one. */
  private quietWait: (() => void) | null = null
  /** Aborted as voice chat ends: cancels the first use's model download on the computer, and lets the microphone go. */
  private closing: AbortController | null = null
  private turn: ReplyTurn | null = null
  /** A reply's opening is read before its first sentence ends (speakableOpening): not with a provider's voice. */
  private openingEarly = true
  /** Bumped on every start and exit; async work of an older session does nothing. */
  private session = 0
  /** The agent's computer refused this phone getting the agent ready (`forbidden`): not asked again until voice chat opens again. */
  private prepareRefused = false
  /** When something last went on: a reply was made or spoken, or the person tapped a control. */
  private activeAt = 0
  /** The agent closes voice chat (`takeAsk`): nothing more is heard, and it ends once the reply is spoken. */
  private endAfterReply = false
  /** Replies whose voice stopped, until the agent's computer is told what was not heard of them. */
  private stopped: ReplyTurn[] = []
  /** The reply the words not sent yet cut off: it plays on if they are refused. */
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
    this.now = deps.now ?? (() => Date.now())
    this.state = OFF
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
    // The quiet starts once a reply is over, however long it took.
    if (this.replying) this.activeAt = this.now()
    this.state = { ...this.state, ...change }
    // Nothing is heard while a model is chosen, nor once the agent closes voice chat.
    const deaf = this.state.muted || this.endAfterReply || this.state.chooser !== null
    if (deaf) this.speaking = null
    this.mic?.setMuted(deaf)
    this.fillWait()
    for (const listener of this.listeners) listener()
  }

  /** Shows what goes on: the person speaks, their words are written down, a reply is awaited or speaks. */
  private show(change: Partial<VoiceState> = {}): void {
    if (!this.mic) return
    const { speaking, unsent, turn } = this
    const phase = speaking ? 'listening' : unsent.some(({ shown }) => shown) ? 'transcribing' : !turn ? 'listening' : turn.sounding ? 'speaking' : 'thinking'
    const words = [...unsent, ...(speaking ? [speaking] : [])].map(({ text, utterance }) => text ?? utterance.words)
    this.set({ phase, heard: speaking !== null, partial: words.filter(Boolean).join(' '), ...change })
  }

  /** Makes the quiet waiting sound from when the person has said something until the reply is heard, they speak again, or it is their turn. */
  private fillWait(): void {
    const { phase, chooser } = this.state
    const { turn } = this
    // One the person speaks over goes on, or not, once their words decide.
    const ready = turn !== null && turn.clips > 0 && !turn.played && (!turn.held || turn.sounding)
    const waits = (phase === 'transcribing' || phase === 'thinking') && !ready && !chooser && !this.conversation?.waiting &&
      !this.endAfterReply && this.processingCues
    if (waits) this.quietWait ??= this.mic?.waitingSound() ?? null
    else {
      this.quietWait?.()
      this.quietWait = null
    }
  }

  /** The waiting sound: as the person asked by voice on this phone, else as on the computer, else on. */
  private get processingCues(): boolean {
    return voiceValues().processingCues ?? this.computerCues ?? true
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
    this.fillWait()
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
    this.set({ ...OFF, phase: 'starting' })
    const { signal } = (this.closing = new AbortController())
    this.computerCues = undefined
    // A refusal holds for the whole voice chat, also across reconnects: opening it again asks again.
    this.prepareRefused = false
    try {
      const [dictation, readAloud] = await Promise.all([this.deps.speech.options('dictation'), this.deps.speech.options('readAloud')])
      if (id !== this.session) return
      // With another computer speaking, the switch is the thread's computer's: asked apart, and never waited for.
      const threadCues = this.deps.speech.threadProcessingCues?.(readAloud)
      this.computerCues = threadCues ? undefined : readAloud.processingCues
      void threadCues?.then((cues) => {
        if (id !== this.session) return
        this.computerCues = cues
        this.fillWait()
      })
      // As on the desktop, a provider's voice waits for whole sentences, so it keeps its tone across them.
      this.openingEarly = readAloud.selection?.source !== 'provider'
      // The computer loads its models while the phone gets ready, so the first turn does not wait for them. After the
      // options, which say whether the computer can warm a model without cutting off a recording on another one.
      this.warm()
      if (!dictation.selection) {
        const picked = await firstDictationModel(this.deps.speech, dictation, {
          signal,
          onDownloading: (label, state) => { if (id === this.session) this.set({ preparing: downloadingText(label, state) }) },
        })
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
      const mic = await this.deps.openMic({
        endOfTurnMs: () => voiceValues().endOfTurnMs ?? END_OF_TURN_MS,
        replyPlays: () => !!this.turn?.sounding && !this.turn.held,
        onStart: (utterance) => {
          this.speaking = this.hear(utterance, true)
          this.show()
        },
        onEnd: (utterance) => void this.heard(utterance),
        onWords: () => this.show(),
        onError: (error) => { if (id === this.session) this.fail(microphoneError(error)) },
      }, signal)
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
    this.ticker = steadyInterval(() => this.tick(), TICK_MS)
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

  /** Warms the models once `turn`'s voice ended, however often the end is noticed. */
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

  /**
   * Does what the agent's voice tool asks of this voice chat, kept on this phone, and answers with how it is set now.
   * Without voice chat, or when it cannot be kept, nothing is answered and the agent hears that.
   */
  takeAsk = async ({ askId, set, end }: VoiceAsk): Promise<void> => {
    const { conversation } = this
    if (!this.mic || !conversation?.voiceAnswer) return
    if (set) {
      setVoiceValues(set)
      this.fillWait()
    }
    if (end) this.requestEnd()
    const { speed, endOfTurnMs = END_OF_TURN_MS } = voiceValues()
    const { processingCues } = this
    await conversation.voiceAnswer(askId, { speed: speed ?? (await this.deps.speech.options('readAloud')).speed ?? 1, processingCues, endOfTurnMs })
  }

  /** Voice chat ends once the reply is spoken. What the person is saying now still goes, and is answered first. */
  private requestEnd(): void {
    this.mic?.cut()
    this.endAfterReply = true
    this.show()
    if (!this.turn && !this.unsent.length) this.exit()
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
  chosen = (selection?: SpeechSelection): void => {
    const kind = this.state.chooser
    if (kind === 'readAloud' && selection) this.openingEarly = selection.source !== 'provider'
    this.activeAt = this.now()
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

  /** No reply is awaited or spoken any more: it is the person's turn. */
  private listen(): void {
    this.releaseWords()
    this.stopReplyVoice()
    this.tellUnheard()
    if (this.saying) return this.show()
    this.spokenOver = null
    if (this.endAfterReply) this.exit()
    else this.show()
  }

  /** The person speaks, or what they said is not decided yet: no reply is heard meanwhile. */
  private get saying(): boolean {
    return this.speaking !== null || this.unsent.length > 0
  }

  /** Something the person says. A reply that speaks pauses, and one still to come waits, until the words decide. */
  private hear(utterance: Utterance, shown: boolean): Said {
    const { turn } = this
    const over = turn?.sounding && (utterance.overReply || turn.held) ? [...turn.taken.values()].join(' ') : null
    this.hold()
    return { utterance, over, shown, mark: this.conversation?.mark?.(), text: null, heardOver: turn }
  }

  private hold(): void {
    const { turn } = this
    if (!turn || turn.held) return
    turn.held = true
    turn.heldAt = this.now()
    turn.heldQuiet = !turn.sounding || turn.played
    turn.player?.pause()
  }

  /**
   * A reply not heard yet that a sound holds plays as soon as that sound ends, or after MAYBE_SPEECH_HOLD_MS of a sound
   * that may only be speech, without waiting for its words to be written down. Never while the person is speaking: it
   * does not start over them. What was said then decides alone once its words come (`decideLate`).
   */
  private unholdNotHeardYet(now: number): void {
    const { turn } = this
    if (!turn?.held || !turn.heldQuiet) return
    if (this.speaking) return
    if (this.mic?.maybeSpeech && now - (turn.heldAt ?? now) < (this.deps.maybeSpeechHoldMs ?? MAYBE_SPEECH_HOLD_MS)) return
    const late = this.unsent.splice(0)
    for (const said of late) said.late = true
    for (const said of late) if (said.text !== null) this.decideLate(said)
    if (this.turn === turn && turn.held) this.unhold(turn)
    else this.show()
  }

  /** The person said it: once the computer has written it down, the words decide. */
  private async heard(utterance: Utterance): Promise<void> {
    // One too short to have shown is only a word if the computer finds one in it.
    const said = this.speaking ?? this.hear(utterance, false)
    const { session } = this
    this.saidAt = this.now()
    this.speaking = null
    this.unsent.push(said)
    this.show()
    this.unholdNotHeardYet(this.saidAt)
    let text = ''
    try {
      text = (await utterance.text()).trim()
      if (session !== this.session) return
      if (text) this.activeAt = this.now()
      // Over a reply, or next to other words, it was only a sound.
      else if (said.shown && !this.turn && this.unsent.length === 1) this.showNotice(NO_SPEECH_MESSAGE)
    } catch (cause) {
      if (session !== this.session) return
      if (cause instanceof SpeechError && cause.code === 'no_model') this.set({ chooser: 'dictation' })
      // A recording the computer will not take any more says why in its own words (whose device this is changed); nothing
      // of it is sent.
      else this.showNotice(finalRecordingError(cause) ? errorMessage(cause) : `Dictation failed: ${errorMessage(cause)}`, 'Dictation failed')
    }
    said.text = text
    if (said.late) this.decideLate(said)
    else this.decide()
  }

  /**
   * Once the person says nothing more and all of it is written down: it is sent as one message, or the reply it was said
   * over goes on.
   */
  private decide(): void {
    if (this.speaking || this.mic?.maybeSpeech || this.unsent.some(({ text }) => text === null)) return this.show()
    const { turn } = this
    const said = this.unsent.splice(0)
    const text = said.map(({ text, over }) => (over === null ? text! : withoutEcho(text!, over))).filter(Boolean).join(' ')
    const outcome = said.every(({ over }) => over !== null) ? bargeInOutcome(text)
      : (turn ? isListeningSound(text) : !text) ? 'resume' : 'send'
    if (outcome === 'send') {
      // The words go as those of whoever held the phone when the first of them were said.
      this.spokenOver ??= turn
      this.releaseWords()
      this.stopReplyVoice()
      void this.send(text, said[0].mark)
      return
    }
    if (outcome === 'stop') toldStop(said)
    if (turn && (outcome === 'resume' || !said.some(({ heardOver }) => sameReply(heardOver, turn)))) {
      // Noise plays the reply on; so does a stop said over an older reply, gone already. Already playing on when its words
      // came late: a pause for another reason (a call) is not this one's to end.
      if (turn.held) this.unhold(turn)
      else this.show()
    } else this.listen()
  }

  /** The reply a sound paused plays on from where it paused. */
  private unhold(turn: ReplyTurn): void {
    turn.held = false
    this.show()
    turn.player?.resume()
  }

  /**
   * Words not written down a while after the person's last sound no longer hold anything: a reply they held plays on from
   * where it paused, and they decide alone once they come (`decideLate`). Never while the person may still be speaking.
   */
  private unholdWhenLate(now: number): void {
    const { turn } = this
    if (this.speaking || this.mic?.maybeSpeech) return
    if (!turn?.held && !this.unsent.some(({ text }) => text === null)) return
    if (now - this.saidAt < (this.deps.heldUndecidedMs ?? HELD_UNDECIDED_MS)) return
    // Each thing said decides alone, now or once its words come: nothing waits for words that may never come.
    const late = this.unsent.splice(0)
    for (const said of late) said.late = true
    for (const said of late) if (said.text !== null) this.decideLate(said)
    if (turn && this.turn === turn && turn.held) this.unhold(turn)
    else this.show()
  }

  /**
   * Words that came after the cutoff. Real ones still stop the voice and are sent; a stop phrase alone stops the reply it
   * was said over, never a later one; noise, or one stray word over a reply that spoke, changes nothing.
   */
  private decideLate(said: Said): void {
    // As `decide` would have: over a reply that spoke, by `bargeInOutcome`; otherwise only noise and an "okay" are nothing.
    const text = said.over === null ? said.text! : withoutEcho(said.text!, said.over)
    const outcome = said.over !== null ? bargeInOutcome(text) : (said.heardOver ? isListeningSound(text) : !text) ? 'resume' : 'send'
    if (outcome === 'resume') return this.show()
    if (outcome === 'stop') {
      toldStop([said])
      if (this.turn && sameReply(said.heardOver, this.turn)) this.listen()
      return
    }
    this.spokenOver ??= this.turn
    this.releaseWords()
    this.stopReplyVoice()
    void this.send(text, said.mark)
    // The person speaks again meanwhile: what they say now decides before the answer to these words is heard.
    if (this.saying) this.hold()
  }

  /** The reply's voice ended by itself: all of it is read, or it failed. */
  private replyVoiceEnded(turn: ReplyTurn): void {
    if (this.turn !== turn) return
    this.warmAfter(turn)
    this.listen()
  }

  /** Nothing went on for a long time: voice chat lets the microphone go and says why. */
  private endedByQuiet(now: number): boolean {
    // Someone may be talking right now: the words decide first.
    if (this.replying || this.saying || now - this.activeAt < (this.deps.quietEndMs ?? QUIET_END_MS)) return false
    this.teardown()
    this.set({ ...OFF, phase: 'ended' })
    return true
  }

  private tick(): void {
    const now = this.now()
    if (this.telling && now >= this.telling.until) this.stopWaiting(this.telling)
    if (this.endedByQuiet(now)) return
    this.unholdNotHeardYet(now)
    this.unholdWhenLate(now)
  }

  private async send(text: string, mark: number | undefined): Promise<void> {
    if (!this.conversation) return
    const { session } = this
    const spokenOver = this.spokenOver
    this.spokenOver = null
    this.tellUnheard(true)
    this.toldRest = false
    const turn = replyTurn(text, this.now())
    this.turn = turn
    turn.waiting = this.telling !== null
    this.show({ said: text })
    turn.timeout = setTimeout(() => {
      turn.timeout = null
      // The words stay in the chat and go by themselves: voice chat only stops waiting for them.
      if (this.turn !== turn || turn.sent || turn.taken.size) return
      this.showNotice(WAITING_MESSAGE)
      this.listen()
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
    if (session !== this.session || this.turn !== turn) return
    if (!sent) {
      this.showNotice('The message could not be sent.')
      if (!spokenOver || !this.playOn(spokenOver)) this.listen()
      return
    }
    turn.sent = true
    if (turn.timeout) clearTimeout(turn.timeout)
    this.watchAdmission(turn)
    this.followReply()
  }

  /**
   * The words said over `older` were refused, so nothing else answers it: it is read on from the first sentence not heard
   * whole. False when nothing of it is left.
   */
  private playOn(older: ReplyTurn): boolean {
    if ((older.origin ?? older).toldStop || (older.settled && older.sentences.every(heardWhole))) return false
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
      sentences: older.sentences, resumed: true, queue, pieces: [...queue], held: this.saying, heldAt: this.now(), heldQuiet: true, origin: older.origin ?? older,
    }
    this.turn = turn
    this.show({ said: older.said })
    this.followReply()
    this.pump()
    return true
  }

  /**
   * Tells the agent's computer what was not heard of the replies whose voice stopped, once for each. `next`: words are
   * about to be sent, and whatever the reply still writes before the agent reads them is not read aloud either, nor one
   * that ended just now and has not come here yet.
   */
  private tellUnheard(next = false): void {
    const { conversation, stopped } = this
    this.stopped = []
    if (!conversation?.noteHeard) return
    // What never left the phone goes again as it was: the computer takes the same note only once.
    const notes = next ? this.untold.splice(0) : []
    // Only a reply still being written has more to come.
    const writing = stopped.some((turn) => !turn.settled && turn.taken.size > 0)
    const coming = next && stopped.some((turn) => turn.sawWorking && !turn.settled && !turn.taken.size)
    const more = !this.toldRest && ((conversation.working && (writing || next)) || coming)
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
      this.listen()
    }, this.deps.replyTimeoutMs ?? 20_000)
  }

  /** Queues what the reply has finished saying, and notices when it has ended. */
  private followReply(): void {
    const turn = this.turn
    const conversation = this.conversation
    if (!turn || !conversation || turn.settled || turn.waiting) return
    const answer = this.answerTo(turn, conversation)
    if (!answer) return
    if (conversation.working) turn.sawWorking = true
    // Once the conversation is idle, what the replies say so far is whole: read it all now. A part that follows later
    // is read when it comes; the turn ends only once the conversation stays idle (settleTurn). So is a message written to
    // its end, unless it closed in the middle of a sentence: the next message may go on with it. Not after a guess at
    // which message was sent: it can be the answer to an earlier one.
    const { replies, exact } = answer
    const last = replies.at(-1)
    this.collect(replies, !conversation.working || (exact && last?.final === true && wholeLine(last.text)))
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

  /**
   * What answers the words of `turn` so far. Null until they show in the conversation and the agent may read them: what
   * runs or replies until then belongs to something else.
   */
  private answerTo(turn: ReplyTurn, { messages }: VoiceConversation): { replies: VoiceMessage[]; exact: boolean } | null {
    const sent = findSentMessage(messages, turn.seen, turn.said)
    if (!sent) return null
    turn.admitted = true
    const { id, unread } = messages[sent.at]
    if (unread) {
      for (const other of messages) if (other.id !== id) turn.seen.add(other.id)
      return null
    }
    return { replies: repliesAfter(messages, sent.at, turn.seen, sent.exact), exact: sent.exact }
  }

  private settleTurn(turn: ReplyTurn): void {
    turn.settle = null
    const latest = this.conversation
    if (this.turn !== turn || !latest || latest.working) return
    const replies = this.answerTo(turn, latest)?.replies
    if (!replies) return
    // A bot's reply can come a moment after it goes idle, with the next page of its chat: wait a little for it, and while
    // words it has not begun to answer stand behind something it asked.
    const left = (this.deps.emptyGraceMs ?? 5000) - (this.now() - turn.sentAt)
    if (!replies.some((reply) => reply.text.trim()) && !turn.taken.size && (left > 0 || (latest.waiting && !turn.sawWorking))) {
      turn.settle = setTimeout(() => this.settleTurn(turn), left > 0 ? Math.min(left, 1000) : 1000)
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
      const opening = !release && !before && this.openingEarly ? speakableOpening(reply.text) : null
      if (opening) {
        // Its voice starts before the first sentence ends; the next piece goes on with that sentence at once, as on the
        // desktop (an opening "continues").
        turn.taken.set(reply.id, reply.text.slice(0, opening.end))
        this.take(turn, reply.id, { text: reply.text.slice(0, opening.end).trim(), pauseMs: 0, clips: [], whole: false }, true)
        return
      }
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
      if (!turn.settled) {
        // All it said so far is heard, and it works on: it is waited for again.
        if (turn.played && turn.sounding && this.conversation?.working) {
          turn.sounding = false
          this.show()
        }
        return
      }
      if (turn.player) turn.player.end()
      else {
        // A bot chat shows words that still wait as sent: no reply came to them yet.
        if (!turn.resumed) this.showNotice(turn.sent ? 'The reply had nothing to read aloud.' : WAITING_MESSAGE)
        this.warmAfter(turn)
        this.listen()
      }
      return
    }
    const player = turn.player ?? this.replyPlayer(turn)
    turn.inFlight = true
    const { signal } = turn.controller
    // A player that plays a clip as it arrives gets its pieces; the clip is counted from its first piece, so one cut off
    // before its last piece still counts for what was heard of it.
    const streamed = new Map<number, { at: number; bytes: number }>()
    const toPlayer = (give: (gapMs: number) => void) => {
      // The person may be about to speak: it is not started over their first word.
      if ((!turn.sounding || turn.played) && this.mic?.maybeSpeech) this.hold()
      turn.played = false
      give(turn.gapMs)
      turn.gapMs = 0
      this.fillWait()
    }
    const pushPart = player.pushPart?.bind(player)
    this.deps.speech.speak(piece.text, {
      speed: voiceValues().speed,
      ...(pushPart ? {
        onClipPart: (part: SpeechClipPart) => {
          if (this.turn !== turn) return
          const counted = streamed.get(part.index)
          if (counted) {
            counted.bytes += part.bytes.length
            return pushPart(part)
          }
          const entry = { at: turn.clips++, bytes: part.bytes.length }
          streamed.set(part.index, entry)
          piece.clips.push(entry)
          toPlayer((gapMs) => pushPart(part, gapMs))
        },
      } : {}),
      onClip: (clip) => {
        if (this.turn !== turn) return
        const counted = streamed.get(clip.index)
        if (counted) {
          counted.bytes = clip.bytes.length
          return
        }
        piece.clips.push({ at: turn.clips++, bytes: clip.bytes.length })
        toPlayer((gapMs) => player.push(clip, gapMs))
      },
      signal,
    }).then(
      () => {
        if (this.turn !== turn) return
        turn.inFlight = false
        turn.failures = 0
        piece.whole = true
        // A piece that gave no audio leaves the pause before it in place.
        // A faster voice pauses less, as on the desktop.
        turn.gapMs = Math.max(turn.gapMs, piece.pauseMs / Math.max(1, voiceValues().speed ?? 1))
        this.pump()
      },
      (cause: unknown) => {
        if (this.turn !== turn || signal.aborted) return
        // Asked for again only while the player was given nothing of it: each try may come from another voice, which cuts the
        // text another way.
        const final = piece.clips.length || (cause instanceof SpeechError && FINAL_CODES.has(cause.code))
        const wait = final ? undefined : SPEAK_RETRY_DELAYS_MS[turn.failures++]
        if (wait !== undefined) {
          setTimeout(() => {
            if (this.turn !== turn) return
            turn.inFlight = false
            turn.queue.unshift(piece)
            this.pump()
          }, wait)
          return
        }
        turn.inFlight = false
        if (cause instanceof SpeechError && cause.code === 'no_model') {
          turn.queue.unshift(piece)
          this.set({ chooser: 'readAloud' })
          this.decide()
          return
        }
        this.showNotice(`Read aloud failed: ${errorMessage(cause)}`, 'Read aloud failed')
        this.replyVoiceEnded(turn)
      },
    )
  }

  private replyPlayer(turn: ReplyTurn): VoicePlayer {
    const player = turn.player = this.deps.createPlayer({
      playing: () => {
        if (this.turn !== turn || turn.held || turn.sounding) return
        turn.sounding = true
        this.show()
      },
      idle: () => {
        if (this.turn !== turn) return
        turn.played = true
        this.pump()
      },
      done: () => this.replyVoiceEnded(turn),
      failed: (error) => {
        if (this.turn !== turn) return
        this.showNotice(errorMessage(error), 'Read aloud failed')
        this.replyVoiceEnded(turn)
      },
    })
    if (turn.held) player.pause()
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
    if (!this.speaking) return
    // Send now is the person's choice: a paused reply stops, and every word goes.
    this.spokenOver ??= this.turn
    this.stopReplyVoice()
    for (const said of [...this.unsent, this.speaking]) {
      said.over = null
      said.heardOver = null
    }
    this.mic?.cut()
  }

  /** Cuts the reply's voice short and listens; the reply goes on in the conversation. */
  interrupt = (): void => {
    if (this.turn) this.listen()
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
    // Muting throws away what is being said; a reply it paused plays on.
    this.set({ muted: !this.state.muted })
    this.decide()
  }

  private teardown(): void {
    this.session++
    this.closing?.abort()
    this.closing = null
    this.speaking = null
    for (const { utterance } of this.unsent.splice(0)) utterance.cancel()
    this.spokenOver = null
    this.endAfterReply = false
    // Words still waiting for their note go before anything here ends.
    this.releaseWords()
    this.stopReplyVoice()
    this.tellUnheard()
    this.untold = []
    this.toldRest = false
    this.telling = null
    this.quietWait?.()
    this.quietWait = null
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
