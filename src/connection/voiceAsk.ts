/**
 * What an agent's voice tools ask of the device its person talks on: a notice (`voice.ask`) on the live view of the
 * thread or bot, answered with `threads.voiceAnswer` or `bots.chat.voiceAnswer`. The format is mousse/src/shared/voiceAsk.ts.
 */
import type { LiveChange } from '../net/live'

/** The speeds a computer reads aloud at (mousse/src/shared/speechRelay.ts). */
export const SPEECH_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3] as const

/** How voice chat speaks and listens on this phone: read aloud speed, the sound while a reply is awaited, and the pause that ends a turn. */
export interface VoiceValues {
  speed: number
  processingCues: boolean
  endOfTurnMs: number
}

/** Change `set`, close voice chat once the reply is spoken (`end`), or with neither only say what the values are. */
export interface VoiceAsk {
  askId: string
  set?: Partial<VoiceValues>
  end?: true
}

const HOLDS: { [K in keyof VoiceValues]: (value: unknown) => boolean } = {
  speed: (value) => (SPEECH_SPEEDS as readonly unknown[]).includes(value),
  processingCues: (value) => typeof value === 'boolean',
  endOfTurnMs: (value) => Number.isInteger(value) && (value as number) >= 500 && (value as number) <= 1500,
}

/** `value` when it holds nothing but valid voice values, else null. */
export function voiceValuesOf(value: unknown): Partial<VoiceValues> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.entries(value).every(([key, field]) => Object.hasOwn(HOLDS, key) && HOLDS[key as keyof VoiceValues](field)) ? value : null
}

/** Gives `listener` each ask among a view's notices; one with a value this phone does not have is no ask. */
export function voiceAsksTo(listener: (ask: VoiceAsk) => void): (change: LiveChange) => void {
  return ({ type, data }) => {
    if (type !== 'voice.ask' || typeof data !== 'object' || data === null) return
    const { askId, set, end } = data as Record<string, unknown>
    const values = set === undefined ? undefined : voiceValuesOf(set)
    if (typeof askId !== 'string' || !askId || values === null || (end !== undefined && end !== true)) return
    listener({ askId, ...(values ? { set: values } : {}), ...(end ? { end } : {}) })
  }
}
