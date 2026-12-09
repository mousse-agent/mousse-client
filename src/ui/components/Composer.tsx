import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react'
import type { ChatMode, ComposerCommand, ComposerSkill, ContextUsage, ImageAttachment, LlmProviderOption } from '../../connection/types'
import { ArrowTurnForward, ArrowUp, AudioWave, Bot, Camera, Check, Clock, FileText, Image, Keyboard, Layers, Loader2, Mic, Paperclip, Smile, Sparkles, Stop, X, Zap } from './icons'
import type { ComputerSpeech } from '../../connection/speech'
import { useDictation } from '../speech/useDictation'
import { insertTranscript } from '../speech/insertTranscript'
import { DictationError, DictationRecorder, DictationText } from '../speech/DictationParts'
import { SpeechModelSheet } from '../speech/SpeechModelSheet'
import { useFinePointer } from '../hooks/useMediaQuery'
import { loadBotTokens, loadDraft, loadDraftSkill, loadRecentCommands, rememberCommand, saveBotTokens, saveDraft, saveDraftSkill, type SendMode } from '../lib/composerPrefs'
import { loadDraftAttachments, saveDraftAttachments } from '../lib/draftAttachments'
import { botMention, expandBotTokens, mentionQuery, remapBotTokens, replaceRange, skillSlashQuery, taggableBots, visibleLength, type BotToken, type TaggableBot } from '../lib/composerText'
import { EmojiPanel } from './EmojiPanel'
import { useKeyboardOpen } from '../hooks/useVisualViewport'
import { useBackHandler } from '../state/router'
import { MAX_IMAGES, readImage, type PendingImage } from '../lib/images'
import { pendingFile, releaseFile, type PendingFile } from '../lib/pendingFiles'
import { ProviderIcon } from './providerIcons'
import { Sheet } from './Sheet'
import { nativePhotoSources, photoCancelled, pickPhotos, takePhoto } from '../lib/nativePhotos'
import { ListRow } from './primitives'
import { ContextRing, ContextSheet, ModelSheet, SkillSheet, isPlanless, modelLabel, runSettingsOf, type PermissionView } from './ComposerSheets'
import { ComposerQuoteStrip, useComposerQuotes } from './ComposerQuotes'
import { expandQuotes, quotesOfMessage, registerQuote } from '../lib/composerQuotes'

/** How long a closing emoji panel waits for the soft keyboard to take its place before it goes anyway. */
const KEYBOARD_WAIT_MS = 600

/**
 * The model button in the composer's footer, with the context ring (a new thread). A thread leaves it out: its title
 * bar holds the model button (ThreadTitleBar), as the phone app's thread settings, and the composer is one row.
 */
export interface ComposerModelControls {
  providers: LlmProviderOption[]
  /** The thread's model, or the computer's default. */
  providerId?: string
  /** The account the model runs on, where the selection names one. */
  instanceId?: string
  modelId?: string
  /** `instanceId` is the account of the row the model was picked from. */
  onSelectModel(providerId: string, modelId: string, instanceId?: string): void
  /** The thread's permission mode, shown in the model sheet; it is changed on the computer. */
  permission?: PermissionView
  /** The model sheet opened: read the computer's models and the thread's settings again. */
  onOpenSettings?(): void
  /** The thread's settings are being read: the model sheet takes no change until they are in. */
  settingsLoading?: boolean
  usage?: ContextUsage
  favorites: Set<string>
  onToggleFavorite(key: string): void
}

/** What the computer's composer offers; without it the composer is a plain text box. */
export interface ComposerControls {
  /** The model button and context ring in a footer under the text; without it the composer is one row. */
  model?: ComposerModelControls
  skills: ComposerSkill[]
  commands: ComposerCommand[]
}

export interface SendExtras {
  mode?: ChatMode
  images?: ImageAttachment[]
  /** Files sent as they are, in the composer's `files` mode. */
  files?: File[]
}

/** A composer that sends files of any type as they are (a bot chat), rather than images read for an agent. */
export interface ComposerFiles {
  /** Files per message. */
  max: number
  /** Why a file can't be sent (too large, a type the computer refuses), or undefined when it can. */
  refusal?(file: File): string | undefined
}

export interface ComposerProps {
  /** A turn is running: an empty composer's button stops it; a message is queued instead of sent. */
  active: boolean
  disabled?: boolean
  placeholder?: string
  /** Keeps the unsent text across visits (per thread). */
  draftKey?: string
  /** Replaces the text, for example when a queued message is moved back for editing; `append` adds it after the text instead. */
  prefill?: { text: string; key: number; append?: boolean }
  controls?: ComposerControls
  /** The computer's speech models: an empty composer's button records and types the transcript. */
  speech?: ComputerSpeech
  onSend(text: string, extras: SendExtras): Promise<boolean> | boolean
  /** Starts voice chat: shown in send's place while the composer is empty and no reply runs, as on the desktop. */
  onVoiceChat?(): void
  onStop(): void
  /** `/steer <text>`: guidance for the running turn. */
  onSteer?(text: string): Promise<boolean> | boolean
  /** `/new [title]`: a new thread. */
  onNewThread?(title: string): void
  /**
   * The thread's send mode while a reply runs (Queue or Steer), shown as one button left of send; tapping
   * it switches and never sends. Without it a message written during a run is queued.
   */
  sendMode?: { mode: SendMode; onSwitch(): void }
  /** Extra slash commands when `controls` is absent (for example, a bot chat's `/stop`, `/status`, `/pause`). */
  slashCommands?: ComposerCommand[]
  /**
   * Files of any type, sent as they are: attach sits left of the microphone, and each file shows as a chip (a thumbnail
   * for an image) until it is sent or removed. Without it, the controls' footer attaches images only.
   */
  files?: ComposerFiles
  /** Other bots an `@` word can tag (a bot chat): a pick shows as `@Name` and goes as the desktop's bot tag. */
  taggableBots?: readonly TaggableBot[]
  /** The draft's length in visible characters as it changes, for an empty thread's welcome mark. */
  onDraftLength?(length: number): void
  /**
   * One row, as the phone app's composer (a thread's and a bot chat's): the field with emoji, attach and the microphone,
   * and send beside it. A thread's title bar holds the model button, so `controls.model` is left out.
   */
  oneRow?: boolean
}

/** One row of the list above the composer. */
type Suggestion =
  | { kind: 'command'; key: string; section?: string; command: ComposerCommand }
  | { kind: 'skill'; key: string; section?: string; skill: ComposerSkill }
  | { kind: 'bot'; key: string; section?: string; bot: TaggableBot }

/** Skills an `@` word shows next to bots and files. */
const MENTION_SKILLS = 5

const MAX_HEIGHT = 168

/** Grows the text box to its text, up to MAX_HEIGHT. */
/** Where dictated words go in the text, with the text it was taken from. */
interface DictationRange { start: number; end: number; value: string }

/** Where the words land: the range taken when dictation started while the text is unchanged, else the end. */
function dictationSpot(range: DictationRange | null, value: string): { start: number; end: number } {
  return range && range.value === value ? range : { start: value.length, end: value.length }
}

function fitField(element: HTMLTextAreaElement): void {
  element.style.height = 'auto'
  element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
}
/** Commands the phone runs itself, or that only make sense on the desktop. */
const DESKTOP_ONLY_COMMANDS = new Set(['usage'])

interface ParsedCommand { name: string; args: string }

function parseCommand(text: string, commands: ComposerCommand[]): ParsedCommand | undefined {
  const match = /^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return undefined
  const typed = match[1].toLowerCase()
  const command = commands.find((entry) => entry.name === typed || entry.aliases?.includes(typed))
  return command ? { name: command.name, args: (match[2] ?? '').trim() } : undefined
}

/**
 * The desktop composer at phone size. A thread's is one row, as the phone app's: the raised field with emoji, attach
 * and the microphone, and send beside it; its model button is in the title bar. A new thread's has the raised text
 * box, then a footer with the model button (model, speed and reasoning level, as the desktop's ComposerFooter), the
 * context ring, attach, and send / queue / stop. The model sheet holds the reasoning levels, speed and permission mode,
 * like the desktop's model picker. Menus open as bottom sheets. On touch screens Return inserts a new line and the button sends; with a hardware
 * keyboard and fine pointer, Enter sends and Shift+Enter breaks.
 */
export function Composer({ active, disabled = false, placeholder, draftKey, prefill, controls, speech, onSend, onVoiceChat, onStop, onSteer, onNewThread, sendMode, slashCommands, files: fileOptions, taggableBots: botsToTag, onDraftLength, oneRow = false }: ComposerProps) {
  const [text, setText] = useState(() => (draftKey ? loadDraft(draftKey) : ''))
  // The caret, so `@` and mid-message `/` words are read where they are typed, not only at the end.
  const [caret, setCaret] = useState(() => text.length)
  // The bots picked from the `@` list, each by where its `@Name` stands in the text it was last checked against;
  // kept with the draft, so a tag survives leaving the chat.
  const [botTokens, setBotTokens] = useState<{ text: string; tokens: BotToken[] }>(() => ({ text, tokens: draftKey ? loadBotTokens(draftKey, text) : [] }))
  // An input method is composing a word: its keys and the list's picks wait until it ends.
  const composing = useRef(false)
  const latestText = useRef(text)
  latestText.current = text
  // The emoji panel takes the keyboard's place under the composer. 'leaving': the keyboard is coming back into its
  // space, and the panel stays (shrinking as the keyboard rises) until it is up, so the composer does not jump.
  const [emoji, setEmoji] = useState<'closed' | 'open' | 'leaving'>('closed')
  const emojiRange = useRef<{ start: number; end: number }>()
  const emojiPanelId = useId()
  const wrap = useRef<HTMLDivElement>(null)
  const [images, setImages] = useState<PendingImage[]>([])
  const [files, setFiles] = useState<PendingFile[]>([])
  // Thumbnails are object URLs: the files still here when the composer goes give theirs back.
  const filesRef = useRef(files)
  filesRef.current = files
  useEffect(() => () => filesRef.current.forEach(releaseFile), [])
  // The skill, images and files wait with the draft, so they are still here when the app comes back or the page
  // reloads (the text and quotes are kept the same way). Nothing is saved until the kept ones are read back.
  const [skill, setSkill] = useState<ComposerSkill | undefined>(() => (draftKey ? loadDraftSkill(draftKey) : undefined))
  useEffect(() => { if (draftKey) saveDraftSkill(draftKey, skill) }, [draftKey, skill])
  const [attachmentsRead, setAttachmentsRead] = useState(!draftKey)
  useEffect(() => {
    if (!draftKey) return undefined
    let live = true
    void loadDraftAttachments(draftKey).then((kept) => {
      if (!live) return
      // Picked while they were read: those stay first.
      if (kept.images.length) setImages((current) => [...current, ...kept.images.filter((image) => !current.some((entry) => entry.id === image.id))].slice(0, MAX_IMAGES))
      if (kept.files.length) setFiles((current) => [...current, ...kept.files.filter((file) => !current.some((entry) => entry.id === file.id))])
      setAttachmentsRead(true)
    })
    return () => { live = false }
  }, [draftKey])
  useEffect(() => {
    if (draftKey && attachmentsRead) void saveDraftAttachments(draftKey, { images, files })
  }, [draftKey, attachmentsRead, images, files])
  const [error, setError] = useState<string>()
  const [sheet, setSheet] = useState<'model' | 'skills' | 'context'>()
  const [skillQuery, setSkillQuery] = useState('')
  const [sheetKey, setSheetKey] = useState(0)
  const [highlight, setHighlight] = useState(0)
  const [dismissedFor, setDismissedFor] = useState<string>()
  const field = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const photos = useRef<HTMLInputElement>(null)
  const [attaching, setAttaching] = useState(false)
  const native = useMemo(nativePhotoSources, [])
  const finePointer = useFinePointer()
  // Reply quotes from text selected in the conversation (ComposerQuotes.tsx); they go out before the typed words.
  const { quotes, setQuotes } = useComposerQuotes(field, draftKey)

  // Where the words go: the selection (or caret) when dictation started, or the end when the box was not focused,
  // with the text it was taken from. The text shows the words there while dictating (DictationText).
  const [dictationRange, setDictationRange] = useState<DictationRange | null>(null)
  // Dictated text replaces that selection, even if the caret moved since; if the text changed meanwhile (before the
  // microphone opened) it goes at the end, where the text showed it.
  const insertDictation = (transcript: string) => {
    const element = field.current
    const focused = !!element && document.activeElement === element
    const range = dictationRange
    setDictationRange(null)
    let caret = 0
    setText((current) => {
      const spot = dictationSpot(range, current)
      const next = insertTranscript(current, spot.start, spot.end, transcript)
      caret = next.caret
      return next.value
    })
    if (focused) requestAnimationFrame(() => element.setSelectionRange(caret, caret))
  }
  const dictation = useDictation({ speech, disabled, scope: draftKey, onTranscript: insertDictation })
  const startDictation = () => {
    const element = field.current
    const value = element?.value ?? text
    setDictationRange(element && document.activeElement === element ? { start: element.selectionStart, end: element.selectionEnd, value } : { start: value.length, end: value.length, value })
    dictation.start()
  }
  // Recording or turning the recording into text: the row under the text is the recorder and Done takes send's place.
  const dictating = dictation.isRecording || dictation.transcribing
  const voice = dictation.available
    ? {
        recording: dictation.isRecording,
        dictating,
        busy: dictation.recordingPending || dictation.transcribing,
        disabled: disabled || dictation.recordingPending || dictation.transcribing,
        onStart: startDictation,
        onStop: dictation.stop,
      }
    : undefined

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

  useEffect(() => { if (draftKey) saveDraft(draftKey, text) }, [draftKey, text])
  useEffect(() => { onDraftLength?.(visibleLength(text.trim())) }, [text, onDraftLength])
  // Every edit moves the picked bots with their words, and drops one whose word was changed.
  useEffect(() => {
    if (botTokens.text !== text) setBotTokens({ text, tokens: remapBotTokens(botTokens.text, text, botTokens.tokens) })
  }, [text, botTokens])
  useEffect(() => {
    if (draftKey && botTokens.text === text) saveBotTokens(draftKey, botTokens.tokens)
  }, [draftKey, text, botTokens])

  useEffect(() => {
    if (!prefill) return
    if (prefill.append) setText((text) => (text.trim() ? `${text}\n\n${prefill.text}` : prefill.text))
    else {
      // A message moved back for editing gets its reply quotes back as quotes.
      const parts = quotesOfMessage(prefill.text)
      setText(parts.text)
      setQuotes(parts.quotes)
    }
    field.current?.focus()
  }, [prefill])

  const commands = useMemo(
    () => (slashCommands ?? (controls?.commands ?? []).filter((command) => !DESKTOP_ONLY_COMMANDS.has(command.name))),
    [slashCommands, controls?.commands],
  )
  const skills = controls?.skills ?? []
  const shownCaret = Math.min(caret, text.length)
  const before = text.slice(0, shownCaret)
  const after = text.slice(shownCaret)
  const commandQuery = text.startsWith('/') && !/\s/.test(text) ? text.slice(1).toLowerCase() : undefined
  const midSkillQuery = commandQuery === undefined && skills.length ? skillSlashQuery(before, after) : undefined
  const atQuery = commandQuery === undefined && midSkillQuery === undefined && (skills.length || botsToTag?.length) ? mentionQuery(before) : undefined
  const dismissed = text === dismissedFor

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
    if (atQuery === undefined) return []
    return [
      ...taggableBots(botsToTag ?? [], atQuery.query).map((bot): Suggestion => ({ kind: 'bot', key: `bot:${bot.id}`, section: 'Bots', bot })),
      ...matchSkills(atQuery.query).slice(0, MENTION_SKILLS).map((skill): Suggestion => ({ kind: 'skill', key: `skill:${skill.id}`, section: 'Skills', skill })),
    ]
  }, [dismissed, dictating, commandQuery, commands, midSkillQuery, atQuery?.query, atQuery?.start, skills, botsToTag])
  const queryRange = midSkillQuery ?? atQuery
  useEffect(() => setHighlight(0), [suggestions.length, commandQuery, atQuery?.query, midSkillQuery?.query])

  const hasContent = text.trim().length > 0 || images.length > 0 || files.length > 0 || quotes.length > 0
  const canSend = !disabled && hasContent
  // Steer mode applies while a reply runs, to text alone: images and skills still queue.
  const steers = active && sendMode?.mode === 'steer' && !!onSteer

  const openSkills = (query: string) => {
    setSkillQuery(query)
    setSheetKey((value) => value + 1)
    setSheet('skills')
  }

  async function runCommand(command: ParsedCommand): Promise<boolean> {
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
        if (!active || !onSteer) return onSend(command.args, extras())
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
      ...(files.length ? { files: files.map((entry) => entry.file) } : {}),
    }
  }

  async function submit(event?: FormEvent, invert = false) {
    event?.preventDefault()
    // While dictating, Done is in send's place: the words heard are not in the text yet.
    if (dictating) return
    if (!hasContent) { if (active) onStop(); return }
    if (!canSend) return
    const typed = text
    const sentQuotes = quotes
    // As on the desktop, each quote goes to the agent in double quotes, alone in its paragraph.
    // The picked bots of this message: they go as tags, and come back with the text if the send fails.
    const sentTokens = botTokens.text === typed ? botTokens.tokens : []
    const draft = expandQuotes(sentQuotes, sentTokens.length ? expandBotTokens(typed, sentTokens) : typed)
    const restoreQuotes = () => { if (sentQuotes.length) setQuotes((current) => current.length ? current : sentQuotes) }
    sentQuotes.forEach(registerQuote)
    const command = !slashCommands && !images.length && !files.length && !skill && !sentQuotes.length ? parseCommand(draft, commands) : undefined
    if (command) {
      rememberCommand(command.name)
      setText('')
      const handled = await runCommand(command)
      if (handled) return
    }
    if (active && onSteer && !images.length && !files.length && !skill && steers !== invert) {
      setText('')
      setQuotes([])
      setError(undefined)
      if (!(await onSteer(draft.trim()))) { setText((current) => current || typed); restoreQuotes() }
      return
    }
    const sentImages = images
    const sentFiles = files
    const sentSkill = skill
    const payload = extras()
    setText('')
    setQuotes([])
    setImages([])
    setFiles([])
    setSkill(undefined)
    setError(undefined)
    // Like the desktop, an image-only message still needs words for the agent; files alone are a message to a bot.
    const sent = await onSend(draft.trim() || (images.length ? '[Image attachment]' : ''), payload)
    if (!sent) {
      // The words come back unless new ones were written meanwhile; the picked bots come back with them.
      if (!latestText.current) {
        setText(typed)
        setBotTokens({ text: typed, tokens: sentTokens })
      }
      restoreQuotes()
      setImages((current) => current.length ? current : sentImages)
      // Files picked while the message was on its way stay too.
      setFiles((current) => [...sentFiles, ...current])
      setSkill((current) => current ?? sentSkill)
    } else {
      sentFiles.forEach(releaseFile)
      // A bot's own command typed out counts as run, as one picked from the list does.
      const typedCommand = slashCommands ? parseCommand(draft, commands) : undefined
      if (typedCommand) rememberCommand(typedCommand.name)
    }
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
    const mention = botMention(item.bot.name)
    const edit = replaceRange(text, queryRange.start, end, mention)
    const kept = remapBotTokens(text, edit.text, botTokens.text === text ? botTokens.tokens : [])
    applyEdit(edit.text, edit.caret, [...kept, { id: item.bot.id, name: item.bot.name, start: queryRange.start, end: queryRange.start + mention.length }])
  }

  function applySuggestion(command: ComposerCommand) {
    rememberCommand(command.name)
    if (!slashCommands && command.name === 'skills') { setText(''); openSkills(''); return }
    if (command.argsHint) {
      setText(`/${command.name} `)
      field.current?.focus()
      return
    }
    setText(`/${command.name}`)
    void (async () => {
      setText('')
      if (slashCommands || !(await runCommand({ name: command.name, args: '' }))) {
        // A bot's command goes alone: the files and images stay in the composer for the next message.
        const sent = await onSend(`/${command.name}`, slashCommands ? {} : extras())
        if (!sent) setText(`/${command.name}`)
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
    if (event.key === 'Backspace' && !text && (images.length || files.length || skill || quotes.length)) {
      if (skill) setSkill(undefined)
      else if (quotes.length) setQuotes((current) => current.slice(0, -1))
      else if (files.length) removeFile(files[files.length - 1].id)
      else setImages((current) => current.slice(0, -1))
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && finePointer && !event.nativeEvent.isComposing) {
      event.preventDefault()
      // During a run Enter follows the send mode and Ctrl+Enter (Cmd+Enter) does the other one; Alt+Enter steers.
      const steerKey = active && (event.ctrlKey || event.metaKey || event.altKey)
      void submit(undefined, steerKey && !(event.altKey && steers))
    }
  }

  async function addFiles(files: File[]) {
    if (!files.length) return
    const room = MAX_IMAGES - images.length
    if (room <= 0) { setError(`Up to ${MAX_IMAGES} images per message.`); return }
    const read = await Promise.allSettled(files.slice(0, room).map(readImage))
    const ok = read.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
    const failed = read.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    setImages((current) => [...current, ...ok].slice(0, MAX_IMAGES))
    setError(failed ? (failed.reason instanceof Error ? failed.reason.message : 'An image could not be read.') : files.length > room ? `Up to ${MAX_IMAGES} images per message.` : undefined)
  }

  /** Files mode: each file as it is, refused with a reason when the computer would not take it. */
  function addAnyFiles(picked: File[]) {
    if (!fileOptions || !picked.length) return
    const room = fileOptions.max - files.length
    const tooMany = `Up to ${fileOptions.max} files per message.`
    if (room <= 0) { setError(tooMany); return }
    const refusals: string[] = []
    const ok: PendingFile[] = []
    for (const file of picked.slice(0, room)) {
      const refusal = fileOptions.refusal?.(file)
      if (refusal) refusals.push(refusal)
      else ok.push(pendingFile(file))
    }
    if (ok.length) setFiles((current) => [...current, ...ok])
    setError(refusals[0] ?? (picked.length > room ? tooMany : undefined))
  }

  /** Opens a picker from the attach sheet, inside the tap so the system lets it open. */
  function choose(input: { current: HTMLInputElement | null }) {
    setAttaching(false)
    input.current?.click()
  }

  function onPicked(input: HTMLInputElement) {
    const picked = [...(input.files ?? [])]
    input.value = ''
    take(picked)
  }

  function take(picked: File[]) {
    if (fileOptions) addAnyFiles(picked)
    else void addFiles(picked)
  }
  // A native pick ends after later renders: it adds through the latest counts, not the ones it started with.
  const takeLatest = useRef(take)
  takeLatest.current = take

  /** In the app: the camera, or the iOS photo library, through the camera plugin rather than the system's chooser. */
  function fromNative(source: 'camera' | 'library') {
    setAttaching(false)
    const room = fileOptions ? fileOptions.max - files.length : MAX_IMAGES - images.length
    const picking = source === 'camera' ? takePhoto().then((file) => [file]) : pickPhotos(Math.max(1, room))
    picking.then((picked) => takeLatest.current(picked), (error: unknown) => {
      if (!photoCancelled(error)) setError(error instanceof Error ? error.message : 'The photo could not be read.')
    })
  }

  function removeFile(id: string) {
    const gone = files.find((entry) => entry.id === id)
    if (gone) releaseFile(gone)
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
    if (!controls && !fileOptions) return
    const pasted = [...event.clipboardData.files].filter((file) => fileOptions || file.type.startsWith('image/'))
    if (!pasted.length) return
    event.preventDefault()
    if (fileOptions) addAnyFiles(pasted)
    else void addFiles(pasted)
  }

  const model = controls?.model
  const label = model ? modelLabel(model.providers, model.providerId, model.modelId, model.instanceId) : undefined
  const run = model ? runSettingsOf(model.providers, model.providerId, model.modelId, model.instanceId) : undefined
  const modelText = [label ? [label.title, label.context].filter(Boolean).join(' · ') : 'Select model', run?.fast ? 'Fast' : '', run?.level].filter(Boolean).join(' ')
  const steersText = steers && !images.length && !files.length && !skill
  const actionLabel = hasContent ? (active ? (steersText ? 'Steer message' : 'Queue message') : 'Send') : active ? 'Stop' : 'Send'
  const shownPlaceholder = placeholder ?? (active ? (steers ? 'Steer the reply' : 'Queue a message') : 'Message')
  const modeShown = !!sendMode && !!onSteer && active && !dictating
  // As the desktop's ComposerFooter: the microphone sits left of send whenever no reply runs, with or without
  // text, so dictation can add to a message already started. Dictating puts Done in send's place.
  const dictateShown = !!voice && !active && !dictating
  // One row, as the phone app's thread composer (ThreadComposer.kt): emoji at the start of the field, the send mode,
  // attach and the microphone at its end, and send as its own circle beside it. Unlike the phone app, emoji and the
  // microphone stay while there is text: both add at the caret, as on the desktop.
  const inline = oneRow
  const top = (
    <>
      {error && <p className="m-composer__error" role="alert">{error}</p>}
      {dictation.onlineConsent.open && (
        <div className="m-composer__voice-consent" role="alertdialog" aria-label="Online speech recognition">
          <p>This phone cannot recognize speech on its own, and your computer has no dictation model. To dictate, your voice is sent to the phone's online speech service (such as Google's or Apple's) to turn it into text.</p>
          <button type="button" onClick={dictation.onlineConsent.accept}>Use online recognition</button>
          <button type="button" onClick={dictation.onlineConsent.decline}>Not now</button>
        </div>
      )}
      {dictation.notice && <p className="m-composer__voice-notice" role="status">{dictation.notice}</p>}
      {dictation.preparing && (
        <div className="m-composer__voice-preparing" role="status">
          <p>{dictation.preparing}</p>
          <button type="button" onClick={dictation.cancelPreparing}>Cancel</button>
        </div>
      )}
      {(images.length > 0 || files.length > 0 || skill) && (
        <div className="m-composer__attachments">
          {skill && (
            <span className="m-attachment m-attachment--skill">
              <Sparkles size={14} />
              <span>{skill.name}</span>
              <button type="button" aria-label={`Remove skill ${skill.name}`} onClick={() => setSkill(undefined)}><X size={13} /></button>
            </span>
          )}
          {/* A picture shows as a large thumbnail with no name (the name is its alt text), and Remove on its corner. */}
          {images.map((image) => (
            <span key={image.id} className="m-attachment m-attachment--picture">
              <img src={image.preview} alt={image.name} />
              <button type="button" aria-label={`Remove ${image.name}`} onClick={() => setImages((current) => current.filter((entry) => entry.id !== image.id))}><X size={14} /></button>
            </span>
          ))}
          {files.map((file) => file.preview ? (
            <span key={file.id} className="m-attachment m-attachment--picture">
              <img src={file.preview} alt={file.name} />
              <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeFile(file.id)}><X size={14} /></button>
            </span>
          ) : (
            <span key={file.id} className="m-attachment m-attachment--file">
              <FileText size={14} aria-hidden="true" />
              <span>{file.name}</span>
              <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeFile(file.id)}><X size={13} /></button>
            </span>
          ))}
        </div>
      )}
      <ComposerQuoteStrip quotes={quotes} onRemove={(index) => setQuotes((current) => current.filter((_, at) => at !== index))} />
    </>
  )
  const spot = dictationSpot(dictationRange, text)
  const input = (
    <div className="m-composer__text" data-dictating={dictating || undefined}>
      <textarea
        ref={field}
        className="m-composer__input"
        rows={1}
        value={text}
        placeholder={dictating ? undefined : shownPlaceholder}
        aria-label="Message"
        enterKeyHint={finePointer ? 'send' : 'enter'}
        disabled={disabled}
        // The words go where the text shows them: it takes no typing until they are in.
        readOnly={dictating}
        onChange={(event) => { setText(event.target.value); setCaret(event.target.selectionStart); setDismissedFor(undefined) }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={(event) => { composing.current = false; setCaret(event.currentTarget.selectionStart) }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        // A tap on the box while the emoji panel is open brings the keyboard back in its place.
        onFocus={() => setEmoji((current) => (current === 'open' ? 'leaving' : current))}
      />
      {dictating && <DictationText text={text} start={spot.start} end={spot.end} heard={dictation.partial} pending={dictation.transcribing} />}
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
      onRetry={startDictation}
      onDismiss={dictation.dismissError}
    />
  )
  const modeButton = modeShown && (
    <button
      type="button"
      className="m-composer__icon m-composer__mode"
      data-steer={sendMode.mode === 'steer' || undefined}
      aria-label={sendMode.mode === 'steer' ? 'Send mode: Steer' : 'Send mode: Queue'}
      title={sendMode.mode === 'steer' ? 'Steer: send goes into the running reply. Tap to queue instead.' : 'Queue: send waits for the reply to end. Tap to steer instead.'}
      // Switching keeps the keyboard up and the caret in the box. It never sends.
      onPointerDown={(event) => event.preventDefault()}
      onClick={sendMode.onSwitch}
      disabled={disabled}
    >
      {sendMode.mode === 'steer' ? <ArrowTurnForward size={18} /> : <Layers size={18} />}
    </button>
  )

  return (
    <div ref={wrap} className="m-composer-wrap">
      {suggestions.length > 0 && (
        <div className="m-command-suggestions" role="listbox" aria-label={commandQuery !== undefined ? 'Commands' : 'Suggestions'}>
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
                {modeButton}
                {(controls || fileOptions) && !dictating && (
                  <button type="button" className={fileOptions ? 'm-composer__icon m-composer__attach' : 'm-composer__icon'} aria-label={fileOptions ? 'Attach files' : 'Attach images'} disabled={disabled} aria-haspopup="dialog" onClick={() => setAttaching(true)}>
                    <Paperclip size={20} />
                  </button>
                )}
                {dictateShown && <DictateButton voice={voice} />}
                {dictating && <span className="m-composer__gap" aria-hidden="true" />}
              </div>
              {recorder}
              {voiceError}
            </div>
            <ActionButton label={actionLabel} hasContent={hasContent} active={active} canSend={canSend} onStop={onStop} voice={voice} onVoiceChat={onVoiceChat} />
          </>
        ) : (
          <>
            {top}
            <div className="m-composer__row">
              {input}
              {!controls && (
                <>
                  <EmojiButton disabled={disabled || dictating} panel={emojiPanelId} open={emoji !== 'closed'} onOpen={openEmoji} onKeyboard={showKeyboard} />
                  {fileOptions && !dictating && (
                    <button type="button" className="m-composer__icon m-composer__attach" aria-label="Attach files" disabled={disabled} aria-haspopup="dialog" onClick={() => setAttaching(true)}>
                      <Paperclip size={18} />
                    </button>
                  )}
                  {dictateShown && <DictateButton voice={voice} />}
                  <ActionButton label={actionLabel} hasContent={hasContent} active={active} canSend={canSend} onStop={onStop} voice={voice} onVoiceChat={onVoiceChat} />
                </>
              )}
            </div>
            {recorder}
            {voiceError}
            {model && (
              <div className="m-composer__footer">
                <div className="m-composer__pills">
                  <button type="button" className="m-pill m-pill--model" aria-label={`Model: ${modelText}`} aria-haspopup="dialog" onClick={() => { setSheet('model'); model.onOpenSettings?.() }}>
                    {model.providerId && <ProviderIcon providerId={model.providerId} size={14} />}
                    <span className="m-pill__model">{label?.title ?? 'Select model'}</span>
                    {label?.context && <span className="m-pill__context">· {label.context}</span>}
                    {run?.fast && <Zap size={12} className="m-pill__speed" aria-hidden="true" />}
                    {run?.level && <span className="m-pill__level">{run.level}</span>}
                  </button>
                </div>
                <div className="m-composer__tools">
                  {model.usage && !isPlanless(model.providerId) && <ContextRing usage={model.usage} onClick={() => setSheet('context')} />}
                  <EmojiButton disabled={disabled || dictating} panel={emojiPanelId} open={emoji !== 'closed'} onOpen={openEmoji} onKeyboard={showKeyboard} />
                  <button type="button" className="m-composer__icon" aria-label="Attach images" disabled={disabled} aria-haspopup="dialog" onClick={() => setAttaching(true)}>
                    <Paperclip size={18} />
                  </button>
                  {modeButton}
                  {dictateShown && <DictateButton voice={voice} />}
                  <ActionButton label={actionLabel} hasContent={hasContent} active={active} canSend={canSend} onStop={onStop} voice={voice} onVoiceChat={onVoiceChat} />
                </div>
              </div>
            )}
          </>
        )}
        {/* Camera opens the camera at once; Photos the picture library; Files any document (a bot chat only). */}
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-hidden
          tabIndex={-1}
          data-testid="composer-camera-input"
          onChange={(event) => onPicked(event.target)}
        />
        <input
          ref={photos}
          type="file"
          accept="image/*"
          multiple
          hidden
          aria-hidden
          tabIndex={-1}
          data-testid={fileOptions ? 'composer-photo-input' : 'composer-file-input'}
          onChange={(event) => onPicked(event.target)}
        />
        {fileOptions && (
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
      <Sheet open={attaching} title="Attach" onClose={() => setAttaching(false)}>
        <div className="m-list">
          {(native.camera || !finePointer) && <ListRow leading={<span className="m-row__icon"><Camera /></span>} title="Camera" detail="Take a photo" onClick={() => native.camera ? fromNative('camera') : choose(camera)} />}
          <ListRow leading={<span className="m-row__icon"><Image /></span>} title="Photos" detail="Choose from your library" onClick={() => native.library ? fromNative('library') : choose(photos)} />
          {fileOptions && <ListRow leading={<span className="m-row__icon"><FileText /></span>} title="Files" detail={`Documents and other files, up to ${fileOptions.max}`} onClick={() => choose(picker)} />}
        </div>
      </Sheet>
      <EmojiPanel id={emojiPanelId} open={emoji !== 'closed'} onClose={closeEmoji} onPick={insertEmoji} />
      {speech && (
        <SpeechModelSheet
          open={dictation.chooser.open}
          kind="dictation"
          speech={speech}
          continues={dictation.chooser.continues}
          onClose={dictation.chooser.close}
          onChosen={dictation.chooser.chosen}
        />
      )}
      {model && (
        <>
          <ModelSheet
            open={sheet === 'model'}
            onClose={() => setSheet(undefined)}
            providers={model.providers}
            providerId={model.providerId}
            instanceId={model.instanceId}
            modelId={model.modelId}
            favorites={model.favorites}
            onToggleFavorite={model.onToggleFavorite}
            onSelect={model.onSelectModel}
            permission={model.permission}
            disabled={model.settingsLoading}
          />
          <ContextSheet open={sheet === 'context'} onClose={() => setSheet(undefined)} usage={model.usage} />
        </>
      )}
      {controls && <SkillSheet key={sheetKey} open={sheet === 'skills'} onClose={() => setSheet(undefined)} skills={controls.skills} initialQuery={skillQuery} onSelect={(picked) => { setSkill(picked); field.current?.focus() }} />}
    </div>
  )
}

function suggestionLabel(item: Suggestion): string {
  switch (item.kind) {
    case 'command': return `/${item.command.name}${item.section === 'Recent' ? ', recent' : ''}`
    case 'skill': return `Skill ${item.skill.name}`
    case 'bot': return `Tag ${item.bot.name}`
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
      return <span className="m-command__head"><Bot size={14} aria-hidden="true" /><span className="m-command__name">@{item.bot.name}</span></span>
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

function ActionButton({ label, hasContent, active, canSend, onStop, voice, onVoiceChat }: { label: string; hasContent: boolean; active: boolean; canSend: boolean; onStop(): void; voice?: VoiceAction; onVoiceChat?(): void }) {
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
    <button type="submit" className="m-composer__action" aria-label={label} disabled={!canSend} data-ready={canSend || undefined}>
      <ArrowUp size={19} />
    </button>
  )
}
