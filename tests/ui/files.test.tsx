import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeFiles } from '../../src/ui/dev/fakeFiles'
import { NetError } from '../../src/net/errors'
import { installMatchMedia, renderApp } from './helpers'
import { resetReplyFiles } from '../../src/ui/lib/replyFiles'

beforeEach(() => {
  installMatchMedia()
  localStorage.clear()
})
afterEach(() => vi.restoreAllMocks())

const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }]
const heading = () => screen.getByRole('banner').querySelector('h1')?.textContent

describe('the files screen', () => {
  it('opens from the thread, walks into a folder and a file, and goes back a step at a time', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('button', { name: 'Files' }))

    const root = await screen.findByRole('list', { name: 'Files' })
    expect(within(root).getAllByRole('button').map((row) => row.textContent)).toEqual(['assets', 'src', 'package.json', 'README.md'])
    expect(heading()).toBe('Files')

    fireEvent.click(within(root).getByRole('button', { name: 'src' }))
    const src = await screen.findByRole('list', { name: 'src' })
    fireEvent.click(within(src).getByRole('button', { name: 'app.ts' }))
    const text = await screen.findByRole('region', { name: 'app.ts' })
    // Wrapped by default on a phone: a row a line, each with its number.
    expect([...text.querySelectorAll('.m-files__no')].map((no) => no.textContent)).toEqual(['1', '2', '3', '4'])
    expect(text.textContent).toContain("console.log('started')")
    // The bar names the file, with its folder under it.
    expect(heading()).toBe('app.ts')
    expect(screen.getByRole('banner').querySelector('p')?.textContent).toBe('src')

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('list', { name: 'src' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('list', { name: 'src' })).getByRole('button', { name: 'empty' }))
    expect(await screen.findByText('This folder is empty.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('list', { name: 'Files' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to panels' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to thread' }))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()

    const files = (connection as FakeMousseConnection).sessions.get('node-studio')!.files
    expect(files.calls.filter((call) => call.method === 'list').map((call) => [call.threadId, call.path])).toContainEqual(['t-redesign', 'src'])
  })

  it('shows a picture, and says why a file has no preview', async () => {
    renderApp({ signedIn: true, routes: [...THREAD, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign', panel: 'files', path: 'assets' }] })
    const assets = await screen.findByRole('list', { name: 'assets' })
    fireEvent.click(within(assets).getByRole('button', { name: 'logo.png' }))
    expect(await screen.findByRole('button', { name: 'Open picture logo.png' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'logo.png' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(within(await screen.findByRole('list', { name: 'assets' })).getByRole('button', { name: 'data.bin' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This file has no text preview.')
  })

  it('says why a folder could not be read and tries again', async () => {
    vi.spyOn(FakeFiles.prototype, 'list').mockRejectedValueOnce(new NetError('peer_offline'))
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('button', { name: 'Files' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The computer didn’t answer.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Files' })).toBeInTheDocument()
  })

  it('has no Files button when the computer does not offer its files', async () => {
    vi.spyOn(FakeFiles.prototype, 'supported').mockResolvedValue(false)
    renderApp({ signedIn: true, routes: THREAD })
    expect(await screen.findByRole('button', { name: 'Terminal' })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('button', { name: 'Files' })).not.toBeInTheDocument()
  })
})

describe('downloading a file from the files panel', () => {
  const FILE = (file: string) => [...THREAD, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign', panel: 'files' as const, ...(file.includes('/') ? { path: file.slice(0, file.lastIndexOf('/')) } : {}), file }]
  let shared: string[] = []
  beforeEach(() => {
    shared = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:download', revokeObjectURL: () => undefined }))
    // On the web the file is handed over as a download; in the app the share sheet offers it.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { shared.push(this.download) })
  })
  afterEach(() => {
    resetReplyFiles()
    vi.unstubAllGlobals()
  })

  it('has Download on a file’s screen, and none on a folder’s', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('button', { name: 'Files' }))
    await screen.findByRole('list', { name: 'Files' })
    expect(screen.queryByRole('button', { name: /^Download/ })).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('list', { name: 'Files' })).getByRole('button', { name: 'src' }))
    await screen.findByRole('list', { name: 'src' })
    expect(screen.queryByRole('button', { name: /^Download/ })).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('list', { name: 'src' })).getByRole('button', { name: 'app.ts' }))
    expect(await screen.findByRole('button', { name: 'Download app.ts' })).toBeInTheDocument()
  })

  it('downloads the whole file with its progress and a Cancel, then offers it to save or open', async () => {
    let release!: () => void
    const { connection } = renderApp({ signedIn: true, routes: FILE('README.md') })
    const download = await screen.findByRole('button', { name: 'Download README.md' })
    const files = (connection as FakeMousseConnection).sessions.get('node-studio')!.files
    files.beforePiece = () => new Promise((resolve) => { release = resolve })
    fireEvent.click(download)
    const bar = await screen.findByRole('progressbar', { name: 'Downloading README.md' })
    expect(Number(bar.getAttribute('aria-valuenow'))).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /^Cancel downloading README\.md, \d+%$/ })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/Downloading README\.md · \d+% · \d+ B of \d+ B/)
    files.beforePiece = undefined
    release()
    await waitFor(() => expect(shared).toEqual(['README.md']))
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(files.calls.filter((call) => call.method === 'download').map((call) => call.path)).toEqual(['README.md'])
    // Again: the file already on the phone is offered again, not fetched again.
    fireEvent.click(screen.getByRole('button', { name: 'Download README.md' }))
    await waitFor(() => expect(shared).toEqual(['README.md', 'README.md']))
    expect(files.calls.filter((call) => call.method === 'download')).toHaveLength(1)
  })

  it('stops a download on Cancel, and keeps nothing', async () => {
    let release!: () => void
    const { connection } = renderApp({ signedIn: true, routes: FILE('README.md') })
    const download = await screen.findByRole('button', { name: 'Download README.md' })
    const files = (connection as FakeMousseConnection).sessions.get('node-studio')!.files
    files.beforePiece = () => new Promise((resolve) => { release = resolve })
    fireEvent.click(download)
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel downloading README\.md/ }))
    release()
    expect(await screen.findByRole('button', { name: 'Download README.md' })).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(shared).toEqual([])
  })

  it('says plainly why a file can’t be downloaded', async () => {
    renderApp({ signedIn: true, routes: FILE('assets/data.bin') })
    fireEvent.click(await screen.findByRole('button', { name: 'Download data.bin' }))
    expect(await screen.findByText(/sends files of this kind to phones only as text, and data\.bin isn’t text/)).toBeInTheDocument()
    expect(shared).toEqual([])
  })

  it('says how large a file may be when it is too large, and keeps saying it in the bar, with no Retry', async () => {
    vi.spyOn(FakeFiles.prototype, 'download').mockRejectedValueOnce(new NetError('file_too_large', 'Preview exceeds 100MB limit'))
    renderApp({ signedIn: true, routes: FILE('assets/logo.png') })
    fireEvent.click(await screen.findByRole('button', { name: 'Download logo.png' }))
    // A second try can't change it: what to do instead stays where the download was, not in a toast that leaves.
    const note = await screen.findByText(/^logo\.png is larger than the 100 MB .* sends to phones\. Get it on Studio Mac\.$/)
    expect(note.closest('.m-files-bar-wrap')).not.toBeNull()
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('keeps the end of a preview clear of the bottom bar at the bar’s real height, as a note makes it taller', async () => {
    vi.spyOn(FakeFiles.prototype, 'download').mockRejectedValueOnce(new NetError('file_too_large', 'Preview exceeds 100MB limit'))
    let barHeight = 104
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('m-files-bar-wrap')) return DOMRect.fromRect({ x: 0, y: 0, width: 360, height: barHeight })
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
    })
    renderApp({ signedIn: true, routes: FILE('assets/logo.png') })
    const screenRoot = () => document.querySelector<HTMLElement>('.m-files')!
    await waitFor(() => expect(screenRoot().style.getPropertyValue('--m-files-bar-h')).toBe('104px'))
    barHeight = 184
    fireEvent.click(await screen.findByRole('button', { name: 'Download logo.png' }))
    await screen.findByText(/^logo\.png is larger than/)
    await waitFor(() => expect(screenRoot().style.getPropertyValue('--m-files-bar-h')).toBe('184px'))
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    expect(css).toMatch(/\.m-files__body\[data-bar\] > :last-child \{ padding-bottom: var\(--m-files-bar-h,/)
  })

  it('names the file a passing failure is about, and its Retry downloads that file', async () => {
    const download = vi.spyOn(FakeFiles.prototype, 'download').mockRejectedValueOnce(new NetError('computer_offline', 'Studio Mac is offline'))
    renderApp({ signedIn: true, routes: [...THREAD, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign', panel: 'files' as const }] })
    fireEvent.click(within(await screen.findByRole('list', { name: 'Files' })).getByRole('button', { name: 'README.md' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Download README.md' }))
    const toasts = await screen.findByRole('region', { name: 'Notifications' })
    expect(within(toasts).getByRole('alert')).toHaveTextContent('Couldn’t download README.md: Studio Mac is offline.')
    // Another file opened meanwhile: Retry still downloads the file its toast names.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(within(await screen.findByRole('list', { name: 'Files' })).getByRole('button', { name: 'package.json' }))
    await screen.findByRole('button', { name: 'Download package.json' })
    fireEvent.click(within(toasts).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(shared).toEqual(['README.md']))
    expect(download.mock.calls.map((call) => call[1])).toEqual(['README.md', 'README.md'])
  })
})
