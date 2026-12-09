// How the thread composer takes what voice chat heard: as typed text would go, marked spoken.
import type { SendOptions, SteerOptions } from '../../connection/types'

export interface VoiceTurnTarget {
  /** A reply runs and the composer is in steer mode: the turn joins that reply, as typed text would. */
  steering: boolean
  steer(text: string, options: SteerOptions): Promise<boolean>
  /** Sends the turn, or queues it while a reply runs or messages wait. */
  send(text: string, options: SendOptions): Promise<boolean>
}

/**
 * Sends voice chat's turn marked spoken, so the computer asks the agent for a reply that reads well aloud: steered
 * into the running reply in steer mode, else sent or queued as typed text is.
 */
export function sendVoiceTurn(text: string, target: VoiceTurnTarget): Promise<boolean> {
  return target.steering ? target.steer(text, { spoken: true }) : target.send(text, { spoken: true })
}
