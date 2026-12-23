import { describe, expect, it } from 'vitest'
import {
  PLUS_RETURN_LINK,
  plusReturnCode,
  type AccountDevice,
  type AccountStatus,
  type MousseNetPluginInterface,
  type PlusChangedEvent,
  type PlusLinkStart,
  type PlusReturnEvent,
  type PlusStatus,
} from '../../../src/net/engine/contract'

describe('the Mousse Plus return link', () => {
  it('is the app link mousse-net sends as the return target', () => {
    expect(PLUS_RETURN_LINK).toBe('com.ryspa.mousse:/plus/return')
  })

  it('gives its code', () => {
    expect(plusReturnCode('com.ryspa.mousse:/plus/return?code=BCDF-GHJK')).toBe('BCDF-GHJK')
    expect(plusReturnCode(' COM.RYSPA.MOUSSE:/plus/return?code=bcdfghjk#x ')).toBe('bcdfghjk')
    expect(plusReturnCode('com.ryspa.mousse:/plus/return?state=1&code=BCDFGHJK')).toBe('BCDFGHJK')
  })

  it.each([
    '',
    'com.ryspa.mousse:/oauth/callback?code=BCDFGHJK',
    'com.ryspa.mousse://plus/return?code=BCDFGHJK',
    'com.ryspa.mousse:/plus/return/?code=BCDFGHJK',
    'com.ryspa.mousse:/plus/returnx?code=BCDFGHJK',
    'com.ryspa.mousse:/plus/return',
    'com.ryspa.mousse:/plus/return?code=',
    'com.ryspa.mousse:/plus/return?code',
    'com.ryspa.mousse:/plus/return?code&code=BCDFGHJK',
    'com.ryspa.mousse:/plus/return?code=A&code=B',
    'com.ryspa.mousse:/plus/return?code=BCDFGHJKBCDFGHJKX',
    'mousse://thread/abc',
    'https://dash.mousse.work/plus/return?code=BCDFGHJK',
  ])('gives no code for %s', (link) => {
    expect(plusReturnCode(link)).toBeUndefined()
  })
})

describe('the Mousse Plus plugin contract', () => {
  // The JSON the Android plugin sends (MousseNetUniffiBackend), as the page reads it.
  const status: PlusStatus = {
    url: 'https://api.mousse.work',
    state: 'connected',
    linkResult: 'approved',
    linkedAccount: 'ana@example.com',
    plan: 'active',
    periodEndsAt: 1_800_000_000,
    fetchedAt: 1_700_000_000,
  }
  const start: PlusLinkStart = {
    browserUrl: 'https://dash.mousse.work/link/r/abc#v=xyz',
    userCode: 'BCDF-GHJK',
    verifyUrl: 'https://dash.mousse.work/link',
    expiresAt: 1_700_000_600,
  }
  const account: AccountStatus = { state: 'active', account: '00'.repeat(16), epoch: 1, sequence: 3, notAfter: 1_700_086_400 }
  const devices: AccountDevice[] = [{ identity: '04ab', endpoint: '11'.repeat(16), kind: 'computer', platform: 'macOS arm64' }]

  it('lets a plugin serve sign-in, account and unlink', async () => {
    const calls: string[] = []
    const listeners = new Map<string, (event: unknown) => void>()
    const plugin: Pick<
      MousseNetPluginInterface,
      | 'plusOpen'
      | 'plusStatus'
      | 'plusLinkStart'
      | 'plusLinkCode'
      | 'plusLinkCancel'
      | 'plusUnlink'
      | 'accountStatus'
      | 'accountDevices'
      | 'accountRefresh'
    > = {
      plusOpen: async ({ url }) => { calls.push(`open ${url}`); return { ...status, state: 'unlinked', linkResult: undefined } },
      plusStatus: async () => status,
      plusLinkStart: async () => start,
      plusLinkCode: async ({ code }) => { calls.push(`code ${code}`) },
      plusLinkCancel: async () => { calls.push('cancel') },
      plusUnlink: async () => { calls.push('unlink') },
      accountStatus: async () => account,
      accountDevices: async () => ({ devices }),
      accountRefresh: async () => { calls.push('refresh') },
    }
    const on = (name: 'plusChanged' | 'accountChanged' | 'plusReturn', listener: (event: never) => void) => {
      listeners.set(name, listener as (event: unknown) => void)
    }

    let approved: PlusChangedEvent | undefined
    let returned: PlusReturnEvent | undefined
    on('plusChanged', (event: PlusChangedEvent) => { approved = event })
    on('plusReturn', (event: PlusReturnEvent) => { returned = event })

    expect((await plugin.plusOpen!({ url: 'https://api.mousse.work' })).state).toBe('unlinked')
    const link = await plugin.plusLinkStart!()
    expect(link.browserUrl).toContain('#v=')
    const code = plusReturnCode(`${PLUS_RETURN_LINK}?code=BCDF-GHJK`)!
    await plugin.plusLinkCode!({ code })
    listeners.get('plusReturn')!({ accepted: true })
    listeners.get('plusChanged')!({ kind: 'link', state: 'approved', linkedAccount: 'ana@example.com' })
    expect(returned).toEqual({ accepted: true })
    expect(approved?.kind === 'link' && approved.linkedAccount).toBe('ana@example.com')
    expect((await plugin.plusStatus!()).linkedAccount).toBe('ana@example.com')
    expect((await plugin.accountStatus!()).state).toBe('active')
    expect((await plugin.accountDevices!()).devices[0].kind).toBe('computer')
    await plugin.accountRefresh!()
    await plugin.plusUnlink!()
    expect(calls).toEqual(['open https://api.mousse.work', 'code BCDF-GHJK', 'refresh', 'unlink'])
  })
})
