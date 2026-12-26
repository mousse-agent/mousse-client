// The screens of a computer whose owner lets this person only read, or nothing (the demo's Studio Mac, `access`).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())

it('reads a thread without anything to write with, and says why', async () => {
  renderApp({ signedIn: true, access: 'read', routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
  expect(await screen.findByText('Good. Do the settings the same way.')).toBeInTheDocument()
  expect(screen.getByText('The owner lets you read on this computer. Ask them for Full.')).toBeInTheDocument()
  expect(screen.queryByLabelText('Message')).toBeNull()
  expect(screen.queryByRole('button', { name: /Send|Stop|Thread settings/ })).toBeNull()
  // What a message carries: a picture and a file to fetch, an applet that runs.
  expect(screen.getByRole('button', { name: /Get tablet.png/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Get widths.md, 4 KB/ })).toBeInTheDocument()
  expect(within(screen.getByTestId('applet')).getByText('Widths by device')).toBeInTheDocument()
})

it('starts no thread on it, and offers no thread menu', async () => {
  renderApp({ signedIn: true, access: 'read' })
  const row = await screen.findByText('Landing page copy')
  fireEvent.contextMenu(row)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(screen.queryByRole('menuitem')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'New thread' }))
  // The other computer, which is offline, is the one left to pick.
  expect(await screen.findByText(/^Travel laptop is offline/)).toBeInTheDocument()
  expect(screen.queryByText('Studio Mac')).toBeNull()
})

it('says in a thread that is open whose choice Off was', async () => {
  renderApp({ signedIn: true, access: 'off', routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-landing' }] })
  expect(await screen.findByText('The owner doesn’t let you in on this computer. Ask them for access.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
})

it('shows a computer that is off with why, and nothing of it', async () => {
  renderApp({ signedIn: true, access: 'off' })
  await waitFor(() => expect(screen.getByText('Studio Mac: The owner doesn’t let you in on this computer. Ask them for access.')).toBeInTheDocument())
  expect(screen.queryByText('Landing page copy')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
})
