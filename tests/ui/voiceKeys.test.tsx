// API keys for online voice models, typed on the phone: where they go, that they stay nowhere here, and what they bring.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpeechError } from '../../src/connection/speech'
import { LinkDownError, type MousseConnection } from '../../src/connection/types'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { privateScreenForTests } from '../../src/ui/lib/privateScreen'
import { connectable, keyProblem, SPEECH_PROVIDERS } from '../../src/ui/settings/speechProviders'
import { installMatchMedia, renderApp, savedOnPhone } from './helpers'

const VOICE = [{ name: 'home' as const }, { name: 'settings' as const, page: 'voice' as const, nodeId: 'node-studio' }]
const LISTENING = [...VOICE, { name: 'settings' as const, page: 'models' as const, nodeId: 'node-studio', kind: 'dictation' as const }]
const KEY = 'sk-made-up-0123456789'

beforeEach(() => installMatchMedia())
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

const studio = (connection: MousseConnection): Promise<FakeComputerSpeech> => waitFor(() => {
  const speech = (connection as FakeMousseConnection).sessions.get('node-studio')?.speech
  if (!speech) throw new Error('not open yet')
  return speech as FakeComputerSpeech
})
const online = () => within(screen.getByRole('region', { name: 'Online models' }))

async function openSheet() {
  fireEvent.click(await screen.findByRole('button', { name: 'Add API key' }))
  return within(await screen.findByRole('dialog', { name: 'Add API key' }))
}

describe('API keys for online voice models', () => {
  it('gives the computer a key once, keeps it nowhere on the phone, and shows the provider', async () => {
    const secure: boolean[] = []
    const screenshots = privateScreenForTests((on) => secure.push(on))
    const { connection } = renderApp({ signedIn: true, routes: VOICE })
    const speech = await studio(connection)
    const sheet = await openSheet()
    expect(sheet.getByText('Kept on Studio Mac, for speech only')).toBeInTheDocument()
    expect(sheet.queryByLabelText(/API key$/)).not.toBeInTheDocument()
    fireEvent.click(sheet.getByRole('radio', { name: 'Deepgram' }))
    const box = sheet.getByLabelText('Deepgram API key')
    // Masked, and out of screenshots while it is there.
    expect(box).toHaveAttribute('type', 'password')
    expect(screenshots.holds()).toBe(1)
    expect(sheet.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.change(box, { target: { value: ` ${KEY} ` } })
    fireEvent.click(sheet.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Deepgram connected')).toBeInTheDocument()
    expect(speech.keys).toEqual([{ providerId: 'speech-deepgram', key: KEY, replace: false }])
    expect(online().getByRole('button', { name: 'Deepgram' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add API key' })).not.toBeInTheDocument())
    expect(screenshots.holds()).toBe(0)
    expect(secure.at(-1)).toBe(false)
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(savedOnPhone()).not.toContain(KEY)
  })

  it('forgets what was typed when another provider is picked, the sheet closes or the app is left', async () => {
    renderApp({ signedIn: true, routes: VOICE })
    let sheet = await openSheet()
    fireEvent.click(sheet.getByRole('radio', { name: 'Deepgram' }))
    fireEvent.change(sheet.getByLabelText('Deepgram API key'), { target: { value: KEY } })
    // A key for one is never sent to another.
    fireEvent.click(sheet.getByRole('radio', { name: 'xAI' }))
    expect(sheet.getByLabelText('xAI API key')).toHaveValue('')
    fireEvent.change(sheet.getByLabelText('xAI API key'), { target: { value: KEY } })
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(sheet.getByLabelText('xAI API key')).toHaveValue('')
    vi.restoreAllMocks()
    fireEvent.change(sheet.getByLabelText('xAI API key'), { target: { value: KEY } })
    fireEvent.click(sheet.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add API key' })).not.toBeInTheDocument())
    sheet = await openSheet()
    fireEvent.click(sheet.getByRole('radio', { name: 'xAI' }))
    expect(sheet.getByLabelText('xAI API key')).toHaveValue('')
  })

  it('says why a key was not saved, and keeps the sheet open', async () => {
    const { connection } = renderApp({ signedIn: true, routes: VOICE })
    const speech = await studio(connection)
    const sheet = await openSheet()
    fireEvent.click(sheet.getByRole('radio', { name: 'Mistral' }))
    const box = sheet.getByLabelText('Mistral API key')
    fireEvent.change(box, { target: { value: 'two words' } })
    fireEvent.click(sheet.getByRole('button', { name: 'Save' }))
    expect(sheet.getByRole('alert')).toHaveTextContent('An API key has no spaces or special letters.')
    expect(speech.keys).toEqual([])

    const refuse = vi.spyOn(speech, 'setKey').mockRejectedValueOnce(new SpeechError('failed', 'Could not update the speech key. Check that your keyring is unlocked and try again.')).mockRejectedValueOnce(new LinkDownError())
    fireEvent.change(box, { target: { value: KEY } })
    expect(sheet.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(sheet.getByRole('button', { name: 'Save' }))
    expect(await sheet.findByText(/Check that your keyring is unlocked/)).toBeInTheDocument()
    fireEvent.click(sheet.getByRole('button', { name: 'Save' }))
    expect(await sheet.findByText('The computer isn’t connected. Try again in a moment.')).toBeInTheDocument()
    expect(refuse).toHaveBeenCalledTimes(2)
  })

  it('replaces a key, and disconnects a provider only on a second tap that says what uses it', async () => {
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: VOICE })
    const speech = await studio(connection)
    speech.selections.dictation = { source: 'provider', providerId: 'speech-groq', modelId: 'whisper-large-v3', label: 'Groq · Whisper Large v3' }
    fireEvent.click(await screen.findByRole('button', { name: 'Groq' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Replace key' }))
    const sheet = within(await screen.findByRole('dialog', { name: 'New Groq key' }))
    fireEvent.change(sheet.getByLabelText('Groq API key'), { target: { value: KEY } })
    fireEvent.click(sheet.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Groq key replaced', undefined, { timeout: 3_000 })).toBeInTheDocument()
    expect(speech.keys).toEqual([{ providerId: 'speech-groq', key: KEY, replace: true }])
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New Groq key' })).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Groq' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Disconnect' }))
    expect(online().getByText('Listening uses it')).toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    expect(online().queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Groq' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Disconnect' }))
    fireEvent.click(online().getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(online().queryByText('Groq')).not.toBeInTheDocument(), { timeout: 3_000 })
    expect(speech.keys.at(-1)).toEqual({ providerId: 'speech-groq', key: null, replace: false })
  })

  it('adds a key from the list of models too, only for providers that can do it, and opens its models', async () => {
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: LISTENING })
    await studio(connection)
    const sheet = await openSheet()
    // Inworld only speaks; Groq has its key.
    expect(sheet.queryByRole('radio', { name: 'Inworld' })).not.toBeInTheDocument()
    expect(sheet.queryByRole('radio', { name: 'Groq' })).not.toBeInTheDocument()
    fireEvent.click(sheet.getByRole('radio', { name: 'OpenAI' }))
    fireEvent.change(sheet.getByLabelText('OpenAI API key'), { target: { value: KEY } })
    fireEvent.click(sheet.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('radio', { name: 'OpenAI, 2' }, { timeout: 3_000 })).toBeChecked()
    expect(screen.getByText('Your voice goes to OpenAI')).toBeInTheDocument()
    // Connecting one picks nothing by itself.
    expect(screen.getByRole('button', { name: 'Use Whisper 1' })).toBeInTheDocument()
  })

  it('names a provider set up under Providers without changing it, and offers no keys where the computer takes none', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByRole('button', { name: /^Voice/ }))
    const speech = await studio(connection)
    speech.online = [{ id: 'openai', label: 'OpenAI', use: 'both' }]
    fireEvent.click(await screen.findByRole('button', { name: /^Studio Mac/ }))
    expect(await screen.findByText('From Providers')).toBeInTheDocument()
    expect(online().queryByRole('button', { name: /OpenAI/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    // An older computer, or one that does not allow it.
    vi.spyOn(speech, 'connections').mockRejectedValue(new SpeechError('failed', 'Unknown method'))
    fireEvent.click(await screen.findByRole('button', { name: /^Studio Mac/ }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Online models' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: /^Listening/ })).toBeInTheDocument()
  })
})

describe('which providers can be connected', () => {
  it('leaves out those with a key, and those that can’t do what is asked for', () => {
    const own = [{ id: 'speech-groq', label: 'Groq', use: 'both' as const, own: true }]
    expect(connectable(own).map(({ id }) => id)).toEqual(SPEECH_PROVIDERS.map(({ id }) => id).filter((id) => id !== 'speech-groq'))
    expect(connectable([], 'readAloud').some(({ use }) => use === 'listen')).toBe(false)
    // One set up under Providers can still get a key of its own for speech.
    expect(connectable([{ id: 'openai', label: 'OpenAI', use: 'both' }], 'dictation').some(({ id }) => id === 'speech-openai')).toBe(true)
  })

  it('refuses what can’t be a key before it is sent', () => {
    expect(keyProblem('  ')).toBe('Paste the key first.')
    expect(keyProblem('a b')).toMatch(/no spaces/)
    expect(keyProblem('x'.repeat(8193))).toMatch(/too long/)
    expect(keyProblem(` ${KEY}\n`)).toBeUndefined()
  })
})
