// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { VoiceLearningError, readVoiceLearning, setVoiceLearning } from '../../src/connection/voiceLearning'
import { LinkDownError } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import type { RpcOptions } from '../../src/net/session'

type Call = { method: string; params: Record<string, unknown>; options: RpcOptions }

function fakeRpc(answer: (call: Call) => unknown | Promise<unknown>) {
  const calls: Call[] = []
  const rpc = vi.fn(async (method: string, params: unknown, options: RpcOptions = {}) => {
    const call = { method, params: params as Record<string, unknown>, options }
    calls.push(call)
    return answer(call)
  })
  return { rpc, calls }
}

const STATE = {
  ok: true,
  enabled: true,
  model: { providerId: 'openai-1', modelId: 'gpt-5-mini', label: 'GPT-5 mini' },
  models: [
    { providerId: 'openai-1', providerLabel: 'OpenAI', modelId: 'gpt-5-mini', label: 'GPT-5 mini' },
    { providerId: 'anthropic-1', modelId: 'claude-haiku-5-5' },
    { junk: true },
  ],
  revision: 7,
}

async function refusal(promise: Promise<unknown>): Promise<VoiceLearningError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(VoiceLearningError)
  return error as VoiceLearningError
}

describe('voice learning client', () => {
  it('reads the setting without a key, keeping only well-formed models', async () => {
    const { rpc, calls } = fakeRpc(() => STATE)
    const state = await readVoiceLearning(rpc)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'speech.learning', params: {} })
    expect(calls[0].options.idem).toBeUndefined()
    expect(state).toEqual({
      enabled: true,
      model: { providerId: 'openai-1', modelId: 'gpt-5-mini', label: 'GPT-5 mini' },
      models: [
        { providerId: 'openai-1', providerLabel: 'OpenAI', modelId: 'gpt-5-mini', label: 'GPT-5 mini' },
        { providerId: 'anthropic-1', providerLabel: 'anthropic-1', modelId: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
      ],
      revision: 7,
    })
  })

  it('keeps a chosen model the computer no longer offers, and on with no model', async () => {
    const gone = await readVoiceLearning(fakeRpc(() => ({ ...STATE, models: [] })).rpc)
    expect(gone.model).toEqual({ providerId: 'openai-1', modelId: 'gpt-5-mini', label: 'GPT-5 mini' })
    expect(gone.models).toEqual([])
    const none = await readVoiceLearning(fakeRpc(() => ({ ...STATE, model: null })).rpc)
    expect(none).toMatchObject({ enabled: true, model: null })
  })

  it('says an older computer, which refuses the unknown method, does not have it', async () => {
    const error = await refusal(readVoiceLearning(fakeRpc(() => { throw new NetError('forbidden') }).rpc))
    expect(error.code).toBe('unsupported')
  })

  it('says a computer that keeps it for its owner’s own devices refuses this phone, apart from an older computer', async () => {
    const error = await refusal(readVoiceLearning(fakeRpc(() => { throw new NetError('forbidden', undefined, { reason: 'owner_only' }) }).rpc))
    expect(error.code).toBe('notOwner')
  })

  it('leaves a link that is down to the connection notice', async () => {
    const down = new LinkDownError('Not connected')
    await expect(readVoiceLearning(fakeRpc(() => { throw down }).rpc)).rejects.toBe(down)
    await expect(setVoiceLearning(fakeRpc(() => { throw down }).rpc, 1, { enabled: false })).rejects.toBe(down)
  })

  it('fails on an answer that is not the setting', async () => {
    for (const value of [null, { ok: true }, { ok: true, enabled: 'yes', revision: 1 }, { ok: true, enabled: true, revision: Number.NaN }]) {
      const error = await refusal(readVoiceLearning(fakeRpc(() => value).rpc))
      expect(error.code).toBe('failed')
    }
  })

  it('changes the setting at the revision it read, with an idempotency key', async () => {
    const { rpc, calls } = fakeRpc(() => ({ ...STATE, enabled: false, revision: 8 }))
    const state = await setVoiceLearning(rpc, 7, { enabled: false })
    expect(calls[0]).toMatchObject({ method: 'speech.setLearning', params: { revision: 7, enabled: false } })
    expect(typeof calls[0].options.idem).toBe('string')
    expect(state).toMatchObject({ enabled: false, revision: 8 })
  })

  it('sends a retry with the key it was given, so the computer answers it once', async () => {
    const { rpc, calls } = fakeRpc(() => STATE)
    await setVoiceLearning(rpc, 7, { model: { providerId: 'openai-1', modelId: 'gpt-5-mini' } }, 'same-key')
    await setVoiceLearning(rpc, 7, { model: { providerId: 'openai-1', modelId: 'gpt-5-mini' } }, 'same-key')
    expect(calls.map((call) => call.options.idem)).toEqual(['same-key', 'same-key'])
    expect(calls[0].params).toEqual({ revision: 7, model: { providerId: 'openai-1', modelId: 'gpt-5-mini' } })
  })

  it('refuses a stale change with what the setting is now', async () => {
    const { rpc } = fakeRpc(() => ({ ok: false, code: 'conflict', error: 'Changed on the computer.', data: { state: { ...STATE, enabled: false, revision: 9 } } }))
    const error = await refusal(setVoiceLearning(rpc, 7, { enabled: true }))
    expect(error.code).toBe('stale')
    expect(error.message).toBe('Changed on the computer.')
    expect(error.state).toMatchObject({ enabled: false, revision: 9 })
  })

  it('refuses a stale change without a state, so the phone reads it again', async () => {
    const error = await refusal(setVoiceLearning(fakeRpc(() => ({ ok: false, code: 'conflict' })).rpc, 7, { enabled: true }))
    expect(error.code).toBe('stale')
    expect(error.state).toBeUndefined()
  })

  it('refuses a model the computer does not offer', async () => {
    const error = await refusal(setVoiceLearning(fakeRpc(() => ({ ok: false, code: 'invalid', error: 'Not offered.' })).rpc, 7, { model: { providerId: 'x', modelId: 'y' } }))
    expect(error).toMatchObject({ code: 'invalid', message: 'Not offered.' })
  })

  it('reads a forbidden change as this phone not being allowed, after a good read', async () => {
    const error = await refusal(setVoiceLearning(fakeRpc(() => { throw new NetError('forbidden') }).rpc, 7, { enabled: true }))
    expect(error.code).toBe('forbidden')
  })

  it('says a change refused because this phone is no longer the owner’s is not this phone’s to see, not read-only', async () => {
    const error = await refusal(setVoiceLearning(fakeRpc(() => { throw new NetError('forbidden', undefined, { reason: 'owner_only' }) }).rpc, 7, { enabled: true }))
    expect(error.code).toBe('notOwner')
  })

  it('turns any other refusal into a failure with its words', async () => {
    const error = await refusal(setVoiceLearning(fakeRpc(() => ({ ok: false, code: 'unavailable', error: 'No window is open.' })).rpc, 7, { enabled: true }))
    expect(error).toMatchObject({ code: 'failed', message: 'No window is open.' })
  })
})
