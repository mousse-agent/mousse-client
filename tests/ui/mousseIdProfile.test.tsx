import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { PlusProvider, usePlus } from '../../src/ui/hooks/plus'
import type { PlusProfile } from '../../src/net/engine/contract'
import { createFakeAccounts } from '../../src/ui/dev/fakeAccounts'
import { MousseIdProfileScreen } from '../../src/ui/screens/MousseIdProfileScreen'
import { profileErrorText } from '../../src/plus/profile'
import { installMatchMedia, renderApp } from './helpers'

const browser = vi.hoisted(() => ({ open: vi.fn(async (_options: { url: string }) => undefined), close: vi.fn(async () => undefined) }))
vi.mock('@capacitor/browser', () => ({ Browser: browser }))
// jsdom can't decode or draw pictures: the downscale stands in, answering a 3-byte WebP for any photo.
const avatarImage = vi.hoisted(() => ({ prepare: vi.fn(async (_file: Blob): Promise<Blob> => new Blob([new Uint8Array(3)], { type: 'image/webp' })) }))
vi.mock('../../src/plus/avatarImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/plus/avatarImage')>()),
  prepareAvatar: (file: Blob) => avatarImage.prepare(file),
}))

const askMousseId = vi.hoisted(() => vi.fn())
vi.mock('../../src/ui/groups/myPicture', async (original) => ({ ...(await original<typeof import('../../src/ui/groups/myPicture')>()), askMousseId }))

/** The fake's Plus address, where its pictures are. */
const PLUS = 'https://api.mousse.work'

beforeEach(() => {
  avatarImage.prepare.mockReset()
  avatarImage.prepare.mockImplementation(async () => new Blob([new Uint8Array(3)], { type: 'image/webp' }))
  installMatchMedia()
  // jsdom has no object URLs: a preview's URL stands in.
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})

/** Settings › Account, over Settings. */
const ACCOUNT = [{ name: 'home' as const }, { name: 'settings' as const }, { name: 'settings' as const, page: 'account' as const }]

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
    const card = await screen.findByTestId('account-card')
    expect(card).toHaveTextContent('Choose your Mousse ID')
    fireEvent.click(card)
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
    const card = await screen.findByTestId('account-card')
    expect(within(card).getByText('Mousse ID')).toBeInTheDocument()
    fireEvent.click(card)
    expect(await screen.findByTestId('plus-account')).toHaveTextContent('al•••@e•••.com')
    expect(screen.queryByTestId('plus-profile')).not.toBeInTheDocument()
  })
})

describe('a Plus with no profiles yet', () => {
  it('answers 404 to the profile calls, and the app shows no profile and asks for none', async () => {
    const plus = createFakePlus({ username: null, profilesUnavailable: true })
    renderApp({ plus })
    await signIn(plus)
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Choose your Mousse ID' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('account-card'))
    expect(await screen.findByTestId('plus-account')).toHaveTextContent('al•••@e•••.com')
    expect(screen.queryByTestId('plus-profile')).not.toBeInTheDocument()
  })
})

describe('Settings › Mousse ID and picture', () => {
  it('uploads a picture from the photo picker and saves it', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    fireEvent.click(await screen.findByTestId('plus-profile'))
    expect(await screen.findByRole('heading', { name: 'Your Mousse ID' })).toBeInTheDocument()
    expect(screen.getByText('This is your Mousse ID.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    // A camera photo, sent only once it is made small here.
    const picture = new File([new Uint8Array(6 * 1024 * 1024)], 'me.jpg', { type: 'image/jpeg' })
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [picture] } })
    expect(await screen.findByRole('button', { name: 'Choose another photo' })).toHaveAttribute('aria-pressed', 'true')
    expect(avatarImage.prepare).toHaveBeenCalledWith(picture)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(plus.calls).toContain('uploadAvatar image/webp 3'))
    expect(plus.calls.filter((call) => call.startsWith('uploadAvatar'))).toEqual(['uploadAvatar image/webp 3'])
    expect(await screen.findByTestId('plus-account')).toBeInTheDocument()
    expect((await plus.profile!()).avatarUrl).toMatch(/^https:\/\/api\.mousse\.work\/v1\/avatars\//)
  })

  it('refuses only a picture the phone can’t open, and sends nothing', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    fireEvent.click(await screen.findByTestId('plus-profile'))
    avatarImage.prepare.mockRejectedValueOnce(Object.assign(new Error('undecodable'), { code: 'avatar_decode' }))
    const broken = new File(['not a picture'], 'me.jpg', { type: 'image/jpeg' })
    fireEvent.change(await screen.findByTestId('avatar-file'), { target: { files: [broken] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('That picture couldn’t be opened. Choose another one.')
    expect(screen.getByRole('button', { name: 'Upload a photo' })).toHaveAttribute('aria-pressed', 'false')
    expect(plus.calls.some((call) => call.startsWith('uploadAvatar'))).toBe(false)
  })

  it('says a picture Plus refuses can’t be used, and how long to wait while Plus is busy', async () => {
    for (const [refusal, said] of [
      ['invalid', 'That picture couldn’t be used. Choose another one.'],
      ['unavailable', 'Mousse ID is busy with other pictures. Try again in 5 seconds.'],
    ] as const) {
      const plus = createFakePlus({ linked: true, profileMs: 5, uploadRefusal: refusal })
      const view = render(<MousseIdProfileScreen api={plus} profile={{ username: 'alex', avatarUrl: null, revision: 1 }} mode="edit" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
      fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] } })
      await screen.findByRole('button', { name: 'Choose another photo' })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(said)
      expect(screen.getByRole('alert')).not.toHaveTextContent(/Plus answered|3–24/)
      view.unmount()
    }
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

  const checked = () => screen.getAllByRole('radio').filter((radio) => radio.getAttribute('aria-checked') === 'true').map((radio) => radio.getAttribute('aria-label'))

  it('marks the account’s current default picture when it opens, by its URL', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const lagoon = (await plus.avatarDefaults!()).find((option) => option.id === 'lagoon')!
    render(<MousseIdProfileScreen api={plus} profile={{ username: 'alex', avatarUrl: lagoon.url, revision: 2 }} mode="edit" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
    await screen.findByRole('radio', { name: 'Picture lagoon' })
    expect(checked()).toEqual(['Picture lagoon'])
    // Marked is not a change: nothing to save yet, and tapping it again changes nothing.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: 'Picture cosmos' }))
    expect(checked()).toEqual(['Picture cosmos'])
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    fireEvent.click(screen.getByRole('radio', { name: 'Picture lagoon' }))
    expect(checked()).toEqual(['Picture lagoon'])
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('marks lilac for an account with no picture of its own', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    render(<MousseIdProfileScreen api={plus} profile={await plus.profile!()} mode="edit" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
    await screen.findByRole('radio', { name: 'Picture lilac' })
    expect(checked()).toEqual(['Picture lilac'])
  })

  it('shows the picture busy and holds Save while a picked photo is made small', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const setProfile = vi.fn(plus.setProfile!)
    let finish!: (small: Blob) => void
    avatarImage.prepare.mockImplementationOnce(() => new Promise<Blob>((resolve) => { finish = resolve }))
    render(<MousseIdProfileScreen api={{ ...plus, setProfile }} profile={{ username: 'alex', avatarUrl: null, revision: 1 }} mode="edit" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    await screen.findByText('Available')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [new File(['x'], 'me.jpg', { type: 'image/jpeg' })] } })
    expect(await screen.findByRole('status', { name: 'Preparing the photo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    // Save now would send the name alone and lose the photo.
    fireEvent.submit(screen.getByRole('button', { name: 'Save' }).closest('form')!)
    expect(setProfile).not.toHaveBeenCalled()
    await act(async () => finish(new Blob([new Uint8Array(3)], { type: 'image/webp' })))
    expect(screen.queryByRole('status', { name: 'Preparing the photo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose another photo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('lets Continue go again once a photo the phone can’t open is refused', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5, username: null })
    let refuse!: (cause: Error) => void
    avatarImage.prepare.mockImplementationOnce(() => new Promise<Blob>((_resolve, reject) => { refuse = reject }))
    render(<MousseIdProfileScreen api={plus} profile={{ username: null, avatarUrl: null, revision: 1 }} mode="choose" suggestion="ada" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
    await screen.findByText('Available')
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [new File(['x'], 'me.jpg', { type: 'image/jpeg' })] } })
    await screen.findByRole('status', { name: 'Preparing the photo' })
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    await act(async () => refuse(Object.assign(new Error('undecodable'), { code: 'avatar_decode' })))
    expect(screen.getByRole('alert')).toHaveTextContent('That picture couldn’t be opened.')
    expect(screen.queryByRole('status', { name: 'Preparing the photo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('un-marks the current default once a photo is picked', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    render(<MousseIdProfileScreen api={plus} profile={await plus.profile!()} mode="edit" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
    await screen.findByRole('radio', { name: 'Picture lilac' })
    expect(checked()).toEqual(['Picture lilac'])
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] } })
    await screen.findByRole('button', { name: 'Choose another photo' })
    expect(checked()).toEqual([])
  })

  it('marks no default for an uploaded picture, and the preview shows the upload', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const view = render(<MousseIdProfileScreen api={plus} profile={{ username: 'alex', avatarUrl: `${PLUS}/v1/avatars/me.webp`, revision: 3 }} mode="edit" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
    await screen.findByRole('radio', { name: 'Picture lilac' })
    expect(checked()).toEqual([])
    expect(view.container.querySelector('.m-profile__preview img')).toHaveAttribute('src', `${PLUS}/v1/avatars/me.webp`)
  })

  it('loads no picture from anywhere but the Plus address', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const elsewhere = { ...plus, avatarDefaults: async () => [{ id: 'lilac', url: 'https://avatars.example/lilac.webp' }, ...(await plus.avatarDefaults!()).slice(1)] }
    const view = render(<MousseIdProfileScreen api={elsewhere} profile={{ username: 'alex', avatarUrl: 'https://avatars.example/me.png', revision: 3 }} mode="edit" url={PLUS} onDone={vi.fn()} onLeave={vi.fn()} />)
    await screen.findByRole('radio', { name: 'Picture sorbet' })
    expect(screen.queryByRole('radio', { name: 'Picture lilac' })).not.toBeInTheDocument()
    expect(view.container.querySelector('.m-profile__preview img')).toBeNull()
    for (const img of view.container.querySelectorAll('img')) expect(img.getAttribute('src')).toMatch(/^https:\/\/api\.mousse\.work\//)
  })
})

describe('saving a profile', () => {
  const alex: PlusProfile = { username: 'alex', avatarUrl: null, revision: 1 }
  const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'me.png', { type: 'image/png' })

  it('writes the name first, so a refused name uploads no picture', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const refusing = { ...plus, setProfile: vi.fn(async () => { throw Object.assign(new Error('taken'), { code: 'taken' }) }), uploadAvatar: vi.fn(plus.uploadAvatar!) }
    render(<MousseIdProfileScreen api={refusing} profile={alex} mode="edit" onDone={vi.fn()} onLeave={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [png()] } })
    await screen.findByText('Available')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(refusing.uploadAvatar).not.toHaveBeenCalled()
  })

  it('when only the picture fails, says the name is saved and Save then retries the picture alone', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    let fail = true
    const upload = vi.fn(async (picture: Blob, url?: string) => {
      if (fail) throw Object.assign(new Error('Plus did not answer'), { code: 'unreachable' })
      return plus.uploadAvatar!(picture, url)
    })
    const setProfile = vi.fn(plus.setProfile!)
    const onSaved = vi.fn()
    const onDone = vi.fn()
    render(<MousseIdProfileScreen api={{ ...plus, setProfile, uploadAvatar: upload }} profile={alex} mode="edit" onSaved={onSaved} onDone={onDone} onLeave={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [png()] } })
    await screen.findByText('Available')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your Mousse ID is saved, but not the picture.')
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ username: 'alexandra' }))
    expect(screen.getByText('This is your Mousse ID.')).toBeInTheDocument()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(setProfile).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledTimes(2)
  })

  it('names the Plus URL on each write, and one meant for another URL changes nothing', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    render(<MousseIdProfileScreen api={plus} profile={alex} mode="edit" url="https://plus.example.test" onDone={vi.fn()} onLeave={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    await screen.findByText('Available')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('switched to another address')
    expect((await plus.profile!()).username).toBe('alex')
  })

  it('a save that lands after the screen closed changes no screen, but the app still gets the profile', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 30 })
    const onSaved = vi.fn()
    const onDone = vi.fn()
    const view = render(<MousseIdProfileScreen api={plus} profile={alex} mode="edit" onSaved={onSaved} onDone={onDone} onLeave={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    await screen.findByText('Available')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    view.unmount()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ username: 'alexandra' })))
    expect(onDone).not.toHaveBeenCalled()
  })

  it('shows the saved profile in Settings even when reading it again fails', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    let reads = 0
    const flaky = { ...plus, profile: async () => { if (++reads > 1) throw new Error('offline'); return plus.profile!() } }
    renderApp({ signedIn: true, plus: flaky, routes: ACCOUNT })
    fireEvent.click(await screen.findByTestId('plus-profile'))
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    await screen.findByText('Available')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const account = await screen.findByTestId('plus-account')
    expect(await within(account).findByText('alexandra')).toBeInTheDocument()
  })
})

describe('saving a profile, more', () => {
  const alex: PlusProfile = { username: 'alex', avatarUrl: null, revision: 1 }
  const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'me.png', { type: 'image/png' })

  it('keeps an upload that took when reading the profile after it fails', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const upload = vi.fn(async () => `${PLUS}/v1/avatars/me.webp`)
    const read = vi.fn(async () => { throw Object.assign(new Error('offline'), { code: 'unreachable' }) })
    const onSaved = vi.fn()
    const onDone = vi.fn()
    render(<MousseIdProfileScreen api={{ ...plus, uploadAvatar: upload, profile: read }} profile={alex} mode="edit" url={PLUS} onSaved={onSaved} onDone={onDone} onLeave={vi.fn()} />)
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [png()] } })
    await screen.findByRole('button', { name: 'Choose another photo' })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ avatarUrl: `${PLUS}/v1/avatars/me.webp` })))
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ username: 'alex', avatarUrl: `${PLUS}/v1/avatars/me.webp` }))
    expect(upload).toHaveBeenCalledTimes(1)
    // The read after it names the Plus URL, as the writes do.
    expect(read).toHaveBeenCalledWith(PLUS)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps no picture URL an upload answers from elsewhere', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    const upload = vi.fn(async () => 'https://avatars.example/me.png')
    const read = vi.fn(async () => { throw Object.assign(new Error('offline'), { code: 'unreachable' }) })
    const onDone = vi.fn()
    render(<MousseIdProfileScreen api={{ ...plus, uploadAvatar: upload, profile: read }} profile={alex} mode="edit" url={PLUS} onDone={onDone} onLeave={vi.fn()} />)
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [png()] } })
    await screen.findByRole('button', { name: 'Choose another photo' })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ avatarUrl: null })))
  })

  it('left after the name is saved, sends no picture', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 30 })
    const upload = vi.fn(plus.uploadAvatar!)
    const view = render(<MousseIdProfileScreen api={{ ...plus, uploadAvatar: upload }} profile={alex} mode="edit" onDone={vi.fn()} onLeave={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'alexandra' } })
    fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [png()] } })
    await screen.findByText('Available')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    view.unmount()
    await waitFor(async () => expect((await plus.profile!()).username).toBe('alexandra'))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(upload).not.toHaveBeenCalled()
  })

  it('says the engine’s own refusals plainly', () => {
    const code = (c: string) => Object.assign(new Error(c), { code: c })
    expect(profileErrorText(code('username_invalid'))).toMatch(/isn’t allowed/)
    expect(profileErrorText(code('avatar_type'))).toBe('That picture couldn’t be used. Choose another one.')
    expect(profileErrorText(code('avatar_too_large'))).toBe('That picture is too large. Choose a smaller one.')
    expect(profileErrorText(code('plus_switched'))).toMatch(/switched to another address/)
  })
})

describe('the profile in the app', () => {
  function Probe() {
    const { profile, refresh } = usePlus()
    return (
      <>
        <p data-testid="name">{profile === undefined ? 'none' : profile?.username ?? 'null'}</p>
        <button type="button" onClick={() => void refresh()}>refresh</button>
      </>
    )
  }

  it('a read overtaken by a newer one of the same link still answers its caller', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    const pending: Array<() => void> = []
    let held = false
    const api = {
      ...plus,
      profile: async () => {
        if (held) await new Promise<void>((resolve) => pending.push(resolve))
        return plus.profile!()
      },
    }
    let state!: ReturnType<typeof usePlus>
    function Grab() {
      state = usePlus()
      return <Probe />
    }
    render(<PlusProvider api={api}><Grab /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
    held = true
    let first: Promise<PlusProfile | null | undefined>
    act(() => { first = state.refreshProfile() })
    act(() => { void state.refreshProfile() })
    await waitFor(() => expect(pending).toHaveLength(2))
    // The newer read lands first; the older one still answers its caller.
    await act(async () => pending[1]())
    await act(async () => pending[0]())
    expect((await first!)?.username).toBe('alex')
  })

  it('keeps a save only for the link it was made for', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    let state!: ReturnType<typeof usePlus>
    function Grab() {
      state = usePlus()
      return <Probe />
    }
    render(<PlusProvider api={plus}><Grab /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
    const before = state.link
    await plus.open('https://plus.example.test')
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(state.link).not.toBe(before))
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
    act(() => state.acceptProfile({ username: 'stale', avatarUrl: null, revision: 9 }, before))
    expect(screen.getByTestId('name')).toHaveTextContent('alex')
    act(() => state.acceptProfile({ username: 'fresh', avatarUrl: null, revision: 9 }, state.link))
    expect(screen.getByTestId('name')).toHaveTextContent('fresh')
  })

  it('tells the Groups of another picture, and of nothing else', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    let state!: ReturnType<typeof usePlus>
    function Grab() {
      state = usePlus()
      return <Probe />
    }
    render(<PlusProvider api={plus}><Grab /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
    askMousseId.mockClear()
    const { avatarUrl } = state.profile!
    act(() => state.acceptProfile({ username: 'alexa', avatarUrl, revision: 8 }, state.link))
    expect(askMousseId).not.toHaveBeenCalled()
    act(() => state.acceptProfile({ username: 'alexa', avatarUrl: `${PLUS}/v1/avatars/new.webp`, revision: 9 }, state.link))
    expect(askMousseId).toHaveBeenCalledTimes(1)
  })

  it('never rolls back to an older profile, the editor’s stand-in included', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    const api = { ...plus, profile: async () => ({ ...(await plus.profile!()), username: 'newer', revision: 5 }) }
    let state!: ReturnType<typeof usePlus>
    function Grab() {
      state = usePlus()
      return <Probe />
    }
    render(<PlusProvider api={api}><Grab /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('newer'))
    act(() => state.acceptProfile({ username: 'older', avatarUrl: null, revision: 3 }, state.link))
    expect(screen.getByTestId('name')).toHaveTextContent('newer')
    act(() => state.acceptProfile({ username: 'same', avatarUrl: null, revision: 5 }, state.link))
    expect(screen.getByTestId('name')).toHaveTextContent('same')
    act(() => state.acceptProfile({ username: 'next', avatarUrl: null, revision: 6 }, state.link))
    expect(screen.getByTestId('name')).toHaveTextContent('next')
  })

  it('names the link’s Plus URL on each read, and a read for one no longer open changes nothing', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    const read = vi.fn(plus.profile!)
    let state!: ReturnType<typeof usePlus>
    function Grab() {
      state = usePlus()
      return <Probe />
    }
    render(<PlusProvider api={{ ...plus, profile: read }}><Grab /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
    expect(read).toHaveBeenCalledWith(PLUS)
    // Another address opened, not yet seen here: the read meant for the old one fails and the profile stays.
    await plus.open('https://plus.example.test')
    let answer: PlusProfile | null | undefined = null
    await act(async () => { answer = await state.refreshProfile() })
    expect(answer).toBeUndefined()
    await expect(read.mock.results.at(-1)!.value).rejects.toMatchObject({ code: 'plus_switched' })
    expect(screen.getByTestId('name')).toHaveTextContent('alex')
  })

  it('keeps no picture from off the Plus address', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    const api = { ...plus, profile: async () => ({ ...(await plus.profile!()), avatarUrl: 'https://avatars.example/me.png' }) }
    let state!: ReturnType<typeof usePlus>
    function Grab() {
      state = usePlus()
      return <Probe />
    }
    render(<PlusProvider api={api}><Grab /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
    expect(state.profile?.avatarUrl).toBeNull()
    act(() => state.acceptProfile({ username: 'alex', avatarUrl: 'data:image/png;base64,AAAA', revision: 9 }, state.link))
    expect(state.profile?.avatarUrl).toBeNull()
    act(() => state.acceptProfile({ username: 'alex', avatarUrl: `${PLUS}/v1/avatars/me.webp`, revision: 10 }, state.link))
    expect(state.profile?.avatarUrl).toBe(`${PLUS}/v1/avatars/me.webp`)
  })

  it('reads the profile again on the next status read after a read that failed', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    let down = true
    const api = { ...plus, profile: async () => { if (down) throw new Error('offline'); return plus.profile!() } }
    render(<PlusProvider api={api}><Probe /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('none'))
    down = false
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
  })

  it('reads it again for another Plus URL with the same account email, and never shows the old one there', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 1 })
    let release: (() => void) | undefined
    const api = {
      ...plus,
      profile: async () => {
        const status = await plus.status()
        if (status.url === 'https://plus.example.test') {
          await new Promise<void>((resolve) => { release = resolve })
          return { username: 'other', avatarUrl: null, revision: 1 }
        }
        return plus.profile!()
      },
    }
    render(<PlusProvider api={api}><Probe /></PlusProvider>)
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('alex'))
    await plus.open('https://plus.example.test')
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('none'))
    await waitFor(() => expect(release).toBeDefined())
    act(() => release!())
    await waitFor(() => expect(screen.getByTestId('name')).toHaveTextContent('other'))
  })
})

describe('Continue on the first screen', () => {
  it('lets nobody in when the phone was signed out while the profile was read', async () => {
    const plus = createFakePlus({ username: null, profileMs: 5 })
    let release: (() => void) | undefined
    const slow = {
      ...plus,
      profile: async () => {
        await new Promise<void>((resolve) => { release = resolve })
        return plus.profile!()
      },
    }
    renderApp({ plus: slow })
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    act(() => plus.finish('approved'))
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(release).toBeDefined())
    // Signed out meanwhile.
    await act(async () => { await plus.unlink() })
    await act(async () => release!())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Choose your Mousse ID' })).not.toBeInTheDocument()
  })
})

describe('Continue after a sign-in from Settings', () => {
  it('asks for a Mousse ID even when the app had not seen the new link yet', async () => {
    const plus = createFakePlus({ username: null, profileMs: 5 })
    const silent = { ...plus, onChanged: () => () => undefined }
    renderApp({ signedIn: true, plus: silent, routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    plus.finish('approved')
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }, { timeout: 4000 }))
    expect(await screen.findByRole('heading', { name: 'Choose your Mousse ID' })).toBeInTheDocument()
  })

  it('moves on once, however often Continue is pressed', async () => {
    const plus = createFakePlus({ profileMs: 20 })
    renderApp({ signedIn: true, plus, routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    act(() => plus.finish('approved'))
    const next = await screen.findByRole('button', { name: 'Continue' })
    fireEvent.click(next)
    fireEvent.click(next)
    fireEvent.click(next)
    // Back to Settings, once: Settings is still there, with Home under it.
    expect(await screen.findByTestId('account-card')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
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
    expect(within(badge).getByRole('presentation', { hidden: true })).toHaveAttribute('src', expect.stringMatching(/^https:\/\/api\.mousse\.work\//))
    expect(screen.queryByText('alex.morgan@example.com')).not.toBeInTheDocument()
    expect(screen.queryByTestId('account-email')).not.toBeInTheDocument()
  })

  it('shows neither the email nor the Mousse ID over Your computers until the profile is read', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    renderApp({ plus: { ...plus, profile: async (url) => { await held; return plus.profile!(url) } }, accounts: createFakeAccounts() })
    await screen.findByText('Your computers')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('account-email')).not.toBeInTheDocument()
    expect(screen.queryByTestId('account-badge')).not.toBeInTheDocument()
    await act(async () => release())
    expect(await screen.findByTestId('account-badge')).toHaveTextContent('alex')
    expect(screen.queryByTestId('account-email')).not.toBeInTheDocument()
  })

  it('shows the hidden email over Your computers once a profile read fails', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5 })
    renderApp({ plus: { ...plus, profile: async () => { throw Object.assign(new Error('offline'), { code: 'unreachable' }) } }, accounts: createFakeAccounts() })
    expect(await screen.findByTestId('account-email')).toHaveTextContent('al•••@e•••.com')
  })

  it('shows the hidden email over Your computers when Plus has no profiles yet', async () => {
    const plus = createFakePlus({ linked: true, profileMs: 5, profilesUnavailable: true })
    renderApp({ plus, accounts: createFakeAccounts() })
    expect(await screen.findByTestId('account-email')).toHaveTextContent('al•••@e•••.com')
    expect(screen.queryByTestId('account-badge')).not.toBeInTheDocument()
    expect(screen.queryByText('alex.morgan@example.com')).not.toBeInTheDocument()
  })
})
