import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRef, useContext, useLayoutEffect, useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { appletSourceHash } from '../../src/connection/applets'
import { toChatItem } from '../../src/connection/timelineItems'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { APPLET_EVENT } from '../../src/ui/applets/appletDocument'
import { FOLD_OPEN_EVENT } from '../../src/ui/components/FoldedText'
import { OPENING_MS, OpeningContext, useOpening } from '../../src/ui/lib/readingPlace'
import { APPLET_SETTLE_MS, resetAppletFreezeGuard } from '../../src/ui/timeline/AppletCard'
import { APPLET_SAVE_EVERY_MS } from '../../src/ui/applets/appletStates'
import { ThreadPicturesContext } from '../../src/ui/timeline/replyImageSources'
import { Timeline } from '../../src/ui/timeline/Timeline'

const STARTING = 'mousse.applets.starting'
const HELD = 'mousse.applets.held'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.removeItem(STARTING)
  localStorage.removeItem(HELD)
  resetAppletFreezeGuard()
})

const idle: ThreadDisplayState = { questions: [] }
const source = {
  schemaVersion: 1 as const,
  title: 'Budget',
  description: 'Adjust monthly income.',
  html: '<main id="m">Income</main>',
  css: 'main{padding:16px}',
  js: "document.getElementById('m').textContent='ready'",
  stateVersion: 1,
}
const reply = (id: string, applet: Partial<{ source: typeof source }> = { source }): ChatItem => ({
  id,
  role: 'assistant',
  kind: 'message',
  text: 'Here is a budget tool.\n\nMove the slider.',
  createdAt: 1_000,
  status: 'done',
  parts: [
    { type: 'text', text: 'Here is a budget tool.' },
    { type: 'applet', applet: { appletId: `applet_${id}`, revisionId: 'rev_1', title: 'Budget', description: 'Adjust monthly income.', ...applet } },
    { type: 'text', text: 'Move the slider.' },
  ],
})
const post = (frame: HTMLIFrameElement, type: string, payload: unknown, from: Window | null = frame.contentWindow) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { [APPLET_EVENT]: JSON.stringify({ type, payload }) }, source: from }))
  })

describe('in-response applets', () => {
  it('runs a published applet in a sandboxed frame with no tap', async () => {
    const onAddToDraft = vi.fn()
    render(<Timeline items={[reply('a1')]} display={idle} active={false} onAddToDraft={onAddToDraft} />)
    expect(screen.getByText('Here is a budget tool.')).toBeInTheDocument()
    expect(screen.getByText('Move the slider.')).toBeInTheDocument()
    expect(screen.queryByText(/schemaVersion/)).not.toBeInTheDocument()
    const card = screen.getByRole('region', { name: 'Applet: Budget' })
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()
    const frame = card.querySelector('iframe')!
    // Scripts only: an opaque origin, with no same-origin access, popups, forms or top navigation.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    const html = frame.getAttribute('srcdoc')!
    expect(html).toContain("default-src 'none'")
    expect(html).toContain("connect-src 'none'")
    expect(html).toContain('<main id="m">Income</main>')

    // Events from anywhere but this frame are ignored.
    post(frame, 'conversation-input', { text: 'forged', press: 1 }, window)
    expect(onAddToDraft).not.toHaveBeenCalled()

    post(frame, 'resize', 42)
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(frame.style.height).toBe('42px')
    post(frame, 'resize', 10_000)
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(frame.style.height).toBe('540px')

    // A runtime error stops the applet and offers a repair request.
    post(frame, 'error', 'x is not defined')
    expect(screen.getByRole('alert')).toHaveTextContent('x is not defined')
    expect(card.querySelector('iframe')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask the assistant to fix this' }))
    expect(onAddToDraft).toHaveBeenLastCalledWith(expect.stringContaining('Please fix applet "Budget" (appletId: applet_a1, expectedRevision: rev_1)'))
  })

  it('adds what the frame hands back to the message once for each press in it, and never without one', () => {
    // As Chromium tells it with each event: whether the frame that posted it was pressed.
    let pressed = false
    Object.defineProperty(MessageEvent.prototype, 'userActivation', { configurable: true, get: () => ({ isActive: pressed }) })
    try {
      const onAddToDraft = vi.fn()
      render(<Timeline items={[reply('b1')]} display={idle} active={false} onAddToDraft={onAddToDraft} />)
      const added = () => onAddToDraft.mock.calls.map(([text]) => text as string)
      const frame = () => document.querySelector('iframe')!
      // On load or on a timer, whatever number the page gives.
      post(frame(), 'conversation-input', { text: 'unasked', press: 0 })
      post(frame(), 'conversation-input', { text: 'unasked', press: 7 })
      expect(added()).toEqual([])
      pressed = true
      post(frame(), 'conversation-input', { text: '3 done', press: 1 })
      post(frame(), 'conversation-input', { text: 'again', press: 1 })
      expect(added()).toEqual(['From applet "Budget":\n3 done'])
      // Full screen, it goes back to the chat, where the message is.
      fireEvent.click(screen.getByRole('button', { name: 'Budget' }))
      post(screen.getByRole('dialog', { name: 'Budget' }).querySelector('iframe')!, 'conversation-input', { text: '4 done', press: 1 })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(onAddToDraft).toHaveBeenLastCalledWith('From applet "Budget":\n4 done', { last: 'From applet "Budget":\n3 done', focus: false })
    } finally {
      delete (MessageEvent.prototype as { userActivation?: unknown }).userActivation
    }
  })

  it('restores the state an applet saved when it runs again, and stays stopped after Stop until a tap', () => {
    render(<Timeline items={[reply('a2')]} display={idle} active={false} />)
    const card = screen.getByRole('region', { name: 'Applet: Budget' })
    post(card.querySelector('iframe')!, 'state', { income: '7000' })
    // The name opens it large; the inline copy waits so only one frame runs.
    fireEvent.click(screen.getByRole('button', { name: 'Budget' }))
    const view = screen.getByRole('dialog', { name: 'Budget' })
    expect(card.querySelector('iframe')).toBeNull()
    expect(view.querySelector('iframe')!.getAttribute('srcdoc')).toContain('"income":"7000"')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(view.querySelector('iframe')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close applet' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(card.querySelector('iframe')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(card.querySelector('iframe')!.getAttribute('srcdoc')).toContain('"income":"7000"')
  })

  it('goes on from what its computer has, saves what is done there, and starts again when that changed elsewhere', async () => {
    const at = { held: { income: '5000' } as unknown, away: false }
    const reach = () => { if (at.away) throw new Error('away') }
    const placesOn = (link: number) => ({
      prefix: 'pc', computer: 'PC',
      appletPlace: ({ appletId, revisionId }: { appletId: string; revisionId: string }) => ({
        key: `pc\nt1\n${appletId}/${revisionId}`,
        link,
        read: async () => { reach(); return at.held },
        save: async (state: unknown) => { reach(); at.held = state },
      }),
    })
    const saves = { ...source, js: 'window.mousseApplet.saveState({})' }
    const items = [reply('kept', { source: saves })]
    const chat = (link: number) => <ThreadPicturesContext.Provider value={placesOn(link)}><Timeline items={items} display={idle} active={false} /></ThreadPicturesContext.Provider>
    const { rerender } = render(chat(1))
    const card = screen.getByRole('region', { name: 'Applet: Budget' })
    const doc = () => card.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
    await vi.waitFor(() => expect(doc()).toContain('"income":"5000"'))
    post(card.querySelector('iframe')!, 'state', { income: '7000' })
    await vi.waitFor(() => expect(at.held).toEqual({ income: '7000' }))

    at.away = true
    post(card.querySelector('iframe')!, 'state', { income: '8000' })
    await new Promise((resolve) => setTimeout(resolve, 2 * APPLET_SAVE_EVERY_MS))
    at.away = false
    rerender(chat(2))
    await vi.waitFor(() => expect(at.held).toEqual({ income: '8000' }))

    at.held = { income: '9000' }
    fireEvent(document, new Event('visibilitychange'))
    await vi.waitFor(() => expect(doc()).toContain('"income":"9000"'))
    fireEvent.click(screen.getByRole('button', { name: 'Budget' }))
    expect(screen.getByRole('dialog', { name: 'Budget' })).not.toHaveTextContent('stay on this phone')
  })

  it('runs again on Restart, without taking its first page load for the applet leaving its page', () => {
    render(<Timeline items={[reply('a9')]} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Budget' }))
    const view = screen.getByRole('dialog', { name: 'Budget' })
    fireEvent.load(view.querySelector('iframe')!)
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    fireEvent.load(view.querySelector('iframe')!)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(view.querySelector('iframe')).not.toBeNull()
    // A second load of the same page is still the applet leaving it.
    fireEvent.load(view.querySelector('iframe')!)
    expect(screen.getByRole('alert')).toHaveTextContent('tried to open another page')
  })

  it('keeps its page while the computer sends its reply again, and shows another revision in a page of its own', () => {
    const sent = (revisionId: string, shown = source) => toChatItem({
      id: 'a10',
      role: 'assistant',
      content: `\`\`\`mousse-applet\n${JSON.stringify(shown)}\n\`\`\`\n`,
      timestamp: '2026-12-08T00:00:00Z',
      presentationParts: [{ type: 'applet', reference: { appletId: 'applet_a10', revisionId, sourceHash: appletSourceHash(shown), title: 'Budget', description: '' } }],
    })!
    const { rerender } = render(<Timeline items={[sent('rev_1')]} display={idle} active={false} />)
    const first = document.querySelector('iframe')!
    fireEvent.load(first)
    const page = first.getAttribute('srcdoc')
    rerender(<Timeline items={[sent('rev_1')]} display={idle} active={false} />)
    expect(document.querySelector('iframe')).toBe(first)
    expect(first.getAttribute('srcdoc')).toBe(page)

    rerender(<Timeline items={[sent('rev_2', { ...source, html: '<main id="m">Income and rent</main>' })]} display={idle} active={false} />)
    const second = document.querySelector('iframe')!
    expect(second.getAttribute('srcdoc')).toContain('Income and rent')
    fireEvent.load(second)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // Leaving that page still stops it.
    fireEvent.load(second)
    expect(screen.getByRole('alert')).toHaveTextContent('tried to open another page')
  })

  it('sits inline without a card and opens large from its name, running it', () => {
    render(<Timeline items={[reply('a5')]} display={idle} active={false} />)
    const card = screen.getByRole('region', { name: 'Applet: Budget' })
    expect(card.querySelector('header, footer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Budget' }))
    const view = screen.getByRole('dialog', { name: 'Budget' })
    expect(view.querySelector('iframe')).not.toBeNull()
    expect(view).toHaveTextContent('Offline applet · interactions stay on this phone')
    expect(screen.getByRole('button', { name: 'Close applet' })).toHaveFocus()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // It keeps running inline after closing.
    expect(card.querySelector('iframe')).not.toBeNull()
  })

  it('starts a screen before it scrolls into view, stops well out of view, and keeps its height meanwhile', async () => {
    const observers: Array<{ callback: IntersectionObserverCallback; margin?: string }> = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) { observers.push({ callback, margin: options?.rootMargin }) }
      observe() {}
      disconnect() {}
    })
    const see = (margin: string, isIntersecting: boolean) => act(() => {
      for (const observer of observers.filter((item) => item.margin === margin))
        observer.callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver)
    })
    render(<Timeline items={[reply('a6')]} display={idle} active={false} />)
    const card = screen.getByRole('region', { name: 'Applet: Budget' })
    // Far away: only the space it will take, and no button to press.
    expect(card.querySelector('iframe')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()
    expect(card.querySelector<HTMLElement>('[aria-busy]')!.style.height).toBe('320px')
    expect(observers.map((item) => item.margin).sort()).toEqual(['100% 0px', '300% 0px'])

    // A screen away it starts.
    see('100% 0px', true)
    const frame = card.querySelector('iframe')!
    expect(frame).not.toBeNull()
    post(frame, 'resize', 260)
    expect(frame.style.height).toBe('260px')

    // Still within three screens it keeps running; further away it stops, keeping the height it asked for.
    see('100% 0px', false)
    expect(card.querySelector('iframe')).toBe(frame)
    see('300% 0px', false)
    expect(card.querySelector('iframe')).toBeNull()
    expect(card.querySelector<HTMLElement>('[aria-busy]')!.style.height).toBe('260px')
    see('300% 0px', true)
    see('100% 0px', true)
    expect(card.querySelector('iframe')!.style.height).toBe('260px')
  })

  it('keeps the card its own height during and after a visit full screen, where the page fills the view', () => {
    render(<Timeline items={[reply('a8')]} display={idle} active={false} />)
    const card = screen.getByRole('region', { name: 'Applet: Budget' })
    post(card.querySelector('iframe')!, 'resize', 260)
    expect(card.querySelector('iframe')!.style.height).toBe('260px')
    fireEvent.click(screen.getByRole('button', { name: 'Budget' }))
    const view = screen.getByRole('dialog', { name: 'Budget' })
    // Its place in the thread stays as tall: a shorter one would move the thread to its end.
    expect(within(card).getByText('Open full screen').style.height).toBe('260px')
    // Full screen the page reports the view's height.
    post(view.querySelector('iframe')!, 'resize', 800)
    fireEvent.click(screen.getByRole('button', { name: 'Close applet' }))
    expect(card.querySelector('iframe')!.style.height).toBe('260px')
  })

  it('waits for a tap if it was still starting when the app last closed, as a frozen app would leave it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const first = render(<Timeline items={[reply('a7')]} display={idle} active={false} />)
    expect(first.container.querySelector('iframe')).not.toBeNull()
    expect(JSON.parse(localStorage.getItem(STARTING)!)).toEqual(['applet_a7/rev_1'])
    const left = localStorage.getItem(STARTING)!
    first.unmount()
    // The app was closed while the applet was starting: its note stays for the next start.
    localStorage.setItem(STARTING, left)
    resetAppletFreezeGuard()

    const second = render(<Timeline items={[reply('a7')]} display={idle} active={false} />)
    expect(second.container.querySelector('iframe')).toBeNull()
    expect(screen.getByText(/may have frozen the app last time/)).toBeInTheDocument()
    expect(localStorage.getItem(STARTING)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(second.container.querySelector('iframe')).not.toBeNull()
    // Running a while with the app still answering clears it: it starts by itself again.
    act(() => { vi.advanceTimersByTime(APPLET_SETTLE_MS) })
    expect(localStorage.getItem(STARTING)).toBeNull()
    expect(localStorage.getItem(HELD)).toBeNull()
    second.unmount()
    resetAppletFreezeGuard()
    const third = render(<Timeline items={[reply('a7')]} display={idle} active={false} />)
    expect(third.container.querySelector('iframe')).not.toBeNull()
  })

  it('says when an applet cannot run on the phone, and shows a placeholder while one is written', () => {
    const streaming: ChatItem = { ...reply('a3'), status: 'streaming', parts: [{ type: 'text', text: 'Here:' }, { type: 'applet-pending' }] }
    render(<Timeline items={[reply('a4', { source: undefined }), streaming]} display={idle} active />)
    expect(screen.getByText(/could not be read on the phone/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Run' })).not.toBeInTheDocument()
    expect(screen.getByText('Generating interactive applet…')).toBeInTheDocument()
  })
})

describe('the place of the words around an applet whose height was not known', () => {
  /** A thread of one reply with an applet, in a view 800 px high whose applet starts `above` px under its top. */
  function thread(id: string, above: number, app = { render, Timeline }) {
    const { container } = app.render(<div style={{ overflowY: 'auto' }}><app.Timeline items={[reply(id)]} display={idle} active={false} /></div>)
    const scroller = container.firstElementChild as HTMLElement
    const frame = container.querySelector('iframe')!
    let scrolled = 0
    Object.defineProperties(scroller, { scrollTop: { get: () => scrolled, set: (value: number) => { scrolled = value } }, clientHeight: { value: 800 } })
    const place = (element: Element, box: () => { top: number; bottom: number }) => { element.getBoundingClientRect = () => box() as DOMRect }
    const bottom = () => above - scrolled + parseFloat(frame.style.height)
    place(scroller, () => ({ top: 0, bottom: 800 }))
    place(frame, () => ({ top: above - scrolled, bottom: bottom() }))
    const words = frame.closest('.m-applet')!.nextElementSibling!
    expect(words).toHaveTextContent('Move the slider.')
    place(words, () => ({ top: bottom(), bottom: bottom() + 100 }))
    return { frame, words, timeline: container.querySelector<HTMLElement>('.m-tl')!, scrolled: () => scrolled }
  }

  it.each([['smaller', 42], ['taller', 540]])('keeps the words below in place when it gets %s, for a reader who has more of them in view', (_, height) => {
    const { frame, words } = thread(`below-${height}`, -100)
    const was = words.getBoundingClientRect().top
    post(frame, 'resize', height)
    expect(frame.style.height).toBe(`${height}px`)
    expect(words.getBoundingClientRect().top).toBe(was)
  })

  it('grows down from where it is once someone uses it, so what they tapped in it stays', async () => {
    const { frame, scrolled } = thread('used', 100)
    post(frame, 'resize', 200)
    const loaded = scrolled()
    post(frame, 'resize', 400)
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(frame.style.height).toBe('400px')
    expect(scrolled()).toBe(loaded)
  })

  it('lets a view that follows the end go when the person unfolds something in it, not when it grows by itself or folds', async () => {
    let pressed = false
    Object.defineProperty(MessageEvent.prototype, 'userActivation', { configurable: true, get: () => ({ isActive: pressed }) })
    const opened = vi.fn()
    document.addEventListener(FOLD_OPEN_EVENT, opened)
    try {
      const { frame } = thread('unfolds', 100)
      const grow = async (height: number) => {
        post(frame, 'resize', height)
        await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
        expect(frame.style.height).toBe(`${height}px`)
      }
      post(frame, 'resize', 60)
      await grow(120)
      expect(opened).not.toHaveBeenCalled()
      pressed = true
      await grow(280)
      expect(opened).toHaveBeenCalledTimes(1)
      await grow(60)
      expect(opened).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener(FOLD_OPEN_EVENT, opened)
      delete (MessageEvent.prototype as { userActivation?: unknown }).userActivation
    }
  })

  it('leaves the words above in place when there are more of those', () => {
    const { frame, scrolled } = thread('above', 400)
    post(frame, 'resize', 42)
    expect(frame.style.height).toBe('42px')
    expect(scrolled()).toBe(0)
  })

  it('shows a thread that opens on it once its height is known, or after a moment', () => {
    const known = thread('known', 100)
    expect(known.timeline.style.opacity).toBe('0')
    post(known.frame, 'resize', 42)
    expect(known.timeline.style.opacity).toBe('')
    cleanup()
    // Opened again, it is known from the start.
    expect(thread('known', 100).timeline.style.opacity).toBe('')
    cleanup()
    vi.useFakeTimers()
    const silent = thread('silent', 100)
    expect(silent.timeline.style.opacity).toBe('0')
    act(() => { vi.advanceTimersByTime(OPENING_MS) })
    expect(silent.timeline.style.opacity).toBe('')
  })

  it('shows the conversation when its rows go while it waits', () => {
    const content = createRef<HTMLDivElement>()
    const Row = () => {
      const row = useRef<HTMLDivElement>(null)
      const waitFor = useContext(OpeningContext)
      useLayoutEffect(() => { waitFor(row.current!) }, [waitFor])
      return <div ref={row} />
    }
    const Rows = () => <OpeningContext.Provider value={useOpening(content)}><Row /></OpeningContext.Provider>
    const draw = (rows: boolean) => <div style={{ overflowY: 'auto' }}><div ref={content}>{rows ? <Rows /> : 'No messages'}</div></div>
    const { rerender } = render(draw(false))
    rerender(draw(true))
    expect(content.current!.style.opacity).toBe('0')
    rerender(draw(false))
    expect(content.current!.style.opacity).toBe('')
  })

  it('keeps the words below in place when it asks for another height after the app starts again', async () => {
    post(thread('again', 100).frame, 'resize', 300)
    cleanup()
    vi.resetModules()
    const { Timeline } = await import('../../src/ui/timeline/Timeline')
    const { render, cleanup: close } = await import('@testing-library/react')
    const { frame, words } = thread('again', -100, { render, Timeline })
    expect(frame.style.height).toBe('300px')
    const was = words.getBoundingClientRect().top
    post(frame, 'resize', 42)
    expect(frame.style.height).toBe('42px')
    expect(words.getBoundingClientRect().top).toBe(was)
    close()
  })

  it('knows the height again after the app starts again', async () => {
    post(thread('kept', 100).frame, 'resize', 42)
    cleanup()
    vi.resetModules()
    const { AppletCard } = await import('../../src/ui/timeline/AppletCard')
    const { render: draw } = await import('@testing-library/react')
    const { container, unmount } = draw(<AppletCard applet={{ appletId: 'applet_kept', revisionId: 'rev_1', title: 'Budget', description: '', source }} />)
    expect(container.querySelector('iframe')!.style.height).toBe('42px')
    unmount()
  })
})
