import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { forgetPhoneAddsInMemoryOnly } from '../../src/ui/groups/AddThisPhone'
import { JoinGroupSheet, forgetJoins } from '../../src/ui/groups/JoinGroupSheet'
import type { Request } from '../../src/ui/groups/contract'

afterEach(() => { cleanup(); forgetJoins(); forgetPhoneAddsInMemoryOnly(); localStorage.clear() })

const LINK = 'mousse://join/abc'
const FINGERPRINT = '0a1b2c3d'.repeat(8)
const CHANGED = 'This server isn’t the one this phone knows under that address. Nothing was sent.'
type Answer = (input: any) => unknown
const fail = (code: string): Answer => () => { throw { code } }

/** The Group's client, made up. Each method answers with what the test sets for it. */
function client(trust: 'known' | 'new' | 'changed' | undefined, kind = 'standalone') {
  const calls: { method: string; input: any }[] = []
  const answers: Record<string, Answer> = {
    'groups.join.preview': () => ({ kind, host: 'https://spaces.example', fingerprint: FINGERPRINT, expires: Date.now() + 300_000, ...(trust ? { trust } : {}) }),
    'groups.server.review': () => ({ candidateId: 'c1', host: 'https://spaces.example', fingerprint: FINGERPRINT, network: 'private', expires: Date.now() + 300_000 }),
    'groups.server.trust': () => ({ state: 'trusted' }),
    'groups.join': ({ operationId }) => ({ operationId, state: 'pending', comparison: '0a1b2c', expires: 2 }),
    'groups.devices': ({ operationId }) => ({ operationId, state: 'pending', requestId: 'r', comparison: '0a1b2c3d4e5f', expires: 2 }),
  }
  const request = (async (method: string, input: any) => {
    calls.push({ method, input })
    const answer = answers[method]
    if (!answer) throw { code: 'unknown_method' }
    return answer(input)
  }) as unknown as Request
  const joined = vi.fn()
  const open = (profileId = 'p') => render(<JoinGroupSheet profileId={profileId} request={request} close={vi.fn()} joined={joined} />)
  const of = (method: string) => calls.filter(call => call.method === method).map(call => call.input)
  return { answers, calls, of, open, joined, request }
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
async function read(link = LINK) {
  fireEvent.change(await screen.findByRole('textbox', { name: 'Invite link' }), { target: { value: link } })
  press('Continue')
}
async function review() {
  await read()
  expect(await screen.findByText('This phone doesn’t know this server yet')).toBeVisible()
  press('Check this server')
  expect(await screen.findByText('Compare it with what the person who runs the server gives you.')).toBeVisible()
}

it('goes straight to the name for a known server, and for a client that does not say', async () => {
  for (const trust of ['known', undefined] as const) {
    const one = client(trust)
    one.open()
    await read()
    expect(await screen.findByRole('textbox', { name: 'Your name in this Group' })).toBeVisible()
    expect(one.of('groups.server.review')).toEqual([])
    cleanup()
  }
})

it('ends at a changed server, with no way around it and nothing sent', async () => {
  const one = client('changed')
  one.open()
  await read()
  expect(await screen.findByText(CHANGED)).toBeVisible()
  expect(screen.queryByRole('button', { name: /Check this server|Trust this server/ })).toBeNull()
  expect(one.calls.map(call => call.method)).toEqual(['groups.join.preview'])
})

it('checks a new server only on a press, shows what to compare, trusts only on a yes, and joins only on a press of its own', async () => {
  const one = client('new')
  one.open()
  await read()
  expect(await screen.findByText('https://spaces.example')).toBeVisible()
  expect(one.of('groups.server.review')).toEqual([])
  press('Check this server')
  // As text of its own, so a screen reader says the digits too.
  expect(await screen.findByText(FINGERPRINT.match(/.{4}/g)!.join(' '))).toBeVisible()
  expect(screen.getByText('Server fingerprint')).toBeVisible()
  expect(screen.getByText('This address is in a private network.')).toBeVisible()
  expect(screen.getByText(/carries the Group’s messages/)).toBeVisible()
  // Nothing about the person or the Group: only the link.
  expect(one.of('groups.server.review')).toEqual([{ locator: LINK }])
  expect(one.of('groups.server.trust')).toEqual([])
  press('Trust this server')
  expect(await screen.findByRole('textbox', { name: 'Your name in this Group' })).toBeVisible()
  expect(one.of('groups.server.trust')).toEqual([{ operationId: expect.stringMatching(/^[0-9a-f]{32}$/), candidateId: 'c1', fingerprint: FINGERPRINT }])
  expect(one.of('groups.join')).toEqual([])
  fireEvent.change(screen.getByRole('textbox', { name: 'Your name in this Group' }), { target: { value: 'Jo' } })
  press('Ask to join')
  await waitFor(() => expect(one.of('groups.join')).toEqual([{ operationId: expect.any(String), locator: LINK, displayName: 'Jo' }]))
})

it('goes on to Add this phone after a yes, with a press of its own', async () => {
  const one = client('new', 'device')
  one.open()
  await review()
  press('Trust this server')
  expect(await screen.findByRole('button', { name: 'Add this phone' })).toBeVisible()
  expect(one.of('groups.devices')).toEqual([])
})

it('takes a word it does not know for no yes', async () => {
  const one = client('trusted-maybe' as unknown as 'known')
  one.open()
  await read()
  expect(await screen.findByText('Could not read this invite.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Ask to join' })).toBeNull()
  expect(one.calls.map(call => call.method)).toEqual(['groups.join.preview'])
})

it('stops when the review answers for another host than the link has', async () => {
  const one = client('new')
  one.answers['groups.server.review'] = () => ({ candidateId: 'c1', host: 'https://other.example', fingerprint: FINGERPRINT, network: 'public', expires: Date.now() + 300_000 })
  one.open()
  await read()
  fireEvent.click(await screen.findByRole('button', { name: 'Check this server' }))
  expect(await screen.findByText(CHANGED)).toBeVisible()
  expect(one.of('groups.server.trust')).toEqual([])
})

it('cannot be cancelled while a yes is on its way, since that may count already', async () => {
  const one = client('new')
  let answer!: (value: unknown) => void
  one.answers['groups.server.trust'] = () => new Promise(resolve => { answer = resolve })
  one.open()
  await review()
  press('Trust this server')
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await act(async () => answer({ state: 'trusted' }))
  expect(await screen.findByRole('button', { name: 'Ask to join' })).toBeVisible()
  expect(one.of('groups.join')).toEqual([])
})

it('stops when the review answers with another key than the link has', async () => {
  const one = client('new')
  one.answers['groups.server.review'] = () => ({ candidateId: 'c1', host: 'https://spaces.example', fingerprint: 'ff'.repeat(32), network: 'public', expires: Date.now() + 300_000 })
  one.open()
  await read()
  fireEvent.click(await screen.findByRole('button', { name: 'Check this server' }))
  expect(await screen.findByText(CHANGED)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Trust this server' })).toBeNull()
  expect(one.of('groups.server.trust')).toEqual([])
})

it.each([['trust_failed', /could not prove/], ['fingerprint_mismatch', /could not prove/], ['identity_changed', /isn’t the one this phone knows/], ['trust_material_missing', /doesn’t say enough/], ['changed', /isn’t the one this phone knows/], ['expired', /has expired/], ['blocked_address', /doesn’t connect to that address/], ['unknown_method', /can’t check a new server/]])('ends at a refused review (%s)', async (code, words) => {
  const one = client('new')
  one.answers['groups.server.review'] = fail(code)
  one.open()
  await read()
  fireEvent.click(await screen.findByRole('button', { name: 'Check this server' }))
  expect(await screen.findByText(words)).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Invite link' })).toBeVisible()
  expect(one.of('groups.server.trust')).toEqual([])
})

it('checks again after a server that could not be reached', async () => {
  const one = client('new')
  one.answers['groups.server.review'] = fail('unavailable')
  one.open()
  await read()
  fireEvent.click(await screen.findByRole('button', { name: 'Check this server' }))
  expect(await screen.findByText('Could not reach that server. Try again.')).toBeVisible()
  one.answers['groups.server.review'] = client('new').answers['groups.server.review']!
  press('Check this server')
  expect(await screen.findByRole('button', { name: 'Trust this server' })).toBeVisible()
})

it('sends the same trust again after a lost answer, and waits to join until it is trusted', async () => {
  const one = client('new')
  one.answers['groups.server.trust'] = fail('timeout')
  one.open()
  await review()
  press('Trust this server')
  expect(await screen.findByText('No confirmation yet. Try again to finish it.')).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'Your name in this Group' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Trust this server' })).toBeNull()
  one.answers['groups.server.trust'] = () => ({ state: 'trusted' })
  press('Try again')
  expect(await screen.findByRole('textbox', { name: 'Your name in this Group' })).toBeVisible()
  const [first, again] = one.of('groups.server.trust')
  expect(again).toEqual(first)
})

it('trusts nothing when the phone’s confirmation is turned down, and asks with a new call on the next yes', async () => {
  const one = client('new')
  one.answers['groups.server.trust'] = fail('not_confirmed')
  one.open()
  await review()
  press('Trust this server')
  expect(await screen.findByText('This server was not trusted. Nothing changed.')).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'Your name in this Group' })).toBeNull()
  one.answers['groups.server.trust'] = () => ({ state: 'trusted' })
  press('Trust this server')
  expect(await screen.findByRole('textbox', { name: 'Your name in this Group' })).toBeVisible()
  const [first, next] = one.of('groups.server.trust')
  expect(next.operationId).not.toBe(first.operationId)
})

it.each([['refused by the client', true], ['run out on the phone', false]])('checks again once the review has %s, and trusts nothing meanwhile', async (_what, answered) => {
  const one = client('new')
  if (answered) one.answers['groups.server.trust'] = fail('expired')
  else one.answers['groups.server.review'] = () => ({ candidateId: 'c1', host: 'https://spaces.example', fingerprint: FINGERPRINT, network: 'public', expires: Date.now() - 1 })
  one.open()
  await review()
  press('Trust this server')
  expect(await screen.findByText('The check ran out. Check the server again.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Check this server' })).toBeVisible()
  expect(one.of('groups.server.trust')).toHaveLength(answered ? 1 : 0)
})

it.each(['trust_failed', 'changed'])('ends at a refused trust (%s)', async code => {
  const one = client('new')
  one.answers['groups.server.trust'] = fail(code)
  one.open()
  await review()
  press('Trust this server')
  expect(await screen.findByRole('textbox', { name: 'Invite link' })).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'Your name in this Group' })).toBeNull()
})

it('drops a late review after Cancel, after another link, and after the sheet closed or another person signed in', async () => {
  const one = client('new')
  let answer!: (value: unknown) => void
  one.answers['groups.server.review'] = () => new Promise(resolve => { answer = resolve })
  const reviewed = { candidateId: 'c1', host: 'https://spaces.example', fingerprint: FINGERPRINT, network: 'public', expires: Date.now() + 300_000 }

  one.open()
  await read()
  fireEvent.click(await screen.findByRole('button', { name: 'Check this server' }))
  press('Cancel')
  await act(async () => answer(reviewed))
  expect(screen.queryByRole('button', { name: 'Trust this server' })).toBeNull()

  // Another link read meanwhile.
  await read()
  fireEvent.click(await screen.findByRole('button', { name: 'Check this server' }))
  press('Cancel')
  await read('mousse://join/other')
  await screen.findByRole('button', { name: 'Check this server' })
  await act(async () => answer(reviewed))
  expect(screen.queryByRole('button', { name: 'Trust this server' })).toBeNull()

  // Closed, then somebody else signs in.
  press('Check this server')
  cleanup()
  one.open('q')
  await act(async () => answer(reviewed))
  expect(screen.queryByRole('button', { name: 'Trust this server' })).toBeNull()
  expect(await screen.findByRole('textbox', { name: 'Invite link' })).toBeVisible()
})

it('drops a preview that answers for a link changed since', async () => {
  const one = client('changed')
  let answer!: (value: unknown) => void
  one.answers['groups.join.preview'] = () => new Promise(resolve => { answer = resolve })
  one.open()
  await read()
  fireEvent.change(screen.getByRole('textbox', { name: 'Invite link' }), { target: { value: 'mousse://join/other' } })
  await act(async () => answer({ kind: 'standalone', host: 'https://spaces.example', fingerprint: FINGERPRINT, expires: 1, trust: 'changed' }))
  expect(screen.queryByText(CHANGED)).toBeNull()
})

it('goes straight to the name after a restart between trust and join: the phone knows the server now', async () => {
  const one = client('new')
  one.open()
  await review()
  press('Trust this server')
  await screen.findByRole('textbox', { name: 'Your name in this Group' })
  cleanup()
  // The client keeps the trust: the link's preview now says known.
  const answers = client('known').answers
  one.answers['groups.join.preview'] = answers['groups.join.preview']!
  one.open()
  await read()
  expect(await screen.findByRole('textbox', { name: 'Your name in this Group' })).toBeVisible()
  expect(one.of('groups.server.review')).toHaveLength(1)
  expect(one.of('groups.server.trust')).toHaveLength(1)
})
