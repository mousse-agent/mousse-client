import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { createFakeAccounts } from '../../src/ui/dev/fakeAccounts'
import { MousseIdProfileScreen } from '../../src/ui/screens/MousseIdProfileScreen'
import { installMatchMedia, renderApp } from './helpers'

const browser = vi.hoisted(() => ({ open: vi.fn(async (_options: { url: string }) => undefined), close: vi.fn(async () => undefined) }))
vi.mock('@capacitor/browser', () => ({ Browser: browser }))

beforeEach(() => {
  installMatchMedia()
  // jsdom has no object URLs: a preview's URL stands in.
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})

async function signIn(plus: ReturnType<typeof createFakePlus>) {
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }))
  await screen.findByRole('heading', { name: 'Finish in your browser' })
  act(() => plus.finish('approved'))
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
}

const field = () => screen.getByRole('textbox', { name: 'Mousse ID' }) as HTMLInputElement

describe('Choose your Mousse ID after sign-in', () => {
  it('suggests one from the email, checks it as it is typed, and saves it with a picture', async () => {
    const plus = createFakePlus({ username: null, profileMs: 5 })
    renderApp({ plus })
    await signIn(plus)
    expect(await screen.findByRole('heading', { name: 'Choose your Mousse ID' })).toBeInTheDocument()
    expect(field().value).toBe('alex.morgan')
    // Another account holds the suggestion.
    expect(await screen.findByText(/Taken/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    // Plus offers one close to it.
    fireEvent.click(screen.getByRole('button', { name: 'Try alex.morgan13' }))
    expect(field().value).toBe('alex.morgan13')
    expect(await screen.findByText('Available')).toBeInTheDocument()
    fireEvent.change(field(), { target: { value: 'Alex M' } })
    expect(field().value).toBe('alexm')
    expect(await screen.findByText('Available')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Picture cosmos' }))
    expect(screen.getByRole('radio', { name: 'Picture cosmos' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
    expect(plus.calls).toContain('setProfile {"username":"alexm","defaultId":"cosmos"}')
    expect((await plus.profile!()).username).toBe('alexm')
  })

  it('says why a name breaks the rule, or is reserved', async () => {
    const plus = createFakePlus({ username: null, profileMs: 5 })
    renderApp({ plus })
    await signIn(plus)
    await screen.findByRole('heading', { name: 'Choose your Mousse ID' })
    fireEvent.change(field(), { target: { value: '9lives' } })
    expect(screen.getByText('Start with a letter.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    fireEvent.change(field(), { target: { value: 'admin' } })
    expect(await screen.findByText('Reserved')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
  })

  it('Not now goes into the app, and Settings offers it later', async () => {
    const plus = createFakePlus({ username: null, profileMs: 5 })
    renderApp({ plus })
    await signIn(plus)
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    const row = await screen.findByTestId('plus-profile')
    expect(row).toHaveTextContent('Choose your Mousse ID')
    fireEvent.click(row)
    expect(await screen.findByRole('heading', { name: 'Choose your Mousse ID' })).toBeInTheDocument()
  })

  it('goes straight in when the account already has a Mousse ID', async () => {
    const plus = createFakePlus({ profileMs: 5 })
    renderApp({ plus })
    await signIn(plus)
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Choose your Mousse ID' })).not.toBeInTheDocument()
  })

  it('shows no profile with an engine that has no profile calls yet', async () => {
    const plus = createFakePlus({ username: null, noProfiles: true })
    renderApp({ plus })
    await signIn(plus)
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(await screen.findByTestId('plus-account')).toHaveTextContent('alex.morgan@example.com')
    const account = screen.getByRole('heading', { name: 'Account' }).closest('section')!
    expect(within(account).getByText('Mousse ID')).toBeInTheDocument()
    expect(screen.queryByTestId('plus-profile')).not.toBeInTheDocument()
  })
})

describe('Settings › Mousse ID and picture', () => {
  it('uploads a picture from the photo picker and saves it', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    renderApp({ signedIn: true, plus, routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByTestId('plus-profile'))
    expect(await screen.findByRole('heading', { name: 'Your Mousse ID' })).toBeInTheDocument()
    expect(screen.getByText('This is your Mousse ID.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    const picture = new File([new Uint8Array([137, 80, 78, 71])], 'me.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [picture] } })
    expect(screen.getByRole('button', { name: 'Choose another photo' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(plus.calls).toContain('uploadAvatar image/png 4'))
    expect(await screen.findByTestId('plus-account')).toBeInTheDocument()
    expect((await plus.profile!()).avatarUrl).toMatch(/^data:image\/png/)
  })

  it('refuses a picture it can’t take', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    renderApp({ signedIn: true, plus, routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByTestId('plus-profile'))
    const gif = new File(['GIF89a'], 'me.gif', { type: 'image/gif' })
    fireEvent.change(await screen.findByTestId('avatar-file'), { target: { files: [gif] } })
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a PNG, JPEG or WebP picture.')
  })
})

describe('the profile screen on its own', () => {
  it('says a refusal from Plus', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const busy = { ...plus, setProfile: async () => { throw Object.assign(new Error('slow down'), { code: 'rate_limited' }) } }
    render(<MousseIdProfileScreen api={busy} profile={{ username: 'alex', avatarUrl: null, revision: 1 }} mode="edit" onDone={vi.fn()} onLeave={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    await screen.findByText('Available')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many changes for now')
  })
})

describe('the account outside Settings', () => {
  it('starts with the default picture, from the list Plus serves', async () => {
    const plus = createFakePlus({ linked: true })
    const [first] = await plus.avatarDefaults!()
    expect(first.id).toBe('lilac')
    expect((await plus.profile!()).avatarUrl).toBe(first.url)
    expect((await plus.avatarDefaults!()).map((d) => d.id)).toEqual(['lilac', 'sorbet', 'lagoon', 'pistachio', 'cosmos', 'honey', 'glacier', 'hibiscus', 'tide', 'truffle', 'iris', 'ember'])
  })

  it('shows the Mousse ID and picture over Your computers, not the email', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    renderApp({ plus, accounts: createFakeAccounts() })
    const badge = await screen.findByTestId('account-badge')
    expect(within(badge).getByText('alex')).toBeInTheDocument()
    expect(screen.queryByText('alex.morgan@example.com')).not.toBeInTheDocument()
  })
})
