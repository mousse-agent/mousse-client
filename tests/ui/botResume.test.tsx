// Coming back to a bot chat after the app was in the background (docs/connection.md): the chat stays on screen as it
// was, with no reload, no "Connecting…" screen and no banner while the link comes back quietly; a message sent
// meanwhile waits with a small mark and goes once, when the link is back.
import { beforeEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import type { ComputerSession } from '../../src/connection/types'
import { unreachable } from '../../src/connection/types'
import type { FakeBots } from '../../src/ui/dev/fakeBots'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())

type Closeable = ComputerSession & { close(message?: string, reason?: 'lost' | 'ended'): void; bots: FakeBots }

describe('bot chat across a background-resume', () => {
  it('keeps the chat on screen, queues a send while the link is down, and sends it once when it is back', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    const opened: Closeable[] = []
    let away = false
    const open = connection.openComputer.bind(connection)
    connection.openComputer = async (nodeId) => {
      if (away) throw unreachable(new Error('The computer stopped answering.'))
      const session = (await open(nodeId)) as Closeable
      opened.push(session)
      return session
    }
    const input = await screen.findByPlaceholderText('Message Juno')
    await waitFor(() => expect(document.querySelectorAll('.bot-msg').length).toBeGreaterThan(0))
    const transcript = document.querySelector('.bot-msg')!.parentElement!
    const shown = document.querySelectorAll('.bot-msg').length
    // The session the screen uses now is the last one opened (the app opened it before the test hooked in).
    const first = (connection as unknown as { lastSession: Closeable }).lastSession

    // The phone goes to the background and the link drops; on return the path is still waking up.
    away = true
    act(() => first.close('The relay closed the connection (code 1006).', 'lost'))

    // Nothing reloads: the same transcript stays, with no Connecting screen and no banner.
    expect(transcript.isConnected).toBe(true)
    expect(document.querySelectorAll('.bot-msg').length).toBe(shown)
    expect(screen.queryByText(/Connecting to/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Lost the connection/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(input.isConnected).toBe(true)

    // A message typed now waits in the outbox with a small mark.
    fireEvent.change(input, { target: { value: 'Sent while away' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect([...document.querySelectorAll('.bot-you-bubble')].map((bubble) => bubble.textContent)).toContain('Sent while away'))
    expect(screen.getByText('Waiting to send…')).toBeInTheDocument()

    // The link comes back on the next quiet attempt: the message goes, once, and the chat is the same one.
    away = false
    await waitFor(() => expect(opened.length).toBe(1), { timeout: 4_000 })
    await waitFor(() => expect(opened[0]!.bots.sent.map((entry) => entry.text)).toEqual(['Sent while away']), { timeout: 4_000 })
    await waitFor(() => expect(screen.queryByText('Waiting to send…')).not.toBeInTheDocument())
    expect(transcript.isConnected).toBe(true)
    expect([...document.querySelectorAll('.bot-you-bubble')].filter((bubble) => bubble.textContent === 'Sent while away')).toHaveLength(1)
    expect(screen.queryByText(/Lost the connection/)).not.toBeInTheDocument()
  })
})
