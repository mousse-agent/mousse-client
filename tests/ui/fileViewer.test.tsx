import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { HandedFileRef } from '../../src/connection/handedFiles'
import { FileViewerHost } from '../../src/ui/components/FileViewer'
import { closeOpenedFile, SHOWN_PDF_BYTES, SHOWN_TEXT_BYTES, shownKindOf } from '../../src/ui/lib/openedFile'
import { openTypeOf, resetReplyFiles } from '../../src/ui/lib/replyFiles'
import { closeTopLayer } from '../../src/ui/state/backLayers'
import { RouterProvider } from '../../src/ui/state/router'
import { ReplyFiles, forgetReplyFileStates } from '../../src/ui/timeline/ReplyFiles'
import { ThreadPicturesContext, type ThreadPictureSource } from '../../src/ui/timeline/replyImageSources'
import { installMatchMedia } from './helpers'

let clicked: string[] = []
let blobs: Map<string, Blob>
beforeEach(() => {
  installMatchMedia()
  clicked = []
  blobs = new Map()
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: (blob: Blob) => { const url = `blob:file-${blobs.size}`; blobs.set(url, blob); return url },
    revokeObjectURL: () => undefined,
  }))
  vi.stubGlobal('fetch', async (url: string) => {
    const blob = blobs.get(url)!
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.readAsArrayBuffer(blob)
    })
    return { ok: true, arrayBuffer: async () => bytes }
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download) })
})
afterEach(() => {
  act(closeOpenedFile)
  cleanup()
  resetReplyFiles()
  forgetReplyFileStates()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A reply's card for a file holding `content`, tapped. */
async function tap(name: string, content: string) {
  const file: HandedFileRef = { id: `hf_${name}`, name, size: content.length, type: 'other' }
  const source: ThreadPictureSource = {
    prefix: 'node\nthread\n',
    computer: 'Desk',
    // As the computer answers: it names the type of pictures and PDFs only.
    handedFile: async (_messageId, _file, sink) => {
      await sink({ offset: 0, size: content.length, data: btoa(content), bytes: content.length, mimeType: 'application/octet-stream' })
      return { size: content.length, mimeType: 'application/octet-stream' }
    },
  }
  render(
    <RouterProvider>
      <ThreadPicturesContext.Provider value={source}><ReplyFiles files={[file]} messageId="m1" /></ThreadPicturesContext.Provider>
      <FileViewerHost />
    </RouterProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Get ${name}`) }))
  await screen.findByRole('button', { name: `Open ${name}` })
}

describe('which files the app shows itself', () => {
  it.each([
    ['plan.md', 'markdown'], ['main.kt', 'text'], ['run.log', 'text'], ['data.csv', 'text'], ['Dockerfile', 'text'], ['mark.svg', 'svg'],
    ['report.pdf', 'pdf'], ['shot.png', 'image'], ['clip.mp4', 'video'], ['note.mp3', 'audio'],
    ['app.apk', undefined], ['logs.zip', undefined], ['sheet.xlsx', undefined], ['film.mkv', undefined], ['what.bin', undefined],
    // A page needs its scripts: the browser opens it.
    ['report.html', undefined],
  ])('%s: %s', (name, kind) => {
    expect(shownKindOf(name, { size: 10, mimeType: openTypeOf(name) })).toBe(kind)
  })

  it('leaves files too large to draw here to the phone', () => {
    expect(shownKindOf('run.log', { size: SHOWN_TEXT_BYTES + 1, mimeType: 'text/plain' })).toBeUndefined()
    expect(shownKindOf('scan.pdf', { size: SHOWN_PDF_BYTES + 1, mimeType: 'application/pdf' })).toBeUndefined()
  })
})

describe('an attached file open in the app', () => {
  it('shows Markdown rendered, or its source, and Back closes it', async () => {
    await tap('plan.md', '# The plan\n\nTen steps.')
    const viewer = screen.getByRole('dialog', { name: 'plan.md' })
    expect(await screen.findByRole('heading', { name: 'The plan' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Source' }))
    expect(viewer).toHaveTextContent('# The plan')
    expect(clicked).toEqual([])
    act(() => { closeTopLayer() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says so when a file named as text is not text, and still offers the file', async () => {
    await tap('core.txt', 'ab\0cd')
    expect(await screen.findByRole('alert')).toHaveTextContent('Mousse can’t show this file.')
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    await waitFor(() => expect(clicked).toEqual(['core.txt']))
  })

  it('hands a file it can’t show straight to the phone', async () => {
    await tap('logs.zip', 'PK')
    await waitFor(() => expect(clicked).toEqual(['logs.zip']))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
