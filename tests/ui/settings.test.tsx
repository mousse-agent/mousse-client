import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { FAKE_ID_ORIGIN } from '../../src/ui/dev/fakeConnection'
import { interruptByVoice, setInterruptByVoice, setSpeechComputer, speechComputer } from '../../src/ui/lib/voicePrefs'
import { sendModeWhileReplying, setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp } from './helpers'

describe('settings', () => {
  beforeEach(() => installMatchMedia())

  it('shows the Mousse ID, device usage and the Mousse ID server, with no plan', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    expect(screen.getByText('demo@mousse.dev')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('device-usage')).toHaveTextContent('4 of 5 devices'))
    expect(screen.queryByText(/plan|upgrade|pricing|plus/i)).not.toBeInTheDocument()

    // Advanced is a closed fold at the end of the page, like the desktop's settings pages.
    const advanced = screen.getByRole('button', { name: 'Advanced' })
    expect(advanced).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Mousse ID server')).not.toBeInTheDocument()
    fireEvent.click(advanced)
    expect(advanced).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Mousse ID server')).toBeInTheDocument()
    expect(screen.getByText(FAKE_ID_ORIGIN)).toBeInTheDocument()
  })

  it('groups the page under headings, with the theme and accent under Colors', () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    for (const name of ['Account', 'Devices', 'Appearance', 'About']) expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
    const colors = screen.getByRole('region', { name: 'Appearance' })
    expect(within(colors).getByRole('tablist', { name: 'Theme' })).toBeInTheDocument()
    const accents = within(colors).getByRole('radiogroup', { name: 'Accent' })
    fireEvent.click(within(accents).getByRole('radio', { name: 'Teal' }))
    expect(within(accents).getByRole('radio', { name: 'Teal' })).toHaveAttribute('aria-checked', 'true')
  })

  it('keeps Interrupt by voice under Voice, off by default, and remembers the choice', () => {
    setInterruptByVoice(false)
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const voice = screen.getByRole('region', { name: 'Voice' })
    const control = within(voice).getByRole('tablist', { name: 'Interrupt by voice' })
    expect(within(control).getByRole('tab', { name: 'Off' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(within(control).getByRole('tab', { name: 'On' }))
    expect(within(control).getByRole('tab', { name: 'On' })).toHaveAttribute('aria-selected', 'true')
    expect(interruptByVoice()).toBe(true)
    setInterruptByVoice(false)
  })

  it('picks the computer for speech under Voice from the paired computers, the thread\'s computer by default, and remembers it', async () => {
    setSpeechComputer(null)
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const voice = screen.getByRole('region', { name: 'Voice' })
    const group = await within(voice).findByRole('radiogroup', { name: 'Speech runs on' })
    expect(within(group).getByRole('radio', { name: /Thread’s computer/ })).toHaveAttribute('aria-checked', 'true')
    // Only computers this phone can open: not phones, not computers it was not added to.
    expect(within(group).getByRole('radio', { name: /Studio Mac/ })).toBeInTheDocument()
    expect(within(group).queryByRole('radio', { name: /Linux workstation/ })).not.toBeInTheDocument()

    fireEvent.click(within(group).getByRole('radio', { name: /Studio Mac/ }))
    expect(within(group).getByRole('radio', { name: /Studio Mac/ })).toHaveAttribute('aria-checked', 'true')
    expect(speechComputer()).toBe('node-studio')
    setSpeechComputer(null)
  })

  it('shows a removed speech computer as the thread\'s computer', async () => {
    setSpeechComputer('node-gone')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const group = await within(screen.getByRole('region', { name: 'Voice' })).findByRole('radiogroup', { name: 'Speech runs on' })
    expect(within(group).getByRole('radio', { name: /Thread’s computer/ })).toHaveAttribute('aria-checked', 'true')
    setSpeechComputer(null)
  })

  it('keeps where messages go while the agent replies under Messages, Queue by default, and remembers the choice', () => {
    setSendModeWhileReplying('queue')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const messages = screen.getByRole('region', { name: 'Messages' })
    const control = within(messages).getByRole('tablist', { name: 'While the agent replies, send messages to' })
    expect(within(control).getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(within(control).getByRole('tab', { name: 'Steer' }))
    expect(within(control).getByRole('tab', { name: 'Steer' })).toHaveAttribute('aria-selected', 'true')
    expect(sendModeWhileReplying()).toBe('steer')
    // Kept on the phone for every thread, across restarts.
    expect(localStorage.getItem('mousse.composer.sendMode.v1')).toBe('steer')
    fireEvent.click(within(control).getByRole('tab', { name: 'Queue' }))
    expect(sendModeWhileReplying()).toBe('queue')
    expect(localStorage.getItem('mousse.composer.sendMode.v1')).toBeNull()
  })

  it('handles a Mousse ID without an email', async () => {
    renderApp({ signedIn: true, email: null, routes: [{ name: 'home' }, { name: 'settings' }] })

    expect(screen.getByText('Signed in, no email on file')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('device-usage')).toHaveTextContent('of 5 devices'))
  })
})
