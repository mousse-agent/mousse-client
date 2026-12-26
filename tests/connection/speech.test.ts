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

  /** Options as a computer answers them; `warmKeepsListening` as it says, or not at all. */
  const optionsAnswer = (warmKeepsListening?: boolean) => ({
    ok: true,
    selection: { source: 'local', modelId: 'm', label: 'M' },
    providers: [],
    local: [],
    ...(warmKeepsListening === undefined ? {} : { warmKeepsListening }),
  })

  it('asks the computer once to warm each model, and ignores a refusal or an older computer', async () => {
    const { rpc, calls } = fakeRpc((call) => {
      if (call.method === 'speech.options') return optionsAnswer(true)
      if (call.params.kind === 'dictation') throw new NetError('forbidden')
      return { ok: false, code: 'unavailable', error: 'No window is open.' }
    })
    const speech = new LeafComputerSpeech(rpc)
    expect((await speech.options('dictation')).warmKeepsListening).toBe(true)
    await speech.options('readAloud')
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      speech.warm()
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      process.off('unhandledRejection', unhandled)
    }
    const warms = calls.filter((call) => call.method === 'speech.warm')
    expect(warms.map((call) => call.params)).toEqual([{ kind: 'dictation' }, { kind: 'readAloud' }])
    expect(unhandled).not.toHaveBeenCalled()
  })

  it('warms with a fresh idempotency key on every request, which the computer needs to accept it', async () => {
    const { rpc, calls } = fakeRpc((call) => {
      if (call.method === 'speech.options') return optionsAnswer(true)
      // As the computer's durable dispatcher answers a change without a key.
      if (!call.options.idem) throw new NetError('bad_request', 'Mutations need durable idempotency.')
      return { ok: true }
    })
    const speech = new LeafComputerSpeech(rpc)
    await Promise.all([speech.options('dictation'), speech.options('readAloud')])
    speech.warm()
    speech.warm()
    const warms = () => calls.filter((call) => call.method === 'speech.warm')
    await vi.waitFor(() => expect(warms()).toHaveLength(4))
    await expect(Promise.all(rpc.mock.results.map((result) => result.value))).resolves.toHaveLength(6)
    const keys = warms().map((call) => call.options.idem)
    expect(keys.every((key) => typeof key === 'string' && key.length > 0)).toBe(true)
    expect(new Set(keys).size).toBe(4)
  })

  it('warms dictation only on a computer that says a warm leaves a running recording alone, and read aloud always', async () => {
    // An older computer stops a recording on another model to load the dictation model warmed.
    let says: boolean | undefined
    const { rpc, calls } = fakeRpc((call) => (call.method === 'speech.options' ? optionsAnswer(call.params.kind === 'dictation' ? says : undefined) : { ok: true }))
    const speech = new LeafComputerSpeech(rpc)
    const warmed = async () => {
      const before = calls.length
      speech.warm()
      await new Promise((resolve) => setImmediate(resolve))
      return calls.slice(before).filter((call) => call.method === 'speech.warm').map((call) => call.params.kind)
    }
    // Before any options are read, nothing is known of dictation.
    expect(await warmed()).toEqual(['readAloud'])
    await speech.options('dictation')
    expect(await warmed()).toEqual(['readAloud'])
    says = false
    await speech.options('dictation')
    expect(await warmed()).toEqual(['readAloud'])
    says = true
    expect((await speech.options('dictation')).warmKeepsListening).toBe(true)
    expect(await warmed()).toEqual(['dictation', 'readAloud'])
    // Read aloud options never change it; a computer that stops saying it (Mousse there went back) is not warmed again.
    await speech.options('readAloud')
    expect(await warmed()).toEqual(['dictation', 'readAloud'])
    says = undefined
    await speech.options('dictation')
    expect(await warmed()).toEqual(['readAloud'])
  })

  it('goes by the answer to the latest dictation options only, and warms no dictation after they fail or when told not to', async () => {
    const answers: Array<(value: unknown) => void> = []
    let fail = false
    const { rpc, calls } = fakeRpc((call) => {
      if (call.method !== 'speech.options') return { ok: true }
      if (fail) throw new NetError('peer_offline')
      return new Promise((resolve) => answers.push(resolve))
    })
    const speech = new LeafComputerSpeech(rpc)
    const warmed = async (dictation?: boolean) => {
      const before = calls.length
      speech.warm(dictation === undefined ? undefined : { dictation })
      await new Promise((resolve) => setImmediate(resolve))
      return calls.slice(before).filter((call) => call.method === 'speech.warm').map((call) => call.params.kind)
    }
    // An older request that answers last, saying it is safe, does not overrule the newer one that did not.
    const older = speech.options('dictation')
    const newer = speech.options('dictation')
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[1]!(optionsAnswer())
    await newer
    answers[0]!(optionsAnswer(true))
    await older
    expect(await warmed()).toEqual(['readAloud'])

    // Said safe, then asked again: nothing is warmed while the answer is out, nor once the request fails.
    const safe = speech.options('dictation')
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    answers[2]!(optionsAnswer(true))
    await safe
    expect(await warmed()).toEqual(['dictation', 'readAloud'])
    expect(await warmed(false)).toEqual(['readAloud'])
    const pending = speech.options('dictation')
    expect(await warmed()).toEqual(['readAloud'])
    answers[3]!(optionsAnswer(true))
    await pending
    fail = true
    await expect(speech.options('dictation')).rejects.toThrow()
    expect(await warmed()).toEqual(['readAloud'])
  })

  it('trusts what dictation options said only on the link they were asked and answered on', async () => {
    let link: object | undefined = {}
    const { rpc, calls } = fakeRpc((call) => (call.method === 'speech.options' ? optionsAnswer(true) : { ok: true }))
    const speech = new LeafComputerSpeech(rpc, () => link)
    const warmed = async () => {
      const before = calls.length
      speech.warm()
      await new Promise((resolve) => setImmediate(resolve))
      return calls.slice(before).filter((call) => call.method === 'speech.warm').map((call) => call.params.kind)
    }
    await speech.options('dictation')
    expect(await warmed()).toEqual(['dictation', 'readAloud'])
    // A reconnect: the computer may run another Mousse now.
    link = {}
    expect(await warmed()).toEqual(['readAloud'])
    // No link: nothing of dictation either.
    link = undefined
    expect(await warmed()).toEqual(['readAloud'])
    // Read again on the link open now: it counts again.
    link = {}
    await speech.options('dictation')
    expect(await warmed()).toEqual(['dictation', 'readAloud'])
    // A link that changed while the options were asked: their answer is not this link's.
    const asked = speech.options('dictation')
    link = {}
    await asked
    expect(await warmed()).toEqual(['readAloud'])
  })

  it('sends no warm-up once the one who asked is gone, and rechecks dictation without a choice', async () => {
    const { rpc, calls } = fakeRpc((call) => (call.method === 'speech.options' ? optionsAnswer(true) : { ok: true }))
    const speech = new LeafComputerSpeech(rpc)
    speech.warm({ current: () => false })
    await new Promise((resolve) => setImmediate(resolve))
    expect(calls).toEqual([])
    await speech.recheck()
    expect(calls.map((call) => [call.method, call.params])).toEqual([['speech.options', { kind: 'dictation' }]])
    speech.warm({ current: () => true })
    await new Promise((resolve) => setImmediate(resolve))
    expect(calls.filter((call) => call.method === 'speech.warm').map((call) => call.params.kind)).toEqual(['dictation', 'readAloud'])
  })

  it('trusts no dictation options answered while no link was open, even with none open when it warms', async () => {
    // Asked offline; a link opened and dropped before the answer was handled: it belongs to no link known now.
    let link: object | undefined
    const { rpc, calls } = fakeRpc((call) => (call.method === 'speech.options' ? optionsAnswer(true) : { ok: true }))
    const speech = new LeafComputerSpeech(rpc, () => link)
    const warmed = async () => {
      const before = calls.length
      speech.warm()
      await new Promise((resolve) => setImmediate(resolve))
      return calls.slice(before).filter((call) => call.method === 'speech.warm').map((call) => call.params.kind)
    }
    await speech.options('dictation')
    expect(await warmed()).toEqual(['readAloud'])
    // The next link, maybe to an older Mousse: still nothing of dictation until it is asked there.
    link = {}
    expect(await warmed()).toEqual(['readAloud'])
    await speech.options('dictation')
    expect(await warmed()).toEqual(['dictation', 'readAloud'])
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

  describe('the voice chat mark on a recording', () => {
    const takes = (takesVoice?: boolean) => ({ ok: true, selection: { source: 'local', modelId: 'm', label: 'M' }, providers: [], local: [], ...(takesVoice === undefined ? {} : { takesVoice }) })
    /** Records one recording and gives the params of each `speech.listen` it sent. */
    async function listens(speech: LeafComputerSpeech, calls: Call[], voice: boolean | undefined) {
      const before = calls.length
      const recording = speech.startRecording('audio/webm', () => undefined, voice === undefined ? undefined : { voice })
      recording.add(new Uint8Array(4))
      await vi.waitFor(() => expect(calls.slice(before).some((call) => call.method === 'speech.listen')).toBe(true))
      recording.cancel()
      return calls.slice(before).filter((call) => call.method === 'speech.listen').map((call) => call.params)
    }
    const answers = (takesVoice: () => boolean | undefined) => fakeRpc((call) => {
      if (call.method === 'speech.options') return takes(takesVoice())
      if (call.method === 'speech.upload') return { ok: true, bytes: 4 }
      return new Promise(() => undefined)
    })

    it('marks voice chat’s recordings for a computer whose dictation options take it, and never dictation’s', async () => {
      const { rpc, calls } = answers(() => true)
      const speech = new LeafComputerSpeech(rpc, () => 'link')
      expect((await speech.options('dictation')).takesVoice).toBe(true)
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm', voice: true }])
      expect(await listens(speech, calls, undefined)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      expect(await listens(speech, calls, false)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
    })

    it('sends what it always sent to a computer that does not say, or whose options were never read', async () => {
      const { rpc, calls } = answers(() => undefined)
      const speech = new LeafComputerSpeech(rpc, () => 'link')
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      expect((await speech.options('dictation')).takesVoice).toBeUndefined()
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      // Read aloud's options say nothing of it.
      const other = answers(() => true)
      const reading = new LeafComputerSpeech(other.rpc, () => 'link')
      await reading.options('readAloud')
      expect(await listens(reading, other.calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
    })

    it('goes by the answer to the latest dictation options only, and not while they are asked again or after they fail', async () => {
      let next: Array<(value: unknown) => void> = []
      const { rpc, calls } = fakeRpc((call) => {
        if (call.method === 'speech.options') return new Promise((resolve) => next.push(resolve))
        if (call.method === 'speech.upload') return { ok: true, bytes: 4 }
        return new Promise(() => undefined)
      })
      const speech = new LeafComputerSpeech(rpc, () => 'link')
      const first = speech.options('dictation')
      const second = speech.options('dictation')
      const [answerFirst, answerSecond] = next
      next = []
      // The newer answer says no; the older one, coming last, says yes: it changes nothing.
      answerSecond!(takes(false))
      await second
      answerFirst!(takes(true))
      await first
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      // Asked again: until it answers, nothing is marked.
      const third = speech.options('dictation')
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      next.shift()!(takes(true))
      await third
      expect(await listens(speech, calls, true)).toEqual([expect.objectContaining({ voice: true })])
      // Refused (this phone lost access, or the computer went back to an older Mousse): nothing is marked any more.
      const failed = speech.options('dictation')
      next.shift()!({ ok: false, code: 'unavailable', error: 'No window is open.' })
      await expect(failed).rejects.toThrow()
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      // Read again and allowed: marked again.
      const again = speech.options('dictation')
      next.shift()!(takes(true))
      await again
      expect(await listens(speech, calls, true)).toEqual([expect.objectContaining({ voice: true })])
    })

    it('marks only on the link the options were read on, also for a call a recording makes again after a reconnect', async () => {
      vi.useFakeTimers()
      try {
        let link: object | undefined = {}
        let takesVoice = true
        let broken = 0
        const { rpc, calls } = fakeRpc((call) => {
          if (call.method === 'speech.options') return takes(takesVoice)
          if (call.method === 'speech.upload') return { ok: true, bytes: 4 }
          if (broken > 0) {
            broken--
            // The link breaks under the first listen; the recording asks again on the next one.
            link = {}
            throw new LinkDownError()
          }
          return new Promise(() => undefined)
        })
        const speech = new LeafComputerSpeech(rpc, () => link)
        await speech.options('dictation')
        broken = 1
        const recording = speech.startRecording('audio/webm', () => undefined, { voice: true })
        recording.add(new Uint8Array(4))
        await vi.advanceTimersByTimeAsync(5_000)
        const sent = calls.filter((call) => call.method === 'speech.listen').map((call) => call.params.voice)
        // Marked on the link the options came over; not on the new one, which may reach an older Mousse.
        expect(sent).toEqual([true, undefined])
        recording.cancel()
        // An older Mousse on the new link: read again, it does not say, and nothing is marked.
        takesVoice = false
        await speech.options('dictation')
        expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
        // No link at all: nothing either.
        takesVoice = true
        await speech.options('dictation')
        link = undefined
        expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      } finally {
        vi.useRealTimers()
      }
    })

    it('trusts no answer that came while there was no link, nor sends on the link a recording waits for', async () => {
      let link: object | undefined
      const { rpc, calls } = answers(() => true)
      const speech = new LeafComputerSpeech(rpc, () => link)
      // Offline while asked and answered (a link came and went in between): not known to be any link's.
      await speech.options('dictation')
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      // A link opens (maybe to an older Mousse): still nothing until the options are read on it.
      link = {}
      expect(await listens(speech, calls, true)).toEqual([{ upload: expect.any(String), mimeType: 'audio/webm' }])
      await speech.options('dictation')
      expect(await listens(speech, calls, true)).toEqual([expect.objectContaining({ voice: true })])
    })

    it('needs no link for a computer whose speech has a fixed session', async () => {
      const { rpc, calls } = answers(() => true)
      const speech = new LeafComputerSpeech(rpc)
      await speech.options('dictation')
      expect(await listens(speech, calls, true)).toEqual([expect.objectContaining({ voice: true })])
    })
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
