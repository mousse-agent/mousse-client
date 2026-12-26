// What an agent's voice tool asks of the voice chat on this phone: a notice on the thread's or the bot's live view, and
// the answer as its own call. A value this phone does not have is not taken: the check does not rest on the computer's.
import { describe, expect, it, vi } from 'vitest'
import { RealComputerSession } from '../../../src/connection/computerSession'
import { LiveViews } from '../../../src/connection/liveViews'
import type { VoiceAsk } from '../../../src/connection/voiceAsk'
import type { LiveSubject } from '../../../src/net/live'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { FakeConnection, type ServerStream } from './harness'
import { FULL } from '../../access'

const VALUES = { speed: 1.5, processingCues: false, endOfTurnMs: 1200 }
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

/** A session with thread `t1` and bot `b1` in view, and the computer's side of each view. */
async function open() {
  const calls: Array<{ method: string; params: unknown }> = []
  const viewed = new Map<string, ServerStream>()
  const connection = new FakeConnection((stream, { header }) => {
    if (header.t === 'view') {
      viewed.set(String(header.kind), stream)
      return stream.send({ t: 'batch', run: 'r1', seq: 1, full: true }, [bytes({})])
    }
    if (header.t !== 'call') return
    const method = String(header.method)
    calls.push({ method, params: header.params })
    stream.send({ t: 'result', result: method.startsWith('routed.') ? { ok: true, result: { taken: true } } : { taken: true } })
  })
  const views = new LiveViews()
  const session = new RealComputerSession({ nodeId: 'node-1', leaf: new RoutedSessionLink(new EngineClient(connection), FULL), views })
  for (const subject of [{ kind: 'thread', threadId: 't1' }, { kind: 'bot', botId: 'b1' }] as LiveSubject[])
    views.follow(subject, () => ({ after: undefined, apply: () => undefined, state: () => undefined, ended: () => undefined }) as never)
  await vi.waitFor(() => expect(viewed.size).toBe(2))
  return { session, calls, say: (kind: 'thread' | 'bot', type: string, data: object) => viewed.get(kind)!.send({ t: 'notice', type }, [bytes(data)]) }
}

describe('what an agent asks of voice chat on the phone', () => {
  it.each(['thread', 'bot'] as const)('reaches the one %s it is about, and its answer goes back there', async (kind) => {
    const { session, calls, say } = await open()
    const heard: Array<[string, VoiceAsk]> = []
    session.onVoiceAsk('t1', (ask) => heard.push(['thread', ask]))
    session.bots!.onVoiceAsk!('b1', (ask) => heard.push(['bot', ask]))
    say(kind, 'voice.ask', { askId: 'a1', set: { speed: 1.5 } })
    say(kind, 'voice.ask', { askId: 'a2', end: true })
    await vi.waitFor(() => expect(heard).toEqual([[kind, { askId: 'a1', set: { speed: 1.5 } }], [kind, { askId: 'a2', end: true }]]))
    if (kind === 'thread') await session.voiceAnswer('t1', 'a1', VALUES)
    else await session.bots!.voiceAnswer!('b1', 'a1', VALUES)
    expect(calls.filter(({ method }) => method.includes('voiceAnswer'))).toEqual([kind === 'thread'
      ? { method: 'routed.threads.voiceAnswer', params: { threadId: 't1', askId: 'a1', values: VALUES } }
      : { method: 'bots.chat.voiceAnswer', params: { botId: 'b1', askId: 'a1', values: VALUES } }])
    session.close()
  })

  it.each([
    [{ speed: 1.1 }], [{ speed: 3.25 }], [{ speed: '2' }], [{ endOfTurnMs: 499 }], [{ endOfTurnMs: 1501 }], [{ endOfTurnMs: 800.5 }], [{ processingCues: 1 }], [{ volume: 1 }], [[]],
  ])('%j is not taken', async (set) => {
    const { session, say } = await open()
    const heard: VoiceAsk[] = []
    session.onVoiceAsk('t1', (ask) => heard.push(ask))
    say('thread', 'voice.ask', { askId: 'bad', set })
    say('thread', 'voice.ask', { askId: 'good', set: { speed: 0.75, endOfTurnMs: 500, processingCues: true } })
    await vi.waitFor(() => expect(heard.map((ask) => ask.askId)).toEqual(['good']))
    session.close()
  })
})
