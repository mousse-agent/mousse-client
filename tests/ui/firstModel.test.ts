import { describe, expect, it, vi } from 'vitest'
import { SpeechError } from '../../src/connection/speech'
import { FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import { downloadingText, firstDictationModel } from '../../src/ui/speech/firstModel'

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

  it('says what downloads and how far', () => {
    expect(downloadingText('Parakeet', { status: 'downloading', receivedBytes: 42, totalBytes: 100 })).toBe('42% · Downloading Parakeet on the computer')
    expect(downloadingText('Parakeet', { status: 'downloading', receivedBytes: 100, totalBytes: 100 })).toBe('99% · Downloading Parakeet on the computer')
    expect(downloadingText('Parakeet', { status: 'downloading', receivedBytes: 0, totalBytes: 0 })).toBe('Downloading Parakeet on the computer')
  })
})
