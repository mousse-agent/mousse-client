// Voice Learning, a Labs setting kept on the computer: once a day the computer sends the text of the person's voice chat
// messages (those sent with `spoken`) to the model they chose, and learns the words they use. The phone only shows and
// changes the setting; nothing is learned or kept here. Contract: mousse/src/shared/speechRelay.ts (`speech.learning`,
// `speech.setLearning`).
import { NetError } from '../net/errors'
import type { SpeechRpc } from './speech'

export interface VoiceLearningModel {
  /** The computer's provider entry, opaque here. */
  providerId: string
  modelId: string
  label: string
}

/** A model the computer's picker offers. */
export interface VoiceLearningOffer extends VoiceLearningModel {
  providerLabel: string
}

export interface VoiceLearning {
  enabled: boolean
  /** The chosen model; it may be missing from `models` (signed out, removed), and then nothing runs. */
  model: VoiceLearningModel | null
  models: VoiceLearningOffer[]
  /** Grows with every change on any device, also across restarts of the computer. */
  revision: number
}

export interface VoiceLearningChange {
  enabled?: boolean
  model?: { providerId: string; modelId: string }
}

/**
 * `unsupported`: an older Mousse on the computer. `notOwner`: only the owner's own devices may see it, and this phone
 * is not one of them. `forbidden`: this phone may read but not change it. `stale`: someone
 * changed it since this phone read it (`state` is what it is now). `invalid`: the model is not offered.
 */
export type VoiceLearningErrorCode = 'unsupported' | 'notOwner' | 'forbidden' | 'stale' | 'invalid' | 'failed'

export class VoiceLearningError extends Error {
  constructor(readonly code: VoiceLearningErrorCode, message: string, readonly state?: VoiceLearning) {
    super(message)
    this.name = 'VoiceLearningError'
  }
}

export const VOICE_LEARNING_READ = 'speech.learning'
export const VOICE_LEARNING_SET = 'speech.setLearning'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function model(value: unknown): VoiceLearningModel | null {
  if (!isObject(value) || !text(value.providerId) || !text(value.modelId)) return null
  return { providerId: text(value.providerId), modelId: text(value.modelId), label: text(value.label) || text(value.modelId) }
}

/** The setting in an answer, or null when it is not one. */
export function voiceLearningOf(value: unknown): VoiceLearning | null {
  if (!isObject(value) || typeof value.enabled !== 'boolean' || typeof value.revision !== 'number' || !Number.isFinite(value.revision)) return null
  return {
    enabled: value.enabled,
    model: model(value.model),
    models: Array.isArray(value.models)
      ? value.models.flatMap((row): VoiceLearningOffer[] => {
          const offer = model(row)
          return offer && isObject(row) ? [{ ...offer, providerLabel: text(row.providerLabel) || offer.providerId }] : []
        })
      : [],
    revision: value.revision,
  }
}

function refusal(code: unknown, message: unknown, data: unknown): VoiceLearningError | null {
  const said = text(message)
  if (code === 'conflict') {
    const state = voiceLearningOf(isObject(data) ? data.state : undefined) ?? undefined
    return new VoiceLearningError('stale', said || 'Voice Learning was changed on another device.', state)
  }
  if (code === 'invalid') return new VoiceLearningError('invalid', said || 'The computer no longer offers that model.')
  if (code === 'forbidden') return new VoiceLearningError('forbidden', said || 'This phone can’t change Voice Learning.')
  return null
}

function answer(value: unknown, method: string): VoiceLearning {
  if (isObject(value) && value.ok === false) {
    throw refusal(value.code, value.error, value.data) ?? new VoiceLearningError('failed', text(value.error) || 'The computer could not do that.')
  }
  const state = voiceLearningOf(value)
  if (!state) throw new VoiceLearningError('failed', `The computer sent an unexpected answer to ${method}.`)
  return state
}

/**
 * Reads the setting. An older computer, which does not know the method, fails with `unsupported`; a computer whose
 * owner this phone does not belong to refuses it as `owner_only`, which fails with `notOwner`.
 */
export async function readVoiceLearning(rpc: SpeechRpc): Promise<VoiceLearning> {
  let value: unknown
  try {
    value = await rpc(VOICE_LEARNING_READ, {})
  } catch (error) {
    if (error instanceof NetError && error.code === 'forbidden') {
      if (error.reason === 'owner_only') throw new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.')
      throw new VoiceLearningError('unsupported', 'Update Mousse on this computer to use Voice Learning.')
    }
    throw error
  }
  return answer(value, VOICE_LEARNING_READ)
}

/**
 * Changes the setting as it was at `revision`. A retry with the same `idem` gives the first answer; a change made
 * elsewhere since `revision` fails with `stale`, so a late retry never undoes a newer choice. Only call it after a read
 * succeeded: a `forbidden` here means this phone may not change it, not an older computer.
 */
export async function setVoiceLearning(rpc: SpeechRpc, revision: number, change: VoiceLearningChange, idem: string = crypto.randomUUID()): Promise<VoiceLearning> {
  let value: unknown
  try {
    value = await rpc(VOICE_LEARNING_SET, { revision, ...change }, { idem })
  } catch (error) {
    if (error instanceof NetError) {
      // Access lost since the read (or another device's): the setting is not this phone's to see any more.
      if (error.code === 'forbidden' && error.reason === 'owner_only') throw new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.')
      const refused = refusal(error.code, error.unsaid ? '' : error.message, error.details)
      if (refused) throw refused
    }
    throw error
  }
  return answer(value, VOICE_LEARNING_SET)
}
