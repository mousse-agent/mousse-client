import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { resolveFilePath } from '../../src/ui/screens/FilesPanel'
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

describe('the file viewer', () => {
  it('renders a Markdown file as the transcript does, or shows its source, and keeps the choice for Markdown files', async () => {
    const { unmount } = renderApp({ signedIn: true, routes: AT('README.md') })
    const region = await screen.findByRole('region', { name: 'README.md' })
    await waitFor(() => expect(within(region).getByRole('heading', { name: 'Redesign' })).toBeInTheDocument())
    expect(region.querySelector('table')).not.toBeNull()
    expect(pill('Rendered')).toHaveAttribute('aria-pressed', 'true')
    expect(pill('Source')).toHaveAttribute('aria-pressed', 'false')
    // Rendered Markdown has no line numbers to show; its code blocks follow Wrap.
    expect(within(bar()).queryByRole('button', { name: 'Lines' })).not.toBeInTheDocument()
    expect(pill('Wrap')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(pill('Source'))
    const source = await screen.findByRole('region', { name: 'README.md' })
    expect(source.textContent).toContain('# Redesign')
    expect(source.querySelectorAll('.m-files__no').length).toBeGreaterThan(3)
    unmount()

    // The next Markdown file opens as source too.
    renderApp({ signedIn: true, routes: AT('README.md') })
    await screen.findByRole('toolbar')
    expect(pill('Source')).toHaveAttribute('aria-pressed', 'true')
  })

  it('opens a Markdown file’s relative links in Files, and draws its relative pictures from the folder', async () => {
    renderApp({ signedIn: true, routes: AT('README.md') })
    const region = await screen.findByRole('region', { name: 'README.md' })
    const picture = await within(region).findByRole('img', { name: 'The mark' })
    expect(picture.getAttribute('src')).toMatch(/^blob:/)
    expect(blobs.some((blob) => blob.type === 'image/svg+xml')).toBe(true)
    fireEvent.click(within(region).getByRole('link', { name: 'the app' }))
    await waitFor(() => expect(heading()).toBe('app.ts'))
    expect(await screen.findByRole('region', { name: 'app.ts' })).toHaveTextContent("console.log('started')")
  })

  it('wraps long lines and shows line numbers by default on a phone, each a pill to turn off', async () => {
    renderApp({ signedIn: true, routes: AT('src/app.ts') })
    const text = await screen.findByRole('region', { name: 'app.ts' })
    expect(text).toHaveAttribute('data-wrap')
    expect(text.querySelectorAll('.m-files__no')).toHaveLength(4)
    // Code has no Rendered or Source: only Wrap and Lines.
    expect(within(bar()).queryByRole('button', { name: 'Source' })).not.toBeInTheDocument()

    fireEvent.click(pill('Wrap'))
    const unwrapped = screen.getByRole('region', { name: 'app.ts' })
    expect(unwrapped).not.toHaveAttribute('data-wrap')
    expect(unwrapped.querySelector('.m-files__gutter')?.textContent).toBe('1\n2\n3\n4')
    fireEvent.click(pill('Lines'))
    expect(screen.getByRole('region', { name: 'app.ts' }).querySelector('.m-files__gutter')).toBeNull()
    expect(JSON.parse(localStorage.getItem('mousse.files.view')!).ts).toEqual({ mode: 'shown', wrap: false, numbers: false })
  })

  it('draws an SVG only as an <img> of a blob address, never in the page, and shows its source on request', async () => {
    renderApp({ signedIn: true, routes: AT('assets/mark.svg') })
    const picture = await screen.findByRole('img', { name: 'mark.svg' })
    expect(picture.tagName).toBe('IMG')
    expect(picture.getAttribute('src')).toMatch(/^blob:/)
    expect(blobs.at(-1)?.type).toBe('image/svg+xml')
    const body = document.querySelector('.m-files__body')!
    expect(body.querySelector('circle, object, iframe, embed')).toBeNull()
    expect(picture.closest('.m-files__checker')).not.toBeNull()
    expect(pill('Preview')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(pill('Source'))
    expect(await screen.findByRole('region', { name: 'mark.svg' })).toHaveTextContent('<svg xmlns=')
    expect(document.querySelector('.m-files__body circle')).toBeNull()
  })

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
    // A toast, not a line in the bottom bar.
    expect(screen.getByRole('region', { name: 'Notifications' })).toContainElement(await screen.findByText('Copied package.json'))

    fireEvent.contextMenu(within(list).getByRole('button', { name: 'README.md' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'README.md actions' })).getByRole('menuitem', { name: /Download/ }))
    await waitFor(() => expect(shared).toEqual(['README.md']))
    // Still on the folder, and a plain tap opens the file.
    expect(screen.getByRole('list', { name: 'Files' })).toBeInTheDocument()
    fireEvent.click(within(list).getByRole('button', { name: 'package.json' }))
    expect(await screen.findByRole('region', { name: 'package.json' })).toBeInTheDocument()
  })
})

describe('relative paths of a Markdown file', () => {
  it('resolve within the thread’s folder and never outside it or to the web', () => {
    expect(resolveFilePath('docs', 'setup.md')).toBe('docs/setup.md')
    expect(resolveFilePath('docs', './img/a.png?x=1#top')).toBe('docs/img/a.png')
    expect(resolveFilePath('docs/guide', '../README.md')).toBe('docs/README.md')
    expect(resolveFilePath('docs', '/src/app.ts')).toBe('src/app.ts')
    expect(resolveFilePath('docs', 'a%20b.md')).toBe('docs/a b.md')
    expect(resolveFilePath('', '../secret')).toBeUndefined()
    expect(resolveFilePath('docs', 'https://example.com/a.png')).toBeUndefined()
    expect(resolveFilePath('docs', 'data:image/png;base64,AAAA')).toBeUndefined()
    expect(resolveFilePath('docs', '#section')).toBeUndefined()
    expect(resolveFilePath('docs', '//cdn.example/x.png')).toBeUndefined()
  })
})
