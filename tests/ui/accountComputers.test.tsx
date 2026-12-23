import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AccountBadge } from '../../src/ui/components/ProfileAvatar'
import { AccountComputerList, AccountConnectScreen, OFFLINE_HINT_MS } from '../../src/ui/screens/AccountComputersScreen'
import { createFakeAccounts, DEMO_ACCOUNT_DEVICES } from '../../src/ui/dev/fakeAccounts'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())

const MAC = DEMO_ACCOUNT_DEVICES[0].identity

function connectScreen(accounts = createFakeAccounts()) {
  const onDone = vi.fn()
  const onBack = vi.fn()
  render(<AccountConnectScreen accounts={accounts} identity={MAC} name="Mac" onDone={onDone} onBack={onBack} />)
  return { accounts, onDone, onBack }
}

describe('Your computers', () => {
  it('lists the account’s computers with Connect, and the way to pair instead', async () => {
    const onConnect = vi.fn()
    const onPair = vi.fn()
    render(<AccountComputerList accounts={createFakeAccounts()} account={<AccountBadge profile={{ username: 'alex', avatarUrl: null, revision: 1 }} />} onConnect={onConnect} onPair={onPair} />)
    expect(await screen.findByText('Mac')).toBeTruthy()
    expect(screen.getByText('macOS arm64 · Connecting…')).toBeTruthy()
    expect(screen.getByText('Linux computer')).toBeTruthy()
    expect(screen.getByTestId('account-badge').textContent).toBe('Aalex')
    expect(screen.getByText(/you’ll need to approve this phone on your computer/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Connect to Mac' }))
    expect(onConnect).toHaveBeenCalledWith(MAC, 'Mac')
    fireEvent.click(screen.getByRole('button', { name: 'Pair with a code instead' }))
    expect(onPair).toHaveBeenCalled()
  })

  it('says where to sign in when the account has no computers, and refreshes', async () => {
    const accounts = createFakeAccounts({ devices: [] })
    render(<AccountComputerList accounts={accounts} onConnect={vi.fn()} />)
    expect(await screen.findByText('No computers yet.')).toBeTruthy()
    expect(screen.getByText('Sign in on your computer in Mousse → Settings → Devices.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(accounts.calls).toContain('refresh'))
  })

  it('shows a computer already connected without Connect', async () => {
    const accounts = createFakeAccounts()
    accounts.answer(MAC, 'allow')
    render(<AccountComputerList accounts={accounts} onConnect={vi.fn()} />)
    expect(await screen.findByText('macOS arm64 · Connected')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect to Mac' })).toBeNull()
  })
})

describe('Connecting to an account computer', () => {
  it('waits for Allow with this phone’s ID to compare, then says it is connected', async () => {
    const { accounts, onDone } = connectScreen()
    expect(screen.getByText('Connecting to Mac…')).toBeTruthy()
    expect(await screen.findByText('Waiting for Mac to allow this phone')).toBeTruthy()
    expect(screen.getByTestId('account-short-id').textContent).toContain('3f9a 0c7e 12b4 5d68')
    expect(screen.getByText('Choose Allow on Mac only if it shows this ID.')).toBeTruthy()
    expect(accounts.calls).toEqual([`retry ${MAC}`])
    act(() => accounts.answer(MAC, 'allow'))
    expect(screen.getByText('You’re connected')).toBeTruthy()
    expect(screen.getByText('You can now use Mac from this phone.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onDone).toHaveBeenCalled()
  })

  it('leaves the waiting to the engine when the person goes back', async () => {
    const { accounts, onBack } = connectScreen()
    await screen.findByText('Waiting for Mac to allow this phone')
    fireEvent.click(screen.getByRole('button', { name: 'Back to your computers' }))
    expect(onBack).toHaveBeenCalled()
    expect(accounts.has(MAC)).toBe(true)
    act(() => accounts.answer(MAC, 'allow'))
    expect(accounts.status(MAC)?.kind).toBe('connected')
  })

  it('says a decline plainly, and can ask again or go back', async () => {
    const { accounts, onBack } = connectScreen()
    await screen.findByText('Waiting for Mac to allow this phone')
    act(() => accounts.answer(MAC, 'decline'))
    expect(screen.getByText('Request declined')).toBeTruthy()
    expect(screen.getByText('Mac didn’t allow this phone.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }))
    await waitFor(() => expect(accounts.calls.filter((c) => c.startsWith('retry'))).toHaveLength(2))
    act(() => accounts.answer(MAC, 'decline'))
    fireEvent.click(screen.getByRole('button', { name: 'Back to your computers' }))
    await waitFor(() => expect(onBack).toHaveBeenCalled())
  })

  it('tells to open Mousse on a computer that can’t be reached', async () => {
    connectScreen(createFakeAccounts({ offline: true }))
    expect(await screen.findByText('Can’t reach Mac')).toBeTruthy()
    expect(screen.getByText('Make sure Mousse is open on Mac and it’s online.')).toBeTruthy()
  })

  it('asks for an update when the computer is too old', async () => {
    const accounts = createFakeAccounts()
    const update = { ...accounts, status: (id: string) => ({ identity: id, name: 'Mac', kind: 'offline' as const, reason: 'update_needed' as const }) }
    connectScreen(update)
    expect(await screen.findByText('Mac needs an update')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })
})

describe('the app signed in to Mousse ID with nothing paired', () => {
  it('shows Your computers on the home screen and connects one through to the computer', async () => {
    const accounts = createFakeAccounts({ answerAfterMs: 50 })
    renderApp({ plus: createFakePlus({ linked: true }), accounts })
    expect(await screen.findByRole('heading', { name: 'Your computers' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Connect to Mac' }))
    expect(await screen.findByText('Waiting for Mac to allow this phone')).toBeTruthy()
    expect(await screen.findByText('You’re connected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByText('You’re connected')).toBeNull())
  })
})

describe('Settings › Account', () => {
  it('opens Your computers', async () => {
    renderApp({ signedIn: true, plus: createFakePlus({ linked: true }), accounts: createFakeAccounts(), routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByTestId('plus-computers'))
    expect(await screen.findByText('Mac')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Connect to Linux computer' })).toBeTruthy()
  })
})

describe('Android Back on the connect screen', () => {
  it('goes back, as the Back icon does', async () => {
    const { closeTopLayer } = await import('../../src/ui/state/backLayers')
    const { onBack } = connectScreen()
    await screen.findByText('Waiting for Mac to allow this phone')
    act(() => { closeTopLayer() })
    await waitFor(() => expect(onBack).toHaveBeenCalled())
  })
})

describe('the demo computer', () => {
  it('keeps an answer given before it starts waiting', async () => {
    vi.useFakeTimers()
    try {
      const accounts = createFakeAccounts({ answerAfterMs: 1000 })
      accounts.retry(MAC)
      accounts.answer(MAC, 'allow')
      vi.advanceTimersByTime(2000)
      expect(accounts.status(MAC)?.kind).toBe('connected')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a computer out of reach for a while', () => {
  it('says it may be offline or declined, and offers to try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { accounts, onBack } = connectScreen(createFakeAccounts({ offline: true }))
      expect(await screen.findByText('Make sure Mousse is open on Mac and it’s online.')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(OFFLINE_HINT_MS) })
      expect(screen.getByText('It may be offline, or the owner declined this phone.')).toBeTruthy()
      expect(screen.getByRole('heading', { name: 'Can’t reach Mac' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(accounts.calls).toEqual([`retry ${MAC}`, `retry ${MAC}`])
      fireEvent.click(screen.getByRole('button', { name: 'Back to your computers' }))
      expect(onBack).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts the wait over when the computer answers in between', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const accounts = createFakeAccounts({ offline: true })
      connectScreen(accounts)
      await screen.findByText('Make sure Mousse is open on Mac and it’s online.')
      act(() => { vi.advanceTimersByTime(OFFLINE_HINT_MS - 1000) })
      act(() => accounts.answer(MAC, 'decline'))
      expect(screen.getByText('Request declined')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})
