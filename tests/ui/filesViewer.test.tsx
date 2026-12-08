import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { resetReplyFiles } from '../../src/ui/lib/replyFiles'
import { installMatchMedia, renderApp } from './helpers'

const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }]
const AT = (file?: string, folder?: string) => [...THREAD, {
  name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign', panel: 'files' as const,
  ...(folder ?? (file?.includes('/') ? file.slice(0, file.lastIndexOf('/')) : undefined) ? { path: folder ?? file!.slice(0, file!.lastIndexOf('/')) } : {}),
  ...(file ? { file } : {}),
}]
const heading = () => document.querySelector('.m-files .m-topbar h1, .m-files h1')?.textContent
const bar = () => screen.getByRole('toolbar')
const pill = (name: RegExp | string) => within(bar()).getByRole('button', { name })

/** Every Blob the page made an address for, with its type. */
let blobs: Blob[] = []
beforeEach(() => {
  installMatchMedia()
  localStorage.clear()
  blobs = []
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: (blob: Blob) => { blobs.push(blob); return `blob:file-${blobs.length}` },
    revokeObjectURL: () => undefined,
  }))
})
afterEach(() => {
  resetReplyFiles()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the file screen’s bottom bar', () => {
  it('keeps the title bar to Back, the name and the path, and puts Download on the bottom bar', async () => {
    renderApp({ signedIn: true, routes: AT('src/app.ts') })
    await screen.findByRole('region', { name: 'app.ts' })
    expect(within(bar()).getByRole('button', { name: 'Download app.ts' })).toBeInTheDocument()
    expect(within(screen.getAllByRole('banner').at(-1)!).queryByRole('button', { name: /Download/ })).not.toBeInTheDocument()
  })

  it('has no bottom bar on a folder', async () => {
    renderApp({ signedIn: true, routes: AT(undefined, 'src') })
    await screen.findByRole('list', { name: 'src' })
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })
})

describe('holding a file in a folder', () => {
  it('offers Download and Copy path for a file, and nothing for a folder; a tap still opens', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', Object.assign(navigator, { clipboard: { writeText } }))
    const shared: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { shared.push(this.download) })
    renderApp({ signedIn: true, routes: AT(undefined, '') })
    const list = await screen.findByRole('list', { name: 'Files' })

    // A folder: nothing to offer.
    fireEvent.contextMenu(within(list).getByRole('button', { name: 'src' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.contextMenu(within(list).getByRole('button', { name: 'package.json' }))
    const menu = await screen.findByRole('menu', { name: 'package.json actions' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.querySelector('.m-option__title')?.textContent)).toEqual(['Download', 'Copy path'])
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Copy path/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('package.json'))
    expect(await screen.findByText('Copied package.json')).toBeInTheDocument()

    fireEvent.contextMenu(within(list).getByRole('button', { name: 'README.md' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'README.md actions' })).getByRole('menuitem', { name: /Download/ }))
    await waitFor(() => expect(shared).toEqual(['README.md']))
    // Still on the folder, and a plain tap opens the file.
    expect(screen.getByRole('list', { name: 'Files' })).toBeInTheDocument()
    fireEvent.click(within(list).getByRole('button', { name: 'package.json' }))
    expect(await screen.findByRole('region', { name: 'package.json' })).toBeInTheDocument()
  })
})
