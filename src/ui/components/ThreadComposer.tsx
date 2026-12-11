import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ComputerSession, SendOptions } from '../../connection/types'
import { fileRefusalOf, isUncertainSend, type FileRefusal, type SendReceipt, type ThreadFilesSupport } from '../../connection/threadFiles'
import { NetError } from '../../net/errors'
import { bindSentAttachments, keepSentAttachments } from '../lib/sentAttachments'
import type { ThreadState } from '../hooks/useThread'
import type { ThreadQueue } from '../hooks/useThreadQueue'
import type { ThreadSettings } from '../hooks/useThreadSettings'
import { errorMessage } from '../hooks/useAsync'
import { useSpeech } from '../hooks/connection'
import { useRouter } from '../state/router'
import { sendModeWhileReplying, subscribeSendMode } from '../lib/composerPrefs'
import { offerComposerSend } from '../lib/composerSend'
import { Composer, type ComposerControls, type SendExtras, type SendResult } from './Composer'
import { Notice } from './primitives'
import { useVoiceChat, VoiceChatBar } from '../speech/VoiceChat'
import type { VoiceMessage } from '../speech/voiceMode'
import { sendVoiceTurn } from '../speech/voiceTurn'

/**
 * The thread's composer with the computer's controls: skills, slash commands, pictures, videos, files and the queue. The thread's model,
 * effort and mode are read once for the thread (useThreadSettings) and changed from the title bar (ThreadTitleBar). A
 * computer without these controls (an older Mousse) still gets a working text composer. The queued messages themselves
 * show at the end of the conversation (QueuedMessages).
 */
export function ThreadComposer({ session, threadId, thread, queue, settings, computerName, addition, onDraftLength, onSend }: { session: ComputerSession; threadId: string; thread: ThreadState; queue: ThreadQueue; settings: ThreadSettings; computerName?: string; addition?: { text: string; key: number }; onDraftLength?(length: number): void; onSend?(): void }) {
  const router = useRouter()
  const { options, projectId } = settings
  const [error, setError] = useState<string>()
  const [prefill, setPrefill] = useState<{ text: string; key: number; append?: boolean }>()
  // Where a message sent while a reply runs goes: one choice for the app, set in Settings › Messages.
  const sendMode = useSyncExternalStore(subscribeSendMode, sendModeWhileReplying, sendModeWhileReplying)
  const scope = `${session.nodeId}.${threadId}`
  const speech = useSpeech(session.speech, session.nodeId)
  useEffect(() => {
    if (addition) setPrefill({ ...addition, append: true })
  }, [addition])
  useEffect(() => setError(undefined), [scope])
  const { active } = thread

  const controls: ComposerControls | undefined = options && { skills: options.skills, commands: options.commands }
  // What the computer takes besides pictures: read once the thread opens; picking works meanwhile, and sending checks.
  const [filesSupport, setFilesSupport] = useState<ThreadFilesSupport>()
  useEffect(() => {
    if (!session.threadFiles) return undefined
    let live = true
    session.threadFiles().then((support) => { if (live) setFilesSupport(support) }, () => undefined)
    return () => { live = false }
  }, [session])

  const attempt = async (work: () => Promise<unknown>): Promise<boolean> => {
    setError(undefined)
    try {
      await work()
      return true
    } catch (cause) {
      setError(errorMessage(cause))
      return false
    } finally {
      queue.refresh()
    }
  }

  // The chat shows a file this phone sent with its poster, length and size: matched with the message once it is back.
  useEffect(() => bindSentAttachments(scope, thread.items), [scope, thread.items])
  const items = useRef(thread.items)
  items.current = thread.items

  const send = async (text: string, extras: SendExtras & Pick<SendOptions, 'spoken'>): Promise<SendResult> => {
    onSend?.()
    const { steer, fileDetails, ...sent } = extras
    // The run the person steered when they pressed Steer: the attachments join that one, or wait in the queue once it
    // has ended, never a reply that started while they were uploading.
    const steerRun = steer && active ? thread.display.runId : undefined
    // Each file's size, length and poster, kept by the path the computer names for it once it takes the message.
    // The file itself is kept on this phone too, so a tap on it opens this copy (`mediaCache.ts`).
    const details = (sent.files ?? []).map((file, index) => ({ size: file.size, ...(file.type ? { mimeType: file.type } : {}), ...fileDetails?.[index], original: file }))
    const accepted = (receipt: SendReceipt) => {
      keepSentAttachments(scope, receipt, details)
      // The thread can show the message before this answer arrives: it is matched now, not at the thread's next change.
      bindSentAttachments(scope, items.current)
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
    const result = (done: boolean): SendResult => (refused ? { refused } : uncertain ? { uncertain: true } : done)
    // Like the desktop, a message written while a turn runs, or while messages already wait, goes to the
    // thread's queue (and shows there at once), so it never runs ahead of them. One written in Steer mode with
    // attachments is queued with them, then moved into the reply that was running when Steer was pressed.
    if ((active || queue.items.length > 0) && options) {
      setError(undefined)
      const queued = await queue.enqueue(text, async () => {
        const itemId = await session.enqueue(threadId, text, sendOptions)
        if (steerRun && typeof itemId === 'string')
          await session.steerQueued(threadId, itemId, steerRun).catch((cause: unknown) => { if (!runEnded(cause)) setError(errorMessage(cause)) })
      }, handled)
      return result(queued)
    }
    return result(await thread.send(text, sendOptions, handled))
  }

  // A quick action's "Send here" (ActionsPanel.tsx): the words go as pressing Send with them typed here would, through
  // the same handlers the composer has. During a reply the send setting decides, as in the composer: Steer sends them
  // into it, Queue queues them.
  const sendTyped = (text: string): Promise<boolean> => {
    if (active && options && sendMode === 'steer') {
      onSend?.()
      return attempt(() => session.steer(threadId, text))
    }
    return send(text, {}).then((sent) => sent === true)
  }
  const latestSendTyped = useRef(sendTyped)
  latestSendTyped.current = sendTyped
  useEffect(() => offerComposerSend(session.nodeId, threadId, (text) => latestSendTyped.current(text)), [session.nodeId, threadId])

  // Voice chat speaks the replies to its message: the assistant's messages, not thinking or tool rows.
  const voiceMessages = useMemo<VoiceMessage[]>(() => thread.items.flatMap((item): VoiceMessage[] => {
    if (item.role === 'user') return [{ id: item.id, text: item.text, mine: true }]
    return item.role === 'assistant' && (item.kind ?? 'message') === 'message' && !item.turnEnd ? [{ id: item.id, text: item.text }] : []
  }), [thread.items])
  // What voice chat says is marked spoken. While a reply runs it steers or queues by the send setting, as typed text does.
  const sendSpoken = (text: string): Promise<boolean> => sendVoiceTurn(text, {
    steering: active && !!options && sendMode === 'steer',
    steer: (words, steerOptions) => {
      onSend?.()
      return attempt(() => session.steer(threadId, words, steerOptions))
    },
    send: (words, voiceOptions) => send(words, voiceOptions).then((sent) => sent === true),
  })
  const voice = useVoiceChat(speech, {
    working: active || thread.sending,
    messages: voiceMessages,
    send: sendSpoken,
    stop: () => void thread.stop(),
  }, scope)

  const newThread = (title: string) => {
    void attempt(async () => {
      const created = await session.createThread({ projectId: projectId ?? '', ...(title ? { title } : {}) })
      router.replace({ name: 'thread', nodeId: session.nodeId, threadId: created.id })
    })
  }

  return (
    <>
      {(error ?? settings.error) && <Notice>{error ?? settings.error}</Notice>}
      {voice.open ? <VoiceChatBar voice={voice} speech={speech} /> : <Composer
        active={active}
        draftKey={scope}
        prefill={prefill}
        controls={controls}
        speech={speech}
        onSend={send}
        threadFiles={session.threadFiles ? { support: filesSupport, ...(computerName ? { computerName } : {}) } : undefined}
        onVoiceChat={voice.available ? voice.start : undefined}
        onStop={() => void thread.stop()}
        onSteer={(text) => {
          onSend?.()
          return attempt(() => session.steer(threadId, text))
        }}
        sendMode={options ? sendMode : undefined}
        onNewThread={newThread}
        onDraftLength={onDraftLength}
        oneRow
      />}
    </>
  )
}

/** The reply a Steer was pinned to has ended (or the message already left the queue): it simply stays queued. */
function runEnded(cause: unknown): boolean {
  return cause instanceof NetError && ['run_not_active', 'run_paused', 'queue_item_not_found'].includes(cause.code)
}
