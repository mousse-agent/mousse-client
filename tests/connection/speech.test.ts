// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  LeafComputerSpeech,
  SpeechError,
  bytesToBase64,
  fitSpeakText,
} from '../../src/connection/speech'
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

describe('computer speech client', () => {
  it('reads the chooser options the computer offers', async () => {
    const { rpc, calls } = fakeRpc(() => ({
      ok: true,
      kind: 'readAloud',
      selection: { source: 'local', modelId: 'kokoro-82m', label: 'Kokoro 82M' },
      voice: 'bm_george',
      providers: [{ providerId: 'openai', providerLabel: 'OpenAI', modelId: 'tts-1', label: 'TTS 1' }, { junk: true }],
      local: [{ id: 'kokoro-82m', label: 'Kokoro 82M', bytes: 93_000_000, state: { status: 'downloading', receivedBytes: 5, totalBytes: 10 } }],
    }))
    const options = await new LeafComputerSpeech(rpc).options('readAloud')
    expect(calls[0]).toMatchObject({ method: 'speech.options', params: { kind: 'readAloud' } })
    expect(calls[0].options.idem).toBeUndefined()
    expect(options.selection).toEqual({ source: 'local', modelId: 'kokoro-82m', label: 'Kokoro 82M' })
    expect(options.voice).toBe('bm_george')
    expect(options.providers).toHaveLength(1)
    expect(options.local[0].state).toEqual({ status: 'downloading', receivedBytes: 5, totalBytes: 10 })
  })

  it('asks the computer once to warm each model, and ignores a refusal or an older computer', async () => {
    const { rpc, calls } = fakeRpc((call) => {
      if (call.params.kind === 'dictation') throw new NetError('forbidden')
      return { ok: false, code: 'unavailable', error: 'No window is open.' }
    })
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      new LeafComputerSpeech(rpc).warm()
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      process.off('unhandledRejection', unhandled)
    }
    expect(calls.map((call) => [call.method, call.params])).toEqual([['speech.warm', { kind: 'dictation' }], ['speech.warm', { kind: 'readAloud' }]])
    expect(unhandled).not.toHaveBeenCalled()
  })

  it('warms with a fresh idempotency key on every request, which the computer needs to accept it', async () => {
    const { rpc, calls } = fakeRpc((call) => {
      // As the computer's durable dispatcher answers a change without a key.
      if (!call.options.idem) throw new NetError('bad_request', 'Mutations need durable idempotency.')
      return { ok: true }
    })
    const speech = new LeafComputerSpeech(rpc)
    speech.warm()
    speech.warm()
    await vi.waitFor(() => expect(calls).toHaveLength(4))
    await expect(Promise.all(rpc.mock.results.map((result) => result.value))).resolves.toHaveLength(4)
    const keys = calls.map((call) => call.options.idem)
    expect(keys.every((key) => typeof key === 'string' && key.length > 0)).toBe(true)
    expect(new Set(keys).size).toBe(4)
  })

  it('turns refusals into errors with their code, and an older computer into an update hint', async () => {
    const refusing = new LeafComputerSpeech(fakeRpc(() => ({ ok: false, code: 'no_host', error: 'Mousse is not open on this computer.' })).rpc)
    await expect(refusing.options('dictation')).rejects.toMatchObject({ name: 'SpeechError', code: 'no_host', message: 'Mousse is not open on this computer.' })
    const old = new LeafComputerSpeech(fakeRpc(() => { throw new NetError('forbidden') }).rpc)
    await expect(old.options('dictation')).rejects.toMatchObject({ code: 'unsupported', message: /Update Mousse/ })
  })

  it('saves a choice with an idempotency key', async () => {
    const { rpc, calls } = fakeRpc(() => ({ ok: true, selection: { source: 'provider', providerId: 'openai', modelId: 'whisper-1', label: 'OpenAI · Whisper' } }))
    const chosen = await new LeafComputerSpeech(rpc).choose('dictation', { source: 'provider', providerId: 'openai', modelId: 'whisper-1' })
    expect(chosen.label).toBe('OpenAI · Whisper')
    expect(calls[0].params).toEqual({ kind: 'dictation', selection: { source: 'provider', providerId: 'openai', modelId: 'whisper-1' } })
    expect(calls[0].options.idem).toEqual(expect.any(String))
  })

  it('follows a download and passes cancellation to the computer', async () => {
    const abort = new AbortController()
    const { rpc, calls } = fakeRpc((call) => {
      call.options.onProgress?.({ type: 'status', state: { status: 'downloading', receivedBytes: 1, totalBytes: 4 } })
      return { ok: true, state: { status: 'downloaded' } }
    })
    const states: unknown[] = []
    const result = await new LeafComputerSpeech(rpc).download('dictation', 'moonshine-base', { onState: (state) => states.push(state), signal: abort.signal })
    expect(result).toEqual({ status: 'downloaded' })
    expect(states).toEqual([{ status: 'downloading', receivedBytes: 1, totalBytes: 4 }])
    expect(calls[0].options.signal).toBe(abort.signal)
    expect(calls[0].options.deadlineMs).toBeGreaterThan(30 * 60_000)
  })

  it('sends a recording while it is made, shows the words meanwhile, and gives the text', async () => {
    let text!: (value: unknown) => void
    let held = 0
    const { rpc, calls } = fakeRpc((call) => {
      if (call.method === 'speech.listen') return new Promise((resolve) => { text = resolve })
      held = (call.params.at as number) + atob(call.params.data as string).length
      return { ok: true, bytes: held }
    })
    const words: string[] = []
    const recording = new LeafComputerSpeech(rpc).startRecording('audio/webm;codecs=opus', ({ settled, open }) => words.push(`${settled}|${open}`))
    recording.add(new Uint8Array(40_000).fill(1))
    await vi.waitFor(() => expect(held).toBe(40_000))
    const [listen] = calls.filter((call) => call.method === 'speech.listen')
    expect(listen!.params).toEqual({ upload: expect.any(String), mimeType: 'audio/webm;codecs=opus' })
    // Several a second: neither call is written down on the computer, so neither has a key.
    expect(calls.every((call) => call.options.idem === undefined)).toBe(true)
    listen!.options.onProgress?.({ type: 'words', settled: 'Hello', open: ' wor' })
    expect(words).toEqual(['Hello| wor'])
    recording.add(new Uint8Array(5))
    const finished = recording.finish()
    await vi.waitFor(() => expect(calls.at(-1)!.params).toMatchObject({ at: 40_000, end: true }))
    text({ ok: true, text: 'Hello world' })
    expect(await finished).toBe('Hello world')
  })

  it('makes a call again when the link broke, not when the computer refused', async () => {
    vi.useFakeTimers()
    try {
      const breaks: Error[] = [new NetError('peer_offline'), new LinkDownError(), new NetError('cancelled'), new NetError('deadline_exceeded')]
      const { rpc, calls } = fakeRpc((call) => {
        if (call.method === 'speech.upload') return { ok: true, bytes: 1 }
        const broken = breaks.shift()
        if (broken) throw broken
        return { ok: false, code: 'unavailable', error: 'Speech is off.' }
      })
      const recording = new LeafComputerSpeech(rpc).startRecording('audio/webm', () => undefined)
      recording.add(new Uint8Array(1))
      const refused = expect(recording.finish()).rejects.toMatchObject({ code: 'unavailable', message: 'Speech is off.' })
      await vi.advanceTimersByTimeAsync(5_000)
      await refused
      expect(calls.filter((call) => call.method === 'speech.listen')).toHaveLength(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it('joins streamed audio pieces into clips in order', async () => {
    const { rpc, calls } = fakeRpc((call) => {
      const send = (clip: number, part: number, last: boolean, bytes: number[], rate = 1) =>
        call.options.onProgress?.({ type: 'audio', clip, part, last, mimeType: 'audio/wav', rate, data: bytesToBase64(new Uint8Array(bytes)) })
      send(0, 0, false, [1, 2])
      send(0, 1, true, [3])
      send(1, 0, true, [4], 9)
      return { ok: true, clips: 2 }
    })
    const clips: unknown[] = []
    await new LeafComputerSpeech(rpc).speak('# Hi', { onClip: (clip) => clips.push({ ...clip, bytes: [...clip.bytes] }) })
    expect(calls[0].params).toEqual({ text: '# Hi' })
    expect(clips).toEqual([
      { index: 0, bytes: [1, 2, 3], mimeType: 'audio/wav', rate: 1 },
      { index: 1, bytes: [4], mimeType: 'audio/wav', rate: 1 },
    ])
  })

  it('asks for the speed the person chose, and says which one the computer has', async () => {
    const { rpc, calls } = fakeRpc((call) => (call.method === 'speech.options' ? { ok: true, selection: null, speed: 1.25 } : { ok: true, clips: 0 }))
    const speech = new LeafComputerSpeech(rpc)
    await speech.speak('Hi', { onClip: () => undefined, speed: 2 })
    expect(calls[0].params).toEqual({ text: 'Hi', speed: 2 })
    expect((await speech.options('readAloud')).speed).toBe(1.25)
  })

  it('keeps long messages inside one request', () => {
    const long = `${'A sentence here. '.repeat(3000)}`
    const cut = fitSpeakText(long)
    expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(40 * 1024)
    expect(cut.endsWith('.')).toBe(true)
    expect(fitSpeakText('short')).toBe('short')
  })
})
