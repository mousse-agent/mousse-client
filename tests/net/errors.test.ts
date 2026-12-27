import { describe, expect, it } from 'vitest'
import { EngineClient, fromEngineError } from '../../src/net/engine/client'
import { inPlainWords } from '../../src/net/engine/plugin'
import { KNOWN_CODES, NetError } from '../../src/net/errors'
import { plusErrorText } from '../../src/plus/plusApi'
import { FakeConnection } from './engine/harness'

/** Whole sentences, with no code, bracketed reason or developer's text in them. */
const SENTENCES = /^[A-Z][a-z’]+( [A-Za-z’]+,?)+\.( [A-Z][A-Za-z’, ]+\.)*$/

/** How the engine says a stream ended or didn't open: its own words (`failure_text`, pipe.rs) and its reset codes. */
const STREAM_ENDS = [
  'connecting', 'offline', 'busy', 'did not answer', 'awaiting approval', 'access denied', 'update needed', 'not allowed over this route', 'may have happened',
  'NoError', 'ProtocolError', 'FrameTooLarge', 'FlowControl', 'StreamClosed', 'IdleTimeout', 'NotAuthorized', 'GrantRevoked',
  'CertExpired', 'UnsupportedVersion', 'PairingFailed', 'InvitationInvalid', 'AttemptsExhausted', 'PairingDeclined',
  'PathReplaced', 'RefusedStream', 'Cancelled', 'InternalError', 'AwaitingApproval', 'RouteNotAllowed',
  'stopped', 'refused', 'reset', 'unresponsive', 'removed', 'connection closed: the peer stopped answering',
]

/** What a call into the native engine fails with: its code, and the message beside it. */
const NATIVE_FAILURES: Array<[string | undefined, string]> = [
  ['not_found', 'not_found'], ['not_running', 'not_running'], ['unavailable', 'unavailable'], ['cancelled', 'cancelled'], ['storage', 'storage'],
  ['io', 'Address already in use (os error 98)'], ['IllegalStateException', 'IllegalStateException: no such method'],
  ['invalid_argument', 'Missing identity'], ['state_file', 'expected value at line 1 column 1'], ['plus_error', 'plus_error (500)'],
  ['UNIMPLEMENTED', '"MousseNet.reaches()" is not implemented on android'], [undefined, 'boom'],
]

describe('what a person reads when the engine fails', () => {
  it.each([...KNOWN_CODES, 'a_code_from_a_newer_mousse'])('is a sentence for %s', (code) => {
    for (const error of [
      new NetError(code),
      new NetError(code, code),
      new NetError(code, `${code} (stream ended: offline)`),
      fromEngineError({ code }),
      fromEngineError({ code, message: '' }),
      fromEngineError({ code, reason: 'setting_off' }),
    ]) {
      expect(error.message).toMatch(SENTENCES)
      expect(error).toMatchObject({ code, unsaid: true })
    }
    expect(fromEngineError({ code, reason: 'setting_off' }).reason).toBe('setting_off')
  })

  it.each(STREAM_ENDS)('is a sentence when a stream ends with “%s”', async (reason) => {
    const client = new EngineClient(new FakeConnection((stream) => stream.reset(reason)))
    const error = await new Promise<Error>((ended) => {
      client.view({ kind: 'lists' }, { after: () => undefined, batch: () => {}, notice: () => {}, ended })
    })
    expect(error.message).toMatch(SENTENCES)
  })

  it.each(NATIVE_FAILURES)('is a sentence when a native call fails with %s', async (code, message) => {
    const failure = Object.assign(new Error(message), { code, data: { retryAfter: 5 } })
    const plugin = inPlainWords({ reaches: () => Promise.reject(failure) })
    const error = (await plugin.reaches().catch((cause: unknown) => cause)) as Error
    expect(error.message).toMatch(SENTENCES)
    expect(plusErrorText(error)).toMatch(SENTENCES)
    expect(error).toMatchObject({ code, data: { retryAfter: 5 } })
  })

  it('stays the computer’s own words when it gave some', () => {
    for (const said of ['This run is no longer paused.', 'thread is busy', 'Stopped.', 'conflicting changes in 2 files'])
      expect(fromEngineError({ code: 'conflict', message: said })).toMatchObject({ message: said, unsaid: false })
  })

  it('leaves what the native engine answers as it is', async () => {
    const plugin = inPlainWords({ name: 'engine', add: (a: number, b: number) => Promise.resolve(a + b) })
    expect([plugin.name, await plugin.add(1, 2)]).toEqual(['engine', 3])
  })
})
