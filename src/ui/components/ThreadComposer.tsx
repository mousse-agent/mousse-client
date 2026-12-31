import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { noteSentTo } from '../share/shareShortcuts'
import type { ComputerSession, SendOptions, SentTile, SteerOptions, SteerQueued } from '../../connection/types'
import type { VoiceAsk } from '../../connection/voiceAsk'
import { LinkDownError } from '../../connection/types'
import { SecretShareUncertainError, type SecretShareView } from '../../connection/botSecrets'
import { THREAD_SHARE_UPDATE } from '../../connection/threadSecretShares'
import { quoteSourcesNote } from '../../connection/quoteSources'
import { waitsInLine, type ComputerStore, type ThreadSendWay } from '../../connection/computerStore'
import { newId } from '../../net/canonical'
import { fileRefusalOf, isUncertainSend, sendFailure, type FileRefusal, type SendReceipt, type ThreadFilesSupport } from '../../connection/threadFiles'
import { bindSentAttachments, keepSentAttachments } from '../lib/sentAttachments'
import { sendOutgoing, setThreadRows, settleOutgoing, threadRows } from '../lib/outgoingMessages'
import { pictureTiles } from '../lib/startThread'
import { isVideoName } from './AttachmentTile'
import type { ThreadState } from '../hooks/useThread'
import type { ThreadQueue } from '../hooks/useThreadQueue'
import type { ForkOnto, ThreadSettings } from '../hooks/useThreadSettings'
import { useSpeech } from '../hooks/connection'
import { errorMessage } from '../hooks/useAsync'
import { plainErrorMessage } from '../lib/plainError'
import { retrySteer } from '../lib/steerRetry'
import { showToast } from '../toast/toastStore'
import { useRouter } from '../state/router'
import { handoverOf, returnToComposer, sendModeWhileReplying, subscribeSendMode } from '../lib/composerPrefs'
import { quoteSourcesOf, type ComposerQuote } from '../lib/composerQuotes'
import { offerComposerSend } from '../lib/composerSend'
import { shareKeyWithThread, threadKeyChat } from '../lib/keyHint'
import type { SecretAnswerSender } from '../../connection/secretRequests'
import { runThreadCommand, THREAD_COMMANDS, threadCommands, type ThreadCommandActions } from '../lib/threadCommands'
import { SecformCard, type SecformSent, type SecformSubmission } from '../bots/SecformCard'
import { SecretSharesContext } from '../bots/SecretShareChip'
import type { SecformField } from '../bots/secform'
import { Composer, type ComposerKeyHint, type ComposerControls, type ComposerProps, type SendExtras, type SendResult } from './Composer'
import { PERMISSION_META } from './ComposerSheets'
import { CircleAlert, X } from './icons'
import type { ForkInMode } from './ThreadTitleBar'
import { ApprovalDock, approvalItem } from '../timeline/ApprovalDock'
import { BOX_RANK, BoxAction, BoxRow, failedItem, type BoxBarItem } from './BoxBar'
import { isApprovalRequest } from '../timeline/approvalPrompt'
import { useVoiceChat, useVoiceLinkBack, VoiceChatBar } from '../speech/VoiceChat'
import { replyWaits, sendVoiceTurn, threadVoiceMessages } from '../speech/voiceTurn'

/** A model without the thread's access: why it was refused, and one tap to a fork that runs on it. */
function ForkOntoRow({ reason, onto, onFork, onDismiss }: { reason?: string; onto: ForkOnto; onFork: ForkInMode; onDismiss(): void }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string>()
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  const fork = async () => {
    setBusy(true)
    setFailed(undefined)
    try {
      const openFork = await onFork(onto.permissionMode, onto.clientRequestId, onto.model)
      // Left meanwhile: the fork is in the list.
      if (shown.current) openFork()
    } catch (cause) {
      setFailed(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <BoxRow tone="danger" icon={<CircleAlert size={16} />} title={failed ?? reason} news="alert" full>
      <BoxAction disabled={busy} onClick={() => void fork()}>Fork in {PERMISSION_META[onto.permissionMode].label}</BoxAction>
      <BoxAction label="Dismiss" onClick={onDismiss}><X size={18} aria-hidden /></BoxAction>
    </BoxRow>
  )
}

/** `/rename` without a title, and `/archive`: what the thread's options in the list do, for the thread on screen. */
export interface ThreadMenu {
  rename(): void
  /** Throws in plain words when the thread is archived already. */
  archive(): void
}

/** Whether the computer may have done what failed: nothing came back from it. */
const answerLost = (cause: unknown): boolean => isUncertainSend(sendFailure(cause)) && (cause as { code?: unknown } | undefined)?.code !== 'internal'

/** A fork the computer refuses because the thread has no finished reply to fork from, in words. */
function forkFailure(cause: unknown, replying: boolean): unknown {
  if ((cause as { code?: unknown } | undefined)?.code !== 'no_forkable_run') return cause
  return new Error(replying ? 'Nothing to fork yet: wait for the first reply to finish.' : 'Nothing to fork yet: send this thread a message first.')
}

/**
 * The thread's composer with the computer's controls: skills, slash commands, pictures, videos, files and the queue. The thread's model,
 * effort and mode are read once for the thread (useThreadSettings) and changed from the title bar (ThreadTitleBar). A
 * computer without these controls (an older Mousse) still gets a working text composer. The queued messages themselves
 * show at the end of the conversation (QueuedMessages).
 */
export function ThreadComposer({ session, connected, store, threadId, thread, queue, settings, onFork, computerName, addition, onDraftLength, onSend, secrets, sharesKeys = false, menu, onOpenThread, bar }: { session: ComputerSession; connected: boolean; store?: ComputerStore; threadId: string; thread: ThreadState; queue: ThreadQueue; settings: ThreadSettings; onFork: ForkInMode; computerName?: string; addition?: ComposerProps['prefill']; onDraftLength?(length: number): void; onSend?(): void; secrets?: SecretAnswerSender; sharesKeys?: boolean; menu?: ThreadMenu; onOpenThread?(threadId: string): void; /** The bar above the message box, with what is said here among the rest of it. */ bar(items: (BoxBarItem | undefined)[]): ReactNode }) {
  const router = useRouter()
  const { options, projectId } = settings
  const [error, setError] = useState<string>()
  const [prefill, setPrefill] = useState<ComposerProps['prefill']>()
  // Where a message sent while a reply runs goes: one choice for the app, set in Settings (Steer replies).
  const sendMode = useSyncExternalStore(subscribeSendMode, sendModeWhileReplying, sendModeWhileReplying)
  const scope = `${session.nodeId}.${threadId}`
  const signal = store?.threadSendSignal(threadId)
  const speech = useSpeech(session.speech, session.nodeId)
  // Looks like a key: Save as secret shares it with this thread (`secrets.share`) where the computer lets this phone.
  const keyHint = useMemo<ComposerKeyHint>(() => ({
    chat: threadKeyChat(session.nodeId, threadId),
    ...(secrets && sharesKeys ? { save: (pasted: string, name: string) => shareKeyWithThread(secrets, threadId, pasted, name) } : {}),
  }), [session.nodeId, threadId, secrets, sharesKeys])
  useEffect(() => {
    if (addition) setPrefill(addition)
  }, [addition])
  useEffect(() => setError(undefined), [scope])
  const { active } = thread
  const queueView = useRef({ scope, session, queue })
  queueView.current = { scope, session, queue }

  const controls: ComposerControls | undefined = options && { skills: options.skills, commands: options.commands }
  // What the computer takes besides pictures: read once the thread opens; picking works meanwhile, and sending checks.
  const [filesSupport, setFilesSupport] = useState<ThreadFilesSupport>()
  useEffect(() => {
    if (!session.threadFiles) return undefined
    let live = true
    session.threadFiles().then((support) => { if (live) setFilesSupport(support) }, () => undefined)
    return () => { live = false }
  }, [session])

  /** A thread this phone sends or steers to shows in other apps' share sheets (Android direct share). */
  const noteSent = () => noteSentTo({ kind: 'thread', nodeId: session.nodeId, threadId })

  /**
   * Sends in the thread's line, where a message waits for a computer out of reach behind those written before it. A
   * command or a skill never waits. Also resolves when the message stays in the thread, not sent, with Retry.
   */
  const inLine = async (text: string, options: SendOptions & { clientRequestId: string }, way: Exclude<ThreadSendWay, 'send'>): Promise<void> => {
    const line = store && waitsInLine(text, options) ? store : undefined
    if (!line && !connected) throw new LinkDownError()
    let left: SteerQueued | string | void
    try {
      if (line) left = await line.sendToThread(threadId, text, options, way)
      else if (way === 'queue') left = await session.enqueue(threadId, text, options)
      else left = await session.steer(threadId, text, { ...options, runId: way.steer })
    } catch (cause) {
      if (line?.unsentStays(options.clientRequestId, cause)) return
      throw cause
    }
    // A steer the reply did not take is queued. One not started yet takes it once it runs (tried again quietly); after
    // any other refusal the message goes after the reply.
    if (!left || typeof left === 'string' || signal?.aborted) return
    if (left.notReady) retrySteer(store?.latestSession() ?? session, threadId, left.itemId, way === 'queue' ? undefined : way.steer, signal)
    else if (!left.gone) showToast({ key: `steer:${threadId}`, message: STEER_QUEUED_INSTEAD })
  }
  /** The reply a steer goes into, or Stop ends. Out of reach, a message that waits here started none there. */
  const replying = connected ? active : thread.replying
  /**
   * Steers the running reply. The message shows at the end of the reply at once, where the computer's copy will land,
   * quietly marked as steering until that copy arrives; it never waits in the queue on the way. A steer the computer
   * could only queue (the reply has not started its turn yet) shows in the queue instead, saying so, while the phone
   * moves it into the reply quietly once it runs.
   */
  const steerNow = async (text: string, options: SteerOptions = {}): Promise<boolean> => {
    if (!replying) return (await send(text, options)) === true
    movedOn()
    const key = queueKey()
    const drawn = queue.beginSteer(text, key)
    try {
      await inLine(text, { ...options, clientRequestId: key }, { steer: connected ? undefined : thread.display.runId })
      // Only a steer the reply took stays drawn there; one left in the queue shows only in the queue.
      if (drawn) queue.endSteer(key, true)
      noteSent()
      return true
    } catch (cause) {
      if (drawn) queue.endSteer(key, false)
      setError(plainErrorMessage(cause))
      return false
    } finally {
      queueView.current.queue.refresh()
    }
  }

  // What the thread shows now, for a `/compact` that fails after a while; none once this box is gone.
  const shownItems = useRef<ThreadState['items']>()
  useEffect(() => {
    shownItems.current = thread.items
    return () => { shownItems.current = undefined }
  }, [thread.items])
  const compact = async (focus: string): Promise<void> => {
    const before = new Set(thread.items.map((item) => item.id))
    const last = thread.items.at(-1)?.id
    onSend?.()
    try {
      await session.compact?.(threadId, focus)
    } catch (cause) {
      // It ran: its row says how it ended. With the box gone nobody saw a row, so only a refusal is sure.
      // Older messages read meanwhile come before the last one there was: a compaction among them is not this one.
      const items = shownItems.current
      if (items ? items.slice(items.findIndex((item) => item.id === last) + 1).some((item) => item.compactionManual && !before.has(item.id)) : isUncertainSend(sendFailure(cause))) return
      throw cause
    }
  }

  // `/secform`: the form above the box. Each has its own id, so a late answer closes only the form that sent it. Its
  // values never leave the card but for the computer's own call.
  const shares = useContext(SecretSharesContext)
  const forms = useRef(0)
  const [secform, setSecform] = useState<{ fields: SecformField[]; opened: number }>()
  const openSecform = async (fields: SecformField[]) => {
    // Known before anything is typed in it: whether the computer takes a form from this phone.
    const support = await session.secretRequests?.support(threadId)
    if (!support) throw new LinkDownError()
    if (!support.share) throw new Error(THREAD_SHARE_UPDATE)
    setSecform({ fields, opened: ++forms.current })
  }
  const shared = (share: SecretShareView, opened: number) => {
    shares?.put(share)
    setSecform((open) => (open?.opened === opened ? undefined : open))
    onSend?.()
  }
  const shareSecrets = async ({ requestId, share }: SecformSubmission, opened: number) => {
    if (!session.secretShares) throw new Error(THREAD_SHARE_UPDATE)
    shared(await session.secretShares.share(threadId, share, requestId), opened)
  }
  const checkShared = async ({ requestId, form }: SecformSent, opened: number): Promise<boolean> => {
    if (!session.secretShares) throw new SecretShareUncertainError()
    const share = await session.secretShares.result(threadId, form, requestId)
    if (share) shared(share, opened)
    return !!share
  }

  // One key for a fork, side chat or goal until it is made, so a second try after a lost answer is the same one. The
  // computer keeps a refusal under its key too: after one, the next try is new.
  const tryKeys = useRef(new Map<string, string>())
  const once = async <T,>(what: string, make: (key: string) => Promise<T>): Promise<T> => {
    const key = tryKeys.current.get(what) ?? crypto.randomUUID()
    tryKeys.current.set(what, key)
    try {
      const made = await make(key)
      tryKeys.current.delete(what)
      return made
    } catch (cause) {
      if (!answerLost(cause)) tryKeys.current.delete(what)
      throw forkFailure(cause, !!replying)
    }
  }
  /** The goal whose answer was lost: only the same one again, with no other between, is the same try. */
  const goalTry = useRef<string>()
  // A fork or side chat opens only while its thread is still on screen; left meanwhile, it is in the list.
  const onScreen = useRef(true)
  useEffect(() => {
    onScreen.current = true
    return () => { onScreen.current = false }
  }, [])
  const { access } = settings
  const actions: ThreadCommandActions = {
    ...(session.secretShares ? { secform: openSecform } : {}),
    ...(session.threadGoal ? {
      goal: async (action, text) => {
        if (action === 'show') return session.threadGoal!(threadId, action)
        const what = `goal ${text ?? ''}`
        if (goalTry.current !== undefined && goalTry.current !== what) tryKeys.current.delete(goalTry.current)
        goalTry.current = what
        const said = await once(what, (key) => session.threadGoal!(threadId, action, text, key))
        // The goal goes to the thread as a message of its own.
        if (action === 'set') onSend?.()
        return said
      },
    } : {}),
    ...(session.compact ? { compact } : {}),
    ...(session.clearContext ? { clear: () => session.clearContext!(threadId).then(() => onSend?.()) } : {}),
    ...(access && onOpenThread ? {
      fork: async () => {
        const openFork = await once(`fork ${access}`, (key) => onFork(access, key))
        if (onScreen.current) openFork()
      },
    } : {}),
    ...(session.startSideChat && onOpenThread ? {
      sideChat: async (question) => {
        const id = await once('side', (key) => session.startSideChat!(threadId, key))
        if (question) sendFirst(id, question)
        if (onScreen.current) onOpenThread(id)
      },
    } : {}),
    ...(menu ? {
      rename: async (title) => (title ? store?.threadChanges.change(threadId, 'title', title) : menu.rename()),
      archive: menu.archive,
    } : {}),
    usage: () => router.push({ name: 'usage' }),
  }
  /** The question of a new side chat goes as its first message; one that didn't go stays there, with Retry or as its draft. */
  const sendFirst = (id: string, text: string) => {
    const clientRequestId = newId('rpc')
    const sent = store ? store.sendToThread(id, text, { clientRequestId }, 'send') : session.send(id, text)
    sent.catch((cause: unknown) => {
      if (!store?.unsentStays(clientRequestId, cause)) returnToComposer(`${session.nodeId}.${id}`, text)
    })
  }
  const offered = Object.keys(actions).join()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const commandList = useMemo(() => threadCommands(actions), [offered])
  const runCommand = async (name: string, args: string): Promise<boolean | { note: string }> => {
    setError(undefined)
    try {
      const note = await runThreadCommand(name, args, actions, { replying: !!replying, connected })
      return note ? { note } : true
    } catch (cause) {
      setError(plainErrorMessage(cause))
      return false
    }
  }

  // The chat shows a file this phone sent with its poster, length and size: matched with the message once it is back.
  useEffect(() => bindSentAttachments(scope, thread.items), [scope, thread.items])
  // A message with attachments on its way goes once the thread shows the computer's copy.
  useEffect(() => settleOutgoing(scope, thread.items), [scope, thread.items])
  useEffect(() => {
    const read = () => items.current
    setThreadRows(scope, read)
    return () => { if (threadRows(scope) === read) setThreadRows(scope, undefined) }
  }, [scope])
  const items = useRef(thread.items)
  items.current = thread.items

  // A fork's first message carries the access shown. With a reply running, that message is already there.
  const firstAccess = settings.accessOpen && !active && !queue.items.length ? settings.access : undefined
  const latestFirstAccess = useRef(firstAccess)
  latestFirstAccess.current = firstAccess
  const { started: accessStays, refresh: readSettings } = settings
  /** What a send adds for a fork's first message, as the thread is now; nothing for any other. */
  const withAccess = (options: SendOptions): SendOptions => {
    const access = latestFirstAccess.current
    if (!access) return options
    return { ...options, permissionMode: access, accepted: (receipt) => { accessStays(access); options.accepted?.(receipt) } }
  }

  /** A message goes to the thread, sent, queued or steered: it moves on, so an answer there still being sent stops. */
  const movedOn = () => {
    setError(undefined)
    thread.stopAnswers()
    onSend?.()
  }

  const send = async (text: string, extras: SendExtras & Pick<SendOptions, 'spoken'>): Promise<SendResult> => {
    const { steer, fileDetails, quotes, ...sent } = extras
    const tiles = tilesOf(sent, fileDetails)
    const attached = tiles.length > 0
    // Access ended while the attachments were made ready: nothing goes, and the message stays a draft.
    if (attached && signal?.aborted) return false
    movedOn()
    // A send counts at once: one left queued or waiting to retry still goes to this thread.
    noteSent()
    // The run the person steered when they pressed Steer: the attachments join that one, or wait in the queue once it
    // has ended, never a reply that started while they were uploading.
    const steerRun = steer && replying ? thread.display.runId : undefined
    // Each file's size, length and poster, kept by the path the computer names for it once it takes the message.
    // The file itself is kept on this phone too, so a tap on it opens this copy (`mediaCache.ts`).
    const details = (sent.files ?? []).map((file, index) => ({ size: file.size, ...(file.type ? { mimeType: file.type } : {}), ...fileDetails?.[index], original: file }))
    const accepted = (receipt: SendReceipt) => {
      if (signal?.aborted) return
      keepSentAttachments(scope, receipt, details)
      // The thread can show the message before this answer arrives: it is matched now, not at the thread's next change,
      // against the rows of the thread's screen open now (a Retry may answer after the screen opened again).
      bindSentAttachments(scope, (threadRows(scope) ?? (() => items.current))())
    }
    const sendOptions: SendOptions = { ...sent, ...noted(quotes), ...(details.length ? { accepted } : {}), ...(attached ? { tiles } : {}) }
    // A file the computer refused, or a send whose outcome is not known, is shown in the composer, not as the
    // thread's error.
    let refused: FileRefusal | undefined
    let uncertain = false
    const handled = (cause: unknown) => {
      refused = fileRefusalOf(cause)
      uncertain = !refused && isUncertainSend(cause)
      return !!refused || uncertain
    }
    // One cut off as access ended may have arrived.
    const result = (done: boolean): SendResult => (refused ? { refused } : uncertain || (!done && signal?.aborted) ? { uncertain: true } : done)
    // Like the desktop, a message written while a turn runs, or while messages already wait, goes to the
    // thread's queue (and shows there at once), so it never runs ahead of them. One written in Steer mode with
    // attachments is queued with them, then moved into the reply that was running when Steer was pressed.
    const waits = !!store?.threadSendsWait(threadId)
    if (waits || ((active || queue.items.length > 0) && options)) {
      const key = queueKey()
      const queued = await queue.enqueue(text, async () => {
        await inLine(text, { ...sendOptions, clientRequestId: key }, steerRun ? { steer: steerRun } : 'queue')
        const current = queueView.current
        if (current.scope === scope && current.session !== session) current.queue.refresh()
      }, { handled, key, images: sent.images, tiles })
      return result(queued)
    }
    if (!attached) {
      const first = !!firstAccess
      const done = await thread.send(text, withAccess(sendOptions), handled)
      // Refused, it may be that another device sent the first message: what the thread runs in shows.
      if (first && !done) readSettings()
      return result(done)
    }
    // With pictures or files the message shows at the end of the thread at once, with their thumbnails and how far they
    // have gone up. Not sent, it stays there with Retry (the composer is free for the next one); a refused file or a
    // send that may have arrived comes back to the composer as before.
    const first = !!firstAccess
    return result(await sendOutgoing({
      scope,
      store,
      signal,
      message: { id: crypto.randomUUID(), text, tiles, after: items.current.at(-1)?.id },
      send: async (own) => {
        let failure: unknown
        const done = await thread.send(text, withAccess({
          ...sendOptions,
          ...own,
          accepted: (receipt) => {
            sendOptions.accepted?.(receipt)
            own.accepted?.(receipt)
          },
        }), (cause) => {
          failure = cause
          return true
        })
        if (done) return
        if (first) readSettings()
        throw failure
      },
      back: (cause) => {
        if (!handled(cause)) return undefined
        return refused ? `${refused.file}: ${refused.message}` : 'It may have been sent. Check the thread before you send it again'
      },
      onRetry: onSend,
    }))
  }

  // A quick action's "Send here" (ActionsPanel.tsx): the words go as pressing Send with them typed here would, through
  // the same handlers the composer has. During a reply the send setting decides, as in the composer: Steer sends them
  // into it, Queue queues them.
  const sendTyped = (text: string): Promise<boolean> => {
    if (active && options && sendMode === 'steer') return steerNow(text)
    return send(text, {}).then((sent) => sent === true)
  }
  const latestSendTyped = useRef(sendTyped)
  latestSendTyped.current = sendTyped
  useEffect(() => offerComposerSend(session.nodeId, threadId, (text) => latestSendTyped.current(text)), [session.nodeId, threadId])

  // Voice chat speaks the replies to its message (threadVoiceMessages).
  const voiceMessages = useMemo(() => threadVoiceMessages(thread.items, !thread.display.live), [thread.items, thread.display.live])
  // What voice chat says is marked spoken. As on the desktop it joins a reply that runs, whatever typed text does: what the
  // person adds while the agent thinks belongs to what they said before.
  // `since`: the handover count as voice chat took the words (`mark`); once it moved they were the last person's, and go
  // nowhere, also when they waited for a note meanwhile.
  const sendSpoken = (text: string, since = handoverOf(scope)): Promise<boolean> => {
    if (handoverOf(scope) !== since) return Promise.resolve(false)
    return sendVoiceTurn(text, {
      steering: active && !!options,
      steer: steerNow,
      send: (words, voiceOptions) => send(words, voiceOptions).then((sent) => sent === true),
    }).then((sent) => {
      // Not sent, or not known to be: they go back to the message box, as typed text does, and never again by themselves;
      // unless the phone changed hands meanwhile, as they were the last person's.
      if (!sent && handoverOf(scope) === since) returnToComposer(scope, text)
      return sent
    })
  }
  const onVoiceAsk = useCallback((listener: (ask: VoiceAsk) => void) => session.onVoiceAsk?.(threadId, listener) ?? (() => undefined), [session, threadId])
  const voice = useVoiceChat(speech, {
    working: active || thread.sending,
    waiting: replyWaits(thread.display),
    messages: voiceMessages,
    send: sendSpoken,
    mark: () => handoverOf(scope),
    stop: () => void thread.stop(),
    noteHeard: (parts) => (connected ? session.noteHeard?.(threadId, parts) : Promise.reject(new LinkDownError())) ?? Promise.resolve(),
    // Without the link nothing is asked: voice chat asks again when the link comes back (useVoiceLinkBack).
    prepare: (current) => (connected ? session.prepare?.(threadId, current) : undefined) ?? Promise.resolve(),
    onVoiceAsk,
    voiceAnswer: (askId, values) => session.voiceAnswer?.(threadId, askId, values) ?? Promise.resolve(),
  }, scope)
  useVoiceLinkBack(voice, connected)

  const draftLength = useCallback((length: number) => {
    setDrafted(length > 0)
    onDraftLength?.(length)
  }, [onDraftLength])

  const newThread = (title: string) => {
    setError(undefined)
    const created = connected ? session.createThread({ projectId: projectId ?? '', ...(title ? { title } : {}) }) : Promise.reject(new LinkDownError())
    void created.then(({ id }) => router.replace({ name: 'thread', nodeId: session.nodeId, threadId: id }), (cause: unknown) => setError(plainErrorMessage(cause)))
  }

  // An approval takes the message box's place. The box waits behind it with its draft, and comes back with a bar for the
  // request above it when the person wants to write, or was writing as the request came.
  const approvals = thread.loading && connected ? [] : thread.display.questions.filter(isApprovalRequest)
  const approval = approvals[0]
  const place = useRef<HTMLDivElement>(null)
  const inUse = useRef(false)
  const [drafted, setDrafted] = useState(false)
  const [folded, setFolded] = useState<{ id?: string; bar: boolean }>({ bar: false })
  const field = () => place.current?.querySelector('textarea')
  if (folded.id !== approval?.requestId) {
    const element = field()
    const typing = !!element && document.activeElement === element && (document.documentElement.dataset.keyboard === 'open' || !!element.value.trim())
    // The next of several requests stays where the last one was.
    setFolded({ id: approval?.requestId, bar: !!approval && (folded.id !== undefined ? folded.bar : typing || inUse.current) })
  }
  const away = !!approval && !folded.bar && !voice.open
  const toBox = () => setFolded({ id: approval?.requestId, bar: true })
  const write = () => {
    // Drawn at once: the keyboard comes up only for a box in sight, within the tap.
    flushSync(toBox)
    field()?.focus()
  }

  // What a change of the settings left behind stays until it is closed, or the next one goes through.
  const [closed, setClosed] = useState<string>()
  if (closed !== undefined && settings.error !== closed) setClosed(undefined)
  const refused = settings.error === closed ? undefined : settings.error
  const forkOnto = refused === undefined && closed !== undefined ? undefined : settings.forkOnto
  const said = error ?? (forkOnto ? undefined : refused)
  const dismiss = () => {
    if (error) setError(undefined)
    else setClosed(settings.error)
  }

  return (
    <div ref={place} className="m-thread__box">
      {bar([
        said ? failedItem('composer-error', said, dismiss)
          : forkOnto && { key: `fork:${forkOnto.clientRequestId}`, rank: BOX_RANK.failed, row: <ForkOntoRow reason={settings.error} onto={forkOnto} onFork={onFork} onDismiss={dismiss} /> },
        approval && folded.bar ? approvalItem({ pending: approval, count: approvals.length, onOpen: () => setFolded({ id: approval.requestId, bar: false }) }) : undefined,
      ])}
      {approval && !folded.bar && (
        <ApprovalDock key={approval.requestId} pending={approval} count={approvals.length} onAnswer={thread.answer} onDismiss={thread.dismiss}
            status={thread.answerStatus[approval.requestId]} computerName={computerName} draft={drafted} {...(voice.open ? {} : { onWrite: write })}
          />
      )}
      {/* An approval in the box's place hides the form too, and what is typed in it stays. */}
      {secform && (
        <div className="m-thread__secform" hidden={away}>
          <SecformCard
            key={secform.opened}
            fields={secform.fields}
            usableBy="This thread"
            {...(computerName ? { storedOn: computerName } : {})}
            onSave={(submission) => shareSecrets(submission, secform.opened)}
            onCheck={(sent) => checkShared(sent, secform.opened)}
            onCancel={() => setSecform(undefined)}
          />
        </div>
      )}
      {voice.open ? <VoiceChatBar voice={voice} speech={speech} /> : <Composer
        active={replying}
        away={away}
        inUse={inUse}
        onWanted={(why) => {
          toBox()
          if (why === 'reply') requestAnimationFrame(() => field()?.focus())
        }}
        draftKey={scope}
        prefill={prefill}
        controls={controls}
        speech={speech}
        onSend={send}
        threadFiles={session.threadFiles ? { support: filesSupport, ...(computerName ? { computerName } : {}) } : undefined}
        onVoiceChat={voice.available ? voice.start : undefined}
        onStop={() => void thread.stop()}
        onSteer={(text, { quotes } = {}) => steerNow(text, noted(quotes))}
        sendMode={options ? sendMode : undefined}
        onNewThread={newThread}
        ownCommands={{ list: THREAD_COMMANDS, offered: commandList, run: runCommand }}
        onDraftLength={draftLength}
        keyHint={keyHint}
        oneRow
      />}
    </div>
  )
}

/**
 * The key of a message that goes through the thread's queue. A UUID: on one that starts with "/" the computer takes it
 * for the id of a workflow run, and refuses any other.
 */
const queueKey = (): string => crypto.randomUUID()

/** Tells the thread's agent where the message's quotes are from, when that is known. */
function noted(quotes: readonly ComposerQuote[] = []): Pick<SendOptions, 'quoteNote'> {
  const quoteNote = quoteSourcesNote(quotes.map((quote) => quote.text), quoteSourcesOf(quotes))
  return quoteNote ? { quoteNote } : {}
}

/** What a message's tiles show while it goes up: its pictures, then its videos' frames and its files, as sent. */
function tilesOf(sent: Pick<SendExtras, 'images' | 'files'>, details: SendExtras['fileDetails']): SentTile[] {
  const files = (sent.files ?? []).map((file, index): SentTile => {
    const detail = details?.[index]
    return isVideoName(file.name || '')
      ? { kind: 'video', name: file.name || 'video', ...(detail?.poster ? { src: detail.poster } : {}), ...(detail?.durationMs !== undefined ? { durationMs: detail.durationMs } : {}) }
      : { kind: 'file', name: file.name || 'file', size: file.size }
  })
  // The sent message shows its videos before its other files (SentFiles.tsx): the same order here.
  return [...pictureTiles(sent.images), ...files.filter((tile) => tile.kind === 'video'), ...files.filter((tile) => tile.kind !== 'video')]
}

/** A steer the reply refused while the message waits in the queue: it goes after the reply instead. */
const STEER_QUEUED_INSTEAD = 'The reply couldn’t take it now, so your message is queued to go next.'
