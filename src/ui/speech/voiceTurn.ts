// How the thread composer takes what voice chat heard: as typed text would go, marked spoken.
import type { ChatItem, SendOptions, SteerOptions, ThreadDisplayState } from '../../connection/types'
import { isNoticeText } from '../timeline/mousseContent'
import type { VoiceMessage } from './voiceMode'

export interface VoiceTurnTarget {
  /** A reply runs and the composer is in steer mode: the turn joins that reply, as typed text would. */
  steering: boolean
  steer(text: string, options: SteerOptions): Promise<boolean>
  /** Sends the turn, or queues it while a reply runs or messages wait. */
  send(text: string, options: SendOptions): Promise<boolean>
}

/** Whether the thread's reply waits for the person, or is paused; a question asked without waiting does not hold it. */
export function replyWaits({ phase, questions }: Pick<ThreadDisplayState, 'phase' | 'questions'>): boolean {
  return phase === 'awaiting_input' || phase === 'paused' || questions.some((question) => question.wait !== false)
}

/**
 * Sends voice chat's turn marked spoken, so the computer asks the agent for a reply that reads well aloud: steered
 * into the running reply in steer mode, else sent or queued as typed text is.
 */
export function sendVoiceTurn(text: string, target: VoiceTurnTarget): Promise<boolean> {
  return target.steering ? target.steer(text, { spoken: true }) : target.send(text, { spoken: true })
}

/**
 * What voice chat follows of a thread: the person's messages, and the assistant's messages without their chat-only text,
 * not thinking or tool rows. A notice from Mousse (a subagent's result, a background command's end) is not the person's:
 * as in the timeline (groupTurns), it joins the reply it arrived in, and what the agent writes after it is read on. It
 * stays in the list, never read, so it still marks where the thread was when words were sent.
 *
 * `current`: `items` is what the computer has now. The phone's own copy of a thread calls a half written reply done, so
 * none of its replies count as finished.
 */
export function threadVoiceMessages(items: readonly ChatItem[], current = true): VoiceMessage[] {
  return items.flatMap((item): VoiceMessage[] => {
    if (item.role === 'user') return [item.notice || isNoticeText(item.text) ? { id: item.id, text: '', notice: true } : { id: item.id, text: item.text, mine: true }]
    return item.role === 'assistant' && (item.kind ?? 'message') === 'message' && !item.turnEnd ? [{ id: item.id, text: item.voiceText ?? item.text, ...(current && item.status === 'done' && !item.incomplete ? { final: true } : {}) }] : []
  })
}
