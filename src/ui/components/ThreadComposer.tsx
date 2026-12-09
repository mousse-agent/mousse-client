import { useEffect, useMemo, useRef, useState } from 'react'
import type { ComputerSession, SendOptions } from '../../connection/types'
import type { ThreadState } from '../hooks/useThread'
import type { ThreadQueue } from '../hooks/useThreadQueue'
import type { ThreadSettings } from '../hooks/useThreadSettings'
import { errorMessage } from '../hooks/useAsync'
import { useRouter } from '../state/router'
import { loadSendMode, saveSendMode, type SendMode } from '../lib/composerPrefs'
import { offerComposerSend } from '../lib/composerSend'
import { Composer, type ComposerControls } from './Composer'
import { Notice } from './primitives'
import { useVoiceChat, VoiceChatBar } from '../speech/VoiceChat'
import type { VoiceMessage } from '../speech/voiceMode'
import { sendVoiceTurn } from '../speech/voiceTurn'

/**
 * The thread's composer with the computer's controls: skills, slash commands, images and the queue. The thread's model,
 * effort and mode are read once for the thread (useThreadSettings) and changed from the title bar (ThreadTitleBar). A
 * computer without these controls (an older Mousse) still gets a working text composer. The queued messages themselves
 * show at the end of the conversation (QueuedMessages).
 */
export function ThreadComposer({ session, threadId, thread, queue, settings, addition, onDraftLength, onSend }: { session: ComputerSession; threadId: string; thread: ThreadState; queue: ThreadQueue; settings: ThreadSettings; addition?: { text: string; key: number }; onDraftLength?(length: number): void; onSend?(): void }) {
  const router = useRouter()
  const { options, projectId } = settings
  const [error, setError] = useState<string>()
  const [prefill, setPrefill] = useState<{ text: string; key: number; append?: boolean }>()
  const sendModeKey = `${session.nodeId}.${threadId}`
  const [sendMode, setSendMode] = useState<SendMode>(() => loadSendMode(sendModeKey))
  useEffect(() => setSendMode(loadSendMode(sendModeKey)), [sendModeKey])
  useEffect(() => {
    if (addition) setPrefill({ ...addition, append: true })
  }, [addition])
  useEffect(() => setError(undefined), [sendModeKey])
  const { active } = thread

  const controls: ComposerControls | undefined = options && { skills: options.skills, commands: options.commands }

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

  const send = async (text: string, extras: SendOptions): Promise<boolean> => {
    onSend?.()
    // Like the desktop, a message written while a turn runs, or while messages already wait, goes to the
    // thread's queue (and shows there at once), so it never runs ahead of them.
    if ((active || queue.items.length > 0) && options) {
      setError(undefined)
      return queue.enqueue(text, () => session.enqueue(threadId, text, extras))
    }
    return thread.send(text, extras)
  }

  // A quick action's "Send here" (ActionsPanel.tsx): the words go as pressing Send with them typed here would, through
  // the same handlers the composer has. During a reply the send mode decides, as in the composer: Steer sends them into
  // it, Queue queues them.
  const sendTyped = (text: string): Promise<boolean> => {
    if (active && options && sendMode === 'steer') {
      onSend?.()
      return attempt(() => session.steer(threadId, text))
    }
    return send(text, {})
  }
  const latestSendTyped = useRef(sendTyped)
  latestSendTyped.current = sendTyped
  useEffect(() => offerComposerSend(session.nodeId, threadId, (text) => latestSendTyped.current(text)), [session.nodeId, threadId])

  // Voice chat speaks the replies to its message: the assistant's messages, not thinking or tool rows.
  const voiceMessages = useMemo<VoiceMessage[]>(() => thread.items.flatMap((item): VoiceMessage[] => {
    if (item.role === 'user') return [{ id: item.id, text: item.text, mine: true }]
    return item.role === 'assistant' && (item.kind ?? 'message') === 'message' && !item.turnEnd ? [{ id: item.id, text: item.text }] : []
  }), [thread.items])
  // What voice chat says is marked spoken. While a reply runs it steers in steer mode and queues otherwise, as typed text does.
  const sendSpoken = (text: string): Promise<boolean> => sendVoiceTurn(text, {
    steering: active && !!options && sendMode === 'steer',
    steer: (words, steerOptions) => {
      onSend?.()
      return attempt(() => session.steer(threadId, words, steerOptions))
    },
    send,
  })
  const voice = useVoiceChat(session.speech, {
    working: active || thread.sending,
    messages: voiceMessages,
    send: sendSpoken,
    stop: () => void thread.stop(),
  }, `${session.nodeId}.${threadId}`)

  const newThread = (title: string) => {
    void attempt(async () => {
      const created = await session.createThread({ projectId: projectId ?? '', ...(title ? { title } : {}) })
      router.replace({ name: 'thread', nodeId: session.nodeId, threadId: created.id })
    })
  }

  return (
    <>
      {(error ?? settings.error) && <Notice>{error ?? settings.error}</Notice>}
      {voice.open ? <VoiceChatBar voice={voice} speech={session.speech} /> : <Composer
        active={active}
        draftKey={`${session.nodeId}.${threadId}`}
        prefill={prefill}
        controls={controls}
        speech={session.speech}
        onSend={send}
        onVoiceChat={voice.available ? voice.start : undefined}
        onStop={() => void thread.stop()}
        onSteer={(text) => {
          onSend?.()
          return attempt(() => session.steer(threadId, text))
        }}
        sendMode={options ? { mode: sendMode, onSwitch: () => { const next = sendMode === 'steer' ? 'queue' : 'steer'; setSendMode(next); saveSendMode(sendModeKey, next) } } : undefined}
        onNewThread={newThread}
        onDraftLength={onDraftLength}
        oneRow
      />}
    </>
  )
}
