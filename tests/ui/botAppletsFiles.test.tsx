import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { appletSourceHash } from '../../src/connection/applets'
import { APPLET_EVENT } from '../../src/ui/applets/appletDocument'
import { isBotFileRef, parseAppletRef, parseBotMessage, SessionBots } from '../../src/connection/bots'
import { DEMO_BOT_APPLET } from '../../src/ui/dev/fakeBots'
import { BotImageMessage, BotLinkOpen, BotMarkdownImage, formatFileSize, resetBotFileImages } from '../../src/ui/bots/BotImages'
import type { ComputerBots, ListBot } from '../../src/connection/bots'
import { BotChat } from '../../src/ui/bots/BotChat'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { LinkDownError } from '../../src/connection/types'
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

  it('reads what was done in an applet in pages, and saves it under the message that shows it', async () => {
    const state = { board: 'x'.repeat(50 * 1024) }
    const json = new TextEncoder().encode(JSON.stringify({ state }))
    const calls: Array<[string, Record<string, unknown>, boolean | undefined]> = []
    let hash = 'h1'
    const bots = new SessionBots(async (method, params, options) => {
      calls.push([method, params, options?.replay])
      if (method === 'bots.applets.state.save') return { saved: true }
      const offset = (params.offset as number | undefined) ?? 0
      return { size: json.length, offset, hash: offset ? hash : 'h1', dataB64: b64(json.subarray(offset, offset + 40 * 1024)) }
    })
    expect(await bots.appletState('bot-1', 'm1', REF)).toEqual(state)
    const ids = { botId: 'bot-1', messageId: 'm1', appletId: 'chart', revisionId: 'rev-1' }
    expect(calls).toEqual([['bots.applets.state.get', ids, undefined], ['bots.applets.state.get', { ...ids, offset: 40 * 1024 }, undefined]])
    await bots.saveAppletState('bot-1', 'm1', REF, { board: 'o' })
    // Never sent again by itself: late, it would undo what was done elsewhere since.
    expect(calls.at(-1)).toEqual(['bots.applets.state.save', { ...ids, state: { board: 'o' } }, false])
    // Saved again between two pages.
    hash = 'h2'
    await expect(bots.appletState('bot-1', 'm1', REF)).rejects.toThrow()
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

  it('shows a bot chat that opens on a new applet once its height is known', async () => {
    const scrolls = document.head.appendChild(document.createElement('style'))
    scrolls.textContent = '.m-thread__scroll { overflow-y: auto }'
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    const applet = await screen.findByRole('region', { name: 'Applet: Nightly test times' }, { timeout: 5000 })
    const transcript = applet.closest<HTMLElement>('.bot-transcript')!
    expect(transcript.style.opacity).toBe('0')
    const frame = await waitFor(() => {
      const found = applet.querySelector<HTMLIFrameElement>('iframe.m-applet__frame')
      expect(found).not.toBeNull()
      return found!
    }, { interval: 5 })
    // The applet's frame listens once its effects ran.
    await act(async () => undefined)
    // Still waiting: the height shows it, not the limit of the wait.
    expect(transcript.style.opacity).toBe('0')
    act(() => { window.dispatchEvent(new MessageEvent('message', { data: { [APPLET_EVENT]: JSON.stringify({ type: 'resize', payload: 42 }) }, source: frame.contentWindow })) })
    expect(transcript.style.opacity).toBe('')
    scrolls.remove()
  })

  it('runs an applet a bot published, read from its computer as it comes into view', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    const applet = await screen.findByRole('region', { name: 'Applet: Nightly test times' }, { timeout: 5000 })
    // The plain line for apps without applets is not shown when the applet is.
    expect(screen.queryByText(/It opens on the computer/)).not.toBeInTheDocument()
    expect(within(applet).queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()
    await waitFor(() => expect(applet.querySelector('iframe.m-applet__frame')).not.toBeNull())
  })

  it('sends what was done in an applet without a link once the link is back', async () => {
    const at = { held: null as unknown, away: false }
    const reach = () => { if (at.away) throw new Error('away') }
    const bots = {
      ...fakeFollow,
      chat: async () => ({ messages: [{ seq: 1, id: 'm1', at: '2026-11-12T10:05:00.000Z', author: 'bot', kind: 'text', text: 'Play', chips: [], applets: [REF] }] }),
      markRead: async () => undefined,
      fileLimit: async () => 1024,
      appletSource: async () => ({ ...DEMO_BOT_APPLET, js: 'window.mousseApplet.saveState({})' }),
      appletState: async () => { reach(); return at.held },
      saveAppletState: async (_bot: string, _message: string, _applet: unknown, state: unknown) => { reach(); at.held = state },
    } as unknown as ComputerBots
    const bot: ListBot = { id: 'bot-1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
    const chat = (live: boolean) => <BotChat bot={bot} bots={bots} nodeId="node-studio" live={live} />
    const { rerender } = render(chat(true))
    const applet = await screen.findByRole('region', { name: 'Applet: Chart' }, { timeout: 5000 })
    const play = async (turn: number) => {
      const frame = await waitFor(() => applet.querySelector<HTMLIFrameElement>('iframe.m-applet__frame') ?? Promise.reject(new Error('no frame')))
      act(() => { window.dispatchEvent(new MessageEvent('message', { data: { [APPLET_EVENT]: JSON.stringify({ type: 'state', payload: { turn } }) }, source: frame.contentWindow })) })
    }
    at.away = true
    rerender(chat(false))
    await play(1)
    await act(async () => undefined)
    at.away = false
    rerender(chat(true))
    await waitFor(() => expect(at.held).toEqual({ turn: 1 }))
  })

  it('adds what an applet hands back to the bot message being written, in the place of what it added before while that is unchanged', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    await screen.findByRole('region', { name: 'Applet: Nightly test times' }, { timeout: 5000 })
    const input = screen.getByPlaceholderText('Message Juno') as HTMLTextAreaElement
    let press = 0
    // The chat may draw the message again as it settles, starting the applet in a new frame: ask from the frame there now.
    const hand = async (text: string) => {
      await waitFor(() => {
        const frame = screen.getByRole('region', { name: 'Applet: Nightly test times' }).querySelector('iframe.m-applet__frame') as HTMLIFrameElement
        act(() => { window.dispatchEvent(new MessageEvent('message', { data: { [APPLET_EVENT]: JSON.stringify({ type: 'conversation-input', payload: { text, press: ++press } }) }, source: frame.contentWindow })) })
        expect(input.value).toContain(text)
      })
      return input.value
    }
    fireEvent.change(input, { target: { value: 'Look at this.' } })
    expect(await hand('3 done')).toBe('Look at this.\n\nFrom applet "Nightly test times":\n3 done')
    fireEvent.change(input, { target: { value: `${input.value}\n\nWhat next?` } })
    expect(await hand('4 done')).toBe('Look at this.\n\nFrom applet "Nightly test times":\n4 done\n\nWhat next?')
    // Edited, it is the person's own text: the next one goes after it.
    fireEvent.change(input, { target: { value: 'From applet "Nightly test times":\n4 done, nearly' } })
    expect(await hand('5 done')).toBe('From applet "Nightly test times":\n4 done, nearly\n\nFrom applet "Nightly test times":\n5 done')
    // The keyboard stays as it was.
    expect(input).not.toHaveFocus()
    // Text that comes while the person types leaves the caret between the same words.
    act(() => input.focus())
    fireEvent.change(input, { target: { value: `Look here.\n\nFrom applet "Nightly test times":\n5 done\n\nWhat next?` } })
    input.setSelectionRange(4, 4)
    await hand('All 6 done')
    expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4])
    const next = input.value.indexOf('What next?') + 4
    input.setSelectionRange(next, next)
    await hand('7')
    expect(input.value.slice(input.selectionStart)).toBe(' next?')
    expect(input).toHaveFocus()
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

  it('reads a picture its computer did not give again while it is on screen, a few times', async () => {
    const { render } = await import('@testing-library/react')
    resetBotFileImages()
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shot'), revokeObjectURL: vi.fn() })
    // The computer has just started: it gives `late.png` only at the second ask, `never.png` never.
    const asked: Record<string, number> = {}
    const file = vi.fn(async (_botId: string, path: string) => {
      asked[path] = (asked[path] ?? 0) + 1
      if (path === 'never.png' || asked[path]! < 2) throw new Error('This file is gone.')
      return { mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }
    })
    const bots = { file } as unknown as ComputerBots
    const picture = (name: string) => <BotMarkdownImage src={`/home/me/.mousse/profiles/p1/bots/files/bot-1/${name}.png`} alt={name} bots={bots} botId="bot-1" />
    vi.useFakeTimers()
    try {
      const { container, unmount } = render(<>{picture('late')}{picture('never')}</>)
      await act(() => vi.advanceTimersByTimeAsync(100))
      expect(within(container).getByRole('img', { name: "late (can't be shown)" })).toBeInTheDocument()
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(within(container).getByRole('button', { name: 'Open image: late' })).toBeInTheDocument()
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(asked).toEqual({ 'late.png': 2, 'never.png': 3 })
      expect(within(container).getByRole('img', { name: "never (can't be shown)" })).toBeInTheDocument()
      unmount()
      // Gone from the screen, it is not read again.
      resetBotFileImages()
      const again = render(picture('never'))
      await act(() => vi.advanceTimersByTimeAsync(100))
      again.unmount()
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(asked['never.png']).toBe(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a picture that failed with the link down alone until the link opens', async () => {
    const { render } = await import('@testing-library/react')
    resetBotFileImages()
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shot'), revokeObjectURL: vi.fn() })
    const file = vi.fn(async () => ({ mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) })).mockRejectedValueOnce(new LinkDownError())
    const bots = { file } as unknown as ComputerBots
    const chat = (open: boolean) => <BotLinkOpen.Provider value={open}><BotMarkdownImage src="/home/me/.mousse/profiles/p1/bots/files/bot-1/a.png" alt="A" bots={bots} botId="bot-1" /></BotLinkOpen.Provider>
    vi.useFakeTimers()
    try {
      const { container, rerender } = render(chat(false))
      // Asking would make the phone try to connect each time.
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(file).toHaveBeenCalledTimes(1)
      expect(within(container).getByRole('img', { name: "A (can't be shown)" })).toBeInTheDocument()
      rerender(chat(true))
      await act(() => vi.advanceTimersByTimeAsync(100))
      expect(within(container).getByRole('button', { name: 'Open image: A' })).toBeInTheDocument()
      expect(file).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads a folder picture once per message, so a new reply shows the file as it is now', async () => {
    const { render } = await import('@testing-library/react')
    resetBotFileImages()
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shot'), revokeObjectURL: vi.fn() })
    const file = vi.fn(async () => ({ mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }))
    const bots = { file } as unknown as ComputerBots
    const src = '/home/me/.mousse/profiles/p1/bots/files/bot-1/charts/week.png'
    const { container } = render(<>
      <BotImageMessage.Provider value={{ id: 'm1' }}>
        <BotMarkdownImage src={src} alt="Old" bots={bots} botId="bot-1" />
        <BotMarkdownImage src={src} alt="Old again" bots={bots} botId="bot-1" />
      </BotImageMessage.Provider>
      <BotImageMessage.Provider value={{ id: 'm2' }}><BotMarkdownImage src={src} alt="New" bots={bots} botId="bot-1" /></BotImageMessage.Provider>
    </>)
    expect(await within(container).findByRole('button', { name: 'Open image: New' })).toBeInTheDocument()
    expect(await within(container).findByRole('button', { name: 'Open image: Old again' })).toBeInTheDocument()
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('downloads a file from the bot’s files folder on a tap and opens it in the app', async () => {
    const createObjectURL = vi.fn(() => 'blob:file')
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    const open = await screen.findByRole('button', { name: /^Open statement\.pdf/ }, { timeout: 5000 })
    fireEvent.click(open)
    expect(await screen.findByRole('dialog', { name: 'statement.pdf' })).toBeInTheDocument()
  })
})
