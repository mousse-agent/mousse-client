// `/secform` for a thread: the calls, one request however often it is sent, and that no value is put into an error.
import { describe, expect, it, vi } from 'vitest'
import { SECRET_SHARE_TOO_LARGE, SecretShareUncertainError, secretShareForm, type BotSecretShare } from '../../src/connection/botSecrets'
import { SessionThreadSecretShares, THREAD_SHARE_UPDATE } from '../../src/connection/threadSecretShares'
import { NetError } from '../../src/net/errors'

const VALUE = 'hunter2-very-secret'
const SHARE: BotSecretShare = { fields: [{ name: 'EMAIL', label: 'Email', value: 'me@example.com' }, { name: 'TOKEN', value: VALUE }], expiry: '1d', singleUse: true }
const KEPT = { shareId: 'sh-1', names: ['EMAIL', 'TOKEN'], createdAt: '2026-12-10T10:00:00.000Z', singleUse: true, state: 'saved' }

describe('secrets shared with a thread', () => {
  it('sends the values apart from the names, once, under the submission’s own id', async () => {
    const rpc = vi.fn(async (): Promise<unknown> => ({ share: KEPT }))
    await expect(new SessionThreadSecretShares(rpc).share('t1', SHARE, 'rpc_1')).resolves.toMatchObject({ shareId: 'sh-1', names: ['EMAIL', 'TOKEN'], state: 'saved' })
    expect(rpc).toHaveBeenCalledWith('secrets.share', {
      threadId: 't1',
      fields: [{ name: 'EMAIL', label: 'Email' }, { name: 'TOKEN' }],
      values: ['me@example.com', VALUE],
      expiry: '1d',
      singleUse: true,
    }, { id: 'rpc_1', idem: 'rpc_1', replay: false })
  })

  it('asks for a lost answer with the same request, its values left empty', async () => {
    const rpc = vi.fn(async (): Promise<unknown> => ({ share: KEPT }))
    const shares = new SessionThreadSecretShares(rpc)
    await shares.share('t1', SHARE, 'rpc_1')
    await expect(shares.result('t1', secretShareForm(SHARE), 'rpc_1')).resolves.toMatchObject({ shareId: 'sh-1' })
    const [first, second] = rpc.mock.calls as unknown as Array<[string, Record<string, unknown>, unknown]>
    expect(second).toEqual(['secrets.share', { ...first![1], values: ['', ''] }, first![2]])
  })

  it('answers that a refused repeat was never kept, and stays unsure while the computer is away', async () => {
    const rpc = vi.fn(async (): Promise<unknown> => { throw new NetError('invalid_params', 'Type each secret.') })
    const shares = new SessionThreadSecretShares(rpc)
    await expect(shares.result('t1', secretShareForm(SHARE), 'rpc_1')).resolves.toBeUndefined()
    rpc.mockRejectedValue(new NetError('offline', 'The computer is away.'))
    await expect(shares.result('t1', secretShareForm(SHARE), 'rpc_1')).rejects.toBeInstanceOf(SecretShareUncertainError)
    await expect(shares.share('t1', SHARE, 'rpc_1')).rejects.toBeInstanceOf(SecretShareUncertainError)
    // Not let in any more: the computer says nothing of the first send.
    rpc.mockRejectedValue(new NetError('forbidden', 'No.'))
    await expect(shares.result('t1', secretShareForm(SHARE), 'rpc_1')).rejects.toBeInstanceOf(SecretShareUncertainError)
    rpc.mockResolvedValue({ share: { nonsense: true } })
    await expect(shares.share('t1', SHARE, 'rpc_1')).rejects.toBeInstanceOf(SecretShareUncertainError)
  })

  it('says why it was refused, never with a value', async () => {
    const rpc = vi.fn(async (): Promise<unknown> => { throw new NetError('invalid_params', `Can't keep ${VALUE} as a secret.`) })
    const shares = new SessionThreadSecretShares(rpc)
    const refusal = await shares.share('t1', SHARE, 'rpc_1').catch((error: Error) => error) as Error
    expect(refusal.message).toBe('The secret could not be saved. Nothing was stored.')
    expect(refusal.stack).not.toContain(VALUE)
    rpc.mockRejectedValue(new NetError('invalid_params', 'TOKEN is a name Mousse keeps for itself.'))
    await expect(shares.share('t1', SHARE, 'rpc_1')).rejects.toThrow('TOKEN is a name Mousse keeps for itself.')
    for (const code of ['unknown_method', 'forbidden'] as const) {
      rpc.mockRejectedValue(new NetError(code, 'No.'))
      await expect(shares.share('t1', SHARE, 'rpc_1')).rejects.toThrow(THREAD_SHARE_UPDATE)
    }
  })

  it('refuses a form too large before it sends anything', async () => {
    const rpc = vi.fn(async (): Promise<unknown> => ({ share: KEPT }))
    const large: BotSecretShare = { ...SHARE, fields: Array.from({ length: 10 }, (_, at) => ({ name: `KEY_${at}`, value: 'x'.repeat(60_000) })) }
    await expect(new SessionThreadSecretShares(rpc).share('t1', large, 'rpc_1')).rejects.toThrow(SECRET_SHARE_TOO_LARGE)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('lists and revokes', async () => {
    const rpc = vi.fn(async (method: string): Promise<unknown> => (method === 'secrets.shares.list' ? { shares: [KEPT] } : { share: { ...KEPT, state: 'revoked' } }))
    const shares = new SessionThreadSecretShares(rpc)
    await expect(shares.list('t1')).resolves.toMatchObject([{ shareId: 'sh-1' }])
    await expect(shares.revoke('t1', 'sh-1')).resolves.toMatchObject({ state: 'revoked' })
    expect(rpc).toHaveBeenLastCalledWith('secrets.shares.revoke', { threadId: 't1', shareId: 'sh-1' }, { idem: expect.any(String) })
  })
})
