import { afterEach, describe, expect, it } from 'vitest'
import { checkPlusAddress, DEFAULT_PLUS_URL, isHostedPlus, plusAddress, plusUrl, resetPlusAddressCache, setPlusAddress } from '../../src/plus/plusAddress'
import { plusErrorText } from '../../src/plus/plusApi'
import { cleanCode, codeReady, initialSignIn, signInReducer, type SignInStep } from '../../src/plus/signIn'
import { plusPlanText } from '../../src/ui/screens/SettingsScreen'
import type { PlusLinkStart } from '../../src/net/engine/contract'

const link: PlusLinkStart = { userCode: 'BCDF-GHJK', verifyUrl: 'https://dash.mousse.work/link', expiresAt: 2_000_000_000, browserUrl: 'https://dash.mousse.work/link/r/h#v=x' }
const waiting: SignInStep = { step: 'waiting', link, entering: false, submitting: false }

describe('Mousse Plus address', () => {
  afterEach(() => {
    setPlusAddress('')
    resetPlusAddressCache()
  })

  it('is the hosted service until Advanced sets another', () => {
    expect(plusAddress()).toBe('')
    expect(plusUrl()).toBe(DEFAULT_PLUS_URL)
    setPlusAddress('https://plus.example.test')
    expect(plusUrl()).toBe('https://plus.example.test')
    // Whether an account is on the hosted service follows the Plus it is linked to, not this address.
    expect(isHostedPlus('https://api.mousse.work')).toBe(true)
    expect(isHostedPlus(undefined)).toBe(true)
    expect(isHostedPlus('https://plus.example.test')).toBe(false)
  })

  it('keeps an https origin, and the hosted address as empty', () => {
    expect(checkPlusAddress('')).toEqual({ ok: true, address: '' })
    expect(checkPlusAddress('  https://plus.example.test/ ')).toEqual({ ok: true, address: 'https://plus.example.test' })
    expect(checkPlusAddress('https://api.mousse.work')).toEqual({ ok: true, address: '' })
    expect(checkPlusAddress('https://plus.example.test:8443')).toEqual({ ok: true, address: 'https://plus.example.test:8443' })
  })

  it('refuses plain http, paths and text that is no address', () => {
    expect(checkPlusAddress('http://plus.example.test')).toMatchObject({ ok: false, error: 'The address must start with https://' })
    expect(checkPlusAddress('https://plus.example.test/v1')).toMatchObject({ ok: false })
    expect(checkPlusAddress('https://plus.example.test/?x=1')).toMatchObject({ ok: false })
    expect(checkPlusAddress('plus example')).toMatchObject({ ok: false })
  })
})

describe('Mousse Plus sign-in steps', () => {
  it('starts, waits for the browser and ends linked with the email', () => {
    let state = signInReducer({ step: 'welcome' }, { type: 'start' })
    expect(state).toEqual({ step: 'starting' })
    state = signInReducer(state, { type: 'started', link })
    expect(state).toEqual(waiting)
    expect(signInReducer(state, { type: 'link', state: 'approved', email: 'a@b.c' })).toEqual({ step: 'linked', email: 'a@b.c' })
  })

  it('shows denied, expired and gone as their own ends', () => {
    expect(signInReducer(waiting, { type: 'link', state: 'denied' })).toEqual({ step: 'denied' })
    expect(signInReducer(waiting, { type: 'link', state: 'expired' })).toEqual({ step: 'expired' })
    expect(signInReducer(waiting, { type: 'link', state: 'gone' })).toEqual({ step: 'expired' })
    expect(signInReducer(waiting, { type: 'timedOut' })).toEqual({ step: 'expired' })
  })

  it('keeps waiting when a code is refused, with a note', () => {
    const sent = signInReducer(signInReducer(waiting, { type: 'enterCode', open: true }), { type: 'codeSent' })
    expect(sent).toMatchObject({ entering: true, submitting: true })
    const refused = signInReducer(sent, { type: 'link', state: 'code_rejected' })
    expect(refused).toMatchObject({ step: 'waiting', entering: true, submitting: false })
    expect((refused as { error?: string }).error).toMatch(/didn’t work/)
    expect(signInReducer(sent, { type: 'codeFailed', message: 'nope' })).toMatchObject({ submitting: false, error: 'nope' })
  })

  it('ignores a late result once the sign-in was left', () => {
    expect(signInReducer({ step: 'welcome' }, { type: 'link', state: 'approved' })).toEqual({ step: 'welcome' })
    expect(signInReducer({ step: 'expired' }, { type: 'started', link })).toEqual({ step: 'expired' })
    expect(signInReducer(waiting, { type: 'cancel' })).toEqual({ step: 'welcome' })
  })

  it('fails to start with a reason, and resumes a sign-in still pending', () => {
    expect(signInReducer({ step: 'starting' }, { type: 'startFailed', message: 'offline' })).toEqual({ step: 'failed', message: 'offline' })
    expect(initialSignIn({ state: 'unlinked', fetchedAt: 0, link: { ...link } })).toEqual(waiting)
    expect(initialSignIn({ state: 'connected', fetchedAt: 0 })).toEqual({ step: 'welcome' })
    expect(initialSignIn(undefined)).toEqual({ step: 'welcome' })
  })

  it('cleans a typed code and sends it once it is long enough', () => {
    expect(cleanCode(' bcdf-ghjk ')).toBe('BCDF-GHJK')
    expect(cleanCode('bc df!gh')).toBe('BCDFGH')
    expect(codeReady('BCDF-GHJ')).toBe(false)
    expect(codeReady('BCDFGHJK')).toBe(true)
  })

  it('says Plus failures in plain words', () => {
    expect(plusErrorText(Object.assign(new Error('x'), { code: 'unreachable' }))).toMatch(/internet connection/)
    expect(plusErrorText(Object.assign(new Error('x'), { code: 'bad_url' }))).toMatch(/Advanced/)
    expect(plusErrorText(Object.assign(new Error('x'), { code: 'code_dropped' }))).toMatch(/Enter the code from the page/)
    expect(plusErrorText(new Error('Something odd'))).toBe('Something odd')
  })
})

describe('Mousse Plus plan text', () => {
  const jan1 = Math.floor(Date.UTC(2027, 0, 1, 12) / 1000)
  it('names the plan with its date', () => {
    expect(plusPlanText({ plan: 'active', periodEndsAt: jan1 }, 'en-GB')).toBe('Active · renews 1 Jan')
    expect(plusPlanText({ plan: 'cancelled', periodEndsAt: jan1 }, 'en-GB')).toBe('Cancelled · ends 1 Jan')
    expect(plusPlanText({ plan: 'past_due' })).toBe('Payment due')
    expect(plusPlanText({ plan: 'none' })).toBe('Free')
    expect(plusPlanText({})).toBeUndefined()
  })
})
