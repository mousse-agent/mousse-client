import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetPhoneAddsInMemoryOnly } from '../../src/ui/groups/AddThisPhone'
import { JoinGroupSheet, forgetJoins } from '../../src/ui/groups/JoinGroupSheet'
import type { Request } from '../../src/ui/groups/contract'

afterEach(() => { cleanup(); forgetJoins(); forgetPhoneAddsInMemoryOnly(); localStorage.clear() })

const LINK = 'mousse://device/abc'
const fail = (code: string) => () => { throw { code } }
/** The Group's client. `add`: what each call of it answers. */
function phone(add: (input: { operationId: string; locator: string }) => unknown) {
  const calls: { method: string; input: any }[] = []
  const state = { add, kind: 'device' }
  const joined = vi.fn()
  const request = (async (method: string, input: any) => {
    calls.push({ method, input })
    if (method === 'groups.join.preview') return { kind: state.kind, host: 'https://spaces.example', fingerprint: 'ab'.repeat(32), expires: 1 }
    expect(method).toBe('groups.devices')
    return state.add(input)
  }) as unknown as Request
  const open = () => render(<JoinGroupSheet profileId="p" request={request} close={vi.fn()} joined={joined} />)
  return { state, joined, open, adds: () => calls.filter(call => call.method === 'groups.devices').map(call => call.input), calls }
}
const pending = ({ operationId }: { operationId: string }) => ({ operationId, state: 'pending', requestId: 'r', comparison: '0a1b2c3d', expires: 2 })
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const type = async (name: string, value: string) => fireEvent.change(await screen.findByRole('textbox', { name }), { target: { value } })
async function ask() {
  await type('Invite link', LINK)
  press('Continue')
  expect(await screen.findByText('https://spaces.example')).toBeVisible()
  press('Add this phone')
}

it('shows the code to compare, and opens the Group once a device in it said yes', async () => {
  const one = phone(pending)
  one.open()
  await ask()
  expect(await screen.findByText('0A1B 2C3D')).toBeVisible()
  expect(one.joined).not.toHaveBeenCalled()
  const [first] = one.adds()
  expect(first).toEqual({ action: 'add', operationId: expect.stringMatching(/^[0-9a-f]{32}$/), locator: LINK })
  one.state.add = ({ operationId }) => ({ operationId, state: 'added', groupId: 'g1' })
  press('Check status')
  await waitFor(() => expect(one.joined).toHaveBeenCalledWith('g1'))
  // The same call, so no second device.
  expect(one.adds()).toEqual([first, first])
  expect(localStorage).toHaveLength(0)
})

it('asks for no name and sends nothing before the person presses', async () => {
  const one = phone(pending)
  one.open()
  await type('Invite link', LINK)
  press('Continue')
  expect(await screen.findByRole('dialog', { name: 'Add this phone' })).toBeVisible()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(one.adds()).toEqual([])
})

it('leaves every other link to joining', async () => {
  const one = phone(pending)
  one.state.kind = 'standalone'
  one.open()
  await type('Invite link', LINK)
  press('Continue')
  expect(await screen.findByRole('button', { name: 'Ask to join' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Add this phone' })).toBeNull()
})

it('says so when the code ran out: a new one is there, and only a yes to that one adds the phone', async () => {
  const one = phone(pending)
  one.open()
  await ask()
  await screen.findByText('0A1B 2C3D')
  // The same request still waits: nothing new to say.
  press('Check status')
  await waitFor(() => expect(one.adds()).toHaveLength(2))
  expect(screen.queryByText('The last code ran out, so there is a new one.')).toBeNull()
  one.state.add = input => ({ ...pending(input), requestId: 'r2', comparison: 'ffee00112233' })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check status' })).toBeEnabled())
  press('Check status')
  expect(await screen.findByText('FFEE 0011 2233')).toBeVisible()
  expect(screen.getByText('The last code ran out, so there is a new one.')).toBeVisible()
  expect(screen.queryByText('0A1B 2C3D')).toBeNull()
  expect(one.joined).not.toHaveBeenCalled()
  expect(new Set(one.adds().map(input => input.operationId)).size).toBe(1)
})

describe('when it is not known what became of it', () => {
  it.each([['no connection', fail('unavailable')], ['no answer', fail('timeout')], ['an answer that is not one', () => ({ state: 'added' })],
    ['an answer to another call', () => ({ operationId: 'other', state: 'added', groupId: 'g1' })], ['added without a Group', ({ operationId }: { operationId: string }) => ({ operationId, state: 'added' })],
  ])('goes on under the same ID after %s', async (_what, add) => {
    const one = phone(add)
    one.open()
    await ask()
    expect(await screen.findByText('Could not reach the Group. Check again.')).toBeVisible()
    expect(one.joined).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Add this phone' })).toBeNull()
    one.state.add = pending
    press('Check status')
    expect(await screen.findByText('0A1B 2C3D')).toBeVisible()
    expect(new Set(one.adds().map(input => input.operationId)).size).toBe(1)
  })

  it('goes on after a restart, once the link is there again, which is not kept', async () => {
    const one = phone(pending)
    one.open()
    await ask()
    await screen.findByText('0A1B 2C3D')
    expect(JSON.stringify({ ...localStorage })).not.toContain(LINK)
    cleanup()
    forgetPhoneAddsInMemoryOnly()
    one.open()
    await type('Link', LINK)
    one.state.add = ({ operationId }) => ({ operationId, state: 'added', groupId: 'g1' })
    press('Continue')
    await waitFor(() => expect(one.joined).toHaveBeenCalledWith('g1'))
    expect(new Set(one.adds().map(input => input.operationId)).size).toBe(1)
  })

  it.each(['invalid_request', 'trust_failed', 'id_conflict'])('keeps the ID when what is pasted after a restart is another link (%s)', async code => {
    const one = phone(pending)
    one.open()
    await ask()
    await screen.findByText('0A1B 2C3D')
    cleanup()
    forgetPhoneAddsInMemoryOnly()
    one.open()
    one.state.add = fail(code)
    await type('Link', 'something else')
    press('Continue')
    expect(await screen.findByText('This is not the link you used before. Paste that one.')).toBeVisible()
    one.state.add = pending
    await type('Link', LINK)
    press('Continue')
    await screen.findByText('0A1B 2C3D')
    expect(new Set(one.adds().map(input => input.operationId)).size).toBe(1)
  })

  it('asks for the first link when another one is given', async () => {
    const one = phone(pending)
    one.open()
    await ask()
    await screen.findByText('0A1B 2C3D')
    one.state.add = fail('id_conflict')
    press('Check status')
    expect(await screen.findByText('This is not the link you used before. Paste that one.')).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Link' })).toHaveValue('')
  })
})

it.each([['expired', /has expired/], ['existing', /in that Group already/], ['access_denied', /was not added/], ['trust_failed', /doesn’t know that server yet, so this link doesn’t work here/], ['unsupported', /cannot be added/]])('ends for %s, and another link begins anew', async (code, words) => {
  const one = phone(fail(code))
  one.open()
  await ask()
  expect(await screen.findByText(words)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull()
  expect(localStorage).toHaveLength(0)
  one.state.add = pending
  press('Use another link')
  await ask()
  await screen.findByText('0A1B 2C3D')
  const [old, next] = one.adds()
  expect(next.operationId).not.toBe(old.operationId)
})

it('reads Rust’s answer as it is: twelve hex digits in fours, and expires in milliseconds that ask nothing of the phone', async () => {
  const one = phone(({ operationId }) => ({ operationId, state: 'pending', requestId: 'r', comparison: '0a1b2c3d4e5f', expires: Date.now() + 300_000 }))
  one.open()
  await ask()
  expect(await screen.findByText('0A1B 2C3D 4E5F')).toBeVisible()
  expect(screen.queryByText(/expired|ran out/)).toBeNull()
})

it('opens nothing for an answer that comes after the sheet closed, and keeps nothing once it says added', async () => {
  let answer!: (value: unknown) => void
  const one = phone(() => new Promise(resolve => { answer = resolve }))
  one.open()
  await ask()
  await waitFor(() => expect(one.adds()).toHaveLength(1))
  cleanup()
  await act(async () => answer({ operationId: one.adds()[0].operationId, state: 'added', groupId: 'g1' }))
  expect(one.joined).not.toHaveBeenCalled()
  expect(localStorage).toHaveLength(0)
})

it('goes on with an add whose code came after the sheet closed, under the same ID', async () => {
  let answer!: (value: unknown) => void
  const one = phone(() => new Promise(resolve => { answer = resolve }))
  one.open()
  await ask()
  await waitFor(() => expect(one.adds()).toHaveLength(1))
  cleanup()
  await act(async () => answer(pending(one.adds()[0])))
  one.state.add = pending
  // Not restarted: the link is still in memory, so it is not asked for.
  one.open()
  fireEvent.click(await screen.findByRole('button', { name: 'Check status' }))
  expect(await screen.findByText('0A1B 2C3D')).toBeVisible()
  expect(new Set(one.adds().map(input => input.operationId)).size).toBe(1)
})

it('shows somebody else who signs in on this phone nothing of the add, and their sign-in is not touched by its late answer', async () => {
  let answer!: (value: unknown) => void
  const one = phone(() => new Promise(resolve => { answer = resolve }))
  one.open()
  await ask()
  await waitFor(() => expect(one.adds()).toHaveLength(1))
  cleanup()
  const request = vi.fn(async () => { throw { code: 'timeout' } }) as unknown as Request
  const joined = vi.fn()
  render(<JoinGroupSheet profileId="q" request={request} close={vi.fn()} joined={joined} />)
  expect(await screen.findByRole('textbox', { name: 'Invite link' })).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'Link' })).toBeNull()
  await act(async () => answer({ operationId: one.adds()[0].operationId, state: 'added', groupId: 'g1' }))
  expect(joined).not.toHaveBeenCalled()
  expect(one.joined).not.toHaveBeenCalled()
  expect(localStorage.getItem('mousse.groups.device.q')).toBeNull()
})
