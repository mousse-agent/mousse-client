import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { noteSentTo } from '../share/shareShortcuts'
import type { ComputerSession, SendOptions, SteerOptions } from '../../connection/types'
import type { VoiceAsk } from '../../connection/voiceAsk'
import { isLinkDown, isSteerNotReady, isUnreachable, LinkDownError } from '../../connection/types'
import { isOrdinaryThreadSend, THREAD_SEND, type ComputerStore } from '../../connection/computerStore'
import { isTakenBack } from '../../connection/outbox'
import { newId } from '../../net/canonical'
import { fileRefusalOf, isUncertainSend, type FileRefusal, type SendReceipt, type ThreadFilesSupport } from '../../connection/threadFiles'
import { holdUpload } from '../../connection/uploadKeepAlive'
import { uploadPercent } from '../../connection/uploadProgress'
import { sendQuietly } from '../lib/sendQuietly'
import { bindSentAttachments, keepSentAttachments } from '../lib/sentAttachments'
import { addOutgoing, removeOutgoing, setThreadRows, setThreadSender, settleOutgoing, threadRows, threadSender, updateOutgoing, type OutgoingTile } from '../lib/outgoingMessages'
import { isVideoName } from './AttachmentTile'
import type { ThreadState } from '../hooks/useThread'
import type { ThreadQueue } from '../hooks/useThreadQueue'
import type { ForkOnto, ThreadSettings } from '../hooks/useThreadSettings'
import { useComputerStores, useSpeech } from '../hooks/connection'
import { errorMessage } from '../hooks/useAsync'
import { plainErrorMessage } from '../lib/plainError'
import { retrySteer } from '../lib/steerRetry'
import { showToast } from '../toast/toastStore'
import { useRouter } from '../state/router'
import { handoverOf, returnToComposer, sendModeWhileReplying, subscribeSendMode } from '../lib/composerPrefs'
import { offerComposerSend } from '../lib/composerSend'
import { shareKeyWithThread, threadKeyChat } from '../lib/keyHint'
import type { SecretAnswerSender } from '../../connection/secretRequests'
import { Composer, type ComposerKeyHint, type ComposerControls, type SendExtras, type SendResult } from './Composer'
import { PERMISSION_META } from './ComposerSheets'
import { Notice } from './primitives'
import type { ForkInMode } from './ThreadTitleBar'
import { ApprovalBar, ApprovalDock } from '../timeline/ApprovalDock'
import { isApprovalRequest } from '../timeline/approvalPrompt'
import { useVoiceChat, useVoiceLinkBack, VoiceChatBar } from '../speech/VoiceChat'
import { replyWaits, sendVoiceTurn, threadVoiceMessages } from '../speech/voiceTurn'

/** A model without the thread's access: why it was refused, and one tap to a fork that runs on it. */
function ForkOntoNotice({ reason, onto, onFork }: { reason?: string; onto: ForkOnto; onFork: ForkInMode }) {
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
    <Notice>
      <span className="m-notice__text">{failed ?? reason}</span>
      <button type="button" className="m-notice__action" disabled={busy} onClick={() => void fork()}>Fork in {PERMISSION_META[onto.permissionMode].label}</button>
    </Notice>
  )
}

/**
 * The thread's composer with the computer's controls: skills, slash commands, pictures, videos, files and the queue. The thread's model,
 * effort and mode are read once for the thread (useThreadSettings) and changed from the title bar (ThreadTitleBar). A
 * computer without these controls (an older Mousse) still gets a working text composer. The queued messages themselves
 * show at the end of the conversation (QueuedMessages).
 */
export function ThreadComposer({ session, connected, store, threadId, thread, queue, settings, onFork, computerName, addition, onDraftLength, onSend, secrets, sharesKeys = false }: { session: ComputerSession; connected: boolean; store?: ComputerStore; threadId: string; thread: ThreadState; queue: ThreadQueue; settings: ThreadSettings; onFork: ForkInMode; computerName?: string; addition?: { text: string; key: number }; onDraftLength?(length: number): void; onSend?(): void; secrets?: SecretAnswerSender; sharesKeys?: boolean }) {
  const router = useRouter()
  const { options, projectId } = settings
  const [error, setError] = useState<string>()
  const [prefill, setPrefill] = useState<{ text: string; key: number; append?: boolean }>()
  // Where a message sent while a reply runs goes: one choice for the app, set in Settings › Messages.
  const sendMode = useSyncExternalStore(subscribeSendMode, sendModeWhileReplying, sendModeWhileReplying)
  const scope = `${session.nodeId}.${threadId}`
  // The computer's session open now, waiting while its link comes back: a try after a drop goes through it.
  const computers = useComputerStores()
  const owner = store ?? computers?.(session.nodeId)
  const signal = owner?.threadSendSignal(threadId)
  const link: QuietLink = {
    // However long the computer is out of reach, a message waits for it.
    open: () => owner?.whenOpen(false, signal, true) ?? Promise.resolve(session),
    // A listener keeps the computer's link reconnecting while a send is tried again, also after the screen went.
    keep: () => owner?.subscribe(() => undefined) ?? (() => undefined),
    signal,
  }
  const speech = useSpeech(session.speech, session.nodeId)
  // Looks like a key: Save as secret shares it with this thread (`secrets.share`) where the computer lets this phone.
  const keyHint = useMemo<ComposerKeyHint>(() => ({
    chat: threadKeyChat(session.nodeId, threadId),
    ...(secrets && sharesKeys ? { save: (pasted: string, name: string) => shareKeyWithThread(secrets, threadId, pasted, name) } : {}),
  }), [session.nodeId, threadId, secrets, sharesKeys])
  useEffect(() => {
    if (addition) setPrefill({ ...addition, append: true })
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

  const attempt = async (work: () => Promise<unknown>): Promise<boolean> => {
    setError(undefined)
    try {
      await work()
      return true
    } catch (cause) {
      setError(plainErrorMessage(cause))
      return false
    } finally {
      queue.refresh()
    }
  }
  /**
   * Steers the running reply. The message shows at the end of the reply at once, where the computer's copy will land,
   * quietly marked as steering until that copy arrives; it never waits in the queue on the way. A steer the computer
   * could only queue (the reply has not started its turn yet) shows in the queue instead, saying so, while the phone
   * moves it into the reply quietly once it runs.
   */
  const steerNow = (text: string, options?: SteerOptions): Promise<boolean> => {
    const drawn = queue.beginSteer(text)
    return attempt(async () => {
      if (!connected) throw new LinkDownError()
      const queued = await session.steer(threadId, text, options)
      // Only a steer the reply took stays drawn there; one left in the queue shows only in the queue.
      if (drawn) queue.endSteer(drawn, !queued)
      if (queued?.notReady) retrySteer(session, threadId, queued.itemId)
      // The reply takes no steer now: the message is queued, and goes after it.
      else if (queued) showToast({ key: `steer:${threadId}`, message: STEER_QUEUED_INSTEAD })
    }).then((ok) => {
      if (drawn && !ok) queue.endSteer(drawn, false)
      // Typed, spoken or a quick action's: a steer counts once the computer took or queued it, never when it failed.
      if (ok) noteSent()
      return ok
    })
  }

  // The chat shows a file this phone sent with its poster, length and size: matched with the message once it is back.
  useEffect(() => bindSentAttachments(scope, thread.items), [scope, thread.items])
  // A message with attachments on its way goes once the thread shows the computer's copy.
  useEffect(() => settleOutgoing(scope, thread.items), [scope, thread.items])
  // The send of the thread as it is now, for a Retry pressed later (`threadSender`).
  const threadSend = thread.send
  useEffect(() => setThreadSender(scope, session, threadSend), [scope, session, threadSend])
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
    thread.stopAnswers()
    onSend?.()
  }

  const send = async (text: string, extras: SendExtras & Pick<SendOptions, 'spoken'>): Promise<SendResult> => {
    const { steer, fileDetails, ...sent } = extras
    const attached = Boolean(sent.images?.length || sent.files?.length)
    // Access ended while the attachments were made ready: nothing goes, and the message stays a draft.
    if (attached && signal?.aborted) return false
    movedOn()
    // A send counts at once: one left queued or waiting to retry still goes to this thread.
    noteSent()
    // The run the person steered when they pressed Steer: the attachments join that one, or wait in the queue once it
    // has ended, never a reply that started while they were uploading.
    const steerRun = steer && active ? thread.display.runId : undefined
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
    const sendOptions: SendOptions = { ...sent, ...(details.length ? { accepted } : {}) }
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
    if ((active || queue.items.length > 0) && options) {
      setError(undefined)
      if (store && isOrdinaryThreadSend(text, sendOptions)) {
        const key = sendOptions.clientRequestId ?? newId('rpc')
        const queued = await queue.enqueue(text, async () => {
          try {
            await store.sendThreadText(threadId, text, { ...sendOptions, clientRequestId: key }, true)
            const current = queueView.current
            if (current.scope === scope && current.session !== session) current.queue.refresh()
          } catch (cause) {
            if (isTakenBack(cause) || (isLinkDown(cause) || isUnreachable(cause)) && store.outbox.items().some((item) => item.key === key)) return
            store.outbox.forget(THREAD_SEND, key)
            throw cause
          }
        }, { handled, key })
        return result(queued)
      }
      const key = sendOptions.clientRequestId ?? newId('rpc')
      const queued = await queue.enqueue(text, async () => {
        if (!connected && !attached) throw new LinkDownError()
        const { itemId, through } = await enqueueQuietly(session, link, threadId, text, sendOptions, key)
        if (signal?.aborted) return
        // Moved into the run through the session that queued it: a try after a drop may have used a newer one.
        if (steerRun && typeof itemId === 'string')
          // The message is queued either way: a reply not started yet takes it once it runs (tried again quietly), and
          // after any other refusal it goes after the reply. Never failed back to the composer, nor shown as an error.
          await through.steerQueued(threadId, itemId, steerRun, signal).catch((cause: unknown) => {
            if (signal?.aborted) return
            if (isSteerNotReady(cause)) retrySteer(through, threadId, itemId, steerRun, signal)
            // The reply refused it while it still waits in the queue (not one that ended or already took it): say so.
            else if (!replyGone(cause)) showToast({ key: `steer:${threadId}`, message: STEER_QUEUED_INSTEAD })
          })
      }, { handled, key, images: sent.images })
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
    const id = crypto.randomUUID()
    const last = items.current.at(-1)?.id
    // Ends the send: the thread's grant ended, or the person took the message back.
    const stop = new AbortController()
    signal?.addEventListener('abort', () => stop.abort(), { once: true })
    const takeBack = () => {
      stop.abort()
      removeOutgoing(scope, id)
    }
    addOutgoing(scope, { id, text, tiles: tilesOf(sent, fileDetails), createdAt: Date.now(), state: 'sending', takeBack, ...(last ? { after: last } : {}) }, signal)
    // The run the computer started for it tells the thread's copy apart from anything else that arrives meanwhile.
    const takenAs = (receipt: SendReceipt) => {
      sendOptions.accepted?.(receipt)
      if (receipt.runId) updateOutgoing(scope, id, { runId: receipt.runId })
    }
    /** `again`: Retry, after the composer let the message go: whatever happens, it stays here with why. */
    let going = false
    const go = async (again: boolean): Promise<boolean> => {
      if (going || stop.signal.aborted) return true
      going = true
      if (again) onSend?.()
      // A Retry looks for its copy only after the rows shown when it was pressed: a message sent since the failure is
      // never taken for it, and a run named for the first try no longer counts.
      const anchor = again ? ((threadRows(scope) ?? (() => items.current))().at(-1)?.id ?? undefined) : undefined
      updateOutgoing(scope, id, { state: 'sending', percent: undefined, ...(again ? { after: anchor, runId: undefined } : {}) })
      refused = undefined
      uncertain = false
      let failure: unknown
      const onProgress = (sent: number, total: number) => {
        if (total > 0) updateOutgoing(scope, id, { percent: uploadPercent({ sent, total }) })
      }
      // Every attempt carries the message's own key, so one tried again goes on from the bytes the computer already
      // holds and is never taken twice. A dropped link is tried again quietly, through the thread's send as it is
      // then (the link may have changed); the app keeps going meanwhile, also in the background.
      const attemptOptions = withAccess({ ...sendOptions, accepted: takenAs })
      const release = holdUpload(id)
      const unkeep = link.keep()
      let done: boolean
      try {
        done = await sendQuietly<ComputerSession>(async (first, current) => {
          failure = undefined
          const target = current ?? session
          const options: SendOptions = { ...attemptOptions, onProgress, clientRequestId: id, signal: stop.signal }
          // A try after a drop waited for the computer's link (`gate`), and goes through the thread's screen as it is
          // now, or straight through the session open now when the person left the thread.
          const send = threadSender(scope, target) ?? (first && target === session ? thread.send : undefined)
          if (send) return send(text, options, (cause) => {
            failure = cause
            return true
          }).then((sent) => (sent ? true : { failure }))
          return target.send(threadId, text, options).then(() => true as const, (cause: unknown) => {
            failure = cause
            return { failure: cause }
          })
        }, {
          signal: stop.signal,
          gateFirst: again || !connected || session.state() !== 'open',
          gate: () => link.open().catch((cause: unknown) => {
            failure = cause
            throw cause
          }),
        })
      } finally {
        going = false
        unkeep()
        release()
      }
      if (signal?.aborted) return done
      // Taken back: nothing went, and nothing comes back to the composer.
      if (stop.signal.aborted) return true
      if (!done && attemptOptions.permissionMode) readSettings()
      if (done) {
        updateOutgoing(scope, id, { state: 'sent', percent: 100 })
        settleOutgoing(scope, items.current)
        return true
      }
      if (handled(failure)) {
        // The first time the composer takes it back and says why. On Retry the composer may hold another message by
        // now: it stays here, with why, and no Retry (a refused file is refused again; one that may have arrived must
        // not go twice).
        if (!again) {
          removeOutgoing(scope, id)
          return false
        }
        const refusal = refused as FileRefusal | undefined
        const why = refusal ? `${refusal.file}: ${refusal.message}` : 'It may have been sent. Check the thread before you send it again'
        updateOutgoing(scope, id, { state: 'failed', error: why, retry: undefined })
        return true
      }
      updateOutgoing(scope, id, { state: 'failed', error: plainErrorMessage(failure), retry: () => { void go(true) } })
      return true
    }
    // Kept in the thread when not sent: the composer lets it go either way, unless the composer must show why.
    return result(await go(false))
  }

  // A quick action's "Send here" (ActionsPanel.tsx): the words go as pressing Send with them typed here would, through
  // the same handlers the composer has. During a reply the send setting decides, as in the composer: Steer sends them
  // into it, Queue queues them.
  const sendTyped = (text: string): Promise<boolean> => {
    if (active && options && sendMode === 'steer') {
      movedOn()
      return steerNow(text)
    }
    return send(text, {}).then((sent) => sent === true)
  }
  const latestSendTyped = useRef(sendTyped)
  latestSendTyped.current = sendTyped
  useEffect(() => offerComposerSend(session.nodeId, threadId, (text) => latestSendTyped.current(text)), [session.nodeId, threadId])

  // Voice chat speaks the replies to its message (threadVoiceMessages).
  const voiceMessages = useMemo(() => threadVoiceMessages(thread.items, !thread.display.live), [thread.items, thread.display.live])
  // What voice chat says is marked spoken. While a reply runs it steers or queues by the send setting, as typed text does.
  // `since`: the handover count as voice chat took the words (`mark`); once it moved they were the last person's, and go
  // nowhere, also when they waited for a note meanwhile.
  const sendSpoken = (text: string, since = handoverOf(scope)): Promise<boolean> => {
    if (handoverOf(scope) !== since) return Promise.resolve(false)
    return sendVoiceTurn(text, {
      // A steer needs the link; without it the words go through the outbox, which keeps them until it is back.
      steering: active && !!options && sendMode === 'steer' && (connected || !store),
      steer: (words, steerOptions) => {
        movedOn()
        return steerNow(words, steerOptions)
      },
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
    void attempt(async () => {
      if (!connected) throw new LinkDownError()
      const created = await session.createThread({ projectId: projectId ?? '', ...(title ? { title } : {}) })
      router.replace({ name: 'thread', nodeId: session.nodeId, threadId: created.id })
    })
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

  return (
    <div ref={place} className="m-thread__box">
      {error || !settings.forkOnto
        ? (error ?? settings.error) && <Notice>{error ?? settings.error}</Notice>
        : <ForkOntoNotice key={settings.forkOnto.clientRequestId} reason={settings.error} onto={settings.forkOnto} onFork={onFork} />}
      {approval && (folded.bar
        ? <ApprovalBar pending={approval} count={approvals.length} onOpen={() => setFolded({ id: approval.requestId, bar: false })} />
        : <ApprovalDock key={approval.requestId} pending={approval} count={approvals.length} onAnswer={thread.answer} onDismiss={thread.dismiss}
            status={thread.answerStatus[approval.requestId]} computerName={computerName} draft={drafted} {...(voice.open ? {} : { onWrite: write })}
          />)}
      {voice.open ? <VoiceChatBar voice={voice} speech={speech} /> : <Composer
        active={active}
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
        onSteer={(text) => {
          movedOn()
          return steerNow(text)
        }}
        sendMode={options ? sendMode : undefined}
        onNewThread={newThread}
        onDraftLength={draftLength}
        keyHint={keyHint}
        oneRow
      />}
    </div>
  )
}

/** The reply a Steer was pinned to has ended (or the message already left the queue): it simply stays queued. */
/** What a message's tiles show while it goes up: its pictures, then its videos' frames and its files, as sent. */
function tilesOf(sent: Pick<SendExtras, 'images' | 'files'>, details: SendExtras['fileDetails']): OutgoingTile[] {
  const pictures = (sent.images ?? []).map((image): OutgoingTile => ({ kind: 'picture', name: image.name, src: `data:${image.mimeType};base64,${image.data}` }))
  const files = (sent.files ?? []).map((file, index): OutgoingTile => {
    const detail = details?.[index]
    return isVideoName(file.name || '')
      ? { kind: 'video', name: file.name || 'video', ...(detail?.poster ? { src: detail.poster } : {}), ...(detail?.durationMs !== undefined ? { durationMs: detail.durationMs } : {}) }
      : { kind: 'file', name: file.name || 'file', size: file.size }
  })
  // The sent message shows its videos before its other files (SentFiles.tsx): the same order here.
  return [...pictures, ...files.filter((tile) => tile.kind === 'video'), ...files.filter((tile) => tile.kind !== 'video')]
}

/**
 * Queues a message on the computer as the send `key`. One with pictures or files keeps one key on every attempt and is tried again
 * quietly while the link drops (`sendQuietly`), going on from the bytes the computer holds; the app keeps going
 * meanwhile, also in the background.
 */
async function enqueueQuietly(session: ComputerSession, link: QuietLink, threadId: string, text: string, options: SendOptions, key: string): Promise<{ itemId: string | void; through: ComputerSession }> {
  if (!options.images?.length && !options.files?.length) return { itemId: await session.enqueue(threadId, text, { ...options, clientRequestId: key }), through: session }
  const signal = link.signal
  let itemId: string | void = undefined
  let through = session
  let failure: unknown
  const release = holdUpload(key)
  const unkeep = link.keep()
  try {
    // A try after a drop goes through the session open now: the one this screen started with may have closed.
    const sent = await sendQuietly<ComputerSession>(async (_first, current) => {
      const target = current ?? session
      return target.enqueue(threadId, text, { ...options, clientRequestId: key, signal }).then(
        (id) => { itemId = id; through = target; return true as const },
        (cause: unknown) => { failure = cause; return { failure: cause ?? new Error('Not sent.') } },
      )
    }, {
      signal,
      gateFirst: session.state() !== 'open',
      gate: () => link.open().catch((cause: unknown) => {
        failure = cause
        throw cause
      }),
    })
    if (!sent) throw failure ?? new LinkDownError()
    return { itemId, through }
  } finally {
    unkeep()
    release()
  }
}

/** The computer's link as a send tried again needs it: the session open now, and a hold that keeps it reconnecting. */
interface QuietLink {
  open(): Promise<ComputerSession>
  keep(): () => void
  signal?: AbortSignal
}

/** A steer the reply refused while the message waits in the queue: it goes after the reply instead. */
const STEER_QUEUED_INSTEAD = 'The reply couldn’t take it now, so your message is queued to go next.'

/** The reply ended or paused, or the message already left the queue: nothing to say about the steer. */
function replyGone(cause: unknown): boolean {
  const code = (cause as { code?: unknown } | undefined)?.code
  return code === 'run_not_active' || code === 'run_paused' || code === 'queue_item_not_found'
}
