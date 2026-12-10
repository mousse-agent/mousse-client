import { describe, expect, it, vi } from 'vitest'
import { SpeechError, type ComputerSpeech, type LocalModelState, type SpeechChoice, type SpeechLocalModel } from '../../src/connection/speech'
import { FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { downloadingText, firstDictationModel } from '../../src/ui/speech/firstModel'

/** A computer from before `speech.options` named its recommended model, with no provider model and these local ones. */
function olderComputer(models: Array<[id: string, state: LocalModelState['status']]>) {
  const local: SpeechLocalModel[] = models.map(([id, status]) => ({
    id, label: id, description: '', parameters: '', license: '', homepage: '', bytes: 100,
    state: status === 'downloading' ? { status, receivedBytes: 0, totalBytes: 100 } : status === 'error' ? { status, message: 'x' } : { status },
  }))
  const speech = {
    options: vi.fn(async () => ({ kind: 'dictation' as const, selection: null, providers: [], local })),
    choose: vi.fn(async (_kind: string, choice: SpeechChoice) => ({ source: 'local' as const, modelId: choice.modelId, label: choice.modelId })),
    download: vi.fn(async (): Promise<LocalModelState> => ({ status: 'downloaded' })),
  }
  return { speech, computer: speech as unknown as ComputerSpeech, local }
}

describe('first dictation model on the computer', () => {
  it('uses the recommended model at once when it is already downloaded there', async () => {
    const speech = new FakeComputerSpeech(1)
    speech.providers.dictation.length = 0
    speech.states['parakeet-tdt-110m'] = { status: 'downloaded' }
    const download = vi.spyOn(speech, 'download')
    const onDownloading = vi.fn()
    const picked = await firstDictationModel(speech, await speech.options('dictation'), { onDownloading })
    expect(picked).toMatchObject({ source: 'local', modelId: 'parakeet-tdt-110m' })
    expect(download).not.toHaveBeenCalled()
    expect(onDownloading).not.toHaveBeenCalled()
  })

  it('gives up, so the chooser opens, when the computer refuses the choice or the download fails', async () => {
    const speech = new FakeComputerSpeech(1)
    vi.spyOn(speech, 'choose').mockRejectedValueOnce(new SpeechError('invalid', 'That model is no longer offered by the providers on this computer.'))
    expect(await firstDictationModel(speech, await speech.options('dictation'))).toBeNull()

    speech.providers.dictation.length = 0
    vi.spyOn(speech, 'download').mockResolvedValueOnce({ status: 'error', message: 'Disk full' })
    expect(await firstDictationModel(speech, await speech.options('dictation'))).toBeNull()
    expect(speech.selections.dictation).toBeNull()
  })

  it('throws, so the phone can dictate instead, when the computer answers that it cannot dictate', async () => {
    const speech = new FakeComputerSpeech(1)
    vi.spyOn(speech, 'choose').mockRejectedValueOnce(new SpeechError('no_host', 'No computer runs speech right now.'))
    await expect(firstDictationModel(speech, await speech.options('dictation'))).rejects.toMatchObject({ code: 'no_host' })
  })

  it('keeps a model chosen on the computer while the first-use download ran', async () => {
    const speech = new FakeComputerSpeech(1)
    speech.providers.dictation.length = 0
    const chosenThere = { source: 'local' as const, modelId: 'moonshine-base', label: 'Moonshine Base' }
    const picked = await firstDictationModel(speech, await speech.options('dictation'), {
      // While Parakeet downloads, a model is picked on the desktop.
      onDownloading: (_label, state) => { if (state.status === 'downloading' && state.receivedBytes > 0) speech.selections.dictation = chosenThere },
    })
    expect(picked).toEqual(chosenThere)
    expect(speech.selections.dictation).toEqual(chosenThere)
    expect(speech.states['parakeet-tdt-110m']).toEqual({ status: 'downloaded' })
  })

  it('stops waiting for a download it did not start, without cancelling it on the computer', async () => {
    const speech = new FakeComputerSpeech(1)
    speech.providers.dictation.length = 0
    // Started in the desktop's Settings before the phone looked.
    speech.states['parakeet-tdt-110m'] = { status: 'downloading', receivedBytes: 10, totalBytes: 100 }
    const download = vi.spyOn(speech, 'download')
    const controller = new AbortController()
    const picking = firstDictationModel(speech, await speech.options('dictation'), { signal: controller.signal })
    controller.abort()
    expect(await picking).toBeNull()
    expect(download).toHaveBeenCalledTimes(1)
    expect(download.mock.calls[0][2]).not.toHaveProperty('signal')
    await vi.waitFor(() => expect(speech.states['parakeet-tdt-110m']).toEqual({ status: 'downloaded' }))
    expect(speech.selections.dictation).toBeNull()
  })

  it("uses the desktop's recommended model, else one already downloaded, on a computer that names none", async () => {
    const installed = olderComputer([['moonshine-tiny', 'not-downloaded'], ['parakeet-unified-en-0.6b', 'downloaded']])
    expect(await firstDictationModel(installed.computer, { providers: [], local: installed.local })).toMatchObject({ modelId: 'parakeet-unified-en-0.6b' })
    expect(installed.speech.download).not.toHaveBeenCalled()

    // As the desktop does on first use, the recommended model is downloaded when it is not there yet.
    const missing = olderComputer([['moonshine-tiny', 'downloaded'], ['parakeet-unified-en-0.6b', 'not-downloaded']])
    expect(await firstDictationModel(missing.computer, { providers: [], local: missing.local })).toMatchObject({ modelId: 'parakeet-unified-en-0.6b' })
    expect(missing.speech.download).toHaveBeenCalledWith('dictation', 'parakeet-unified-en-0.6b', expect.anything())

    const unlisted = olderComputer([['moonshine-base', 'not-downloaded'], ['moonshine-tiny', 'downloaded']])
    expect(await firstDictationModel(unlisted.computer, { providers: [], local: unlisted.local })).toMatchObject({ modelId: 'moonshine-tiny' })
    expect(unlisted.speech.download).not.toHaveBeenCalled()

    const nothing = olderComputer([['moonshine-base', 'not-downloaded']])
    expect(await firstDictationModel(nothing.computer, { providers: [], local: nothing.local })).toBeNull()
    expect(nothing.speech.choose).not.toHaveBeenCalled()
  })

  it('says what downloads and how far', () => {
    expect(downloadingText('Parakeet', { status: 'downloading', receivedBytes: 42, totalBytes: 100 })).toBe('42% · Downloading Parakeet on the computer')
    expect(downloadingText('Parakeet', { status: 'downloading', receivedBytes: 100, totalBytes: 100 })).toBe('99% · Downloading Parakeet on the computer')
    expect(downloadingText('Parakeet', { status: 'downloading', receivedBytes: 0, totalBytes: 0 })).toBe('Downloading Parakeet on the computer')
  })

  it('gives up when the list after the download comes from a computer that does not have the model', async () => {
    const { speech, computer, local } = olderComputer([['parakeet-unified-en-0.6b', 'not-downloaded']])
    speech.options.mockResolvedValueOnce({ kind: 'dictation', selection: null, providers: [], local: [] })
    expect(await firstDictationModel(computer, { providers: [], local })).toBeNull()
    expect(speech.download).toHaveBeenCalled()
    expect(speech.choose).not.toHaveBeenCalled()
  })
})
