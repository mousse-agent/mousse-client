import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PlusSignInScreen } from '../../src/ui/screens/PlusSignInScreen'
import type { PlusLinkClient } from '../../src/plus/plusLink'
import type { PlusLinkStatus } from '../../src/net/engine/contract'

afterEach(cleanup)

function fakePlus(statuses: PlusLinkStatus[]) {
  const queue = [...statuses]
  const plus: PlusLinkClient & { [K in keyof PlusLinkClient]: ReturnType<typeof vi.fn> } = {
    start: vi.fn(async () => ({ userCode: 'ABCD-EFGH', verifyUrl: 'https://dash.mousse.work/link', expiresAt: 0, pollMs: 1 })),
    status: vi.fn(async () => queue.length > 1 ? queue.shift()! : queue[0]),
    cancel: vi.fn(async () => undefined),
  }
  return plus
}

describe('PlusSignInScreen', () => {
  it('signs in with email: opens the link page with the code in the fragment, then continues once approved', async () => {
    const plus = fakePlus([{ linked: false, pending: true }, { linked: true, pending: false, linkResult: 'approved' }])
    const openUrl = vi.fn(async () => undefined)
    const onSignedIn = vi.fn()
    render(<PlusSignInScreen plus={plus} onSignedIn={onSignedIn} onUseRelay={vi.fn()} openUrl={openUrl} />)
    const submit = screen.getByRole('button', { name: 'Continue with email' })
    expect(submit).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } })
    fireEvent.click(submit)
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith('https://dash.mousse.work/link#code=ABCD-EFGH&email=ada%40example.com'))
    expect(screen.getByText('Finish in your browser')).toBeInTheDocument()
    expect(screen.getByText('ABCD-EFGH')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use a self-hosted relay' })).not.toBeInTheDocument()
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))
  })

  it('signs in with Google and explains a declined link', async () => {
    const plus = fakePlus([{ linked: false, pending: false, linkResult: 'denied' }])
    const openUrl = vi.fn(async () => undefined)
    const onSignedIn = vi.fn()
    render(<PlusSignInScreen plus={plus} onSignedIn={onSignedIn} openUrl={openUrl} />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith('https://dash.mousse.work/link#code=ABCD-EFGH&provider=google'))
    expect(await screen.findByText('Sign-in was declined in the browser.')).toBeInTheDocument()
    expect(onSignedIn).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled()
  })

  it('cancels a link in progress', async () => {
    const plus = fakePlus([{ linked: false, pending: true }])
    render(<PlusSignInScreen plus={plus} onSignedIn={vi.fn()} openUrl={vi.fn(async () => undefined)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(plus.cancel).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument()
  })

  it('keeps the code on screen when the browser cannot open', async () => {
    const plus = fakePlus([{ linked: false, pending: true }])
    render(<PlusSignInScreen plus={plus} onSignedIn={vi.fn()} openUrl={vi.fn(async () => { throw new Error('No browser.') })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
    expect(await screen.findByText('The browser could not be opened. No browser.')).toBeInTheDocument()
    expect(screen.getByText('ABCD-EFGH')).toBeInTheDocument()
  })

  it('says plainly when this build has no Plus sign-in, and keeps the relay link working', () => {
    const onUseRelay = vi.fn()
    render(<PlusSignInScreen onSignedIn={vi.fn()} onUseRelay={onUseRelay} />)
    expect(screen.getByText('Mousse Plus sign-in isn’t in this version of the app yet. Use a self-hosted relay for now.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue with email' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Use a self-hosted relay' }))
    expect(onUseRelay).toHaveBeenCalled()
  })

  it('waits without a notice while the engine is asked whether it has Plus', () => {
    render(<PlusSignInScreen checking onSignedIn={vi.fn()} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled()
  })

  it('points the web build at the app', () => {
    render(<PlusSignInScreen unavailable="web" onSignedIn={vi.fn()} />)
    expect(screen.getByText('Mousse Plus sign-in is available in the Mousse app for Android and iOS.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use a self-hosted relay' })).not.toBeInTheDocument()
  })
})
