import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { appletSourceHash } from '../../src/connection/applets'
import { APPLET_EVENT } from '../../src/ui/applets/appletDocument'
import { isBotFileRef, parseAppletRef, parseBotMessage, SessionBots } from '../../src/connection/bots'
import { DEMO_BOT_APPLET } from '../../src/ui/dev/fakeBots'
import { BotImageMessage, BotMarkdownImage, formatFileSize, resetBotFileImages } from '../../src/ui/bots/BotImages'
import type { ComputerBots } from '../../src/connection/bots'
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
    const progress: Array<[number, number]> = []
    await bots.file('bot-1', 'inbox/a.pdf', undefined, (received, size) => progress.push([received, size]))
    expect(progress).toEqual([[40 * 1024, 50 * 1024], [50 * 1024, 50 * 1024]])
    await expect(huge.file('bot-1', 'big.mp4')).rejects.toThrow(/larger than 25 MB/)
    await expect(huge.file('bot-1', '../x')).rejects.toThrow(/files folder/)
  })

  it('stops reading a file after its first page when its type is not one asked for', async () => {
    let calls = 0
    const bots = new SessionBots(async (_method, params) => {
      calls += 1
      const offset = (params.offset as number | undefined) ?? 0
      return { size: 100 * 1024, offset, mime: 'application/octet-stream', dataB64: b64(new Uint8Array(40 * 1024)) }
    })
    await expect(bots.file('bot-1', 'shots/fake.png', new Set(['image/png']))).rejects.toThrow(/can’t be shown here/)
    expect(calls).toBe(1)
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

  it('refuses short pages before the last and bounds the requests', async () => {
    let calls = 0
    const short = new SessionBots(async (_method, params) => {
      calls += 1
      const offset = (params.offset as number | undefined) ?? 0
      return { size: 40 * 1024, offset, mime: 'text/plain', dataB64: btoa('a') }
    })
    await expect(short.file('bot-1', 'a.txt')).rejects.toThrow(/couldn’t be read/)
    expect(calls).toBe(1)
    // A computer that keeps answering with the same page is not asked forever: no more than the file's pages.
    calls = 0
    const stuck = new SessionBots(async () => {
      calls += 1
      return { size: 100 * 1024, offset: 0, mime: 'text/plain', dataB64: b64(new Uint8Array(40 * 1024)) }
    })
    await expect(stuck.file('bot-1', 'a.txt')).rejects.toThrow(/couldn’t be read/)
    expect(calls).toBe(3)
  })

  it('says sizes in plain words', () => {
    expect(formatFileSize(820)).toBe('820 B')
    expect(formatFileSize(12 * 1024)).toBe('12 KB')
    expect(formatFileSize(3.4 * 1024 * 1024)).toBe('3.4 MB')
  })
})

describe('bot applets and files in the chat', () => {
  it('reads an applet again when its source hash changes, never using the copy kept for the old one', async () => {
    const { AppletCard } = await import('../../src/ui/timeline/AppletCard')
    const { render } = await import('@testing-library/react')
    const applet = { appletId: 'chart', revisionId: 'rev-1', title: 'Chart', description: '' }
    const load = vi.fn(async () => DEMO_BOT_APPLET)
    const first = render(<AppletCard key="h1" applet={applet} sourceKey="c|b|chart|rev-1|h1" loadSource={load} />)
    await waitFor(() => expect(first.container.querySelector('iframe')).not.toBeNull())
    first.unmount()
    const second = render(<AppletCard key="h2" applet={applet} sourceKey="c|b|chart|rev-1|h2" loadSource={load} />)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    second.unmount()
  })

  it('runs an applet a bot published, read from its computer as it comes into view', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    const applet = await screen.findByRole('region', { name: 'Applet: Nightly test times' }, { timeout: 5000 })
    // The plain line for apps without applets is not shown when the applet is.
    expect(screen.queryByText(/It opens on the computer/)).not.toBeInTheDocument()
    expect(within(applet).queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()
    await waitFor(() => expect(applet.querySelector('iframe.m-applet__frame')).not.toBeNull())
  })

  it('adds an applet’s request to the bot message being written', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    await screen.findByRole('region', { name: 'Applet: Nightly test times' }, { timeout: 5000 })
    // The chat may draw the message again as it settles, starting the applet in a new frame: ask from the frame there now.
    const region = () => screen.getByRole('region', { name: 'Applet: Nightly test times' })
    await waitFor(() => {
      const frame = region().querySelector('iframe.m-applet__frame') as HTMLIFrameElement
      window.dispatchEvent(new MessageEvent('message', { data: { [APPLET_EVENT]: JSON.stringify({ type: 'conversation-input', payload: 'Why is Windows slow?' }) }, source: frame.contentWindow }))
      expect(within(region()).getByRole('button', { name: 'Add to message' })).toBeInTheDocument()
    })
    fireEvent.click(within(region()).getByRole('button', { name: 'Add to message' }))
    const input = screen.getByPlaceholderText('Message Juno') as HTMLTextAreaElement
    await waitFor(() => expect(input.value).toContain('From applet "Nightly test times":'))
    expect(input.value).toContain('Why is Windows slow?')
  })

  it('shows a picture a reply names in the bot’s files folder, read from its computer', async () => {
    const { render } = await import('@testing-library/react')
    resetBotFileImages()
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shot'), revokeObjectURL: vi.fn() })
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    const file = vi.fn(async (_botId: string, path: string) => (path === 'shots/home.png'
      ? { mime: 'image/png', bytes: png }
      : { mime: 'application/octet-stream', bytes: new Uint8Array([60, 115, 118, 103]) }))
    const bots = { file } as unknown as ComputerBots
    const folder = '/home/me/.mousse/profiles/p1/bots/files/bot-1'
    const { container } = render(<>
      <BotMarkdownImage src={`${folder}/shots/home.png`} alt="Home" bots={bots} botId="bot-1" />
      <BotMarkdownImage src={`${folder}/shots/fake.png`} alt="Fake" bots={bots} botId="bot-1" />
      <BotMarkdownImage src="/home/me/elsewhere/a.png" alt="Elsewhere" bots={bots} botId="bot-1" />
    </>)
    expect(await within(container).findByRole('button', { name: 'Open image: Home' })).toBeInTheDocument()
    expect(file).toHaveBeenCalledWith('bot-1', 'shots/home.png', expect.any(Set))
    // Bytes the computer doesn't call a picture show the name in the box; a path outside the folder is never read.
    expect(await within(container).findByRole('img', { name: "Fake (can't be shown)" })).toBeInTheDocument()
    expect(within(container).getByTitle("This image can't be shown here")).toHaveTextContent('Elsewhere')
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('reads a folder picture once per message, so a new reply shows the file as it is now', async () => {
    const { render } = await import('@testing-library/react')
    resetBotFileImages()
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shot'), revokeObjectURL: vi.fn() })
    const file = vi.fn(async () => ({ mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }))
    const bots = { file } as unknown as ComputerBots
    const src = '/home/me/.mousse/profiles/p1/bots/files/bot-1/charts/week.png'
    const { container } = render(<>
      <BotImageMessage.Provider value="m1">
        <BotMarkdownImage src={src} alt="Old" bots={bots} botId="bot-1" />
        <BotMarkdownImage src={src} alt="Old again" bots={bots} botId="bot-1" />
      </BotImageMessage.Provider>
      <BotImageMessage.Provider value="m2"><BotMarkdownImage src={src} alt="New" bots={bots} botId="bot-1" /></BotImageMessage.Provider>
    </>)
    expect(await within(container).findByRole('button', { name: 'Open image: New' })).toBeInTheDocument()
    expect(await within(container).findByRole('button', { name: 'Open image: Old again' })).toBeInTheDocument()
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('downloads a file from the bot’s files folder on a tap, opens it and says its size', async () => {
    const createObjectURL = vi.fn(() => 'blob:file')
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    // A PDF is a card now: a tap opens it as the chip did (a new tab on the web).
    const open = await screen.findByRole('button', { name: /^Open statement\.pdf, PDF/ }, { timeout: 5000 })
    fireEvent.click(open)
    await waitFor(() => expect(click).toHaveBeenCalled())
    click.mockRestore()
  })
})
