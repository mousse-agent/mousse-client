import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { ChatMode, ComposerCommand, ComposerSkill, ImageAttachment } from '../../connection/types'
import { AlertTriangle, ArrowUp, AudioWave, Bot, Camera, Check, Clock, FileText, Image, Info, Keyboard, Loader2, Lock, MessageSquare, Mic, Paperclip, Plus, Smile, Sparkles, Stop, X } from './icons'
import { IMAGE_ONLY_TEXT } from '../../connection/timelineItems'
import type { ComputerSpeech } from '../../connection/speech'
import { useDictation } from '../speech/useDictation'
import { insertTranscript } from '../speech/insertTranscript'
import { DictationError, DictationRecorder, DictationText } from '../speech/DictationParts'
import { SpeechModelSheet } from '../speech/SpeechModelSheet'
import { useFinePointer } from '../hooks/useMediaQuery'
import { COMPOSER_HANDOVER_EVENT, COMPOSER_RETURN_EVENT, handoverOf, handoverOfComputer, holdUnsent, loadBotTokens, loadDraft, recoverUnsent, releaseUnsent, returnToComposer, loadDraftSending, loadDraftSkill, loadRecentCommands, rememberCommand, saveBotTokens, saveDraft, saveDraftSending, saveDraftSkill, type ReturnedWords, type SendMode } from '../lib/composerPrefs'
import { forgetDraftOrigin, keptWithDraft, loadDraftAttachments, saveDraftAttachments } from '../lib/draftAttachments'
import { botMention, caretOffChip, expandBotTokens, likeliestNames, mentionQuery, namedBots, nameQuery, nameThreadLinks, nameTyped, remapBotTokens, replaceRange, skillSlashQuery, taggableBots, THREAD_CHIP_HEAD, visibleLength, wholeName, withoutCutThreads, withThreadLinks, type BotToken, type Nameable, type TaggableBot } from '../lib/composerText'
import { EmojiPanel } from './EmojiPanel'
import { useKeyboardOpen } from '../hooks/useVisualViewport'
import { useBackHandler } from '../state/router'
import { MAX_IMAGES, readImage, type PendingImage } from '../lib/images'
import { openDraftFile } from '../lib/openDraftFile'
import { pendingFile, releaseFile, sendableName, type PendingFile } from '../lib/pendingFiles'
import { videoPreviewOf } from '../lib/videoPreview'
import { isThreadVideoName, threadFileExtension, THREAD_FILES_MAX, THREAD_FILES_MAX_BYTES, type FileRefusal, type ThreadFilesSupport } from '../../connection/threadFiles'
import { AttachmentTile } from './AttachmentTile'
import { ImageGalleryContext, ImageLightbox, type GalleryImage } from '../timeline/ImageLightbox'
import { useDraftLink } from '../links/LinkPreview'
import { LinkOrigin, LinksContext } from '../links/MousseLinks'
import { withoutLinkPreviews } from '../../connection/linkPreview'
import { HugeiconsIcon } from '@hugeicons/react'
import Video01Icon from '@hugeicons/core-free-icons/Video01Icon'
import { Sheet } from './Sheet'
import { keepCapturedPhoto, nativePhotoSources, photoCancelled, pickPhotos, releaseCameraFiles, takePhoto } from '../lib/nativePhotos'
import { ListRow } from './primitives'
import { SkillSheet } from './ComposerSheets'
import { ComposerQuoteStrip, useComposerQuotes } from './ComposerQuotes'
import { appendSharedText, withAddedText, COMPOSER_SHARE_EVENT, handToComposer, loadSharedFile, readyingText, SharedFileError, sharedLoadNote, specificType, takeHandoff, typeByName, type SharedFile } from '../lib/sharedItems'
import { draftWithQuotes, expandQuotes, quoteSourcesOf, quotesOfMessage, registerQuote, saveDraftQuotes, type ComposerQuote } from '../lib/composerQuotes'
import { pastedSecretReplacement, pastedSecretShape, pastedSecretValue, withoutPastedSecret } from '../lib/secretShapes'
import { rememberSendAsIs, sentAsIs, type KeySaveResult } from '../lib/keyHint'
import { SECRET_NOT_SAVED, withoutSecret } from '../../connection/secretRequests'

/** How long a closing emoji panel waits for the soft keyboard to take its place before it goes anyway. */
const KEYBOARD_WAIT_MS = 600

/** What the computer's composer offers; without it the composer is a plain text box. */
export interface ComposerControls {
  skills: ComposerSkill[]
  commands: ComposerCommand[]
}

export interface SendExtras {
  mode?: ChatMode
  images?: ImageAttachment[]
  /** Files sent as they are: a bot chat's files, or a thread's videos and documents. */
  files?: File[]
  /** A thread's message with attachments, sent with the send setting on Steer while a reply runs: it goes into that reply. */
  steer?: boolean
  /** What the composer read of each of `files` (a video's poster and length), in the same order, for the chat's tiles. */
  fileDetails?: Array<{ poster?: string; durationMs?: number }>
  /** With `botPicks`: the ids of those picked whom the text still names. */
  mentions?: string[]
  /** Its quotes, when where one is from is known: what the agent or bot is told of it (`quoteSourcesOf`). */
  quotes?: readonly ComposerQuote[]
}

/** What a send answers: sent, not sent (the draft comes back), or not sent because the computer refused one file. */
export type SendResult = boolean | { refused: FileRefusal } | { uncertain: true }

/**
 * A thread's attachments beside its pictures: videos and any other file, which go to the computer as they are. The
 * type decides only how each shows; what the computer takes (`support`) decides what may be added.
 */
export interface ComposerThreadFiles {
  /** What the computer takes; undefined while it is being read (picking works, and sending checks again). */
  support?: ThreadFilesSupport
  /** The computer's name, for "Update Mousse on <name>". */
  computerName?: string
}

/** A note inside the composer's field: a limit reached, or a file not added or not sent, until × or the next pick. */
interface ComposerNote {
  tone: 'danger' | 'info'
  parts: Array<{ text: string; strong?: boolean }>
}

const plainNote = (text: string): ComposerNote => ({ tone: 'danger', parts: [{ text }] })
const plainInfo = (text: string): ComposerNote => ({ tone: 'info', parts: [{ text }] })
const noteText = (note: ComposerNote) => note.parts.map((part) => part.text).join('')

/** A shared file not read yet, for the limits: its name, type and the size the sharing app gave (1 byte if unknown). */
function sharedStandIn(item: SharedFile): File {
  // No type from the share (its lookup did not finish, and the share named none): the name's, so a picture still
  // counts as one; the read tells the real type.
  const kind = /^[a-z]+\/\*$/i.test(item.mimeType.trim()) ? item.mimeType.trim().toLowerCase() : ''
  const file = new File([], item.name, { type: specificType(item.mimeType) || typeByName(item.name) || kind })
  Object.defineProperty(file, 'size', { value: item.size >= 0 ? item.size : 1 })
  return file
}

const megabytes = (bytes: number) => bytes / 1024 / 1024
const mbText = (bytes: number) =>
  megabytes(bytes) >= 1024
    ? `${Number.isInteger(megabytes(bytes) / 1024) ? megabytes(bytes) / 1024 : (megabytes(bytes) / 1024).toFixed(1)} GB`
    : `${megabytes(bytes) >= 10 ? Math.round(megabytes(bytes)) : megabytes(bytes).toFixed(1)} MB`

/** A thread's message with files as it was sent: everything the box held. */
interface SentDraft {
  text: string
  quotes: ComposerQuote[]
  tokens: BotToken[]
  skill?: ComposerSkill
  images: PendingImage[]
  files: PendingFile[]
}

/** A message that came back while the box held new words: offered with Restore. */
interface Unsent {
  draft: SentDraft
  refused?: FileRefusal
  uncertain?: true
}

/** A short line naming a message that was not sent: its first words, else its first attachment. */
function unsentPreview(message: SentDraft): string {
  const words = message.text.trim().split('\n')[0]!.trim()
  if (words) return words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words
  return message.files[0]?.name ?? message.images[0]?.name ?? 'a message'
}

/**
 * A thread's message with files on its way, by draft key, until the computer answers: the draft as sent, and how its
 * send ends. Meanwhile the draft stays saved as it was sent (the box's own saves wait), so a composer that opens after
 * an app restart finds it there, marked as sent (`saveDraftSending`); one that opens before the answer starts empty and
 * takes the outcome from here. Taken by the computer, the saved draft is cleared; not taken, the message waits here
 * for a composer of that draft to put it back. `handover`: its computer's `handoverOf` when it was sent; once the phone
 * changed hands the message is the last person's, and no composer takes it (`sendingOf`).
 */
const sendingDrafts = new Map<string, { draft: SentDraft; outcome: Promise<SendResult>; handover: number }>()

/** The draft's message with files on its way, or not taken, unless its computer's phone changed hands since. */
function sendingOf(key: string) {
  const entry = sendingDrafts.get(key)
  if (entry?.handover === handoverOf(key)) return entry
  if (!entry) return undefined
  sendingDrafts.delete(key)
  entry.draft.files.forEach(releaseFile)
  return undefined
}

/** Clears a draft's saved words, quotes, bots, skill and attachments: its message was taken. */
function clearSavedDraft(key: string): void {
  saveDraft(key, '')
  saveBotTokens(key, [])
  saveDraftQuotes(key, [])
  saveDraftSkill(key, undefined)
  saveDraftSending(key, false)
  void saveDraftAttachments(key, { images: [], files: [] })
}

/** Forgets the messages on their way, as an app restart does; tests start clean. */
export function resetSendingDrafts(): void {
  sendingDrafts.clear()
}

const sendFailed = (result: SendResult): result is Exclude<SendResult, true> => result !== true
const refusalOf = (result: SendResult) => (typeof result === 'object' && 'refused' in result ? result.refused : undefined)
const isUncertain = (result: SendResult) => typeof result === 'object' && 'uncertain' in result

/** The note for a message whose outcome is not known. */
const UNCERTAIN_NOTE: ComposerNote = { tone: 'info', parts: [{ text: 'This message may have been sent.', strong: true }, { text: ' Check the chat before you send it again.' }] }

/** A composer that sends files of any type as they are (a bot chat), rather than images read for an agent. */
export interface ComposerFiles {
  /** Files per message. */
  max: number
  /** Why a file can't be sent (too large, a type the computer refuses), or undefined when it can. */
  refusal?(file: File): string | undefined
}

/**
 * Files whose owner keeps and sends them itself (a Group's channel): the box only picks them, shows `tiles` over the
 * words, and counts them as something to send. Without `onPick` no more can be added.
 */
export interface ComposerAttach {
  count: number
  tiles: ReactNode
  onPick?(files: File[]): void
}

/** The computer words were dictated on, and its handover count as the recording began (`handoverOfComputer`). */
export interface DictationMark {
  nodeId: string
  at: number
}

/** Whether the phone changed hands on the computer of a mark since. */
export const handedOverSince = (mark: DictationMark): boolean => handoverOfComputer(mark.nodeId) !== mark.at

export interface ComposerProps {
  /** A turn is running: an empty composer's button stops it; a message is queued instead of sent. */
  active: boolean
  disabled?: boolean
  /** False while nothing can go (a Group channel read-only for now): the box still takes words, and Send waits. */
  sendable?: boolean
  placeholder?: string
  /** It holds the words of a message that stands already: its button saves them. */
  saves?: boolean
  /** The message being replied to, at the top of the box (a bot's chat, which replies to a message by its id). */
  replying?: ReactNode
  /** Keeps the unsent text across visits (per thread). */
  draftKey?: string
  /** The computer a bot's draft is written for, saved beside it with what it keeps (`ensureDraftOrigin`): its key names none. */
  draftOrigin?: string
  /**
   * Replaces the text, for example when a queued message is moved back for editing; `append` adds it after the text
   * instead, once, or in the place of `last` while that is unchanged there. `focus: false`: the keyboard stays as it is.
   */
  prefill?: { text: string; key: number; append?: boolean; last?: string; focus?: false }
  controls?: ComposerControls
  /** The computer's speech models: an empty composer's button records and types the transcript. */
  speech?: ComputerSpeech
  onSend(text: string, extras: SendExtras): Promise<SendResult> | SendResult
  /** Starts voice chat: shown in send's place while the composer is empty and no reply runs, as on the desktop. */
  onVoiceChat?(): void
  onStop(): void
  /** `/steer <text>`: guidance for the running turn. */
  onSteer?(text: string, extras?: Pick<SendExtras, 'quotes'>): Promise<boolean> | boolean
  /** `/new [title]`: a new thread. */
  onNewThread?(title: string): void
  /**
   * The commands this screen runs itself (`threadCommands.ts`): none of them is ever sent as text. Each goes alone: a
   * picture, file, quote or skill stays in the box. Answers `false` when it did not run, and the words come back; or a
   * line to show in the box. `offered`: those the list above the box shows, all without it.
   */
  ownCommands?: { list: readonly ComposerCommand[]; offered?: readonly ComposerCommand[]; run(name: string, args: string): Promise<boolean | { note: string }> }
  /**
   * Where send puts a message while a reply runs: Queue or Steer, the app's choice in Settings. A hardware keyboard's
   * Ctrl+Enter (Cmd+Enter) sends the other way. Without it a message written during a run is queued.
   */
  sendMode?: SendMode
  /** Extra slash commands when `controls` is absent (for example, a bot chat's `/stop`, `/status`, `/pause`). */
  slashCommands?: ComposerCommand[]
  /**
   * Files of any type, sent as they are: attach sits left of the microphone, and each file shows as a chip (a thumbnail
   * for an image) until it is sent or removed. Without it, the controls' footer attaches images only.
   */
  files?: ComposerFiles
  /** Files that go up while the words are written (a Group's channel): a plus takes attach's place. */
  attach?: ComposerAttach
  /**
   * A thread's videos and any other files beside its pictures: Attach offers Camera (photo or video), Photos (pictures
   * and videos) and Files (any type), within the computer's limits. Without it the controls attach pictures only.
   */
  threadFiles?: ComposerThreadFiles
  /** Other bots an `@` word can tag (a bot chat): a pick shows as `@Name` and goes as the desktop's bot tag. */
  taggableBots?: readonly TaggableBot[]
  /**
   * Those picked go as ids beside the words, which stay as typed (a Group's message, with `names`). `initial` and
   * `onChange`: the picks of a draft its screen keeps itself, by where they stand in that text (`onTextChange`), its
   * quotes included.
   */
  botPicks?: { initial?: readonly BotToken[]; onChange(tokens: BotToken[]): void }
  /** Whom a Group's message can name: `@` lists them, in place of bots to tag. */
  names?: ComposerNames
  /** Without `draftKey`: the draft the box opens with, which its screen keeps itself. Quotes it starts with show above the box. */
  initialText?: string
  /** The draft as it changes, for a screen that keeps it itself: its quotes, then the words (`draftWithQuotes`). */
  onTextChange?(text: string): void
  /**
   * Without `draftKey` (a Group channel's box): the computer dictation goes to now. Each recording keeps the computer it
   * was made on, with Retry: once that computer's phone changes hands it goes, and its text with it (`discard()`).
   */
  dictationComputer?: string
  /** Dictated words went into the box: the computer they were dictated on, for a draft its screen keeps itself. */
  onDictated?(mark: DictationMark): void
  /** The draft's length in visible characters as it changes, for an empty thread's welcome mark. */
  onDraftLength?(length: number): void
  /**
   * One row, as the phone app's composer (a thread's and a bot chat's): the field with emoji, attach and the microphone,
   * and send beside it. A thread's model button is in its title bar.
   */
  oneRow?: boolean
  /** Something else stands in the box's place (an approval): the box is kept as it is, out of sight and out of reach. */
  away?: boolean
  /** While `away`, the box was given something to show: words or a file from elsewhere in the app, a note, or a quote to reply to. */
  onWanted?(why: 'reply' | 'shown'): void
  /** A button of the screen's own in the row, before attach and the microphone (a Group channel's lock). */
  accessory?: ReactNode
  /** Kept true while taking the box away would interrupt the person: recording, choosing emoji or files, or a note to read. */
  inUse?: { current: boolean }
  /** "Looks like a key." under the box when the draft holds a key or token. */
  keyHint?: ComposerKeyHint
}

/** What the key hint needs: the chat Send as is is remembered for, and Save as secret where the computer offers it. */
export interface ComposerKeyHint {
  /** This chat on this computer (`threadKeyChat`, `botKeyChat`, `groupKeyChat`). */
  chat: string
  /** Keeps the key (as pasted) as a secret; without it the hint offers Send as is only. Never rejects with the value in its words. */
  save?(value: string, name: string): Promise<KeySaveResult>
  /** Other people read this chat (a Group), so there is nowhere private to keep a key: the hint says who could use it, and offers to take it out. */
  shared?: boolean
}

/** Whom a message box can name. The same object for as long as it is about the same names. */
export interface ComposerNames {
  /** In the order the list has them. Asked as it opens, so a message that comes meanwhile moves no row. */
  all(): readonly Nameable[]
  /** How the box marks somebody picked. Missing for one who can't be named there. */
  look(id: string): { face?: ReactNode; style?: CSSProperties } | undefined
  /** Who could be added, after all others. */
  toAdd?: readonly Nameable[]
  /** Somebody who was added from this box and can be named now, in place of the `words` at `start`. `named`: the box did, or those are gone. */
  arrived?: { id: string; name: string; start: number; words: string; named(): void }
  /** Whoever is named becomes a reader, and the readers are said over the box first. So nobody is named as it is sent. */
  readersFollow?: true
}

/** Around a face over the text: without it, Chrome 124 may end a line there, where the text box itself does not. */
const NO_BREAK = '\u2060'

/** One row of the list above the composer. */
type Suggestion =
  | { kind: 'command'; key: string; section?: string; command: ComposerCommand }
  | { kind: 'skill'; key: string; section?: string; skill: ComposerSkill }
  | { kind: 'bot'; key: string; section?: string; bot: Nameable }

/** Skills an `@` word shows next to bots and files. */
const MENTION_SKILLS = 5

const MAX_HEIGHT = 168

/** Lets the soft keyboard show for the box again, after focus came back without it. */
function allowKeyboard(element: HTMLTextAreaElement): void {
  if (element.getAttribute('inputmode') === 'none') element.removeAttribute('inputmode')
}

/** Grows the text box to its text, up to MAX_HEIGHT. */
/** Where dictated words go in the text, with the text it was taken from. */
/**
 * Where dictated words go in the text, with the text it was taken from. `kept`: for Retry of a failed recording, the
 * selection (or caret) it was made over; the words heard of it sit from its end to `end`.
 */
interface DictationRange { start: number; end: number; value: string; kept?: { start: number; end: number } }

/** Where the words land: the range taken when dictation started while the text is unchanged, else the end. */
function dictationSpot(range: DictationRange | null, value: string): { start: number; end: number } {
  return range && range.value === value ? range : { start: value.length, end: value.length }
}

function fitField(element: HTMLTextAreaElement): void {
  element.style.height = 'auto'
  element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
}
/** A command of the computer's that opens a screen: only a composer with its own (`ownCommands`) offers it. */
const SCREEN_COMMAND = 'usage'

interface ParsedCommand { name: string; args: string }

function parseCommand(text: string, commands: readonly ComposerCommand[]): ParsedCommand | undefined {
  const match = /^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return undefined
  const typed = match[1].toLowerCase()
  const command = commands.find((entry) => entry.name === typed || entry.aliases?.includes(typed))
  return command ? { name: command.name, args: (match[2] ?? '').trim() } : undefined
}

/** Added words that went into a box. */
const appended = new WeakSet<object>()

/**
 * The desktop composer at phone size. One row, as the phone app's: the raised field with emoji, attach and the
 * microphone, and send beside it. The model button is in the thread's title bar, or in a new thread's settings. Menus
 * open as bottom sheets. On touch screens Return inserts a new line and the button sends; with a hardware keyboard and
 * fine pointer, Enter sends and Shift+Enter breaks.
 */
export function Composer({ active, disabled = false, sendable = true, placeholder, saves = false, replying, draftKey, draftOrigin, prefill, controls, speech, onSend, onVoiceChat, onStop, onSteer, onNewThread, ownCommands, sendMode, slashCommands, files: fileOptions, attach, threadFiles, taggableBots: botsToTag, botPicks, names, initialText, onTextChange, dictationComputer, onDictated, onDraftLength, oneRow = false, keyHint, away = false, onWanted, accessory, inUse }: ComposerProps) {
  // A thread's message with files on its way from this draft (`sendingDrafts`): the saved draft is still that message.
  const [sending, setSending] = useState(() => (draftKey ? sendingOf(draftKey) : undefined))
  // A message not sent, offered back with Restore while the box holds new words: the saved draft is still that message.
  const [unsent, setUnsent] = useState<Unsent>()
  // Meanwhile the box's changes are not saved: the draft as sent stays saved until it is taken, or put back.
  const keepSaved = !!sending || !!unsent
  const pausedSaves = useRef(keepSaved)
  pausedSaves.current = keepSaved
  // Opened while the draft's message is on its way, the box starts empty: the message comes back if it is not taken.
  const startEmpty = !!sending
  const [opening] = useState(() => (draftKey ? undefined : quotesOfMessage(initialText ?? '')))
  const [text, setText] = useState(() => (draftKey ? (startEmpty ? '' : recoverUnsent(draftKey)) : opening!.text))
  // The caret, so `@` and mid-message `/` words are read where they are typed, not only at the end.
  const [caret, setCaret] = useState(() => text.length)
  // The bots picked from the `@` list, each by where its `@Name` stands in the text it was last checked against;
  // kept with the draft, so a tag survives leaving the chat.
  const [botTokens, setBotTokens] = useState<{ text: string; tokens: BotToken[] }>(() => ({ text, tokens: draftKey && !startEmpty ? loadBotTokens(draftKey, text) : remapBotTokens(initialText ?? '', text, botPicks?.initial ?? []) }))
  /** The tint under the names of threads in the text: it scrolls with the text box. */
  const marks = useRef<HTMLDivElement>(null)
  // An input method is composing a word: its keys and the list's picks wait until it ends.
  const composing = useRef(false)
  /** The text before what an input method composes now. */
  const composedFrom = useRef('')
  const latestText = useRef(text)
  latestText.current = text
  // The key hint: hidden for good in a chat once a message with a key in it went from there, by Send as is or by Send.
  const keyChat = keyHint?.chat
  const keyChatNow = useRef(keyChat)
  keyChatNow.current = keyChat
  const [asIsChat, setAsIsChat] = useState(() => (keyChat && sentAsIs(keyChat) ? keyChat : undefined))
  useEffect(() => { setAsIsChat(keyChat && sentAsIs(keyChat) ? keyChat : undefined) }, [keyChat])
  const keyShape = useMemo(() => (keyChat && asIsChat !== keyChat ? pastedSecretShape(text) : undefined), [keyChat, asIsChat, text])
  const [keySaving, setKeySaving] = useState(false)
  const [keyError, setKeyError] = useState<string>()
  useEffect(() => { setKeyError(undefined) }, [text])
  /** Once the message is taken, never before: one that did not go comes back with its hint. */
  const sentKeyTo = (chat: string | undefined) => {
    if (!chat) return
    rememberSendAsIs(chat)
    if (keyChatNow.current === chat) setAsIsChat(chat)
  }
  async function saveKey() {
    const save = keyHint?.save
    if (!keyShape || !save || keySaving) return
    const span = text.slice(keyShape.start, keyShape.end)
    // What stood right beside the key when Save was pressed. A character typed against it meanwhile makes it an edited
    // key, which stays as it is; a space or the draft's edge beside it (words added around the key) does not.
    const before = text[keyShape.start - 1]
    const after = text[keyShape.end]
    const edgeKept = (now: string | undefined, was: string | undefined) => now === was || now === undefined || /\s/.test(now)
    setKeySaving(true)
    setKeyError(undefined)
    const result: KeySaveResult = await save(span, keyShape.name).catch(() => ({ ok: false, message: SECRET_NOT_SAVED }))
    setKeySaving(false)
    if (result.ok) {
      // The key's span is replaced where it still stands; words typed meanwhile stay.
      // Only where the whole key still reads as it was saved: one edited meanwhile stays as it is.
      // The saved key wherever it now stands (another key may have been typed before it), and only where it still
      // reads as that whole key: one edited meanwhile stays as it is.
      setText((current) => {
        for (let at = current.indexOf(span); at >= 0; at = current.indexOf(span, at + 1)) {
          const there = pastedSecretShape(current.slice(at))
          if (there?.start === 0 && there.end === span.length && edgeKept(current[at - 1], before) && edgeKept(current[at + span.length], after)) return current.slice(0, at) + pastedSecretReplacement(span, result.name) + current.slice(at + span.length)
        }
        return current
      })
    } else {
      const words = withoutSecret(withoutSecret(result.message, span), pastedSecretValue(span))
      setKeyError(pastedSecretShape(words) ? SECRET_NOT_SAVED : words)
    }
  }
  const removeKey = () => {
    if (!keyShape) return
    setText(withoutPastedSecret(text, keyShape))
  }
  // The emoji panel takes the keyboard's place under the composer. 'leaving': the keyboard is coming back into its
  // space, and the panel stays (shrinking as the keyboard rises) until it is up, so the composer does not jump.
  const [emoji, setEmoji] = useState<'closed' | 'open' | 'leaving'>('closed')
  const emojiRange = useRef<{ start: number; end: number }>()
  const emojiPanelId = useId()
  const wrap = useRef<HTMLDivElement>(null)
  const [images, setImages] = useState<PendingImage[]>([])
  /** The picture of this message that is open large. */
  const [viewing, setViewing] = useState<GalleryImage>()
  /** Picks of pictures still being read off the phone: Send waits for them. */
  const [readingPictures, setReadingPictures] = useState(0)
  const [files, setFiles] = useState<PendingFile[]>([])
  // Shared files from another app while they are read ("Getting it ready…"), below with the rest of sharing.
  const [readying, setReadying] = useState<Array<{ id: string; item: SharedFile; read: number }>>([])
  // Thumbnails are object URLs: the files still here when the composer goes give theirs back.
  const filesRef = useRef(files)
  filesRef.current = files
  // A video's poster frame and length are read once it is in the draft (picked, or kept from before).
  const readingPosters = useRef(new Set<string>())
  useEffect(() => {
    for (const entry of files) {
      if (entry.kind !== 'video' || entry.poster || entry.durationMs !== undefined || readingPosters.current.has(entry.id)) continue
      readingPosters.current.add(entry.id)
      void videoPreviewOf(entry.file).then((preview) => {
        if (!preview.poster && preview.durationMs === undefined) return
        setFiles((current) => current.map((item) => (item.id === entry.id ? { ...item, ...preview } : item)))
      })
    }
  }, [files])
  useEffect(() => () => filesRef.current.forEach(releaseFile), [])
  // The skill, images and files wait with the draft, so they are still here when the app comes back or the page
  // reloads (the text and quotes are kept the same way). Nothing is saved until the kept ones are read back.
  const [skill, setSkill] = useState<ComposerSkill | undefined>(() => (draftKey && !startEmpty ? loadDraftSkill(draftKey) : undefined))
  useEffect(() => { if (draftKey && !keepSaved) saveDraftSkill(draftKey, skill, draftOrigin) }, [draftKey, skill, keepSaved, draftOrigin])
  const [attachmentsRead, setAttachmentsRead] = useState(!draftKey || startEmpty)
  useEffect(() => {
    if (!draftKey || startEmpty) return undefined
    let live = true
    const handover = handoverOf(draftKey)
    void loadDraftAttachments(draftKey).then((kept) => {
      if (!live) return
      // Read for the last person, the phone having changed hands meanwhile: none of them is the next one's.
      if (handoverOf(draftKey) !== handover) kept = { images: [], files: [] }
      // Picked while they were read: those stay first.
      if (kept.images.length) setImages((current) => [...current, ...kept.images.filter((image) => !current.some((entry) => entry.id === image.id))].slice(0, MAX_IMAGES))
      if (kept.files.length) setFiles((current) => [...current, ...kept.files.filter((file) => !current.some((entry) => entry.id === file.id))])
      setAttachmentsRead(true)
    })
    return () => { live = false }
  }, [draftKey])
  // The attachments' last save, still on its way or not: what reads them back for the draft's computer waits for it.
  const attachmentsSaved = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    if (draftKey && attachmentsRead && !keepSaved) attachmentsSaved.current = saveDraftAttachments(draftKey, { images, files }, draftOrigin).catch(() => undefined)
  }, [draftKey, attachmentsRead, images, files, keepSaved, draftOrigin])
  // A note inside the field (a limit, a file not added or not sent); a plain error is one too. A draft still marked as
  // sent when the composer opens (the app restarted before the computer answered) may have been sent.
  const [note, setNote] = useState<ComposerNote | undefined>(() => (draftKey && !startEmpty && loadDraftSending(draftKey) ? UNCERTAIN_NOTE : undefined))
  const setError = (text?: string) => setNote(text ? plainNote(text) : undefined)
  const [sheet, setSheet] = useState<'skills'>()
  const [skillQuery, setSkillQuery] = useState('')
  const [sheetKey, setSheetKey] = useState(0)
  const [highlight, setHighlight] = useState(0)
  const [dismissedFor, setDismissedFor] = useState<string>()
  const field = useRef<HTMLTextAreaElement>(null)
  /** Words that came back while the saved draft holds a message with files on its way: saved with it once that ends. */
  const returned = useRef<string[]>([])
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])
  const picker = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const photos = useRef<HTMLInputElement>(null)
  const videoCamera = useRef<HTMLInputElement>(null)
  const photoCamera = useRef<HTMLInputElement>(null)
  const [attaching, setAttaching] = useState(false)
  // Android's camera in the app takes a photo or records a video, not both: Camera asks which first.
  const [cameraChoice, setCameraChoice] = useState(false)
  const native = useMemo(nativePhotoSources, [])
  // A thread's videos and other files, against what its computer takes: how many and how large together. Pictures keep
  // their own limits.
  const filesSupport = threadFiles?.support
  const threadTakesFiles = !!threadFiles && filesSupport?.files !== false
  const threadTakesVideos = !!threadFiles && filesSupport?.files !== false && filesSupport?.videos !== false
  const maxFiles = filesSupport?.maxFiles ?? THREAD_FILES_MAX
  const maxFileBytes = filesSupport?.maxBytes ?? THREAD_FILES_MAX_BYTES
  const finePointer = useFinePointer()
  // Reply quotes from text selected in the conversation (ComposerQuotes.tsx); they go out before the typed words.
  const { quotes, setQuotes } = useComposerQuotes(field, draftKey, pausedSaves, draftOrigin, opening?.quotes)
  // The quotes are saved as they change, unless saves wait; once they no longer do, the box's are saved.
  useEffect(() => { if (draftKey && !keepSaved) saveDraftQuotes(draftKey, quotes, draftOrigin) }, [keepSaved])
  // What the box holds, for a message offered back between renders.
  const latest = useRef({ text, images, files, quotes, skill })
  latest.current = { text, images, files, quotes, skill }

  // Where the words go: the selection (or caret) when dictation started, or the end when the box was not focused,
  // with the text it was taken from. The text shows the words there while dictating (DictationText).
  const [dictationRange, setDictationRange] = useState<DictationRange | null>(null)
  // The caret after the words that just landed (or the selection kept beside them), for the box's focus when
  // dictation ends.
  const landedCaret = useRef<{ start: number; end: number } | null>(null)
  // The soft keyboard was up when dictation started: it comes back with the focus. Otherwise the focus comes back
  // without raising it, which would cover the conversation unasked.
  const keyboardAtStart = useRef(false)
  // Dictated text replaces that selection, even if the caret moved since; if the text changed meanwhile (before the
  // microphone opened) it goes at the end, where the text showed it.
  // `unfinished`: the words heard of a recording that failed. They never take a selection's place: they go after it,
  // and it stays selected, so only a finished text replaces what was typed. Retry puts the whole text in place of the
  // selection and those words while the text is as they left it.
  const unfinishedWords = useRef<DictationRange | null>(null)
  // The speech computer as the recording in hand began (`dictationComputer`): waiting for the microphone, running,
  // turning into text, or kept for Retry.
  const recordedOn = useRef<DictationMark | null>(null)
  const insertDictation = (transcript: string, unfinished = false) => {
    const on = recordedOn.current
    // Its computer changed hands meanwhile: the words were the last person's.
    if (on && handedOverSince(on)) return
    if (on) onDictated?.(on)
    const range = dictationRange
    setDictationRange(null)
    setText((current) => {
      const spot = dictationSpot(range, current)
      if (!unfinished) {
        const next = insertTranscript(current, spot.start, spot.end, transcript)
        landedCaret.current = { start: next.caret, end: next.caret }
        unfinishedWords.current = null
        return next.value
      }
      // A failed recording: its words go after the selection it was made over, in place of the words heard of it
      // before (a Retry that failed again), and the selection stays as it was.
      const selection = (range?.value === current && range.kept) || spot
      const next = insertTranscript(current, selection.end, spot.end, transcript)
      landedCaret.current = selection.end > selection.start ? { start: selection.start, end: selection.end } : { start: next.caret, end: next.caret }
      unfinishedWords.current = { start: selection.start, end: next.caret, value: next.value, kept: { start: selection.start, end: selection.end } }
      return next.value
    })
  }
  const dictation = useDictation({ speech, disabled, scope: draftKey, onTranscript: insertDictation })
  // For the handover below, which outlives renders.
  const dictationNow = useRef(dictation)
  dictationNow.current = dictation
  /**
   * Drops the dictation in hand (`discard()`) with where its words were to go and the words heard of its failed
   * recording, so no later Retry or dictation lands there: the phone changed hands, or the speech computer changed.
   */
  const discardDictation = () => {
    dictationNow.current.discard()
    unfinishedWords.current = null
    landedCaret.current = null
    setDictationRange(null)
  }
  // The question the model chooser was opened for: a choice saved after it closed or was asked again continues nothing.
  const askedModel = dictation.chooser.pending
  /** Where the words will land: the caret or selection now, else the end of the text. */
  const markDictationSpot = () => {
    const element = field.current
    const value = element?.value ?? text
    setDictationRange(element && document.activeElement === element ? { start: element.selectionStart, end: element.selectionEnd, value } : { start: value.length, end: value.length, value })
    landedCaret.current = null
    keyboardAtStart.current = document.documentElement.dataset.keyboard === 'open'
  }
  const startDictation = () => {
    if (dictationComputer) recordedOn.current = { nodeId: dictationComputer, at: handoverOfComputer(dictationComputer) }
    markDictationSpot()
    dictation.start()
  }
  /** Sends a kept recording again: its text replaces the words heard before, or lands where the caret is now. */
  const resendDictation = () => {
    markDictationSpot()
    const before = unfinishedWords.current
    if (before && before.value === (field.current?.value ?? text)) setDictationRange(before)
    dictation.resend()
  }
  // The words heard belong to the failed recording kept for Retry: a new recording, or a Dismiss that lets it go, lets
  // them go too, so a later Retry never replaces them (or the selection before them).
  useEffect(() => { if (dictation.isRecording) unfinishedWords.current = null }, [dictation.isRecording])
  const dismissDictationError = () => {
    unfinishedWords.current = null
    dictation.dismissError()
  }
  // Recording or turning the recording into text: the row under the text is the recorder and Done takes send's place.
  const dictating = dictation.isRecording || dictation.transcribing
  // When dictation ends (Done, Cancel, an error or nothing heard), the box has the focus again, as on the desktop: the
  // caret after the words that landed, or back where it was, so typing carries on there.
  const dictationBusy = dictating || dictation.recordingPending
  const wasDictating = useRef(false)
  useEffect(() => {
    const was = wasDictating.current
    wasDictating.current = dictationBusy
    // A question in between (the model chooser) keeps the focus it takes.
    if (!was || dictationBusy || dictation.chooser.open) return
    const element = field.current
    if (!element || element.disabled) return
    const landed = landedCaret.current
    landedCaret.current = null
    // A sheet or dialog open meanwhile, or another field or control outside the composer, keeps the focus it has.
    const focused = document.activeElement
    const elsewhere = !!focused && focused !== document.body && !element.closest('form')?.contains(focused)
    const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
    // A sheet on its way out is inert and no longer holds the focus.
    if (elsewhere || [...dialogs].some((dialog) => !dialog.closest('[inert]'))) return
    // A Retry that ended with no words of its own (failed again, stopped): the selection it was made over, or the caret
    // after the words heard. The whole range is only where a finished text goes.
    const shown = dictationRange?.value === element.value ? dictationRange : null
    const retried = shown?.kept && (shown.kept.end > shown.kept.start ? shown.kept : { start: shown.end, end: shown.end })
    const spot = landed ?? retried ?? dictationSpot(dictationRange, element.value)
    if (!keyboardAtStart.current && !finePointer) element.setAttribute('inputmode', 'none')
    element.focus({ preventScroll: true })
    element.setSelectionRange(spot.start, spot.end)
  }, [dictationBusy, dictation.chooser.open])
  // The microphone is always there: with no computer that can dictate, a tap says so.
  const voice: VoiceAction = {
    recording: dictation.isRecording,
    dictating,
    busy: dictation.recordingPending || dictation.transcribing,
    disabled: disabled || dictation.recordingPending || dictation.transcribing,
    onStart: startDictation,
    onStop: dictation.stop,
  }

  useEffect(() => {
    if (field.current) fitField(field.current)
  }, [text])
  // A restored draft is measured before the buttons beside it and the font settle; fit it again when its width or the
  // font changes, so a draft that wraps is not cut to one line.
  useEffect(() => {
    const element = field.current
    if (!element) return
    let width = element.clientWidth
    let live = true
    void document.fonts?.ready.then(() => { if (live) fitField(element) })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      fitField(element)
    })
    observer?.observe(element)
    return () => { live = false; observer?.disconnect() }
  }, [])

  // Every edit moves the picked bots and named threads with their words, and drops one whose word was changed.
  const tokens = useMemo(() => remapBotTokens(botTokens.text, text, botTokens.tokens), [text, botTokens])
  // The draft keeps the threads' links, so whatever reads it has them.
  const kept = useMemo(() => withThreadLinks(text, tokens), [text, tokens])
  useEffect(() => { if (draftKey && !keepSaved) saveDraft(draftKey, kept.text, draftOrigin) }, [draftKey, kept, keepSaved, draftOrigin])
  // An empty box: the draft's computer goes once nothing is kept for it, after the attachments' last save.
  useEffect(() => {
    if (!draftKey || !draftOrigin || keepSaved || text || quotes.length || images.length || files.some(keptWithDraft) || skill) return
    void attachmentsSaved.current.then(() => forgetDraftOrigin(draftKey))
  }, [draftKey, draftOrigin, keepSaved, text, quotes.length, images.length, files, skill])
  useEffect(() => { onDraftLength?.(visibleLength(text.trim())) }, [text, onDraftLength])
  useEffect(() => { onTextChange?.(draftWithQuotes(quotes, kept.text)) }, [kept.text, quotes])
  useEffect(() => {
    if (draftKey && !keepSaved) saveBotTokens(draftKey, kept.tokens)
  }, [draftKey, kept, keepSaved])
  useEffect(() => { if (botTokens.text === text) botPicks?.onChange(remapBotTokens(kept.text, draftWithQuotes(quotes, kept.text), kept.tokens)) }, [text, botTokens, quotes])

  // Words added while someone types leave the caret between the same words.
  const typingAt = useRef<{ value: string; start: number; end: number } | null>(null)
  useLayoutEffect(() => {
    const was = typingAt.current
    const box = field.current
    typingAt.current = null
    if (!was || !box) return
    let same = 0
    while (same < was.value.length && was.value[same] === box.value[same]) same++
    const now = (at: number) => at <= same ? at : Math.max(same, at + box.value.length - was.value.length)
    box.setSelectionRange(now(was.start), now(was.end))
    setCaret(now(was.start))
  }, [text])

  // A thread's link (pasted, shared, or in a draft) shows as a chip with its title, as a picked bot reads as `@Name`; the
  // message still carries the link. A Group's words go as they are written.
  const threadTitle = useContext(LinksContext)?.threadTitle
  const linkOrigin = useContext(LinkOrigin)
  useLayoutEffect(() => {
    const named = botPicks || !threadTitle || dictating || composing.current ? undefined : nameThreadLinks(text, tokens, (link) => threadTitle(link, linkOrigin))
    if (!named) {
      if (botTokens.text !== text) setBotTokens({ text, tokens })
      return
    }
    const box = field.current
    if (box && document.activeElement === box) typingAt.current = { value: box.value, start: box.selectionStart, end: box.selectionEnd }
    setText(named.text)
    setBotTokens(named)
  }, [text, botTokens, threadTitle, linkOrigin, dictating])

  useEffect(() => {
    if (!prefill) return
    if (prefill.append) {
      // The box made again (after voice chat, say) is given the same words: they went in already.
      if (appended.has(prefill)) return
      appended.add(prefill)
      const box = field.current
      const typing = prefill.focus === false && box && document.activeElement === box
      // The same words again change nothing, so nothing is drawn that would use it up.
      if (typing && withAddedText(box.value, prefill.text, prefill.last) !== box.value) typingAt.current = { value: box.value, start: box.selectionStart, end: box.selectionEnd }
      // Added words that hold a thread's link show its title by now: they are replaced as they were added.
      const linked = prefill.last && !text.includes(prefill.last) && kept.text.includes(prefill.last) ? kept.text.trimEnd() : undefined
      setText((text) => withAddedText(linked ?? text, prefill.text, prefill.last))
    } else {
      // A message moved back for editing gets its reply quotes back as quotes.
      const parts = quotesOfMessage(prefill.text)
      setText(parts.text)
      setQuotes(parts.quotes)
      setCaret(parts.text.length)
      requestAnimationFrame(() => field.current?.setSelectionRange(parts.text.length, parts.text.length))
    }
    if (prefill.focus !== false) field.current?.focus()
  }, [prefill])

  useEffect(() => {
    if (!draftKey) return undefined
    const take = (event: Event) => {
      const { draftKey: key, text: words } = (event as CustomEvent<ReturnedWords>).detail
      if (key !== draftKey) return
      event.preventDefault()
      setText((current) => appendSharedText(current, words))
      // Saved now too: words come back as access ends, which takes the box off the screen before it saves them itself.
      if (pausedSaves.current) returned.current.push(words)
      else saveDraft(key, appendSharedText(loadDraft(key), words), draftOrigin)
    }
    window.addEventListener(COMPOSER_RETURN_EVENT, take)
    return () => window.removeEventListener(COMPOSER_RETURN_EVENT, take)
  }, [draftKey])

  // The phone changed hands: what the box holds was the last person's, and so is a message offered back with Restore,
  // and a failed recording's Retry; a recording still turning into text puts nothing in. What the next person writes
  // from here on stays.
  const seenHandover = useRef(0)
  useEffect(() => {
    if (!draftKey) return undefined
    seenHandover.current = handoverOf(draftKey)
    const take = () => {
      const now = handoverOf(draftKey)
      if (now === seenHandover.current) return
      seenHandover.current = now
      discardDictation()
      filesRef.current.forEach(releaseFile)
      setText('')
      setQuotes([])
      setImages([])
      setFiles([])
      setSkill(undefined)
      setUnsent(undefined)
      setNote(undefined)
    }
    window.addEventListener(COMPOSER_HANDOVER_EVENT, take)
    return () => window.removeEventListener(COMPOSER_HANDOVER_EVENT, take)
  }, [draftKey, setQuotes])

  // The speech computer changed (Settings › Voice, or the picked one gone): all dictation in flight or kept goes, so every
  // recording and its Retry are the current computer's. Words already in the box keep their mark.
  const speechComputerWas = useRef(dictationComputer)
  useEffect(() => {
    const was = speechComputerWas.current
    speechComputerWas.current = dictationComputer
    if (was === undefined || was === dictationComputer) return
    recordedOn.current = null
    discardDictation()
  }, [dictationComputer])
  // A recording's computer changed hands: the recording, its Retry and text on its way were the last person's.
  useEffect(() => {
    const take = () => {
      const on = recordedOn.current
      if (!on || !handedOverSince(on)) return
      recordedOn.current = null
      discardDictation()
    }
    window.addEventListener(COMPOSER_HANDOVER_EVENT, take)
    return () => window.removeEventListener(COMPOSER_HANDOVER_EVENT, take)
  }, [])

  const ownList = ownCommands?.list
  const offered = ownCommands?.offered ?? ownList
  const commands = useMemo(
    () => slashCommands ?? [...(controls?.commands ?? []).filter(({ name }) => name !== SCREEN_COMMAND && !ownList?.some((own) => own.name === name)), ...(offered ?? [])],
    [slashCommands, controls?.commands, ownList, offered],
  )
  const skills = controls?.skills ?? []
  const shownCaret = Math.min(caret, text.length)
  const before = text.slice(0, shownCaret)
  const after = text.slice(shownCaret)
  const commandQuery = text.startsWith('/') && !/\s/.test(text) ? text.slice(1).toLowerCase() : undefined
  const midSkillQuery = commandQuery === undefined && skills.length ? skillSlashQuery(before, after) : undefined
  const atQuery = commandQuery === undefined && midSkillQuery === undefined && (skills.length || botsToTag?.length) ? mentionQuery(before) : undefined
  const name = names && commandQuery === undefined ? nameQuery(before) : undefined
  const nameable = useMemo(() => (name ? names!.all() : []), [names?.all, name?.start])
  // Whoever is named already is not to be named again by a caret that comes back to them.
  const naming = name && !tokens.some((token) => token.start === name.start) ? name : undefined
  const dismissed = text === dismissedFor
  // Those who could be added may come late. They move no row that is there for a finger: then they come with the next letter.
  const likely = useMemo(() => (naming ? likeliestNames(nameable, naming.query) : []), [nameable, naming?.query, naming?.start])
  const late = useRef<{ for?: string; rows: readonly Nameable[] }>({ rows: [] })
  const listFor = naming && !dismissed ? `${naming.start} ${naming.query}` : undefined
  const listed = likely.length || (naming && likeliestNames(late.current.rows, naming.query).length)
  if (late.current.for !== listFor || !listed || !names?.toAdd?.length) late.current = { for: listFor, rows: names?.toAdd ?? [] }
  const toAdd = late.current.rows

  const suggestions = useMemo((): Suggestion[] => {
    // The text takes no edits while dictating: no commands, skills or tags to pick.
    if (dismissed || dictating) return []
    if (commandQuery !== undefined) {
      const matching = commands.filter((command) => [command.name, ...(command.aliases ?? [])].some((name) => name.toLowerCase().includes(commandQuery)))
      // A bare `/` shows the commands run lately first, as the desktop's recent section.
      const recent = commandQuery ? [] : loadRecentCommands().flatMap((name) => matching.filter((command) => command.name === name))
      return [
        ...recent.map((command): Suggestion => ({ kind: 'command', key: `recent:${command.name}`, section: 'Recent', command })),
        ...matching.filter((command) => !recent.includes(command)).map((command): Suggestion => ({ kind: 'command', key: command.name, section: recent.length ? 'Commands' : undefined, command })),
      ]
    }
    const matchSkills = (query: string) => {
      const needle = query.toLowerCase()
      return skills.filter((skill) => skill.name.toLowerCase().includes(needle) || skill.id.toLowerCase().includes(needle))
    }
    if (midSkillQuery !== undefined) return matchSkills(midSkillQuery.query).map((skill): Suggestion => ({ kind: 'skill', key: skill.id, skill }))
    if (naming) return [...likely, ...likeliestNames(toAdd, naming.query)].map((bot): Suggestion => ({ kind: 'bot', key: bot.id, bot }))
    if (atQuery === undefined) return []
    return [
      ...taggableBots(botsToTag ?? [], atQuery.query).map((bot): Suggestion => ({ kind: 'bot', key: `bot:${bot.id}`, section: 'Bots', bot })),
      ...matchSkills(atQuery.query).slice(0, MENTION_SKILLS).map((skill): Suggestion => ({ kind: 'skill', key: `skill:${skill.id}`, section: 'Skills', skill })),
    ]
  }, [dismissed, dictating, commandQuery, commands, midSkillQuery, atQuery?.query, atQuery?.start, skills, botsToTag, likely, toAdd, naming?.query, naming?.start])
  const queryRange = midSkillQuery ?? atQuery ?? naming
  useEffect(() => setHighlight(0), [suggestions.length, commandQuery, queryRange?.query])

  // Words in the text, as Send counts them: spaces alone are none; a reply quote, a picture or a file alone leaves the
  // text empty.
  const hasText = text.trim().length > 0
  const hasContent = hasText || images.length > 0 || files.length > 0 || !!attach?.count || quotes.length > 0 || readying.length > 0 || readingPictures > 0
  // Shared files still getting ready and picked pictures still being read hold Send (the button and Enter) until each is
  // added, refused or removed: the message never goes without them.
  const canSend = !disabled && sendable && hasContent && readying.length === 0 && readingPictures === 0
  // Steer applies while a reply runs, to a message with pictures and files too. One with a skill still queues.
  const steers = active && sendMode === 'steer' && !!onSteer
  /** Whether Send puts this message into the running reply. `invert`: the key that does the other one was pressed. */
  const goesIntoReply = (invert = false) => active && !!onSteer && !skill && steers !== invert

  const openSkills = (query: string) => {
    setSkillQuery(query)
    setSheetKey((value) => value + 1)
    setSheet('skills')
  }

  /** The handover count of this box's computer now: what began under another count was the last person's. */
  function handoverNow(): number {
    return draftKey ? handoverOf(draftKey) : 0
  }

  /**
   * Runs a command whose words (`written`: as they were in the box, and as its draft keeps them) left the box; false:
   * they are a message instead.
   */
  async function runCommand(command: ParsedCommand, written: { text: string; tokens?: BotToken[]; kept: string } = { text: `/${command.name}`, kept: `/${command.name}` }): Promise<boolean> {
    // It may close the box at once (`/usage`, `/new`), before the empty text is saved: its words would be back as the draft.
    if (draftKey && !keepSaved) saveDraft(draftKey, '', draftOrigin)
    if (ownCommands?.list.some((own) => own.name === command.name)) {
      const since = handoverNow()
      setNote((current) => (current === UNCERTAIN_NOTE ? current : undefined))
      const ran = await ownCommands.run(command.name, command.args)
      if (handoverNow() !== since) return true
      if (ran) {
        if (typeof ran === 'object') setNote(plainInfo(ran.note))
        return true
      }
      // The box went meanwhile: they are its draft. Otherwise they come back unless new ones were written.
      if (!here.current && draftKey) returnToComposer(draftKey, written.kept, false, draftOrigin)
      else if (!latestText.current) {
        setText(written.text)
        setBotTokens({ text: written.text, tokens: written.tokens ?? [] })
      }
      return true
    }
    switch (command.name) {
      case 'stop':
        onStop()
        return true
      case 'skills':
        openSkills(command.args)
        return true
      case 'new':
        if (!onNewThread) return false
        onNewThread(command.args)
        return true
      case 'steer':
        if (!command.args) return false
        // Without a running turn the guidance is an ordinary message, as on the desktop.
        if (!active || !onSteer) return (await onSend(command.args, extras())) === true
        return onSteer(command.args)
      default:
        return false
    }
  }

  function extras(): SendExtras {
    // The desktop composer sends no chat mode: a skill picked for this message is the only one.
    const mode: ChatMode | undefined = skill ? { type: 'skill', skillId: skill.id } : undefined
    return {
      ...(mode !== undefined ? { mode } : {}),
      ...(images.length ? { images: images.map(({ name, mimeType, data }) => ({ name, mimeType, data })) } : {}),
      // A file renamed in the draft (an extension added for its type) goes under that name.
      ...(files.length ? { files: files.map((entry) => (entry.name === entry.file.name ? entry.file : new File([entry.file], entry.name, { type: entry.file.type }))) } : {}),
      ...(threadFiles && files.length ? { fileDetails: files.map(({ poster, durationMs }) => ({ ...(poster ? { poster } : {}), ...(durationMs !== undefined ? { durationMs } : {}) })) } : {}),
    }
  }

  const draftLink = useDraftLink(text)

  async function submit(event?: FormEvent, invert = false) {
    const since = handoverNow()
    event?.preventDefault()
    // While dictating, Done is in send's place: the words heard are not in the text yet.
    if (dictating) return
    if (!hasContent) { if (active) onStop(); return }
    if (!canSend) return
    // Never blocking: sending with the key hint showing is Send as is.
    const keyTo = keyShape && keyChat
    // Sent right after a whole name, with the list still open: it is as good as picked.
    const named = suggestions.length > 0 && naming && !names!.readersFollow ? wholeName(before, names!.all) : undefined
    const { text: typed, tokens: sentTokens } = named ? withName(text, named, tokens) : { text, tokens }
    const sentQuotes = quotes
    // As on the desktop, each quote goes to the agent in double quotes, alone in its paragraph.
    // The picked bots of this message go as tags, and come back with the text if the send fails.
    const keptWords = kept.text
    const expanded = sentTokens.length && !botPicks ? expandBotTokens(typed, sentTokens) : typed
    const words = expandQuotes(sentQuotes, expanded)
    const draft = draftLink.dismissed ? withoutLinkPreviews(words) : words
    draftLink.sent()
    const told = quoteSourcesOf(sentQuotes).length ? { quotes: sentQuotes } : {}
    const restoreQuotes = () => { if (sentQuotes.length) setQuotes((current) => current.length ? current : sentQuotes) }
    // A Group's words are kept only with its messages: nothing of them stays here after signing out.
    if (draftKey) sentQuotes.forEach(registerQuote)
    const command = (ownList && parseCommand(expanded, ownList))
      ?? (!slashCommands && !images.length && !files.length && !skill && !sentQuotes.length ? parseCommand(draft, commands) : undefined)
    if (command) {
      rememberCommand(command.name)
      setText('')
      const handled = await runCommand(command, { text: typed, tokens: sentTokens, kept: keptWords })
      // The phone changed hands meanwhile: the words were the last person's, sent by no one else.
      if (handled || handoverNow() !== since) return
    }
    const steer = goesIntoReply(invert)
    // A thread's message with files keeps its saved draft until the computer answers (`sendingDrafts`).
    if (threadFiles && files.length && draftKey) {
      sendHeld(draftKey, typed, draft, sentQuotes, sentTokens, steer, keyTo)
      return
    }
    const sentImages = images
    const sentFiles = files
    const sentSkill = skill
    // Pictures go with the message through the queue, and from there into the reply (the steer call takes words alone).
    const payload: SendExtras = { ...extras(), ...told, ...(steer ? { steer: true } : {}), ...(botPicks ? { mentions: namedBots(typed, sentTokens) } : {}) }
    setText('')
    setQuotes([])
    setImages([])
    setFiles([])
    setSkill(undefined)
    setError(undefined)
    // Like the desktop, an image-only message still needs words for the agent; files alone are a message to a bot.
    // Held on the phone until the send settles: words cut off by a force-kill come back to the draft, never sent alone.
    const held = draftKey ? `held-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` : undefined
    if (draftKey && held) holdUnsent(draftKey, held, keptWords.trim(), draftOrigin)
    const handover = draftKey ? handoverOf(draftKey) : 0
    let sent: SendResult
    try {
      sent = steer && onSteer && !images.length && !files.length
        ? await onSteer(draft.trim(), told)
        : await onSend(draft.trim() || (images.length ? IMAGE_ONLY_TEXT : ''), payload)
    } finally {
      if (draftKey && held) releaseUnsent(draftKey, held)
    }
    // The phone changed hands meanwhile: nothing of the message comes back, it was the last person's.
    if (draftKey && handoverOf(draftKey) !== handover) {
      sentFiles.forEach(releaseFile)
      return
    }
    if (sent !== true && draftKey && isUncertain(sent)) {
      saveDraftSending(draftKey, true)
      setNote(UNCERTAIN_NOTE)
    }
    if (sent !== true && !here.current && draftKey) {
      // The box went meanwhile, as it does when this phone may only read now: the message is its draft.
      returnToComposer(draftKey, keptWords, false, draftOrigin)
      if (sentImages.length || sentFiles.length) void saveDraftAttachments(draftKey, { images: sentImages, files: sentFiles }, draftOrigin)
    } else if (sent !== true) {
      // The words come back unless new ones were written meanwhile; the picked bots come back with them.
      if (!latestText.current) {
        setText(typed)
        setBotTokens({ text: typed, tokens: sentTokens })
        // Now too: the box may be about to go.
        if (draftKey) saveDraft(draftKey, keptWords, draftOrigin)
      }
      restoreQuotes()
      setImages((current) => current.length ? current : sentImages)
      // Files picked while the message was on its way stay too.
      setFiles((current) => [...sentFiles, ...current])
      setSkill((current) => current ?? sentSkill)
    } else {
      sentKeyTo(keyTo)
      sentFiles.forEach(releaseFile)
      // A bot's own command typed out counts as run, as one picked from the list does.
      const typedCommand = slashCommands ? parseCommand(draft, commands) : undefined
      if (typedCommand) rememberCommand(typedCommand.name)
    }
    // Its words are held no more: the draft's computer goes unless something is kept, also when this box went meanwhile.
    if (draftKey && draftOrigin) {
      const key = draftKey
      void attachmentsSaved.current.then(() => forgetDraftOrigin(key))
    }
  }

  /**
   * Sends a thread's message with files. The box empties for the next message, but the saved draft stays the message
   * as sent until the computer answers: taken, it is cleared; not taken, the message comes back (`offer`). A composer
   * that opens meanwhile finds it the same way, and one that opens after the app restarted finds the draft itself.
   */
  function sendHeld(key: string, typed: string, draft: string, sentQuotes: ComposerQuote[], sentTokens: BotToken[], steer: boolean, keyTo?: string) {
    // One message with files at a time: the saved draft holds it until it is taken or put back.
    if (keepSaved) {
      setNote({ tone: 'info', parts: sending
        ? [{ text: 'A message with files is still on its way.', strong: true }, { text: ' Send this one once it’s there.' }]
        : [{ text: 'A message wasn’t sent.', strong: true }, { text: ' Restore or dismiss it first.' }] })
      return
    }
    const sentDraft: SentDraft = { text: typed, quotes: sentQuotes, tokens: sentTokens, ...(skill ? { skill } : {}), images, files: files.map(({ refusal: _refusal, ...entry }) => entry) }
    const payload: SendExtras = { ...extras(), ...(quoteSourcesOf(sentQuotes).length ? { quotes: sentQuotes } : {}), ...(steer ? { steer: true } : {}) }
    saveDraftSending(key, true)
    pausedSaves.current = true
    // The attachments as sent are saved before the send goes: an earlier save may still be on its way.
    const saved = saveDraftAttachments(key, { images, files: sentDraft.files }).catch(() => undefined)
    const handover = handoverOf(key)
    const outcome: Promise<SendResult> = saved
      // Like the desktop, an image-only message still needs words for the agent; files alone are a message (the
      // computer adds the line naming them).
      .then(() => onSend(draft.trim() || (images.length ? IMAGE_ONLY_TEXT : ''), payload))
      .catch((): SendResult => false)
      .then((result): SendResult => {
        // The phone changed hands meanwhile: nothing of the message, nor words handed back since, comes back, as if it had
        // gone; they were the last person's. The draft is the next person's now: only this message's own files go, unless
        // a box that opened since already let them go (`sendingOf`).
        if (handoverOf(key) !== handover) {
          returned.current.splice(0)
          if (sendingDrafts.get(key)?.outcome === outcome) {
            sendingDrafts.delete(key)
            sentDraft.files.forEach(releaseFile)
          }
          return true
        }
        if (result === true) {
          sentKeyTo(keyTo)
          clearSavedDraft(key)
          sentDraft.files.forEach(releaseFile)
          if (sendingDrafts.get(key)?.outcome === outcome) sendingDrafts.delete(key)
        } else if (!isUncertain(result)) saveDraftSending(key, false)
        if (returned.current.length) {
          // With the message too, for a box that opens again and takes it from `sendingDrafts`.
          const words = returned.current.splice(0)
          sentDraft.text = words.reduce(appendSharedText, sentDraft.text)
          saveDraft(key, words.reduce(appendSharedText, loadDraft(key)))
        }
        return result
      })
    const entry = { draft: sentDraft, outcome, handover }
    sendingDrafts.set(key, entry)
    setSending(entry)
    setText('')
    setQuotes([])
    setImages([])
    setFiles([])
    setSkill(undefined)
    setError(undefined)
  }

  // The draft's message with files, once the computer answers: taken, saves go on with the box; not taken, it comes
  // back. A composer opened meanwhile (a reconnect, the thread left and opened again) does this in the first one's place.
  useEffect(() => {
    if (!sending || !draftKey) return undefined
    const key = draftKey
    let live = true
    void sending.outcome.then((result) => {
      if (!live) return
      if (sendingDrafts.get(key) === sending) sendingDrafts.delete(key)
      setSending(undefined)
      if (sendFailed(result)) offer(sending.draft, result)
    })
    return () => { live = false }
  }, [sending, draftKey])

  // A draft marked as maybe sent keeps its warning until it is sent, emptied or dismissed.
  useEffect(() => {
    if (!draftKey || keepSaved || !attachmentsRead) return
    if (text.trim() || images.length || files.length || quotes.length || skill) return
    saveDraftSending(draftKey, false)
    setNote((current) => (current === UNCERTAIN_NOTE ? undefined : current))
  }, [draftKey, keepSaved, attachmentsRead, text, images, files, quotes, skill])

  /**
   * A message the computer did not take: back in the box at once while the box is empty; otherwise offered with a note
   * ("Couldn't send: …", Restore), so words written since are never written over.
   */
  function offer(back: SentDraft, result: Exclude<SendResult, true>) {
    const refused = refusalOf(result)
    const message: Unsent = { draft: back, ...(refused ? { refused } : {}), ...(isUncertain(result) ? { uncertain: true as const } : {}) }
    if (boxEmpty()) putBack(message)
    else setUnsent(message)
  }

  /** Closes the note; the warning that a draft may have been sent goes with it for good. */
  function dismissNote() {
    if (draftKey && note === UNCERTAIN_NOTE) saveDraftSending(draftKey, false)
    setNote(undefined)
  }

  /** Lets go of the message offered back: the saved draft becomes the box's. */
  function dismissUnsent() {
    unsent?.draft.files.forEach(releaseFile)
    if (draftKey) saveDraftSending(draftKey, false)
    setUnsent(undefined)
  }

  /** Nothing in the box: no words, pictures, files, quotes or skill. */
  function boxEmpty(): boolean {
    const now = latest.current
    return !now.text.trim() && !now.images.length && !now.files.length && !now.quotes.length && !now.skill
  }

  /**
   * A message that was not sent, back in the box: its words (with its picked bots) before any written since, its quotes,
   * pictures and files before any added since, and its skill unless another took its place. A file the computer refused
   * says so on its tile; a message whose outcome is not known says to check the chat.
   */
  function putBack(message: Unsent) {
    const { draft: back, refused, uncertain } = message
    const now = latest.current
    const text = now.text.trim() ? (back.text.trim() ? `${back.text}\n\n${now.text}` : now.text) : back.text
    if (!now.text.trim()) setBotTokens({ text, tokens: back.tokens })
    else if (back.text.trim()) {
      // The bots picked in the words written since move along with them.
      const shift = text.length - now.text.length
      setBotTokens((current) => ({ text, tokens: [...back.tokens, ...(current.text === now.text ? current.tokens : []).map((token) => ({ ...token, start: token.start + shift, end: token.end + shift }))] }))
    }
    setText(text)
    // The computer names a refused file by its name: with two of that name, no tile is marked and the note says so.
    const named = refused ? back.files.filter((entry) => entry.name === refused.file || sendableName(entry.file) === refused.file) : []
    const refusedEntry = named.length === 1 ? named[0] : undefined
    const images = [...back.images.filter((image) => !now.images.some((entry) => entry.id === image.id)), ...now.images]
    const files = [...back.files.filter((file) => !now.files.some((entry) => entry.id === file.id)).map((entry) => (entry === refusedEntry ? { ...entry, refusal: refused!.message } : entry)), ...now.files]
    const quotes = [...back.quotes, ...now.quotes]
    const skill = now.skill ?? back.skill
    latest.current = { text, images, files, quotes, skill }
    setImages(images)
    setFiles(files)
    setQuotes(quotes)
    setSkill(skill)
    if (refused) setNote({ tone: 'danger', parts: [{ text: `${refusedEntry?.name ?? refused.file} wasn’t sent.`, strong: true }, { text: named.length > 1 ? ` ${refused.message} ${named.length} files have that name: remove the one it means to send the rest.` : ` ${refused.message} Remove it to send the rest.` }] })
    else if (uncertain) setNote(UNCERTAIN_NOTE)
    // Back in the box, it is an ordinary draft again, unless it may have been sent: then its warning stays with it.
    if (draftKey && !uncertain) saveDraftSending(draftKey, false)
  }

  /** Puts an edit into the box and moves the caret to `caret`. */
  function applyEdit(next: string, caretAt: number, tokens?: BotToken[]) {
    setText(next)
    setCaret(caretAt)
    setDismissedFor(undefined)
    if (tokens) setBotTokens({ text: next, tokens })
    const element = field.current
    if (element) {
      element.focus()
      requestAnimationFrame(() => element.setSelectionRange(caretAt, caretAt))
    }
  }

  /** A draft with a name in it that was typed out, as if it were picked. */
  const withName = (text: string, one: BotToken, tokens: readonly BotToken[]): { text: string; tokens: BotToken[] } => ({
    text: text.slice(0, one.start) + botMention(one.name) + text.slice(one.end),
    tokens: [...tokens.filter((token) => token.end <= one.start || token.start >= one.end), one],
  })

  function pickSuggestion(item: Suggestion) {
    if (composing.current || dictating) return
    if (item.kind === 'command') { applySuggestion(item.command); return }
    // A pick replaces the typed `@word` or `/word` only, so the brackets and punctuation around it stay.
    if (!queryRange) return
    const end = shownCaret
    if (item.kind === 'skill') {
      // The skill goes with the message, as one picked from /skills; the typed word goes.
      setSkill(item.skill)
      const edit = replaceRange(text, queryRange.start, end, '')
      applyEdit(edit.text, edit.caret)
      return
    }
    if (item.bot.adds) {
      setDismissedFor(text)
      item.bot.adds({ start: queryRange.start, words: text.slice(queryRange.start, end) })
      return
    }
    const edit = pickedName({ id: item.bot.id, name: item.bot.name, start: queryRange.start, end })
    applyEdit(edit.text, edit.caret, edit.tokens)
  }

  /** The draft with somebody named in place of `start` to `end`. */
  function pickedName({ id, name, start, end }: BotToken): { text: string; caret: number; tokens: BotToken[] } {
    const mention = botMention(name), edit = replaceRange(text, start, end, mention)
    return { ...edit, tokens: [...remapBotTokens(text, edit.text, tokens), { id, name, start, end: start + mention.length }] }
  }

  // Somebody added from the list is named where that was asked for, as soon as they are there. Not while dictating: the
  // text takes no edits then.
  const arrived = names?.arrived
  useEffect(() => {
    if (!arrived || dictating) return
    const { id, name, start, words } = arrived
    arrived.named()
    // Its name may have been typed out meanwhile. Words that are gone name nobody.
    const end = [botMention(name), words].filter((one) => text.slice(start, start + one.length).toLowerCase() === one.toLowerCase())
      .map((one) => start + one.length).find((end) => !/^[\p{L}\p{N}\p{M}_-]/u.test(text.slice(end)))
    if (end === undefined) return
    const edit = pickedName({ id, name, start, end })
    setDismissedFor(edit.text)
    // Only the box that has the keyboard takes a caret: whoever went on elsewhere stays there.
    if (document.activeElement !== field.current) {
      setText(edit.text)
      setBotTokens(edit)
    } else applyEdit(edit.text, caret > end ? caret + edit.text.length - text.length : edit.caret, edit.tokens)
  }, [arrived, dictating])

  function applySuggestion(command: ComposerCommand) {
    rememberCommand(command.name)
    if (!slashCommands && command.name === 'skills') { setText(''); openSkills(''); return }
    if (command.argsHint) {
      setText(`/${command.name} `)
      field.current?.focus()
      return
    }
    setText(`/${command.name}`)
    const since = handoverNow()
    void (async () => {
      setText('')
      if (slashCommands || !(await runCommand({ name: command.name, args: '' }))) {
        // A bot's or a thread's command goes alone: the files and images stay in the composer for the next message.
        const sent = await onSend(`/${command.name}`, slashCommands || threadFiles ? {} : extras())
        if (sent !== true && handoverNow() === since) setText(`/${command.name}`)
      }
    })()
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Keys an input method is composing with are its own: no list moves, picks or sends until it ends.
    if (composing.current || event.nativeEvent.isComposing) return
    if (suggestions.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlight((value) => (value + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length)
        return
      }
      if (event.key === 'Escape') { event.preventDefault(); setDismissedFor(text); return }
      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
        const exact = parseCommand(text, commands)
        if (commandQuery === undefined || !exact) { event.preventDefault(); pickSuggestion(suggestions[highlight]); return }
      }
    }
    // Pictures and files stay: held down to empty the box, Backspace would take them with the words. Each has Remove.
    if (event.key === 'Backspace' && !text && (skill || quotes.length)) {
      if (skill) setSkill(undefined)
      else setQuotes((current) => current.slice(0, -1))
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && finePointer && !event.nativeEvent.isComposing) {
      event.preventDefault()
      // During a run Enter follows the send setting and Ctrl+Enter (Cmd+Enter) does the other one; Alt+Enter steers.
      const steerKey = active && (event.ctrlKey || event.metaKey || event.altKey)
      void submit(undefined, steerKey && !(event.altKey && steers))
    }
  }

  /**
   * `alive`: false once the composer is gone (a share's add), so nothing is added to an abandoned composer. `since`: the
   * computer's handover count when the pick began (`handoverNow`); once it moved, the pictures were the last person's.
   */
  async function addFiles(files: File[], alive?: () => boolean, since = handoverNow()): Promise<ComposerNote | undefined> {
    if (!files.length) return undefined
    const room = MAX_IMAGES - images.length
    if (room <= 0) { setError(`Up to ${MAX_IMAGES} images per message.`); return plainNote(`Up to ${MAX_IMAGES} images per message.`) }
    setReadingPictures((count) => count + 1)
    const read = await Promise.allSettled(files.slice(0, room).map(readImage))
    setReadingPictures((count) => count - 1)
    if (alive && !alive()) return undefined
    // Picked by the last person, the phone having changed hands meanwhile.
    if (handoverNow() !== since) return undefined
    const ok = read.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
    const failed = read.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    setImages((current) => [...current, ...ok].slice(0, MAX_IMAGES))
    const error = failed ? (failed.reason instanceof Error ? failed.reason.message : 'An image could not be read.') : files.length > room ? `Up to ${MAX_IMAGES} images per message.` : undefined
    setError(error)
    return error ? plainNote(error) : undefined
  }

  /**
   * Files mode: each file as it is, refused with a reason when the computer would not take it. `dry`: only checks
   * (a shared file not read yet, by the size the sharing app gave), and returns the files that would be added.
   */
  function addAnyFiles(picked: File[], dry = false): { accepted: File[]; note?: string } {
    if (!fileOptions || !picked.length) return { accepted: [] }
    const room = fileOptions.max - files.length
    const tooMany = `Up to ${fileOptions.max} files per message.`
    if (room <= 0) { if (!dry) setError(tooMany); return { accepted: [], note: tooMany } }
    const refusals: string[] = []
    const accepted: File[] = []
    for (const file of picked.slice(0, room)) {
      const refusal = fileOptions.refusal?.(file)
      if (refusal) refusals.push(refusal)
      else accepted.push(file)
    }
    const note = refusals[0] ?? (picked.length > room ? tooMany : undefined)
    if (!dry) {
      if (accepted.length) setFiles((current) => [...current, ...accepted.map(pendingFile)])
      setError(note)
    }
    return { accepted, ...(note ? { note } : {}) }
  }

  /**
   * The handover count as each picker was opened (`choose`): what it gives back, maybe after the phone changed hands
   * while the system's picker or camera was open, is taken under it (`since`).
   */
  const pickersOpened = useRef(new WeakMap<HTMLInputElement, number>())
  /** The mark of the picker `input` was last opened with (each opening sets it anew), or now's. */
  function openedSince(input: HTMLInputElement): number {
    return pickersOpened.current.get(input) ?? handoverNow()
  }

  /** Opens a picker from the attach sheet, inside the tap so the system lets it open. */
  function choose(input: { current: HTMLInputElement | null }) {
    setAttaching(false)
    setCameraChoice(false)
    if (input.current) pickersOpened.current.set(input.current, handoverNow())
    input.current?.click()
  }

  /** A thread's Files row on a computer that takes no files: it says so instead of opening a picker. */
  function filesRefused() {
    setAttaching(false)
    const computer = threadFiles?.computerName ?? 'This computer'
    setNote({ tone: 'info', parts: [{ text: `${computer} can’t receive files.`, strong: true }, { text: ' Update Mousse there to send them.' }] })
  }

  /**
   * A photo from the Android system camera: its bytes are kept in memory, without a JPEG's location (`keepCapturedPhoto`).
   * A video (a thread's camera input takes both) stays as it is.
   */
  function onCaptured(input: HTMLInputElement) {
    const picked = [...(input.files ?? [])]
    input.value = ''
    const since = openedSince(input)
    void Promise.all(picked.map((file) => (file.type.startsWith('image/') ? keepCapturedPhoto(file).catch(() => file) : file))).then((kept) => takeLatest.current(kept, undefined, since))
  }
  // A camera closed without a photo leaves an empty file: one over an hour old goes when a composer opens.
  useEffect(() => { if (native.videoChoice) void releaseCameraFiles() }, [native.videoChoice])

  function onPicked(input: HTMLInputElement) {
    const picked = [...(input.files ?? [])]
    input.value = ''
    take(picked, undefined, openedSince(input))
  }

  /**
   * A thread's videos and other files (pictures go as `images`, through `addFiles`): each is checked up front against
   * what the computer takes: whether it takes files and videos at all, the types it takes, and the number and size of a
   * message's files together. What does not fit is left out; the note says why. Counted from the files already added,
   * a pick made before the last one shows still keeps to the limits.
   */
  function addThreadFiles(picked: File[], dry = false, accepted?: File[]): ComposerNote | undefined {
    if (!threadFiles || !picked.length) return undefined
    const support = threadFiles.support
    const computer = threadFiles.computerName ?? 'This computer'
    let count = filesRef.current.length
    let bytes = filesRef.current.reduce((sum, entry) => sum + entry.file.size, 0)
    const added: PendingFile[] = []
    type Named = Pick<File, 'name' | 'size'>
    const left = { count: 0, big: [] as Named[], large: [] as Named[], videos: [] as Named[], files: [] as Named[], types: [] as Named[], empty: [] as Named[] }
    for (const file of picked) {
      const named = { ...pendingFile(file), name: sendableName(file) }
      // While the computer's answer is still on its way, a file is added; sending checks again.
      if (support && !support.files) { left.files.push({ name: named.name, size: file.size }); continue }
      if (count >= maxFiles) { left.count++; continue }
      if (support && !support.videos && isThreadVideoName(named.name)) { left.videos.push({ name: named.name, size: file.size }); continue }
      if (support?.extensions && !support.extensions.has(threadFileExtension(named.name))) { left.types.push({ name: named.name, size: file.size }); continue }
      if (!file.size) { left.empty.push(file); continue }
      if (support?.maxFileBytes && file.size > support.maxFileBytes) { left.large.push({ name: named.name, size: file.size }); continue }
      if (bytes + file.size > maxFileBytes) { left.big.push({ name: named.name, size: file.size }); continue }
      added.push(named)
      accepted?.push(file)
      count++
      bytes += file.size
    }
    if (added.length && !dry) {
      filesRef.current = [...filesRef.current, ...added]
      setFiles((current) => [...current, ...added])
    }
    const notAdded = (list: Named[], what: string): { text: string; strong: true } =>
      ({ text: list.length === 1 ? `${list[0].name || 'A file'} wasn’t added.` : `${list.length} ${what} weren’t added.`, strong: true })
    const typesOf = (list: Named[]) => [...new Set(list.map((file) => threadFileExtension(file.name)))].map((extension) => (extension ? `.${extension}` : 'unnamed')).join(', ')
    if (left.types.length) return { tone: 'danger', parts: [notAdded(left.types, 'files'), { text: ` ${computer} doesn’t take ${typesOf(left.types)} files.` }] }
    if (left.files.length) return { tone: 'info', parts: [notAdded(left.files, 'files'), { text: ` ${computer} can’t receive files. Update Mousse there to send them.` }] }
    if (left.videos.length) return { tone: 'info', parts: [notAdded(left.videos, 'videos'), { text: ` ${computer} can’t receive videos. Update Mousse there to send them.` }] }
    if (left.empty.length) return { tone: 'danger', parts: [notAdded(left.empty, 'files'), { text: left.empty.length === 1 ? ' It’s empty.' : ' They’re empty.' }] }
    // A size limit is the computer's own: said calmly, with how to send larger files where an update would.
    const update = support && !support.sentFiles ? ' Update Mousse there to send larger ones.' : ''
    if (left.large.length && support?.maxFileBytes) {
      const limit = `${computer} takes up to ${mbText(support.maxFileBytes)} in one file`
      return { tone: 'info', parts: left.large.length === 1 ? [notAdded(left.large, 'files'), { text: ` It’s ${mbText(left.large[0].size)}, and ${limit}.${update}` }] : [notAdded(left.large, 'files'), { text: ` ${limit}.${update}` }] }
    }
    if (left.big.length) {
      const limit = `${computer} takes up to ${mbText(maxFileBytes)} of files in a message`
      return { tone: 'info', parts: left.big.length === 1 ? [notAdded(left.big, 'files'), { text: ` It’s ${mbText(left.big[0].size)}, and ${limit}.${update}` }] : [notAdded(left.big, 'files'), { text: ` Together they’re over the limit: ${limit}.${update}` }] }
    }
    if (left.count) return { tone: 'danger', parts: [{ text: `Up to ${maxFiles} files per message. ` }, { text: left.count === 1 ? '1 wasn’t added.' : `${left.count} weren’t added.`, strong: true }] }
    return undefined
  }

  /** Adds picked files through the limits; resolves with the note it showed, if any. `since`: as for `addFiles`. */
  function take(picked: File[], alive?: () => boolean, since = handoverNow()): Promise<ComposerNote | undefined> {
    if (handoverNow() !== since) return Promise.resolve(undefined)
    if (attach) { attach.onPick?.(picked); return Promise.resolve(undefined) }
    if (fileOptions) { const { note } = addAnyFiles(picked); return Promise.resolve(note ? plainNote(note) : undefined) }
    if (!threadFiles) return addFiles(picked, alive, since)
    // A thread: pictures as in any composer, with their own limit; videos and other files as they are.
    const pictures = picked.filter((file) => file.type.startsWith('image/'))
    const others = picked.filter((file) => !file.type.startsWith('image/'))
    if (!others.length) return addFiles(pictures, alive, since)
    // The files' note comes last, so it is the one that shows.
    return (pictures.length ? addFiles(pictures, alive, since) : Promise.resolve(undefined)).then((picturesNote) => {
      if ((alive && !alive()) || handoverNow() !== since) return undefined
      const note = addThreadFiles(others)
      if (note) setNote(note)
      else if (!pictures.length) setNote(undefined)
      return note ?? picturesNote
    })
  }

  /**
   * Which shared files fit, checked before any is read, by the size the sharing app gave: the same limits and notes
   * as a pick. Files that don't fit are never read.
   */
  function sharedFit(all: readonly SharedFile[], read: readonly File[] = []): { fits: SharedFile[]; note?: ComposerNote } {
    // A file of unknown type (none, `*/*`, `application/octet-stream`, no known extension) is never refused before
    // it is read: it is read under the usual budget, and the add decides by its real type.
    const unknown = new Set(all.filter((item) => !sharedStandIn(item).type))
    const items = all.filter((item) => !unknown.has(item))
    const fit = sharedFitKnown(items, read)
    const fits = new Set([...fit.fits, ...unknown])
    return { fits: all.filter((item) => fits.has(item)), ...(fit.note ? { note: fit.note } : {}) }
  }

  function sharedFitKnown(items: readonly SharedFile[], read: readonly File[]): { fits: SharedFile[]; note?: ComposerNote } {
    const byStandIn = new Map(items.map((item) => [sharedStandIn(item), item] as const))
    const standIns = [...byStandIn.keys(), ...read]
    const back = (list: readonly File[]) => list.flatMap((file) => { const item = byStandIn.get(file); return item ? [item] : [] })
    if (fileOptions) {
      const { accepted, note } = addAnyFiles(standIns, true)
      return { fits: back(accepted), ...(note ? { note: plainInfo(note) } : {}) }
    }
    const room = Math.max(0, MAX_IMAGES - images.length)
    const pictures = standIns.filter((file) => file.type.startsWith('image/'))
    const tooManyPictures = pictures.length > room ? plainInfo(`Up to ${MAX_IMAGES} images per message.`) : undefined
    if (!threadFiles) return { fits: back(pictures.slice(0, room)), ...(tooManyPictures ? { note: tooManyPictures } : {}) }
    const accepted: File[] = []
    const note = addThreadFiles(standIns.filter((file) => !file.type.startsWith('image/')), true, accepted) ?? tooManyPictures
    return { fits: back([...pictures.slice(0, room), ...accepted]), ...(note ? { note } : {}) }
  }

  // A native pick ends after later renders: it adds through the latest counts, not the ones it started with.
  const takeLatest = useRef(take)
  takeLatest.current = take

  // Items shared from another app (sharedItems.ts): taken when the composer opens, or at once when it is open. The
  // files are checked against the limits first; those that fit are read one at a time (bounding the WebView's room),
  // each shown as "Getting it ready… N%", then added together through the normal add path. Closing the composer stops
  // the reads and lets go of what they read, so the WebView frees its room.
  const shareMounted = useRef(false)
  const shareReads = useRef(new Map<string, AbortController>())
  // Shared files whose tile was removed: not read if still waiting, not attached if already read.
  const shareRemoved = useRef(new Set<string>())
  // Shared files not yet added, refused or removed: handed back to this chat if the composer goes away mid-share
  // (another chat opened), so they are read again when it comes back, never lost or sent elsewhere. `since`: the
  // handover count they were taken under; once the phone changed hands they were the last person's, and go.
  const shareUnfinished = useRef(new Map<string, { item: SharedFile; since: number }>())
  const sharedFitLatest = useRef(sharedFit)
  sharedFitLatest.current = sharedFit
  /**
   * The most a shared file may be, read so far: the computer's limit for one file, and the room left in the message
   * after what the composer holds and the share's files read before it. Undefined where only the add checks (bots).
   */
  const sharedBudget = (item: SharedFile, before: readonly File[]): number | undefined => {
    if (!threadFiles || item.mimeType.startsWith('image/')) return undefined
    const held = filesRef.current.reduce((sum, entry) => sum + entry.file.size, 0) + before.filter((file) => !file.type.startsWith('image/')).reduce((sum, file) => sum + file.size, 0)
    return Math.max(0, Math.min(threadFiles.support?.maxFileBytes ?? Number.MAX_SAFE_INTEGER, maxFileBytes - held))
  }
  const sharedBudgetLatest = useRef(sharedBudget)
  sharedBudgetLatest.current = sharedBudget
  useEffect(() => {
    if (!draftKey) return undefined
    shareMounted.current = true
    const key = draftKey
    const handover = () => handoverOf(key)
    const takeShared = async () => {
      const handoff = takeHandoff(key)
      if (!handoff) return
      const since = handover()
      if (handoff.text) setText((current) => appendSharedText(current, handoff.text))
      if (!handoff.files.length) return
      const { fits, note: limitNote } = sharedFitLatest.current(handoff.files)
      if (limitNote) setNote(limitNote)
      const entries = fits.map((item, index) => ({ id: `share-${Date.now()}-${index}-${item.uri}`, item, read: 0 }))
      setReadying((current) => [...current, ...entries])
      for (const { id, item } of entries) shareUnfinished.current.set(id, { item, since })
      const loaded: Array<{ id: string; file: File }> = []
      const failed: Array<{ name: string; reason: 'space' | 'unreadable' }> = []
      // Each over-budget note as it was when its read stopped, not worked out again from the room left at the end.
      const overLimitNotes: ComposerNote[] = []
      // The files read so far whose tile is still there: a removed one no longer takes room from the rest.
      const keptSoFar = () => loaded.filter((entry) => !shareRemoved.current.has(entry.id)).map((entry) => entry.file)
      for (const { id, item } of entries) {
        if (!shareMounted.current || handover() !== since) break
        // Removed before its turn: never read.
        if (shareRemoved.current.has(id)) continue
        const stop = new AbortController()
        shareReads.current.set(id, stop)
        let shown = 0
        let budgetBefore: File[] = []
        const onProgress = (read: number) => {
          // A few updates a second at most: one per percent.
          if (item.size > 0 && read - shown < item.size / 100) return
          shown = read
          if (shareMounted.current) setReadying((current) => current.map((entry) => (entry.id === id ? { ...entry, read } : entry)))
        }
        try {
          // The files the budget counted, kept so a refusal can say why even if one of them is removed meanwhile.
          const before = keptSoFar()
          budgetBefore = before
          const file = await loadSharedFile(item, { onProgress, signal: stop.signal, maxBytes: sharedBudgetLatest.current(item, before) })
          loaded.push({ id, file })
        } catch (error) {
          if (stop.signal.aborted) continue
          if (error instanceof SharedFileError && error.reason === 'limit') {
            // Counted with the files read before it, as its budget was, so the note says why even when those are
            // the reason; taken now and kept as it is.
            const standIn = sharedStandIn({ ...item, size: error.read })
            const note = sharedFitLatest.current([], [...keptSoFar(), standIn]).note
              ?? sharedFitLatest.current([], [...budgetBefore, standIn]).note
              ?? plainInfo(`${item.name} wasn’t added. It’s over the size limit.`)
            overLimitNotes.push(note)
          }
          else failed.push({ name: item.name, reason: error instanceof SharedFileError && error.reason === 'space' ? 'space' : 'unreadable' })
        } finally {
          shareReads.current.delete(id)
        }
      }
      if (!shareMounted.current || handover() !== since) return
      // One add for the whole share, checked again against what the composer holds now; then one note for it all.
      // A tile removed after its read is not attached.
      const kept = keptSoFar()
      // Still unfinished until added: a composer left while pictures are prepared hands them back, and adds nothing.
      const takeNote = kept.length ? await takeLatest.current(kept, () => shareMounted.current) : undefined
      if (!shareMounted.current) return
      for (const { id } of entries) { shareRemoved.current.delete(id); shareUnfinished.current.delete(id) }
      setReadying((current) => current.filter((entry) => !entries.some((done) => done.id === entry.id)))
      const notes = [limitNote, ...overLimitNotes, takeNote, failed.length ? plainInfo(sharedLoadNote(failed)) : undefined]
        .filter((note): note is ComposerNote => !!note)
        .filter((note, index, all) => all.findIndex((other) => noteText(other) === noteText(note)) === index)
      if (notes.length) setNote({ tone: notes.some((note) => note.tone === 'danger') ? 'danger' : 'info', parts: notes.flatMap((note, index) => (index ? [{ text: ' ' }, ...note.parts] : note.parts)) })
    }
    void takeShared()
    const onShare = (event: Event) => { if ((event as CustomEvent<string>).detail === key) void takeShared() }
    window.addEventListener(COMPOSER_SHARE_EVENT, onShare)
    // The phone changed hands: the last person's shared files stop being read and their tiles go.
    const onHandover = () => {
      let dropped = false
      for (const [id, { since }] of shareUnfinished.current) {
        if (since === handover()) continue
        shareReads.current.get(id)?.abort()
        shareUnfinished.current.delete(id)
        shareRemoved.current.delete(id)
        dropped = true
      }
      if (dropped) setReadying((current) => current.filter((entry) => shareUnfinished.current.has(entry.id)))
    }
    window.addEventListener(COMPOSER_HANDOVER_EVENT, onHandover)
    return () => {
      shareMounted.current = false
      window.removeEventListener(COMPOSER_SHARE_EVENT, onShare)
      window.removeEventListener(COMPOSER_HANDOVER_EVENT, onHandover)
      // Stopped only when the composer is really gone, not when React runs this again at once (StrictMode).
      setTimeout(() => {
        if (shareMounted.current) return
        for (const stop of shareReads.current.values()) stop.abort()
        shareReads.current.clear()
        const unfinished = [...shareUnfinished.current].filter(([id, { since }]) => !shareRemoved.current.has(id) && since === handover()).map(([, { item }]) => item)
        shareUnfinished.current.clear()
        shareRemoved.current.clear()
        if (unfinished.length) handToComposer(key, unfinished, handover)
      }, 0)
    }
  }, [draftKey])

  /** In the app: the camera, or the iOS photo library, through the camera plugin rather than the system's chooser. */
  function fromNative(source: 'camera' | 'library') {
    setAttaching(false)
    setCameraChoice(false)
    const room = fileOptions ? fileOptions.max - files.length : MAX_IMAGES - images.length
    const since = handoverNow()
    const picking = source === 'camera' ? takePhoto().then((file) => [file]) : pickPhotos(attach ? 0 : Math.max(1, room))
    picking.then((picked) => takeLatest.current(picked, undefined, since), (error: unknown) => {
      // The last person's camera or library failing says nothing to the next one.
      if (handoverNow() !== since) return
      if (!photoCancelled(error)) setError(error instanceof Error ? error.message : 'The photo could not be read.')
    })
  }

  function removeFile(id: string) {
    const gone = files.find((entry) => entry.id === id)
    if (gone) releaseFile(gone)
    // The note about a refused file goes with it.
    if (gone?.refusal) setNote(undefined)
    setFiles((current) => current.filter((entry) => entry.id !== id))
  }

  const closeEmoji = useCallback(() => setEmoji('closed'), [])
  // The text takes no edits while dictating, emoji included.
  useEffect(() => { if (dictating) setEmoji('closed') }, [dictating])

  /** Emoji in the keyboard's place: the keyboard goes down and the panel opens in its space. */
  function openEmoji() {
    const element = field.current
    emojiRange.current = element ? { start: element.selectionStart, end: element.selectionEnd } : undefined
    if (element && document.activeElement === element) element.blur()
    setEmoji('open')
  }

  /** The keyboard back in the panel's place, with the caret after the last emoji. */
  function showKeyboard() {
    const element = field.current
    if (!element) return
    allowKeyboard(element)
    setEmoji('leaving')
    element.focus()
    const range = emojiRange.current
    if (range) element.setSelectionRange(range.start, range.end)
  }

  // Leaving, the panel goes once the keyboard is up; without a soft keyboard (a hardware one, a desktop), soon after.
  const keyboardOpen = useKeyboardOpen()
  useEffect(() => {
    if (emoji !== 'leaving') return undefined
    if (keyboardOpen) { setEmoji('closed'); return undefined }
    const timer = window.setTimeout(() => setEmoji('closed'), KEYBOARD_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [emoji, keyboardOpen])
  // Back, or a tap outside the composer (on the transcript), closes the panel.
  useBackHandler(emoji === 'open', closeEmoji)
  useEffect(() => {
    if (emoji !== 'open') return undefined
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || wrap.current?.contains(event.target)) return
      setEmoji('closed')
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [emoji])

  /** An emoji goes where the caret (or selection) was when the panel opened; the next one follows it. */
  function insertEmoji(emoji: string) {
    // A pick from a panel still open as dictation starts: the words' place stays as shown.
    if (dictating) return
    const range = emojiRange.current
    const start = range ? Math.min(range.start, text.length) : text.length
    const end = range ? Math.min(Math.max(range.end, start), text.length) : text.length
    emojiRange.current = { start: start + emoji.length, end: start + emoji.length }
    setText(text.slice(0, start) + emoji + text.slice(end))
    setCaret(start + emoji.length)
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!controls && !fileOptions && !attach?.onPick) return
    const pasted = [...event.clipboardData.files].filter((file) => fileOptions || attach || threadFiles || file.type.startsWith('image/'))
    if (!pasted.length) return
    event.preventDefault()
    take(pasted)
  }

  /** Copied or cut words keep the links of the threads named in them. */
  function onCopy(event: ClipboardEvent<HTMLTextAreaElement>, cut = false) {
    const { selectionStart: start, selectionEnd: end } = event.currentTarget
    const inside = tokens.filter((token) => token.thread && token.start >= start && token.end <= end)
    if (!inside.length) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', withThreadLinks(text.slice(start, end), inside.map((token) => ({ ...token, start: token.start - start, end: token.end - start }))).text)
    if (cut) applyEdit(text.slice(0, start) + text.slice(end), start)
  }

  function onType(event: ChangeEvent<HTMLTextAreaElement>) {
    const { value, selectionStart } = event.target
    const whole = withoutCutThreads(text, value, tokens)
    if (whole) return applyEdit(whole.text, whole.caret)
    setText(value)
    setCaret(selectionStart)
    setDismissedFor(undefined)
    const kept = remapBotTokens(text, value, tokens, selectionStart)
    setBotTokens({ text: value, tokens: kept })
    if (!composing.current) nameWhole(text, event.target, kept)
  }

  /** A whole name typed in the box since it had `previous` is named, in its own letters. */
  function nameWhole(previous: string, { value, selectionStart }: HTMLTextAreaElement, tokens: readonly BotToken[]) {
    const one = names && nameTyped(previous, value, selectionStart, names.all)
    if (!one) return
    const draft = withName(value, one, tokens)
    if (draft.text !== value) typingAt.current = { value, start: selectionStart, end: selectionStart }
    setText(draft.text)
    setBotTokens(draft)
  }

  const actionLabel = saves ? 'Save' : hasContent ? (active ? (goesIntoReply() ? 'Steer message' : 'Queue message') : 'Send') : active ? 'Stop' : 'Send'
  const shownPlaceholder = placeholder ?? (active ? (steers ? 'Steer the reply' : 'Queue a message') : 'Message')
  // The microphone sits left of send whatever the box holds, as on the desktop (ComposerFooter.tsx): keyboard up or
  // down, with words, a reply quote or files waiting, and while a reply runs too (the words then go as typed text does,
  // queued or steered by the send setting). Words already typed stay: dictated ones go at the caret or over the
  // selection. Only voice chat gives way to Send once there are words (ActionButton).
  // Dictating puts Done in send's place (in place of Stop during a reply) and keeps its own controls until it ends.
  const dictateShown = !!voice && !dictating
  // One row, as the phone app's thread composer (ThreadComposer.kt): emoji at the start of the field, attach and the
  // microphone at its end, and send as its own circle beside it. Emoji stays while there is text: it adds at the caret.
  const inline = oneRow
  // A thread's files (pictures aside): their count and size, shown only while near a limit.
  const fileBytes = files.reduce((sum, entry) => sum + entry.file.size, 0)
  const nearCount = !!filesSupport?.files && files.length > 0 && files.length >= maxFiles - 1
  const nearBytes = !!filesSupport?.files && fileBytes >= maxFileBytes * 0.75
  const limits = (nearCount || nearBytes) && (
    <div className="m-composer__limits" aria-live="polite">
      {nearCount ? <b>{files.length} of {maxFiles} files</b> : <span>{files.length} {files.length === 1 ? 'file' : 'files'}</span>}
      {nearBytes && <b>{maxFileBytes >= 1024 * 1024 * 1024 ? (fileBytes / 1024 / 1024 / 1024).toFixed(1) : megabytes(fileBytes).toFixed(1)} of {mbText(maxFileBytes)}</b>}
    </div>
  )
  const attachLabel = fileOptions ? 'Attach files' : threadFiles || attach ? 'Attach' : 'Attach images'
  const top = (
    <>
      {note && (
        <div className={`m-composer__note m-composer__note--${note.tone}`} role={note.tone === 'danger' ? 'alert' : 'status'}>
          {note.tone === 'danger' ? <AlertTriangle size={18} aria-hidden="true" /> : <Info size={18} aria-hidden="true" />}
          <p>{note.parts.map((part, index) => (part.strong ? <b key={index}>{part.text}</b> : <Fragment key={index}>{part.text}</Fragment>))}</p>
          <button type="button" className="m-composer__note-close" aria-label="Dismiss" onClick={dismissNote}><X size={18} /></button>
        </div>
      )}
      {unsent && (
        <div className="m-composer__note m-composer__note--info" role="status">
          <Info size={18} aria-hidden="true" />
          <p><b>{unsent.uncertain ? 'May have been sent:' : 'Couldn’t send:'}</b> {unsentPreview(unsent.draft)}{unsent.refused && <span className="m-composer__note-why"> {unsent.refused.message}</span>}</p>
          <button type="button" className="m-composer__note-action" onClick={() => { putBack(unsent); setUnsent(undefined) }}>Restore</button>
          <button type="button" className="m-composer__note-close" aria-label={`Let go of ${unsentPreview(unsent.draft)}`} onClick={dismissUnsent}><X size={18} /></button>
        </div>
      )}
      {dictation.preparing && (
        <div className="m-composer__voice-preparing" role="status">
          <p>{dictation.preparing}</p>
          <button type="button" onClick={dictation.cancelPreparing}>Cancel</button>
        </div>
      )}
      {(images.length > 0 || files.length > 0 || readying.length > 0 || skill) && (
        // One row of 88 px tiles that scrolls sideways: a picture's thumbnail, a video's frame with its length, a file's
        // icon and short name. A tap opens one, and Remove is the accent circle on each tile's corner. A picked skill is
        // a chip before them.
        <div className="m-composer__attachments" data-tiles={images.length + files.length + readying.length > 0 || undefined}>
          {skill && (
            <span className="m-attachment m-attachment--skill">
              <Sparkles size={14} />
              <span>{skill.name}</span>
              <button type="button" aria-label={`Remove skill ${skill.name}`} onClick={() => setSkill(undefined)}><X size={13} /></button>
            </span>
          )}
          {images.map((image) => (
            <AttachmentTile key={image.id} kind="picture" name={image.name} src={image.preview} onOpen={() => setViewing({ src: image.preview, name: image.name })} onRemove={() => setImages((current) => current.filter((entry) => entry.id !== image.id))} />
          ))}
          {files.map((file) => (
            <AttachmentTile key={file.id} kind={file.kind} name={file.name} src={file.preview ?? file.poster} durationMs={file.durationMs} refused={!!file.refusal}
              onOpen={() => (file.preview ? setViewing({ src: file.preview, name: file.name }) : void openDraftFile(file.name, file.file))} onRemove={() => removeFile(file.id)} />
          ))}
          {readying.map(({ id, item, read }) => (
            <span key={id} className="m-composer__readying" role="status" aria-label={`${item.name}: ${readyingText(read, item.size)}`}>
              <AttachmentTile kind={item.mimeType.startsWith('image/') ? 'picture' : item.mimeType.startsWith('video/') ? 'video' : 'file'} name={item.name} busy onRemove={() => { shareRemoved.current.add(id); shareReads.current.get(id)?.abort(); setReadying((current) => current.filter((entry) => entry.id !== id)) }} />
              <span className="m-composer__readying-text" aria-hidden="true">{readyingText(read, item.size)}</span>
            </span>
          ))}
        </div>
      )}
      {attach?.tiles}
      {limits}
      {draftLink.strip}
      {replying}
      <ComposerQuoteStrip quotes={quotes} onRemove={(index) => setQuotes((current) => current.filter((_, at) => at !== index))} />
    </>
  )
  const shows = { text: text.trim(), quotes: quotes.length, files: images.length + files.length + readying.length + (attach?.count ?? 0), said: !!note || !!unsent || !!dictation.error, read: attachmentsRead }
  if (inUse) inUse.current = emoji !== 'closed' || dictationBusy || attaching || cameraChoice || keySaving || shows.said
  const shown = useRef(shows)
  useEffect(() => {
    const was = shown.current
    shown.current = shows
    // The draft's own files, still being read when the thread opened, are nothing new.
    if (!away || !was.read) return
    if (shows.quotes > was.quotes) onWanted?.('reply')
    else if ((shows.text && shows.text !== was.text) || shows.files > was.files || (shows.said && !was.said)) onWanted?.('shown')
  })
  const spot = dictationSpot(dictationRange, text)
  useLayoutEffect(() => { if (marks.current && field.current) marks.current.scrollTop = field.current.scrollTop })
  const marked = tokens.flatMap((token) => { const look = token.thread ? {} : names?.look(token.id); return look ? [{ ...token, look }] : [] }).sort((a, b) => a.start - b.start)
  const input = (
    <div className="m-composer__text" data-dictating={dictating || undefined}>
      {marked.length > 0 && !dictating && (
        // The same words under the text box, unseen, with the chip's shape and icon where each thread's name stands, and
        // the colour and face of whom a Group's message names.
        <div ref={marks} className="m-composer__input m-composer__marks" aria-hidden="true">
          {marked.map(({ start, end, thread, look }, index) => {
            const head = thread ? THREAD_CHIP_HEAD : '@'
            return <Fragment key={start}>{text.slice(marked[index - 1]?.end ?? 0, start)}<mark className={thread ? undefined : 'is-name'} style={look.style}><span>{head}{thread ? <MessageSquare size={14} /> : look.face && <>{NO_BREAK}<span>{look.face}</span>{NO_BREAK}</>}</span>{text.slice(start + head.length, end)}</mark></Fragment>
          })}
          {text.slice(marked.at(-1)!.end)}
        </div>
      )}
      <textarea
        ref={field}
        className="m-composer__input"
        rows={1}
        value={text}
        placeholder={dictating ? undefined : shownPlaceholder}
        aria-label={saves ? 'Edit message' : 'Message'}
        enterKeyHint={finePointer ? 'send' : 'enter'}
        disabled={disabled}
        // The words go where the text shows them: it takes no typing until they are in.
        readOnly={dictating}
        onChange={onType}
        onSelect={(event) => {
          const box = event.currentTarget
          const off = composing.current || box.selectionStart !== box.selectionEnd ? undefined : caretOffChip(box.selectionStart, caret, tokens)
          if (off !== undefined) box.setSelectionRange(off, off)
          setCaret(off ?? box.selectionStart)
        }}
        onCompositionStart={() => { composing.current = true; composedFrom.current = text }}
        onCompositionEnd={(event) => {
          composing.current = false
          setCaret(event.currentTarget.selectionStart)
          nameWhole(composedFrom.current, event.currentTarget, tokens)
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onCopy={onCopy}
        onCut={(event) => onCopy(event, true)}
        onScroll={(event) => { if (marks.current) marks.current.scrollTop = event.currentTarget.scrollTop }}
        // A tap on the box while the emoji panel is open brings the keyboard back in its place.
        onFocus={() => setEmoji((current) => (current === 'open' ? 'leaving' : current))}
        // Focus given back after dictation keeps the keyboard down (inputmode none) until the box is tapped.
        onPointerDown={(event) => allowKeyboard(event.currentTarget)}
        onBlur={(event) => allowKeyboard(event.currentTarget)}
      />
      {dictating && <DictationText text={text} start={spot.start} end={spot.end} words={dictation.words} pending={dictation.transcribing} />}
    </div>
  )
  // The row under the text while dictating.
  const recorder = dictating && (
    <DictationRecorder
      phase={dictation.isRecording ? 'recording' : 'transcribing'}
      duration={dictation.recordingDuration}
      levels={dictation.levels}
      onCancel={dictation.cancel}
    />
  )
  const voiceError = dictation.error && !dictating && (
    <DictationError
      message={dictation.error}
      retryDisabled={disabled || dictation.recordingPending || dictation.transcribing}
      resend={dictation.canResend}
      onRetry={dictation.canResend ? resendDictation : startDictation}
      onDismiss={dismissDictationError}
    />
  )
  return (
    <div ref={wrap} className="m-composer-wrap" {...(away ? { 'data-away': true, 'aria-hidden': true } : {})}>
      {suggestions.length > 0 && (
        <div className="m-command-suggestions" data-names={names && ''} role="listbox" aria-label={commandQuery !== undefined ? 'Commands' : 'Suggestions'}>
          {suggestions.map((item, index) => (
            <Fragment key={item.key}>
              {item.section && item.section !== suggestions[index - 1]?.section && <p className="m-command-suggestions__label" aria-hidden="true">{item.section}</p>}
              <button
                type="button"
                role="option"
                aria-selected={index === highlight}
                aria-label={suggestionLabel(item)}
                className="m-command"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickSuggestion(item)}
              >
                <SuggestionBody item={item} />
              </button>
            </Fragment>
          ))}
        </div>
      )}
      <form
        className={inline ? 'm-composer m-composer--inline' : 'm-composer'}
        onSubmit={submit}
        data-active={active || undefined}
        data-controls={controls ? '' : undefined}
      >
        {inline ? (
          <>
            <div className="m-composer__field">
              {top}
              <div className="m-composer__row">
                <EmojiButton disabled={disabled || dictating} panel={emojiPanelId} open={emoji !== 'closed'} onOpen={openEmoji} onKeyboard={showKeyboard} />
                {input}
                {!dictating && accessory}
                {(controls || fileOptions || attach?.onPick) && !dictating && (
                  <button type="button" className={fileOptions ? 'm-composer__icon m-composer__attach' : 'm-composer__icon'} aria-label={attachLabel} disabled={disabled} aria-haspopup="dialog" onClick={() => setAttaching(true)}>
                    {attach ? <Plus size={20} /> : <Paperclip size={20} />}
                  </button>
                )}
                {dictateShown && <DictateButton voice={voice} />}
                {dictating && <span className="m-composer__gap" aria-hidden="true" />}
              </div>
              {recorder}
              {voiceError}
            </div>
            <ActionButton label={actionLabel} saves={saves} hasContent={hasContent} active={active} canSend={canSend} onStop={onStop} voice={voice} onVoiceChat={onVoiceChat} />
          </>
        ) : (
          <>
            {top}
            <div className="m-composer__row">
              {input}
              <EmojiButton disabled={disabled || dictating} panel={emojiPanelId} open={emoji !== 'closed'} onOpen={openEmoji} onKeyboard={showKeyboard} />
              {fileOptions && !dictating && (
                <button type="button" className="m-composer__icon m-composer__attach" aria-label="Attach files" disabled={disabled} aria-haspopup="dialog" onClick={() => setAttaching(true)}>
                  <Paperclip size={18} />
                </button>
              )}
              {dictateShown && <DictateButton voice={voice} />}
              <ActionButton label={actionLabel} saves={saves} hasContent={hasContent} active={active} canSend={canSend} onStop={onStop} voice={voice} onVoiceChat={onVoiceChat} />
            </div>
            {recorder}
            {voiceError}
          </>
        )}
        {/* Camera opens the camera at once; Photos the picture library; Files any file (a bot chat, and a thread whose
            computer takes files). A thread whose computer takes videos takes them from the camera and the library too. */}
        <input
          ref={camera}
          type="file"
          accept={threadTakesVideos ? 'image/*,video/*' : 'image/*'}
          capture="environment"
          hidden
          aria-hidden
          tabIndex={-1}
          data-testid="composer-camera-input"
          onChange={(event) => (native.videoChoice ? onCaptured(event.target) : onPicked(event.target))}
        />
        <input
          ref={photos}
          type="file"
          accept={threadTakesVideos ? 'image/*,video/*' : 'image/*'}
          multiple
          hidden
          aria-hidden
          tabIndex={-1}
          data-testid={fileOptions || attach || threadTakesFiles ? 'composer-photo-input' : 'composer-file-input'}
          onChange={(event) => onPicked(event.target)}
        />
        {native.videoChoice && (
          <input
            ref={photoCamera}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            aria-hidden
            tabIndex={-1}
            data-testid="composer-photo-camera-input"
            onChange={(event) => onCaptured(event.target)}
          />
        )}
        {threadTakesVideos && native.videoChoice && (
          <input
            ref={videoCamera}
            type="file"
            accept="video/*"
            capture="environment"
            hidden
            aria-hidden
            tabIndex={-1}
            data-testid="composer-video-input"
            onChange={(event) => onPicked(event.target)}
          />
        )}
        {(fileOptions || attach || threadTakesFiles) && (
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            aria-hidden
            tabIndex={-1}
            data-testid="composer-file-input"
            onChange={(event) => onPicked(event.target)}
          />
        )}
      </form>
      {viewing && (
        // The message's other pictures are a swipe away.
        <ImageGalleryContext.Provider value={[...images.map((image) => ({ src: image.preview, name: image.name })), ...files.flatMap((file) => (file.preview ? [{ src: file.preview, name: file.name }] : []))]}>
          <ImageLightbox src={viewing.src} name={viewing.name} onClose={() => setViewing(undefined)} />
        </ImageGalleryContext.Provider>
      )}
      {keyShape && (
        <div className="m-composer__note m-composer__note--info m-composer__key-hint" role="status" data-testid="key-hint">
          <Lock size={16} aria-hidden="true" />
          {/* As on the desktop, a refusal takes the words' place. */}
          <p className="m-composer__key-hint-words">{keyError ?? (keyHint?.shared ? 'Looks like a key. Whoever reads this message can use it.' : 'Looks like a key.')}</p>
          {/* The two buttons stay together: beside the words where they fit, else on the next line at the right. */}
          <div className="m-composer__key-hint-actions">
            {keyHint?.save && (
              <button type="button" className="m-composer__note-action" disabled={keySaving} onPointerDown={(event) => event.preventDefault()} onClick={() => { void saveKey() }}>Save as secret</button>
            )}
            {keyHint?.shared && (
              <button type="button" className="m-composer__note-action" onPointerDown={(event) => event.preventDefault()} onClick={removeKey}>Remove it</button>
            )}
            {/* As Send: nothing to choose while nothing can go. */}
            <button type="button" className="m-composer__note-action" disabled={keySaving || !canSend || dictating} onPointerDown={(event) => event.preventDefault()} onClick={() => { void submit() }}>{saves ? 'Save as is' : 'Send as is'}</button>
          </div>
        </div>
      )}
      <Sheet open={attaching} title={cameraChoice ? 'Camera' : 'Attach'} onClose={() => { setAttaching(false); setCameraChoice(false) }}>
        {cameraChoice ? (
          <div className="m-list">
            <ListRow leading={<span className="m-row__icon"><Camera /></span>} title="Photo" detail="Take a photo" onClick={() => (native.camera ? fromNative('camera') : choose(photoCamera))} />
            <ListRow leading={<span className="m-row__icon"><HugeiconsIcon icon={Video01Icon} size={20} strokeWidth={1.5} aria-hidden /></span>} title="Video" detail="Record a video" onClick={() => choose(videoCamera)} />
          </div>
        ) : threadFiles ? (
          // A thread: Camera and Photos take videos too, and Files any file, where the computer takes them.
          <>
            <div className="m-list">
              {(native.camera || !finePointer) && (
                <ListRow
                  leading={<span className="m-row__icon"><Camera /></span>}
                  title="Camera"
                  detail={threadTakesVideos ? 'Take a photo or a video' : 'Take a photo'}
                  onClick={() => (threadTakesVideos ? (native.videoChoice ? setCameraChoice(true) : choose(camera)) : native.camera ? fromNative('camera') : choose(camera))}
                />
              )}
              <ListRow
                leading={<span className="m-row__icon"><Image /></span>}
                title="Photos"
                detail={threadTakesVideos ? 'Pictures and videos from your library' : <span className="m-row__warn">Pictures only. Update Mousse on {threadFiles.computerName ?? 'this computer'} to send videos</span>}
                onClick={() => (!threadTakesVideos && native.library ? fromNative('library') : choose(photos))}
              />
              <ListRow
                leading={<span className="m-row__icon"><FileText /></span>}
                title="Files"
                detail={threadTakesFiles ? 'Any file: documents, archives, code' : <span className="m-row__warn">Update Mousse on {threadFiles.computerName ?? 'this computer'} to send files</span>}
                onClick={() => (threadTakesFiles ? choose(picker) : filesRefused())}
              />
            </div>
            {filesSupport?.files && <p className="m-sheet__foot">Up to {filesSupport.maxFiles} files and {mbText(filesSupport.maxBytes)} per message.</p>}
          </>
        ) : (
          <div className="m-list">
            {(native.camera || !finePointer) && <ListRow leading={<span className="m-row__icon"><Camera /></span>} title="Camera" detail="Take a photo" onClick={() => native.camera ? fromNative('camera') : choose(camera)} />}
            <ListRow leading={<span className="m-row__icon"><Image /></span>} title="Photos" detail="Choose from your library" onClick={() => native.library ? fromNative('library') : choose(photos)} />
            {(fileOptions || attach) && <ListRow leading={<span className="m-row__icon"><FileText /></span>} title="Files" detail={`Documents and other files${fileOptions ? `, up to ${fileOptions.max}` : ''}`} onClick={() => choose(picker)} />}
          </div>
        )}
      </Sheet>
      <EmojiPanel id={emojiPanelId} open={emoji !== 'closed'} onClose={closeEmoji} onPick={insertEmoji} />
      {speech && (
        <SpeechModelSheet
          open={dictation.chooser.open}
          kind="dictation"
          speech={speech}
          continues={dictation.chooser.continues}
          onClose={dictation.chooser.close}
          onChosen={() => dictation.chooser.chosen(askedModel)}
        />
      )}
      {controls && <SkillSheet key={sheetKey} open={sheet === 'skills'} onClose={() => setSheet(undefined)} skills={controls.skills} initialQuery={skillQuery} onSelect={(picked) => { setSkill(picked); field.current?.focus() }} />}
    </div>
  )
}

function suggestionLabel(item: Suggestion): string {
  switch (item.kind) {
    case 'command': return `/${item.command.name}${item.section === 'Recent' ? ', recent' : ''}`
    case 'skill': return `Skill ${item.skill.name}`
    case 'bot': return `${item.bot.adds ? 'Add' : 'Tag'} ${item.bot.name}${item.bot.detail ? `, ${item.bot.detail}` : ''}`
  }
}

function SuggestionBody({ item }: { item: Suggestion }) {
  switch (item.kind) {
    case 'command':
      return (
        <>
          <span className="m-command__head">
            {item.section === 'Recent' && <Clock size={13} aria-hidden="true" />}
            <span className="m-command__name">/{item.command.name}{item.command.argsHint && <span className="m-command__args"> {item.command.argsHint}</span>}</span>
          </span>
          <span className="m-command__detail">{item.command.description}</span>
        </>
      )
    case 'skill':
      return (
        <>
          <span className="m-command__head"><Sparkles size={14} aria-hidden="true" /><span className="m-command__name">{item.skill.name}</span></span>
          {item.skill.description && <span className="m-command__detail">{item.skill.description}</span>}
        </>
      )
    case 'bot':
      return (
        <span className="m-command__head">
          {item.bot.face ?? <Bot size={14} aria-hidden="true" />}
          <span className="m-command__name">@{item.bot.name}</span>
          {item.bot.detail && <span className="m-command__owner">{item.bot.detail}</span>}
          {item.bot.adds && <Plus size={18} aria-hidden="true" />}
        </span>
      )
  }
}

/**
 * Opens the emoji panel in the keyboard's place; the box keeps its caret, so the emoji go where it was. While the
 * panel is open it is the keyboard button, which brings the keyboard back in the same space.
 */
function EmojiButton({ disabled, panel, open, onOpen, onKeyboard }: { disabled: boolean; panel: string; open: boolean; onOpen(): void; onKeyboard(): void }) {
  return (
    <button
      type="button"
      className="m-composer__icon"
      aria-label={open ? 'Show keyboard' : 'Emoji'}
      aria-expanded={open}
      aria-controls={open ? panel : undefined}
      disabled={disabled}
      onPointerDown={(event) => event.preventDefault()}
      onClick={open ? onKeyboard : onOpen}
    >
      {open ? <Keyboard size={18} /> : <Smile size={18} />}
    </button>
  )
}

interface VoiceAction {
  recording: boolean
  /** Recording or transcribing: Done is in send's place, usable while recording. */
  dictating: boolean
  busy: boolean
  disabled: boolean
  onStart(): void
  onStop(): void
}

/** The quiet microphone beside send (composer-dictate-btn); a spinner while it checks the model or transcribes. */
function DictateButton({ voice }: { voice: VoiceAction }) {
  return (
    <button
      type="button"
      className="m-composer__icon m-composer__dictate"
      aria-label="Voice input"
      aria-busy={voice.busy || undefined}
      disabled={voice.disabled}
      // The box keeps focus, so the caret and selection it had are where the words go.
      onPointerDown={(event) => event.preventDefault()}
      onClick={voice.onStart}
    >
      {voice.busy ? <Loader2 size={18} className="m-speech-spin" /> : <Mic size={18} />}
    </button>
  )
}

function ActionButton({ label, saves, hasContent, active, canSend, onStop, voice, onVoiceChat }: { label: string; saves: boolean; hasContent: boolean; active: boolean; canSend: boolean; onStop(): void; voice?: VoiceAction; onVoiceChat?(): void }) {
  // As the desktop's recorder: dictating turns the send slot into Done, which puts the words in the text.
  if (voice?.dictating) {
    return (
      <button
        type="button"
        className="m-composer__action m-composer__action--done"
        aria-label="Done, insert the text"
        disabled={!voice.recording}
        onPointerDown={(event) => event.preventDefault()}
        onClick={voice.onStop}
      >
        <Check size={20} strokeWidth={2.2} />
      </button>
    )
  }
  if (!hasContent && !active && onVoiceChat) {
    return (
      <button type="button" className="m-composer__action m-composer__action--voice" aria-label="Voice chat" title="Voice chat" disabled={voice?.busy} onClick={onVoiceChat}>
        <AudioWave size={18} />
      </button>
    )
  }
  if (!hasContent && active) {
    return (
      <button type="button" className="m-composer__action m-composer__action--stop" aria-label="Stop" onClick={onStop}>
        <Stop size={18} />
      </button>
    )
  }
  return (
    // Pressing it keeps focus in the box, so the keyboard stays up for the next message (as in WhatsApp).
    <button type="submit" className="m-composer__action" aria-label={label} disabled={!canSend} data-ready={canSend || undefined} onPointerDown={(event) => event.preventDefault()}>
      {saves ? <Check size={19} /> : <ArrowUp size={19} />}
    </button>
  )
}
