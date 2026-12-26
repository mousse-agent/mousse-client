// A computer's owner gives this phone to somebody else, or takes it back: nothing the last person wrote there waits in a
// message box for the next one. A change of level for the same person keeps the words (accessLowered.test.tsx).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccessListener } from '../../src/connection/types'
import { resetSendingDrafts } from '../../src/ui/components/Composer'
import { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { resetOutgoing } from '../../src/ui/lib/outgoingMessages'
import { loadDraft, saveDraft } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp } from './helpers'

const THREAD = { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }
const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }

beforeEach(() => {
  localStorage.clear()
  installMatchMedia()
  resetOutgoing()
})
afterEach(() => {
  delete phone.onComputerAccessChange
  vi.restoreAllMocks()
  resetSendingDrafts()
})

/** The app, and the owner's hand on whose the phone is on Studio Mac. */
function open(routes: NonNullable<Parameters<typeof renderApp>[0]>['routes'] = [{ name: 'home' }, THREAD]) {
  let tell!: AccessListener
  phone.onComputerAccessChange = (listener: AccessListener) => { tell = listener; return () => undefined }
  const { connection } = renderApp({ signedIn: true, routes })
  const end = (handedOver: boolean) => act(async () => {
    tell('node-studio', 'ended', handedOver ? { handedOver: true } : undefined)
    tell('node-studio', 'available')
  })
  return { connection: connection as FakeMousseConnection, handOver: () => end(true), sameHolder: () => end(false), tell: (...args: Parameters<AccessListener>) => tell(...args) }
}

/** What the last person left saved in message boxes: Studio's threads, its new thread and its bot, and elsewhere. */
function leaveDrafts() {
  for (const key of ['node-studio.t-voices', 'node-studio.new', 'bot:bot-inbox', 'node-laptop.t1', 'bot:elsewhere']) {
    saveDraft(key, `words in ${key}`)
    localStorage.setItem(`mousse.composer.sending.${key}`, '1')
    localStorage.setItem(`mousse.composer.skill.${key}`, JSON.stringify({ id: 's', name: 'skill' }))
    localStorage.setItem(`mousse.composer.botTags.${key}`, '[]')
    localStorage.setItem(`mousse.composer.unsent.${key}`, JSON.stringify([{ key: 'k', text: `held in ${key}`, process: 'killed' }]))
  }
}
const kept = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).filter((key) => key.startsWith('mousse.composer.')).sort()

it('drops what the last person left saved for that computer, its bots’ too; another computer’s and other bots’ stay', async () => {
  const { handOver } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  // Studio's lists, with its bots, have been read.
  await waitFor(() => expect(localStorage.getItem('mousse.lists.v2::node-studio')).not.toBeNull())
  leaveDrafts()
  await handOver()
  expect(kept()).toEqual(['bot:elsewhere', 'node-laptop.t1'].flatMap((key) =>
    ['botTags', 'draft', 'sending', 'skill', 'unsent'].map((kind) => `mousse.composer.${kind}.${key}`)).sort())
})

it('drops the draft of a bot read live once a removal took the computer’s lists, when the phone is paired again by somebody else', async () => {
  const { tell } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  // Nothing was saved before: Studio's bots were read live.
  await waitFor(() => expect(localStorage.getItem('mousse.lists.v2::node-studio')).not.toBeNull())
  saveDraft('bot:bot-inbox', 'The owner’s note to the bot')
  saveDraft('bot:elsewhere', 'Another computer’s bot')
  await act(async () => tell('node-studio', 'ended'))
  await act(async () => tell('node-studio', 'ended', { handedOver: true }))
  expect(loadDraft('bot:bot-inbox')).toBe('')
  expect(loadDraft('bot:elsewhere')).toBe('Another computer’s bot')
})

it('keeps them all for a change of level of the same person', async () => {
  const { sameHolder } = open([{ name: 'home' }])
  await screen.findAllByText('Studio Mac')
  leaveDrafts()
  const before = kept()
  await sameHolder()
  expect(kept()).toEqual(before)
  expect(loadDraft('node-studio.t-voices')).toBe('words in node-studio.t-voices')
})

it('empties the message box on screen', async () => {
  const { handOver } = open()
  const field = await screen.findByLabelText('Message')
  await waitFor(() => expect(field).not.toBeDisabled())
  fireEvent.change(field, { target: { value: 'The owner’s half-written note' } })
  await handOver()
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  expect(loadDraft('node-studio.t-voices')).toBe('')
})
