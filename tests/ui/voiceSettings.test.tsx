// Settings › Voice and the pages under it: which computer speech runs on, its voice, speed and language, and its models.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpeechError, type ComputerSpeech, type LocalModelState, type SpeechOptions } from '../../src/connection/speech'
import { LinkDownError, type MousseConnection } from '../../src/connection/types'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { resetVoicePrefs, setSpeechComputer, setVoiceValues, speechComputer, voicePill, voiceValues } from '../../src/ui/lib/voicePrefs'
import { modelLanguages, voiceMouse, voiceName } from '../../src/ui/settings/speechNames'
import { SpeechSetup } from '../../src/ui/settings/speechSetup'
import { readAloud } from '../../src/ui/speech/readAloud'
import { resetBackgroundVoice, type PillAccess } from '../../src/ui/speech/backgroundVoice'
import { installMatchMedia, renderApp } from './helpers'

const VOICE = [{ name: 'home' as const }, { name: 'settings' as const }, { name: 'settings' as const, page: 'voice' as const }]
const models = (kind: 'dictation' | 'readAloud') => [...VOICE, { name: 'settings' as const, page: 'models' as const, nodeId: 'node-studio', kind }]

beforeEach(() => {
  installMatchMedia()
  resetVoicePrefs()
})
afterEach(() => {
  setSpeechComputer(null)
  resetVoicePrefs()
  resetBackgroundVoice()
  vi.restoreAllMocks()
})

/** Studio Mac's speech, once the app opened it. */
async function studio(connection: MousseConnection): Promise<FakeComputerSpeech> {
  return waitFor(() => {
    const speech = (connection as FakeMousseConnection).sessions.get('node-studio')?.speech
    if (!speech) throw new Error('not open yet')
    return speech
  })
}

describe('Settings › Voice', () => {
  it('runs on the thread’s computer until one is picked, offers only computers this phone can open, and remembers it', async () => {
    renderApp({ signedIn: true, speechSet: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Voice Thread’s computer' }))

    // Each computer says what it listens and speaks with.
    expect(await screen.findByRole('button', { name: 'Studio Mac Parakeet · Kokoro' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Travel laptop Offline' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Runs on Thread’s computer' }))
    const menu = screen.getByRole('menu', { name: 'Runs on' })
    expect(within(menu).getByRole('menuitemradio', { name: 'Thread’s computer' })).toBeChecked()
    expect(within(menu).queryByRole('menuitemradio', { name: /Linux workstation|Pixel/ })).not.toBeInTheDocument()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Studio Mac' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(speechComputer()).toBe('node-studio')

    // Now the page is that computer's.
    expect(await screen.findByRole('button', { name: 'Voice: Heart' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Listening Parakeet Unified English' })).toBeInTheDocument()
    expect(screen.queryByText('Models on each computer')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Voice Studio Mac' })).toBeInTheDocument()
  })

  it('shows a removed speech computer as the thread’s computer', async () => {
    setSpeechComputer('node-gone')
    renderApp({ signedIn: true, routes: VOICE })
    expect(await screen.findByRole('button', { name: 'Runs on Thread’s computer' })).toBeInTheDocument()
  })

  it('has no Interrupt by voice choice, even with one saved by an older app, since speaking over a reply always pauses it', async () => {
    localStorage.setItem('mousse.voice.interruptByVoice', '1')
    renderApp({ signedIn: true, routes: VOICE })
    await screen.findByRole('button', { name: /^Runs on/ })
    expect(screen.queryByText('Interrupt by voice')).not.toBeInTheDocument()
    localStorage.removeItem('mousse.voice.interruptByVoice')
  })

  it('changes the voice, speed and language on the computer', async () => {
    setSpeechComputer('node-studio')
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: VOICE })
    const speech = await studio(connection)
    fireEvent.click(await screen.findByRole('button', { name: 'Voice: Heart' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Voice' })).getByRole('menuitemradio', { name: /^Puck/ }))
    // Shown at once, then the computer has it.
    expect(screen.getByRole('button', { name: 'Voice: Puck' })).toBeInTheDocument()
    await waitFor(() => expect(speech.voices['kokoro-82m']).toBe('am_puck'))

    fireEvent.click(screen.getByRole('button', { name: 'Speed 1×' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: '1.5×' }))
    expect(screen.getByRole('button', { name: 'Speed 1.5×' })).toBeInTheDocument()
    await waitFor(() => expect(speech.speed).toBe(1.5))
    // This phone never asked for a speed of its own by voice, so it keeps following the computer's.
    expect(voiceValues().speed).toBeUndefined()

    // Only a model that takes a language has the row.
    expect(screen.queryByRole('button', { name: /^Language/ })).not.toBeInTheDocument()
    speech.states['whisper-small'] = { status: 'downloaded' }
    fireEvent.click(screen.getByRole('button', { name: /^Listening/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use Whisper Small' }))
    await screen.findByRole('button', { name: 'Whisper Small, in use' })
    await waitFor(() => expect(speech.selections.dictation?.modelId).toBe('whisper-small'))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Language Auto' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'French' }))
    await waitFor(() => expect(speech.language).toBe('fr'))
    expect(await screen.findByRole('button', { name: 'Language French' })).toBeInTheDocument()
  })

  it('listens in another language of a model that comes per language, downloaded first, and keeps the one picked last', async () => {
    setSpeechComputer('node-studio')
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: VOICE })
    const speech = await studio(connection)
    speech.states['tinyasr-en'] = { status: 'downloaded' }
    speech.selections.dictation = { source: 'local', modelId: 'tinyasr-en', label: 'TinyASR English' }
    const ends = new Map<string, () => void>()
    vi.spyOn(speech, 'download').mockImplementation((_kind, id) => new Promise((resolve) => ends.set(id, () => resolve((speech.states[id] = { status: 'downloaded' })))))
    fireEvent.click(await screen.findByRole('button', { name: /^Listening/ }))
    await screen.findByRole('button', { name: 'TinyASR, in use' })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Listening TinyASR' })).toBeInTheDocument()

    const pick = (language: string, now: RegExp) => {
      fireEvent.click(screen.getByRole('button', { name: now }))
      const sheet = within(screen.getByRole('dialog', { name: 'Language' }))
      fireEvent.change(sheet.getByRole('searchbox'), { target: { value: language.slice(0, 4) } })
      fireEvent.click(sheet.getByRole('button', { name: language }))
    }
    pick('Hindi', /^Language English/)
    pick('Tamil', /^Language Hindi 0%/)
    await act(async () => ends.get('tinyasr-ta')!())
    await waitFor(() => expect(speech.selections.dictation?.modelId).toBe('tinyasr-ta'))
    await act(async () => ends.get('tinyasr-hi')!())
    expect(await screen.findByRole('button', { name: 'Language Tamil' })).toBeInTheDocument()
    expect(speech.selections.dictation?.modelId).toBe('tinyasr-ta')
  })

  it('uses a language picked while the computer already downloads it', async () => {
    setSpeechComputer('node-studio')
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: VOICE })
    const speech = await studio(connection)
    speech.states['tinyasr-en'] = { status: 'downloaded' }
    speech.states['tinyasr-hi'] = { status: 'downloading', receivedBytes: 17, totalBytes: 34 }
    speech.selections.dictation = { source: 'local', modelId: 'tinyasr-en', label: 'TinyASR English' }
    let end!: () => void
    const download = vi.spyOn(speech, 'download').mockImplementation((_kind, id) => new Promise((resolve) => { end = () => resolve((speech.states[id] = { status: 'downloaded' })) }))
    fireEvent.click(await screen.findByRole('button', { name: /^Listening/ }))
    await screen.findByRole('button', { name: 'TinyASR, in use' })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Language Hindi 50%' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Language' })).getByRole('button', { name: 'Hindi' }))
    await act(async () => end())
    expect(await screen.findByRole('button', { name: 'Language Hindi' })).toBeInTheDocument()
    expect(speech.selections.dictation?.modelId).toBe('tinyasr-hi')
    expect(download).toHaveBeenCalledTimes(1)
  })

  it('finds a language among the models, and a tap downloads that one', async () => {
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: models('dictation') })
    const speech = await studio(connection)
    const download = vi.spyOn(speech, 'download')
    expect(await screen.findByRole('button', { name: 'Download TinyASR' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tamil' } })
    fireEvent.click(screen.getByRole('button', { name: 'Download TinyASR Tamil' }))
    expect(download.mock.calls[0]!.slice(0, 2)).toEqual(['dictation', 'tinyasr-ta'])
  })

  it('moves a speed asked for by voice on this phone along with the computer’s, or a change here would do nothing', async () => {
    setSpeechComputer('node-studio')
    setVoiceValues({ speed: 2 })
    renderApp({ signedIn: true, speechSet: true, routes: VOICE })
    fireEvent.click(await screen.findByRole('button', { name: 'Speed 2×' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: '1.25×' }))
    expect(voiceValues().speed).toBe(1.25)
    expect(await screen.findByRole('button', { name: 'Speed 1.25×' })).toBeInTheDocument()
  })

  it('reads a sample in the voice, and stops it when the page is left', async () => {
    setSpeechComputer('node-studio')
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: VOICE })
    const speech = await studio(connection)
    fireEvent.click(await screen.findByRole('button', { name: 'Play a sample' }))
    expect(await screen.findByRole('button', { name: 'Stop the sample' })).toBeInTheDocument()
    await waitFor(() => expect(speech.spoken).toEqual(['Hi, I’m Heart. This is how I read your replies.']))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(readAloud.get().activeKey).toBeNull())
  })

  it('offers to pick a voice on a computer that never had one, which opens its models', async () => {
    setSpeechComputer('node-studio')
    renderApp({ signedIn: true, routes: VOICE })
    fireEvent.click(await screen.findByRole('button', { name: /Pick a voice/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Speaking' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Download Kokoro 82M' })).toBeInTheDocument()
  })

  it('says in the computer’s words why it has no voice to offer', async () => {
    setSpeechComputer('node-studio')
    vi.spyOn(FakeComputerSpeech.prototype, 'options').mockRejectedValue(new SpeechError('unsupported', 'Update Mousse on this computer to use voice from your phone.'))
    renderApp({ signedIn: true, routes: VOICE })
    expect(await screen.findByText('Update Mousse on this computer to use voice from your phone.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Runs on Studio Mac' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Listening/ })).not.toBeInTheDocument()
  })

  it('turns voice chat’s floating pill on and off, asking Android when it is not allowed yet', async () => {
    let access: PillAccess = { supported: true, allowed: false, restricted: true }
    const allowPill = vi.fn(async () => access)
    const openAppInfo = vi.fn(async () => access)
    resetBackgroundVoice({ prepare: async () => undefined, show: async () => true, hide: () => undefined, pillAccess: async () => access, allowPill, openAppInfo, onAction: () => undefined })
    renderApp({ signedIn: true, routes: VOICE })

    // The switch settles once the page knows the computers.
    await screen.findByRole('button', { name: /^Runs on/ })
    const pill = await screen.findByRole('switch', { name: 'Floating pill' })
    // Android has not allowed it, so it is off; coming back without allowing it leaves it off.
    expect(pill).not.toBeChecked()
    fireEvent.click(pill)
    await waitFor(() => expect(allowPill).toHaveBeenCalledTimes(1))
    // It says how to unlock the switch, in the same sheet as before the first voice chat.
    const help = await screen.findByRole('dialog', { name: 'Android has not allowed the pill' })
    expect(within(help).getByText(/Allow restricted settings/)).toBeInTheDocument()
    expect(pill).not.toBeChecked()
    access = { supported: true, allowed: true, restricted: true }
    fireEvent.click(within(help).getByRole('button', { name: 'Open App info' }))
    await waitFor(() => expect(pill).toBeChecked())
    expect(openAppInfo).toHaveBeenCalledTimes(1)
    expect(allowPill).toHaveBeenCalledTimes(1)

    fireEvent.click(pill)
    expect(pill).not.toBeChecked()
    expect(voicePill()).toBe(false)
  })

  it('has no floating pill where the phone cannot show one', async () => {
    renderApp({ signedIn: true, routes: VOICE })
    await screen.findByRole('button', { name: /^Runs on/ })
    expect(screen.queryByText('Floating pill')).not.toBeInTheDocument()
  })
})

describe('a computer’s models', () => {
  it('uses the first model it downloads by itself, and only gets the next one', async () => {
    const { connection } = renderApp({ signedIn: true, routes: models('dictation') })
    const speech = await studio(connection)
    expect(await screen.findByText('Recommended')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Download Parakeet TDT 110M' }))
    expect(screen.getByRole('progressbar', { name: 'Downloading Parakeet TDT 110M' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Parakeet TDT 110M, in use' })).toBeInTheDocument()
    await waitFor(() => expect(speech.selections.dictation?.modelId).toBe('parakeet-tdt-110m'))

    fireEvent.click(screen.getByRole('button', { name: 'Download Moonshine Base' }))
    expect(await screen.findByRole('button', { name: 'Use Moonshine Base' })).toBeInTheDocument()
    expect(speech.selections.dictation?.modelId).toBe('parakeet-tdt-110m')
  })

  it('stops a download, and deletes a model only on a second tap', async () => {
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: models('dictation') })
    const speech = await studio(connection)
    fireEvent.click(await screen.findByRole('button', { name: 'Download Whisper Base' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel downloading Whisper Base' }))
    expect(await screen.findByRole('button', { name: 'Download Whisper Base' })).toBeInTheDocument()
    expect(speech.states['whisper-base']).toEqual({ status: 'not-downloaded' })
    // Asked for here, so it is no failure.
    expect(screen.queryByText(/cancelled/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Moonshine Base' }))
    // A tap elsewhere takes the question back.
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    expect(speech.states['moonshine-base']).toEqual({ status: 'downloaded' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Moonshine Base' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('button', { name: 'Download Moonshine Base' })).toBeInTheDocument()
    await waitFor(() => expect(speech.states['moonshine-base']).toEqual({ status: 'not-downloaded' }))
    // The one in use can't be deleted from under it.
    expect(screen.queryByRole('button', { name: 'Delete Parakeet Unified English' })).not.toBeInTheDocument()
  })

  it('keeps online models apart and says where words go before one is picked; search looks through all', async () => {
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: models('dictation') })
    const speech = await studio(connection)
    fireEvent.click(await screen.findByRole('radio', { name: 'Groq, 2' }))
    expect(screen.getByText('Your voice goes to Groq')).toBeInTheDocument()
    expect(screen.queryByText('Moonshine Base')).not.toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: 'whisper' } })
    const list = within(screen.getByRole('region', { name: 'Models' }))
    expect(list.getAllByRole('listitem').map((row) => row.querySelector('.s-model__name')?.textContent)).toEqual(['Whisper Large v3 Turbo', 'Whisper Large v3', 'Whisper Small', 'Whisper Base'])
    // Out of its list, an online model still says who gets the words.
    expect(list.getAllByText('Voice goes to Groq')).toHaveLength(2)
    fireEvent.click(list.getByRole('button', { name: 'Sort by size' }))
    fireEvent.click(list.getByRole('button', { name: 'Sort by size' }))
    expect(list.getAllByRole('listitem')[0]).toHaveTextContent('Whisper Small')
    fireEvent.click(list.getByRole('button', { name: 'Use Whisper Large v3 Turbo' }))
    await waitFor(() => expect(speech.selections.dictation).toMatchObject({ source: 'provider', providerId: 'speech-groq' }))
  })

  it('says when the computer does not take a model, and shows the one still in use', async () => {
    const { connection } = renderApp({ signedIn: true, speechSet: true, routes: models('dictation') })
    const speech = await studio(connection)
    await screen.findByRole('button', { name: 'Parakeet Unified English, in use' })
    speech.choose = async () => { throw new SpeechError('unavailable', 'Moonshine Base is not downloaded on this computer yet.') }
    fireEvent.click(screen.getByRole('button', { name: 'Use Moonshine Base' }))
    expect(await screen.findByText('Moonshine Base is not downloaded on this computer yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Parakeet Unified English, in use' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Use Moonshine Base' })).toBeInTheDocument()
  })
})

describe('the setup behind the pages', () => {
  const options = (state: LocalModelState, more: Partial<SpeechOptions> = {}): SpeechOptions =>
    ({ kind: 'dictation', selection: null, providers: [], local: [{ id: 'm', label: 'M', description: 'English', parameters: '', license: '', homepage: '', bytes: 100, state }], ...more })

  /** A computer whose answers the test gives: `state` is what it says of its one model. */
  function computer() {
    const now: { state: LocalModelState } = { state: { status: 'not-downloaded' } }
    const speech = {
      options: vi.fn(async (kind) => ({ ...options(now.state), kind })),
      choose: vi.fn(async (_kind, choice) => ({ ...choice, label: 'M' })),
      download: vi.fn<ComputerSpeech['download']>(),
    } satisfies Partial<ComputerSpeech>
    return { now, speech, setup: new SpeechSetup(speech as unknown as ComputerSpeech) }
  }

  it('stays with a download through a link that drops, starts it again when it stopped with the link, and then uses it', async () => {
    vi.useFakeTimers()
    try {
      const { now, speech, setup } = computer()
      await setup.read()
      speech.download
        .mockRejectedValueOnce(new LinkDownError())
        .mockImplementationOnce(async () => { now.state = { status: 'downloaded' }; return now.state })
      setup.download('dictation', setup.get().dictation!.local[0]!)
      await vi.advanceTimersByTimeAsync(1_000)
      // Still shown as on its way: nobody stopped it.
      expect(setup.get().downloads.has('m')).toBe(true)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(speech.download).toHaveBeenCalledTimes(2)
      expect(setup.get().downloads.size).toBe(0)
      expect(speech.choose).toHaveBeenCalledWith('dictation', { source: 'local', modelId: 'm' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('follows a download someone else started, and does not start it again when they stop it', async () => {
    vi.useFakeTimers()
    try {
      const { now, speech, setup } = computer()
      now.state = { status: 'downloading', receivedBytes: 40, totalBytes: 100 }
      speech.download.mockRejectedValueOnce(new LinkDownError())
      await setup.read()
      expect(setup.get().downloads.get('m')).toBe(0.4)
      now.state = { status: 'not-downloaded' }
      await vi.advanceTimersByTimeAsync(3_000)
      expect(speech.download).toHaveBeenCalledTimes(1)
      expect(setup.get().downloads.size).toBe(0)
      expect(speech.choose).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a change made here over an older answer that comes after it', async () => {
    const { speech, setup } = computer()
    await setup.read()
    let late!: (value: SpeechOptions) => void
    speech.options.mockImplementationOnce(() => new Promise((resolve) => { late = resolve }) as never)
    const reading = setup.read()
    speech.options.mockResolvedValue({ ...options({ status: 'downloaded' }), selection: { source: 'local', modelId: 'm', label: 'M' } })
    await setup.choose('dictation', { source: 'local', modelId: 'm' }, 'M')
    await act(async () => late(options({ status: 'downloaded' })))
    await reading
    expect(setup.get().dictation?.selection?.modelId).toBe('m')
  })
})

describe('names', () => {
  it('reads a voice’s name from its label or its id, and gives each a mouse of its own', () => {
    expect(voiceName({ id: 'af_heart' })).toEqual({ name: 'Heart', detail: 'American, female' })
    expect(voiceName({ id: 'x1', label: 'Zoey, American female' })).toEqual({ name: 'Zoey', detail: 'American female' })
    expect(voiceName({ id: 'alloy' })).toEqual({ name: 'Alloy' })
    expect(voiceName({ id: 'NbpkqMVS3CJeq2j8' }, 1)).toEqual({ name: 'Voice 2' })
    expect(voiceMouse('af_heart')).toMatchObject({ colour: 'pink', eyes: 'heart' })
    expect(voiceMouse('alloy')).toEqual(voiceMouse('alloy'))
  })

  it('reads how many languages a model knows from its description', () => {
    expect(modelLanguages('99 languages')).toEqual({ text: '99', count: 99 })
    expect(modelLanguages('25 European languages')).toEqual({ text: '25', count: 25 })
    expect(modelLanguages('English, fastest')).toEqual({ text: 'EN', count: 1 })
    expect(modelLanguages('French voices')).toEqual({ text: 'FR', count: 1 })
    expect(modelLanguages('')).toEqual({ text: '', count: 0 })
  })
})
