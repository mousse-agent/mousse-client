import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LinkDownError } from '../../src/connection/types'
import { VoiceLearningError } from '../../src/connection/voiceLearning'
import { FakeMousseConnection, type FakeSession } from '../../src/ui/dev/fakeConnection'
import { FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { READ_ONLY_TEXT, STALE_TEXT } from '../../src/ui/hooks/useVoiceLearning'
import { resetVoicePrefs, setSpeechComputer } from '../../src/ui/lib/voicePrefs'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import { installMatchMedia, renderApp } from './helpers'

const GPT = { providerId: 'openai', modelId: 'gpt-5-mini' }

async function openLabs() {
  const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
  const labs = await screen.findByRole('region', { name: 'Labs' })
  const session = await waitFor(() => {
    const value = (connection as FakeMousseConnection).sessions.get('node-studio') as FakeSession | undefined
    expect(value).toBeTruthy()
    return value!
  })
  await within(labs).findByRole('radiogroup', { name: 'Voice Learning model' })
  return { labs, speech: session.speech }
}

const toggle = (labs: HTMLElement) => within(labs).getByRole('tablist', { name: 'Voice Learning' })
const isOn = (labs: HTMLElement) => within(toggle(labs)).getByRole('tab', { name: 'On' }).getAttribute('aria-selected') === 'true'
/** The change on its way was answered: the controls take taps again. */
const settled = (labs: HTMLElement) => waitFor(() => expect(within(toggle(labs)).getByRole('tab', { name: 'On' })).toBeEnabled())
const model = (labs: HTMLElement, name: RegExp) => within(within(labs).getByRole('radiogroup', { name: 'Voice Learning model' })).getByRole('radio', { name })

/** The app coming back on screen. */
function comeBack() {
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

describe('Voice Learning under Labs', () => {
  beforeEach(() => installMatchMedia())
  afterEach(() => {
    vi.restoreAllMocks()
    resetVoicePrefs()
  })

  it('says what is sent before a model is picked, and turns it on and picks a model on the computer', async () => {
    const { labs, speech } = await openLabs()
    expect(labs).toHaveTextContent('Once a day, messages you said in voice chat are sent as text to the model you choose. They can include sensitive things you said, and may travel over the internet. Typed messages, replies, audio and private threads are never sent.')
    expect(isOn(labs)).toBe(false)
    // With several computers, the one speech runs on, or the first.
    expect(within(labs).getByRole('radio', { name: /Studio Mac/ })).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(speech.voiceLearning).toMatchObject({ enabled: true, model: null, revision: 2 }))
    expect(speech.learningChanges).toEqual([{ revision: 1, change: { enabled: true } }])
    await settled(labs)
    expect(isOn(labs)).toBe(true)
    // On with no model is kept, and nothing runs until one is picked.
    expect(labs).toHaveTextContent('Choose a model')

    fireEvent.click(model(labs, /GPT-5 mini/))
    await waitFor(() => expect(speech.voiceLearning?.revision).toBe(3))
    await settled(labs)
    expect(model(labs, /GPT-5 mini/)).toHaveAttribute('aria-checked', 'true')
    expect(speech.learningChanges.at(-1)).toEqual({ revision: 2, change: { model: GPT } })
    expect(speech.voiceLearning).toMatchObject({ enabled: true, model: { ...GPT, label: 'GPT-5 mini' }, revision: 3 })
    expect(labs).not.toHaveTextContent('Choose a model')
  })

  it('shows a change made on the computer when the app comes back', async () => {
    const { labs, speech } = await openLabs()
    speech.voiceLearning = { ...speech.voiceLearning!, enabled: true, model: { ...GPT, label: 'GPT-5 mini' }, revision: 4 }
    comeBack()
    await waitFor(() => expect(isOn(labs)).toBe(true))
    expect(model(labs, /GPT-5 mini/)).toHaveAttribute('aria-checked', 'true')
  })

  it('drops an answer older than what it shows', async () => {
    const { labs, speech } = await openLabs()
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(speech.voiceLearning?.revision).toBe(2))
    await settled(labs)
    expect(isOn(labs)).toBe(true)
    // A read that comes back with an older revision (a late answer) changes nothing.
    speech.voiceLearning = { ...speech.voiceLearning!, enabled: false, revision: 1 }
    const read = vi.spyOn(speech, 'learning')
    comeBack()
    await waitFor(() => expect(read).toHaveBeenCalled())
    await act(async () => { await read.mock.results[0]!.value })
    expect(isOn(labs)).toBe(true)
  })

  it('takes a newer choice made elsewhere over its own stale change, and says so without trying again', async () => {
    const { labs, speech } = await openLabs()
    // Turned on and then off again on the computer since this phone read it.
    speech.voiceLearning = { ...speech.voiceLearning!, enabled: false, revision: 3 }
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    expect(await within(labs).findByRole('alert')).toHaveTextContent(STALE_TEXT)
    expect(isOn(labs)).toBe(false)
    expect(speech.learningChanges).toEqual([{ revision: 1, change: { enabled: true } }])
    expect(speech.voiceLearning).toMatchObject({ enabled: false, revision: 3 })

    // The next change goes at the revision it now shows.
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(speech.voiceLearning?.revision).toBe(4))
    await settled(labs)
    expect(isOn(labs)).toBe(true)
    expect(speech.learningChanges.at(-1)).toEqual({ revision: 3, change: { enabled: true } })
    expect(within(labs).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows the setting read-only when the computer does not let this phone change it', async () => {
    const { labs, speech } = await openLabs()
    speech.learningWritable = false
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    expect(await within(labs).findByText(READ_ONLY_TEXT)).toBeInTheDocument()
    expect(isOn(labs)).toBe(false)
    expect(within(toggle(labs)).getByRole('tab', { name: 'On' })).toBeDisabled()
    expect(model(labs, /GPT-5 mini/)).toBeDisabled()

    // Allowed again on the computer: the next read lets the phone change it.
    speech.learningWritable = true
    comeBack()
    await settled(labs)
    expect(within(labs).queryByText(READ_ONLY_TEXT)).not.toBeInTheDocument()
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(speech.voiceLearning).toMatchObject({ enabled: true, revision: 2 }))
  })

  it('stays read-only when a read started before the refusal comes back after it', async () => {
    const { labs, speech } = await openLabs()
    speech.learningWritable = false
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    const real = speech.learning.bind(speech)
    vi.spyOn(speech, 'learning').mockImplementationOnce(async () => { const state = await real(); await held; return state })
    comeBack()
    await waitFor(() => expect(speech.learning).toHaveBeenCalled())
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    expect(await within(labs).findByText(READ_ONLY_TEXT)).toBeInTheDocument()
    await act(async () => { answer(); await held })
    await act(async () => { await Promise.resolve() })
    expect(within(labs).getByText(READ_ONLY_TEXT)).toBeInTheDocument()
    expect(within(toggle(labs)).getByRole('tab', { name: 'On' })).toBeDisabled()
  })

  it('keeps the computer a change goes to when the computer speech runs on changes meanwhile', async () => {
    const { labs, speech } = await openLabs()
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    const real = speech.setLearning.bind(speech)
    vi.spyOn(speech, 'setLearning').mockImplementationOnce(async (revision, change) => { await held; return real(revision, change) })
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(within(labs).getByRole('radio', { name: /Travel laptop/ })).toBeDisabled())
    act(() => setSpeechComputer('node-laptop'))
    // Looked up afresh: a Labs drawn for another computer would be a new one.
    expect(within(screen.getByRole('region', { name: 'Labs' })).getByRole('radio', { name: /Studio Mac/ })).toHaveAttribute('aria-checked', 'true')
    answer()
    await waitFor(() => expect(speech.voiceLearning).toMatchObject({ enabled: true, revision: 2 }))
    // Once it is answered, Labs follows the computer speech runs on again.
    // (Labs is drawn anew for that computer, so it is looked up again.)
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Labs' })).getByRole('radio', { name: /Travel laptop/ })).toHaveAttribute('aria-checked', 'true'))
  })

  it('says a model the computer stopped offering is gone, and shows what it offers now', async () => {
    const { labs, speech } = await openLabs()
    // Removed on the computer since this phone read the list.
    speech.voiceLearning = { ...speech.voiceLearning!, models: speech.voiceLearning!.models.filter((row) => row.modelId !== GPT.modelId) }
    fireEvent.click(model(labs, /GPT-5 mini/))
    expect(await within(labs).findByRole('alert')).toHaveTextContent('The computer no longer offers that model.')
    await waitFor(() => expect(within(labs).queryByRole('radio', { name: /GPT-5 mini/ })).not.toBeInTheDocument())
    expect(speech.voiceLearning).toMatchObject({ model: null, revision: 1 })
  })

  it('says a change could not reach the computer, and drops that once it is reached again', async () => {
    const { labs, speech } = await openLabs()
    const down = vi.spyOn(speech, 'setLearning').mockRejectedValueOnce(new LinkDownError('Not connected'))
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    expect(await within(labs).findByRole('alert')).toHaveTextContent('Couldn’t reach the computer. Try again.')
    expect(isOn(labs)).toBe(false)
    expect(down).toHaveBeenCalledTimes(1)
    comeBack()
    await waitFor(() => expect(within(labs).queryByRole('alert')).not.toBeInTheDocument())
  })

  it('keeps the computer while a change is on its way', async () => {
    const { labs, speech } = await openLabs()
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    const real = speech.setLearning.bind(speech)
    vi.spyOn(speech, 'setLearning').mockImplementationOnce(async (revision, change) => { await held; return real(revision, change) })
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(within(labs).getByRole('radio', { name: /Travel laptop/ })).toBeDisabled())
    answer()
    await settled(labs)
    expect(within(labs).getByRole('radio', { name: /Travel laptop/ })).toBeEnabled()
    expect(speech.voiceLearning).toMatchObject({ enabled: true, revision: 2 })
  })

  it('shows no Voice Learning for an older computer among several, and keeps the choice of computer', async () => {
    vi.spyOn(FakeComputerSpeech.prototype, 'learning').mockRejectedValue(new VoiceLearningError('unsupported', 'Update Mousse on this computer to use Voice Learning.'))
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    const labs = await screen.findByRole('region', { name: 'Labs' })
    expect(await within(labs).findByText('Update Mousse on Studio Mac to use Voice Learning.')).toHaveAttribute('role', 'status')
    expect(within(labs).queryByRole('tablist', { name: 'Voice Learning' })).not.toBeInTheDocument()
    expect(labs).not.toHaveTextContent('Once a day')
    expect(within(labs).getByRole('radio', { name: /Travel laptop/ })).toBeEnabled()
  })

  it('keeps a chosen model the computer no longer offers, and nothing else in its place', async () => {
    const { labs, speech } = await openLabs()
    speech.voiceLearning = { ...speech.voiceLearning!, enabled: true, model: { providerId: 'gone', modelId: 'old-model', label: 'Old model' }, revision: 2 }
    comeBack()
    const gone = await waitFor(() => model(labs, /Old model/))
    expect(gone).toHaveAttribute('aria-checked', 'true')
    expect(gone).toBeDisabled()
    expect(gone).toHaveTextContent('Not available on the computer now.')
    expect(model(labs, /GPT-5 mini/)).toHaveAttribute('aria-checked', 'false')
  })

  it('shows no Voice Learning for a computer that keeps it for its owner’s own devices, and keeps the choice of computer', async () => {
    vi.spyOn(FakeComputerSpeech.prototype, 'learning').mockRejectedValue(new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.'))
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    const labs = await screen.findByRole('region', { name: 'Labs' })
    expect(await within(labs).findByText('Only the owner’s own devices can see Voice Learning on Studio Mac.')).toHaveAttribute('role', 'status')
    expect(within(labs).queryByRole('tablist', { name: 'Voice Learning' })).not.toBeInTheDocument()
    expect(labs).not.toHaveTextContent('Once a day')
    expect(within(labs).getByRole('radio', { name: /Travel laptop/ })).toBeEnabled()
  })

  it('forgets the setting when this phone loses access, shows nothing of a read from before, and shows it again when access is back', async () => {
    const { labs, speech } = await openLabs()
    const notOwner = new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.')
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    const real = speech.learning.bind(speech)
    const read = vi.spyOn(speech, 'learning')
      .mockImplementationOnce(async () => { const state = await real(); await held; return state })
      .mockRejectedValueOnce(notOwner)
    comeBack()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    comeBack()
    expect(await within(labs).findByText('Only the owner’s own devices can see Voice Learning on Studio Mac.')).toBeInTheDocument()
    expect(within(labs).queryByRole('tablist', { name: 'Voice Learning' })).not.toBeInTheDocument()
    expect(within(labs).queryByRole('radiogroup', { name: 'Voice Learning model' })).not.toBeInTheDocument()
    // The read from before the loss answers late: nothing of it shows.
    await act(async () => { answer(); await held })
    await act(async () => { await Promise.resolve() })
    expect(within(labs).queryByRole('tablist', { name: 'Voice Learning' })).not.toBeInTheDocument()
    expect(labs).not.toHaveTextContent('GPT-5 mini')
    // Made the owner's own device again: a new read shows it.
    comeBack()
    await within(labs).findByRole('tablist', { name: 'Voice Learning' })
    expect(within(labs).queryByText(/Only the owner’s own devices/)).not.toBeInTheDocument()
  })

  it('hides the setting when a change is refused because this phone is no longer the owner’s', async () => {
    const { labs, speech } = await openLabs()
    vi.spyOn(speech, 'setLearning').mockRejectedValueOnce(new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.'))
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    expect(await within(labs).findByText('Only the owner’s own devices can see Voice Learning on Studio Mac.')).toBeInTheDocument()
    expect(within(labs).queryByRole('tablist', { name: 'Voice Learning' })).not.toBeInTheDocument()
    expect(labs).not.toHaveTextContent('GPT-5 mini')
    expect(within(labs).queryByText(READ_ONLY_TEXT)).not.toBeInTheDocument()
  })

  it('shows nothing of a change answered after this phone lost access', async () => {
    const { labs, speech } = await openLabs()
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    const real = speech.setLearning.bind(speech)
    vi.spyOn(speech, 'setLearning').mockImplementationOnce(async (revision, change) => { const state = await real(revision, change); await held; return state })
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(speech.voiceLearning).toMatchObject({ enabled: true, revision: 2 }))
    vi.spyOn(speech, 'learning').mockRejectedValueOnce(new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.'))
    comeBack()
    expect(await within(labs).findByText('Only the owner’s own devices can see Voice Learning on Studio Mac.')).toBeInTheDocument()
    await act(async () => { answer(); await held })
    await act(async () => { await Promise.resolve() })
    expect(within(labs).queryByRole('tablist', { name: 'Voice Learning' })).not.toBeInTheDocument()
    expect(labs).not.toHaveTextContent('GPT-5 mini')
     // Allowed again by a computer whose count started over (another profile there): nothing kept from before hides it.
    speech.voiceLearning = { ...speech.voiceLearning!, enabled: false, model: null, revision: 1 }
    comeBack()
    await within(labs).findByRole('tablist', { name: 'Voice Learning' })
    expect(isOn(labs)).toBe(false)
  })

  it('takes changes again once access is back, even while a change from before the loss is still unanswered', async () => {
    const { labs, speech } = await openLabs()
    let answerOld!: () => void
    const heldOld = new Promise<void>((resolve) => { answerOld = resolve })
    let answerNew!: () => void
    const heldNew = new Promise<void>((resolve) => { answerNew = resolve })
    const real = speech.setLearning.bind(speech)
    const set = vi.spyOn(speech, 'setLearning')
      // The old change comes back refused, as a late answer would: if it counted, it would free the controls and say so.
      .mockImplementationOnce(async () => { await heldOld; throw new VoiceLearningError('stale', 'Voice Learning was changed on another device.') })
      .mockImplementationOnce(async (revision, change) => { await heldNew; return real(revision, change) })
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(set).toHaveBeenCalledTimes(1))
    vi.spyOn(speech, 'learning').mockRejectedValueOnce(new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.'))
    comeBack()
    await within(labs).findByText(/Only the owner’s own devices/)
    comeBack()
    await settled(labs)
    // A tap goes at once, without waiting for the change from before the loss.
    fireEvent.click(within(toggle(labs)).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(set).toHaveBeenCalledTimes(2))
    // The old one answers while the new one is still on its way: the new one still holds the controls.
    await act(async () => { answerOld(); await set.mock.results[0]!.value.catch(() => undefined) })
    expect(within(toggle(labs)).getByRole('tab', { name: 'On' })).toBeDisabled()
    expect(within(labs).queryByRole('alert')).not.toBeInTheDocument()
    await act(async () => { answerNew(); await set.mock.results[1]!.value })
    await settled(labs)
    expect(isOn(labs)).toBe(true)
    expect(speech.voiceLearning).toMatchObject({ enabled: true })
    expect(within(labs).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the setting hidden when a read from before the loss fails late', async () => {
    const { labs, speech } = await openLabs()
    let fail!: () => void
    const held = new Promise<void>((resolve) => { fail = resolve })
    vi.spyOn(speech, 'learning')
      .mockImplementationOnce(async () => { await held; throw new LinkDownError('Not connected') })
      .mockRejectedValueOnce(new VoiceLearningError('notOwner', 'Only the owner’s own devices can see Voice Learning on this computer.'))
    comeBack()
    comeBack()
    await within(labs).findByText(/Only the owner’s own devices/)
    await act(async () => { fail(); await held })
    await act(async () => { await Promise.resolve() })
    expect(within(labs).getByText(/Only the owner’s own devices/)).toBeInTheDocument()
    expect(within(labs).queryByRole('tablist', { name: 'Voice Learning' })).not.toBeInTheDocument()
    expect(within(labs).queryByText(/is offline/)).not.toBeInTheDocument()
  })

  it('has no Labs with only a computer too old for Voice Learning', async () => {
    vi.spyOn(FakeMousseConnection.prototype, 'listComputers').mockResolvedValue([
      { nodeId: 'node-studio', name: 'Studio Mac', kind: 'computer', online: true, enrolled: true, authority: true, lastSeenAt: Date.now() },
    ])
    vi.spyOn(FakeComputerSpeech.prototype, 'learning').mockRejectedValue(new VoiceLearningError('unsupported', 'Update Mousse on this computer to use Voice Learning.'))
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    await screen.findByRole('region', { name: 'Voice' })
    await waitFor(() => expect(FakeComputerSpeech.prototype.learning).toHaveBeenCalled())
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('region', { name: 'Labs' })).not.toBeInTheDocument()
  })
})

describe('Voice Learning when the computer goes offline', () => {
  beforeEach(() => {
    installMatchMedia()
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetVoicePrefs()
  })
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('says so once, keeps the last setting with its controls held, and takes changes again when it is back', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    const labs = await screen.findByRole('region', { name: 'Labs' })
    await within(labs).findByRole('radiogroup', { name: 'Voice Learning model' })
    const fake = connection as FakeMousseConnection
    act(() => fake.goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(within(labs).getByText('Studio Mac is offline.')).toBeInTheDocument()
    expect(within(toggle(labs)).getByRole('tab', { name: 'On' })).toBeDisabled()
    expect(within(labs).queryByRole('alert')).not.toBeInTheDocument()
    expect(model(labs, /GPT-5 mini/)).toBeInTheDocument()

    fake.comeBack('node-studio')
    await wait(120_000)
    await waitFor(() => expect(within(labs).queryByText('Studio Mac is offline.')).not.toBeInTheDocument())
    await settled(labs)
  })
})
