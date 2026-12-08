import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeFiles } from '../../src/ui/dev/fakeFiles'
import { NetError } from '../../src/net/errors'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())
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
    expect(text.querySelector('.m-files__gutter')?.textContent).toBe('1\n2\n3\n4')
    expect(text.querySelector('.m-files__code')?.textContent).toContain("console.log('started')")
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
    fireEvent.click(screen.getByRole('button', { name: 'Back to thread' }))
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
