import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PlusSignInScreen } from '../../src/ui/screens/PlusSignInScreen'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { resetPlusAddressCache, setPlusAddress } from '../../src/plus/plusAddress'
import { installMatchMedia } from './helpers'
import type { PlusChangedEvent } from '../../src/net/engine/contract'

vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn(async () => undefined), close: vi.fn(async () => undefined) } }))

beforeEach(() => installMatchMedia())
afterEach(() => {
  cleanup()
  setPlusAddress('')
  resetPlusAddressCache()
})

function setup(options: Parameters<typeof createFakePlus>[0] = {}, props: Partial<Parameters<typeof PlusSignInScreen>[0]> = {}) {
  const plus = createFakePlus(options)
  const opened: string[] = []
  const onDone = vi.fn()
  const onBusy = vi.fn()
  const onPair = vi.fn()
  const closeBrowser = vi.fn(async () => undefined)
  render(
    <PlusSignInScreen
      api={plus}
      onDone={onDone}
      onBusy={onBusy}
      onPair={onPair}
      openBrowser={async (url) => void opened.push(url)}
      closeBrowser={closeBrowser}
      {...props}
    />,
  )
  return { plus, opened, onDone, onBusy, onPair, closeBrowser }
}

describe('PlusSignInScreen', () => {
  it('leads with Mousse Plus, offers pairing instead, and has no Mousse ID', () => {
    const { onPair } = setup()
    expect(screen.getByRole('heading', { name: 'Your computers, anywhere.' })).toBeInTheDocument()
    expect(screen.queryByText(/Mousse ID/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pair with a code instead' }))
    expect(onPair).toHaveBeenCalled()
  })

  it('opens the sign-in page in the browser and shows Linked to the email once approved', async () => {
    const { plus, opened, onDone, onBusy, closeBrowser } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
    expect(plus.calls).toEqual(['open https://api.mousse.work', 'linkStart'])
    expect(opened).toEqual(['https://dash.mousse.work/link/r/demo#v=demo'])
    expect(onBusy).toHaveBeenLastCalledWith(true)

    fireEvent.click(screen.getByRole('button', { name: 'Open the page again' }))
    await waitFor(() => expect(opened).toHaveLength(2))

    act(() => plus.finish('approved'))
    expect(await screen.findByRole('heading', { name: 'Linked to alex.morgan@example.com' })).toBeInTheDocument()
    expect(closeBrowser).toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onDone).toHaveBeenCalled()
  })

  it('signs in with the code from the page', async () => {
    const { plus } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Enter a code instead' }))
    const input = screen.getByLabelText('Code from the page')
    fireEvent.change(input, { target: { value: 'bcdf-ghj' } })
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    fireEvent.change(input, { target: { value: 'bcdf-ghjk' } })
    expect(input).toHaveValue('BCDF-GHJK')

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(plus.calls).toContain('linkCode BCDF-GHJK'))
    expect(await screen.findByRole('heading', { name: 'Linked to alex.morgan@example.com' })).toBeInTheDocument()
  })

  it('keeps waiting with a note when Plus refuses a code', async () => {
    const plus = createFakePlus()
    const emitted: Array<(e: PlusChangedEvent) => void> = []
    const api = { ...plus, onChanged: (listener: (e: PlusChangedEvent) => void) => { emitted.push(listener); return plus.onChanged(listener) } }
    render(<PlusSignInScreen api={api} onDone={vi.fn()} openBrowser={async () => undefined} closeBrowser={async () => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    act(() => { for (const listener of emitted) listener({ kind: 'link', state: 'code_rejected' }) })
    expect(await screen.findByText(/That code didn’t work/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
  })

  it('shows an expired sign-in with Start again, which starts a new one', async () => {
    const { plus, opened } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    act(() => plus.finish('expired'))
    expect(await screen.findByRole('heading', { name: 'Sign-in expired' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
    expect(plus.calls.filter((c) => c === 'linkStart')).toHaveLength(2)
    expect(opened).toHaveLength(2)
  })

  it('shows declined with Start again', async () => {
    const { plus } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    act(() => plus.finish('denied'))
    expect(await screen.findByRole('heading', { name: 'Sign-in declined' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start again' })).toBeInTheDocument()
  })

  it('says when Plus can’t be reached, with Try again', async () => {
    const { plus } = setup({ offline: true })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    expect(await screen.findByRole('heading', { name: 'Couldn’t start sign-in' })).toBeInTheDocument()
    expect(screen.getByText(/internet connection/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(plus.calls.filter((c) => c === 'linkStart')).toHaveLength(2))
  })

  it('cancels a sign-in and goes back to the first screen', async () => {
    const { plus, onBusy, closeBrowser } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Sign in with Mousse Plus' })).toBeInTheDocument()
    await waitFor(() => expect(plus.calls).toContain('linkCancel'))
    expect(closeBrowser).toHaveBeenCalled()
    expect(onBusy).toHaveBeenLastCalledWith(false)
  })

  it('shows the typed code for an older Plus with no return to the app', async () => {
    const { opened } = setup({ older: true })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    expect(await screen.findByRole('heading', { name: 'Your sign-in code' })).toBeInTheDocument()
    expect(screen.getByTestId('plus-user-code')).toHaveTextContent('BCDF-GHJK')
    expect(opened).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Copy code & open website' }))
    await waitFor(() => expect(opened).toEqual(['https://dash.mousse.work/link']))
  })

  it('says when the browser’s code did not reach the engine', async () => {
    const { plus } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    act(() => plus.returned({ accepted: false, error: 'no_link' }))
    expect(await screen.findByText('This sign-in has ended. Start again.')).toBeInTheDocument()
    // Past the codes a sign-in takes from the browser: the page's code is the way on.
    act(() => plus.returned({ accepted: false, error: 'code_dropped' }))
    expect(await screen.findByText(/Enter the code from the page instead/)).toBeInTheDocument()
  })

  it('resumes a sign-in still pending when the app restarts', () => {
    const plus = createFakePlus()
    render(
      <PlusSignInScreen
        api={plus}
        status={{ linked: false, fetchedAt: 0, link: { userCode: 'BCDF-GHJK', verifyUrl: 'https://dash.mousse.work/link', expiresAt: Math.floor(Date.now() / 1000) + 300, browserUrl: 'https://dash.mousse.work/link/r/h#v=x' } }}
        onDone={vi.fn()}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
    expect(plus.calls).toEqual([])
  })

  it('signs in to the address set in Advanced', async () => {
    const { plus } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    const field = await screen.findByLabelText('Mousse Plus address')
    fireEvent.change(field, { target: { value: 'http://plus.example.test' } })
    fireEvent.blur(field)
    expect(await screen.findByRole('alert')).toHaveTextContent('https://')
    fireEvent.change(field, { target: { value: 'https://plus.example.test/' } })
    fireEvent.blur(field)
    expect(field).toHaveValue('https://plus.example.test')
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await waitFor(() => expect(plus.calls[0]).toBe('open https://plus.example.test'))
  })

  it('opened from Settings, goes straight to the browser and Cancel leaves', async () => {
    const onClose = vi.fn()
    const { plus, opened } = setup({}, { autoStart: true, onClose, onPair: undefined })
    expect(screen.queryByRole('button', { name: 'Sign in with Mousse Plus' })).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
    expect(plus.calls.filter((c) => c === 'linkStart')).toHaveLength(1)
    expect(opened).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('a start cancelled on its way opens no browser, and a sign-in it made after all is cancelled', async () => {
    const plus = createFakePlus()
    let release!: () => void
    const opened: string[] = []
    const api = { ...plus, open: async (url: string) => { await new Promise<void>((resolve) => { release = resolve }); return plus.open(url) } }
    render(<PlusSignInScreen api={api} onDone={vi.fn()} openBrowser={async (url) => void opened.push(url)} closeBrowser={async () => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await act(async () => release())
    expect(plus.calls).not.toContain('linkStart')
    expect(opened).toEqual([])
    expect(screen.getByRole('button', { name: 'Sign in with Mousse Plus' })).toBeInTheDocument()

    // Cancelled while Plus was making the sign-in: it is cancelled again once made.
    let made!: () => void
    const late = { ...plus, linkStart: async () => { await new Promise<void>((resolve) => { made = resolve }); return plus.linkStart() } }
    cleanup()
    render(<PlusSignInScreen api={late} onDone={vi.fn()} openBrowser={async (url) => void opened.push(url)} closeBrowser={async () => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    const cancels = plus.calls.filter((c) => c === 'linkCancel').length
    await act(async () => made())
    await waitFor(() => expect(plus.calls.filter((c) => c === 'linkCancel').length).toBe(cancels + 1))
    expect(opened).toEqual([])
  })

  it('leaves the waiting screen when the sign-in was approved before it listened', async () => {
    const plus = createFakePlus()
    await plus.open('https://api.mousse.work')
    await plus.linkStart()
    const pending = await plus.status()
    // Approved while the app was starting, before the screen subscribed.
    plus.finish('approved')
    render(<PlusSignInScreen api={plus} status={pending} onDone={vi.fn()} openBrowser={async () => undefined} closeBrowser={async () => undefined} />)
    expect(await screen.findByRole('heading', { name: 'Linked to alex.morgan@example.com' })).toBeInTheDocument()
  })

  it('opened from Settings in StrictMode starts one sign-in and opens the browser once', async () => {
    const plus = createFakePlus()
    const opened: string[] = []
    render(<StrictMode><PlusSignInScreen api={plus} autoStart onClose={vi.fn()} onDone={vi.fn()} openBrowser={async (url) => void opened.push(url)} closeBrowser={async () => undefined} /></StrictMode>)
    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
    expect(plus.calls.filter((c) => c === 'linkStart')).toHaveLength(1)
    expect(opened).toHaveLength(1)
  })

  it('moves on when the status says linked, even with no event', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const plus = createFakePlus()
      const silent = { ...plus, onChanged: () => () => undefined }
      render(<PlusSignInScreen api={silent} onDone={vi.fn()} openBrowser={async () => undefined} closeBrowser={async () => undefined} />)
      fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
      await screen.findByRole('heading', { name: 'Finish in your browser' })
      plus.finish('approved')
      await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
      expect(await screen.findByRole('heading', { name: 'Linked to alex.morgan@example.com' })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a new start waits for an abandoned one to cancel its own sign-in first', async () => {
    const plus = createFakePlus()
    let release!: () => void
    let first = true
    const api = {
      ...plus,
      linkStart: async () => {
        if (first) {
          first = false
          await new Promise<void>((resolve) => { release = resolve })
        }
        return plus.linkStart()
      },
    }
    render(<PlusSignInScreen api={api} onDone={vi.fn()} openBrowser={async () => undefined} closeBrowser={async () => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse Plus' }))
    await act(async () => release())
    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
    const calls = plus.calls.filter((c) => c === 'linkStart' || c === 'linkCancel')
    // Cancel's own, then the abandoned start's sign-in, then the new one.
    expect(calls).toEqual(['linkCancel', 'linkStart', 'linkCancel', 'linkStart'])
    expect(await plus.status()).toMatchObject({ link: expect.anything() })
  })

  it('leaving the screen while a sign-in waits cancels it, but React’s development remount does not', async () => {
    const plus = createFakePlus()
    const { unmount } = render(<StrictMode><PlusSignInScreen api={plus} onDone={vi.fn()} openBrowser={async () => undefined} closeBrowser={async () => undefined} /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(plus.calls).not.toContain('linkCancel')
    unmount()
    await waitFor(() => expect(plus.calls).toContain('linkCancel'))
  })

  it('names its Plus URL on every call, so a switch meanwhile fails instead of acting on another URL', async () => {
    const plus = createFakePlus()
    const seen: Array<[string, string | undefined]> = []
    const api = {
      ...plus,
      linkStart: (url?: string) => { seen.push(['start', url]); return plus.linkStart(url) },
      linkCode: (code: string, url?: string) => { seen.push(['code', url]); return plus.linkCode(code, url) },
      linkCancel: (url?: string) => { seen.push(['cancel', url]); return plus.linkCancel(url) },
    }
    render(<PlusSignInScreen api={api} onDone={vi.fn()} openBrowser={async () => undefined} closeBrowser={async () => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse Plus' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    // A returned code switched the engine to another Plus URL: the code typed here no longer reaches it.
    await plus.open('https://plus.example.test')
    fireEvent.click(screen.getByRole('button', { name: 'Enter a code instead' }))
    fireEvent.change(screen.getByLabelText('Code from the page'), { target: { value: 'BCDFGHJK' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText(/switched to another address/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(seen.map(([call]) => call)).toEqual(['start', 'code', 'cancel']))
    expect(seen.every(([, url]) => url === 'https://api.mousse.work')).toBe(true)
  })
})
