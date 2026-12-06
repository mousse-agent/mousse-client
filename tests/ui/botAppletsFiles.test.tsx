import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { appletSourceHash } from '../../src/connection/applets'
import { isBotFileRef, parseAppletRef, parseBotMessage, SessionBots } from '../../src/connection/bots'
import { DEMO_BOT_APPLET } from '../../src/ui/dev/fakeBots'
import { formatFileSize } from '../../src/ui/bots/BotImages'
import { renderApp } from './helpers'

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const REF = { appletId: 'chart', revisionId: 'rev-1', sourceHash: appletSourceHash(DEMO_BOT_APPLET), title: 'Chart', description: 'A chart' }

describe('bot applets and files on the wire', () => {
  it('keeps a message’s applet references and its files’ places in the files folder', () => {
    const message = parseBotMessage({
      seq: 1, id: 'm1', author: 'bot', text: 'Here.', chips: [],
      applets: [{ reference: REF }, { reference: { ...REF, appletId: 'bad id' } }, { nope: true }],
      attachments: [{ name: 'a.pdf', path: 'inbox/a.pdf' }, { name: 'b.pdf', path: '../etc/passwd' }, { name: 'c.pdf' }],
    })!
    expect(message.applets).toEqual([REF])
    expect(message.attachments).toEqual([{ name: 'a.pdf', path: 'inbox/a.pdf' }, { name: 'b.pdf' }, { name: 'c.pdf' }])
  })

  it('checks places and references as the desktop does', () => {
    for (const bad of ['', '/abs', '~/x', 'a/../b', 'a//b', 'C:/x', 'a\\b', 'dot.', 'x\u0001']) expect(isBotFileRef(bad)).toBe(false)
    expect(isBotFileRef('reports/2026/summary.pdf')).toBe(true)
    expect(parseAppletRef({ ...REF, title: 'x'.repeat(201) })).toBeUndefined()
    expect(parseAppletRef({ ...REF, sourceHash: undefined })).toBeUndefined()
  })

  it('reads a file in pages with bots.chat.file and refuses one that is too large', async () => {
    const bytes = new Uint8Array(50 * 1024).map((_, index) => index % 251)
    const calls: Array<Record<string, unknown>> = []
    const bots = new SessionBots(async (method, params, options) => {
      expect(method).toBe('bots.chat.file')
      expect(options?.idem).toBeUndefined()
      calls.push(params)
      const offset = (params.offset as number | undefined) ?? 0
      return { size: bytes.length, offset, mime: 'application/pdf', dataB64: b64(bytes.subarray(offset, offset + 40 * 1024)) }
    })
    const file = await bots.file('bot-1', 'inbox/a.pdf')
    expect(file.mime).toBe('application/pdf')
    expect(file.bytes).toEqual(bytes)
    expect(calls).toEqual([{ botId: 'bot-1', path: 'inbox/a.pdf' }, { botId: 'bot-1', path: 'inbox/a.pdf', offset: 40 * 1024 }])
    const huge = new SessionBots(async () => ({ size: 26 * 1024 * 1024, offset: 0, mime: 'video/mp4', dataB64: '' }))
    await expect(huge.file('bot-1', 'big.mp4')).rejects.toThrow(/larger than 25 MB/)
    await expect(huge.file('bot-1', '../x')).rejects.toThrow(/files folder/)
  })

  it('reads an applet’s source with bots.applets.get and checks its hash', async () => {
    const json = new TextEncoder().encode(JSON.stringify(DEMO_BOT_APPLET))
    const page = (params: Record<string, unknown>, data = json) => ({ appletId: params.appletId, revisionId: params.revisionId, sourceHash: REF.sourceHash, size: data.length, offset: 0, dataB64: b64(data) })
    const good = new SessionBots(async (method, params) => {
      expect(method).toBe('bots.applets.get')
      expect(params).toEqual({ botId: 'bot-1', messageId: 'm1', appletId: 'chart', revisionId: 'rev-1' })
      return page(params)
    })
    expect(await good.appletSource('bot-1', 'm1', REF)).toEqual(DEMO_BOT_APPLET)
    const tampered = new SessionBots(async (_method, params) => page(params, new TextEncoder().encode(JSON.stringify({ ...DEMO_BOT_APPLET, js: 'evil()' }))))
    await expect(tampered.appletSource('bot-1', 'm1', REF)).rejects.toThrow(/couldn’t be read/)
  })

  it('says sizes in plain words', () => {
    expect(formatFileSize(820)).toBe('820 B')
    expect(formatFileSize(12 * 1024)).toBe('12 KB')
    expect(formatFileSize(3.4 * 1024 * 1024)).toBe('3.4 MB')
  })
})

describe('bot applets and files in the chat', () => {
  it('runs an applet a bot published, read from its computer on Run', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    const applet = await screen.findByRole('region', { name: 'Applet: Nightly test times' }, { timeout: 5000 })
    // The plain line for apps without applets is not shown when the applet is.
    expect(screen.queryByText(/It opens on the computer/)).not.toBeInTheDocument()
    fireEvent.click(within(applet).getByRole('button', { name: 'Run' }))
    await waitFor(() => expect(applet.querySelector('iframe.m-applet__frame')).not.toBeNull())
  })

  it('saves a file from the bot’s files folder on a tap and says its size', async () => {
    const createObjectURL = vi.fn(() => 'blob:file')
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    const save = await screen.findByRole('button', { name: 'Save statement.pdf' }, { timeout: 5000 })
    fireEvent.click(save)
    await waitFor(() => expect(save).toHaveTextContent('Saved · 26 B'))
    expect(click).toHaveBeenCalled()
    click.mockRestore()
  })
})
