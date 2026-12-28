import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NoGroupsHere } from '../../src/ui/groups/GroupsTree'

const native = vi.hoisted(() => ({ preparable: false, prepare: vi.fn() }))
vi.mock('../../src/ui/groups/native', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/ui/groups/native')>(),
  canPrepare: () => native.preparable,
  watchPreparable: () => () => {},
  prepareGroups: native.prepare,
}))
afterEach(() => { cleanup(); native.preparable = false; vi.resetAllMocks() })

const offer = () => screen.queryByRole('button', { name: 'Join a Group with a link' })

it('offers a link next to the sign-in to Plus where the build can open the phone’s own Groups', async () => {
  native.preparable = true
  render(<NoGroupsHere onSignIn={vi.fn()} />)
  expect(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }, { timeout: 3_000 })).toBeVisible()
  expect(offer()).toBeVisible()
})

it('offers nothing of it in an older build', async () => {
  render(<NoGroupsHere onSignIn={vi.fn()} />)
  await screen.findByRole('button', { name: 'Sign in with Mousse ID' }, { timeout: 3_000 })
  expect(offer()).toBeNull()
})

it('says it is opening, never that Groups aren’t here, and offers it again where opening failed', async () => {
  native.preparable = true
  let fail: (reason: unknown) => void = () => {}
  native.prepare.mockReturnValue(new Promise((_, reject) => { fail = reject }))
  render(<NoGroupsHere onSignIn={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Join a Group with a link' }, { timeout: 3_000 }))
  expect(screen.getByRole('status')).toHaveTextContent('Opening Groups on this phone…')
  expect(screen.queryByText(/Sign in to see/)).toBeNull()
  fail({ code: 'unavailable' })
  expect(await screen.findByText('Couldn’t open Groups on this phone. Try again.')).toBeVisible()
  expect(offer()).toBeVisible()
})

it('says plainly that what is saved can’t be read, and offers no try that would change nothing', async () => {
  native.preparable = true
  native.prepare.mockRejectedValue({ code: 'broken_profile' })
  render(<NoGroupsHere onSignIn={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Join a Group with a link' }, { timeout: 3_000 }))
  expect(await screen.findByText('Groups saved on this phone can’t be read, so they can’t be opened. Nothing was changed.')).toBeVisible()
  expect(offer()).toBeNull()
})

it('says the phone can’t save Groups now, and offers it again', async () => {
  native.preparable = true
  native.prepare.mockRejectedValue({ code: 'storage_unavailable' })
  render(<NoGroupsHere onSignIn={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Join a Group with a link' }, { timeout: 3_000 }))
  expect(await screen.findByText('This phone can’t save Groups right now. Try again later.')).toBeVisible()
  expect(offer()).toBeVisible()
})
