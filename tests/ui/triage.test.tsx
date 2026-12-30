import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { LONG_PRESS_MS, SELECT_PRESS_MS } from '../../src/ui/hooks/useLongPress'
import { BAR_TIP_MS } from '../../src/ui/sidebar/ThreadBatch'
import { installMatchMedia, renderApp } from './helpers'
import { currentToasts } from '../../src/ui/toast/toastStore'
import { takeBack } from '../../src/ui/state/router'
import { appComputerPins } from '../../src/connection/computerProofPort'
import type { ComputerId } from '../../src/net/ref'

/** A working localStorage: Node's own global hides jsdom's when it has no storage file. */
function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

/** jsdom has no PointerEvent: a MouseEvent that carries what the gestures read. */
class TestPointerEvent extends MouseEvent {
  readonly pointerType: string
  readonly isPrimary: boolean
  readonly pointerId: number
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerType = init.pointerType ?? 'mouse'
    this.isPrimary = init.isPrimary ?? true
    this.pointerId = init.pointerId ?? 1
  }
}

beforeEach(() => {
  if (typeof window.PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', TestPointerEvent)
  vi.stubGlobal('localStorage', memoryStorage())
  installMatchMedia()
  // A fake clock that still runs on its own, so the app's own waits and findBy/waitFor keep working, while the holds
  // and pauses below jump straight to the time they test instead of sleeping it out.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Moves the clock on by `ms`, running what comes due. */
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

const renderFake = () => renderApp({ signedIn: true }).connection as FakeMousseConnection

/** Studio Mac with the `settings` grant, which routed mark seen needs; a phone does not have it by default. */
function renderGranted(): FakeMousseConnection {
  const connection = renderFake()
  connection.setThreadMenuSupport('node-studio', { regenerateTitle: true, expiry: true, markSeen: true, archiveGuard: true, mute: true, hide: true })
  return connection
}

async function studio(connection: FakeMousseConnection): Promise<FakeSession> {
  await waitFor(() => expect(connection.sessions.get('node-studio')).toBeDefined())
  return connection.sessions.get('node-studio')!
}

const titles = () => [...document.querySelectorAll('.m-sidebar__panel > .m-sb-feed .m-sb-card__title')].map((element) => element.textContent)

function card(title: string): HTMLElement {
  const found = ([...document.querySelectorAll('.m-sb-card')] as HTMLElement[]).find((element) => element.querySelector('.m-sb-card__title')?.textContent === title)
  if (!found) throw new Error(`no card ${title}`)
  return found
}

/** Holds a card like a finger, which starts selection with it picked; the lift's click is dropped on the row. */
async function holdCard(title: string) {
  const row = card(title)
  fireEvent.pointerDown(row, { pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 100 })
  await wait(SELECT_PRESS_MS + 60)
  fireEvent.pointerUp(row, { pointerType: 'touch', isPrimary: true })
  fireEvent.click(row)
}

describe('triage filters', () => {
  it('shows unread, needs-input and working threads, with their counts', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    const filters = screen.getByRole('group', { name: 'Show threads' })
    expect(within(filters).getByRole('button', { name: 'All threads' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(within(filters).getByRole('button', { name: 'Unread, 1 thread' }))
    expect(titles()).toEqual(['Relay reconnect backoff'])
    fireEvent.click(within(filters).getByRole('button', { name: 'Needs you, 1 thread' }))
    expect(titles()).toEqual(['Fetch extra Kokoro voices on first use'])
    fireEvent.click(within(filters).getByRole('button', { name: /^Working, / }))
    expect(titles()).toContain('Phone app redesign')
    expect(titles()).not.toContain('Landing page copy')
    // Archived threads belong to All only.
    expect(screen.queryByRole('button', { name: /Archived/ })).toBeNull()
  })

  it('offers All, Idle, Unread, Needs you, Working and Waiting, in that order', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    const filters = screen.getByRole('group', { name: 'Show threads' })
    expect(within(filters).getAllByRole('button').map((chip) => chip.firstChild?.textContent)).toEqual(['All', 'Idle', 'Unread', 'Needs you', 'Working', 'Waiting'])
  })

  it('Idle keeps what is neither at work nor waiting on the person, finished ones included', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(within(screen.getByRole('group', { name: 'Show threads' })).getByRole('button', { name: /^Idle, / }))
    expect(titles()).toContain('Landing page copy')
    expect(titles()).toContain('Relay reconnect backoff')
    expect(titles()).not.toContain('Phone app redesign')
    expect(titles()).not.toContain('Fetch extra Kokoro voices on first use')
    // Archived threads belong to All only.
    expect(screen.queryByRole('button', { name: /Archived/ })).toBeNull()
  })

  it('Waiting keeps a thread blocked on something that is not the person, and it folds into Working too', async () => {
    const at = Date.now() - 60_000
    // A computer that reports Waiting (its lists as this phone saved them while it is offline).
    localStorage.setItem('mousse.lists.v2::node-laptop', JSON.stringify({
      projects: [], chats: [], bots: [], receivedAt: at,
      threads: [{ id: 't-watch', title: 'Watch the deploy', createdAt: at, updatedAt: at, order: 0, pinned: false, settled: false, started: true }],
      status: { 't-watch': { state: 'waiting' } },
    }))
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    const filters = screen.getByRole('group', { name: 'Show threads' })
    // At work with Phone app redesign, under Group by status.
    expect(screen.getByRole('button', { name: 'Working · 2' })).toBeInTheDocument()
    fireEvent.click(within(filters).getByRole('button', { name: 'Waiting, 1 thread' }))
    expect(titles()).toEqual(['Watch the deploy'])
    expect(within(card('Watch the deploy')).getByLabelText('Waiting')).toBeInTheDocument()
    fireEvent.click(within(filters).getByRole('button', { name: 'Working, 1 thread' }))
    expect(titles()).toEqual(['Phone app redesign'])
    fireEvent.click(within(filters).getByRole('button', { name: /^Idle, / }))
    expect(titles()).not.toContain('Watch the deploy')
  })

  it('marks a finished thread seen when it opens', async () => {
    const connection = renderGranted()
    await screen.findByText('Relay reconnect backoff')
    const session = await studio(connection)
    fireEvent.click(card('Relay reconnect backoff'))
    await waitFor(() => expect(session.threadMenu.calls).toContainEqual({ method: 'routed.threads.markSeen', threadId: 't-relay' }))
  })

  it('does not mark seen without the computer’s settings grant (a phone’s default)', async () => {
    const connection = renderFake()
    connection.setThreadMenuSupport('node-studio', { regenerateTitle: true, expiry: true, markSeen: false, archiveGuard: true, mute: true, hide: true })
    await screen.findByText('Relay reconnect backoff')
    const session = await studio(connection)
    fireEvent.click(card('Relay reconnect backoff'))
    await screen.findByLabelText('Message')
    await wait(100)
    expect(session.threadMenu.calls).toEqual([])
  })
})

describe('group by status', () => {
  const section = () => screen.queryByRole('region', { name: /^Working · / })

  it('is on by default: threads at work fold into a closed Working section under the others, above Archived', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    const toggle = screen.getByRole('button', { name: 'Working · 1' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Phone app redesign')).toBeNull()
    // Under the list and above Archived.
    const archived = screen.getByRole('button', { name: /Archived/ })
    expect(card('Landing page copy').compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(toggle.compareDocumentPosition(archived) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Opened, it stays open next time.
    fireEvent.click(toggle)
    expect(within(section()!).getByText('Phone app redesign')).toBeInTheDocument()
    expect(localStorage.getItem('mousse.sidebar.workingOpen')).toBe('1')
  })

  it('remembers the Working section open', async () => {
    localStorage.setItem('mousse.sidebar.workingOpen', '1')
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    expect(screen.getByRole('button', { name: 'Working · 1' })).toHaveAttribute('aria-expanded', 'true')
    expect(within(section()!).getByText('Phone app redesign')).toBeInTheDocument()
  })

  it('shows the working threads plainly under the Working chip, and opens the section while searching', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(within(screen.getByRole('group', { name: 'Show threads' })).getByRole('button', { name: 'Working, 1 thread' }))
    expect(titles()).toEqual(['Phone app redesign'])
    expect(section()).toBeNull()

    fireEvent.click(within(screen.getByRole('group', { name: 'Show threads' })).getByRole('button', { name: 'All threads' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'redesign' } })
    expect(within(section()!).getByText('Phone app redesign')).toBeInTheDocument()
  })

  it('turns off from the filter sheet, and stays off', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'Filter threads' }))
    const item = within(await screen.findByRole('dialog', { name: 'Filter threads' })).getByRole('menuitemcheckbox', { name: /Group by status/ })
    expect(item).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(item)
    expect(section()).toBeNull()
    expect(titles()).toContain('Phone app redesign')
    expect(localStorage.getItem('mousse.sidebar.groupByStatus')).toBe('0')
  })

  it('stays off once turned off', async () => {
    localStorage.setItem('mousse.sidebar.groupByStatus', '0')
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    expect(titles()).toContain('Phone app redesign')
    expect(section()).toBeNull()
  })
})

describe('selecting threads', () => {
  it('pins several threads at once and leaves selection mode', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    fireEvent.click(card('Fetch extra Kokoro voices on first use'))
    expect(card('Landing page copy')).toHaveAttribute('aria-pressed', 'true')
    // A tap in selection mode picks the thread; it does not open it.
    expect(screen.queryByLabelText('Message')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pin 2 threads' }))
    expect(await screen.findByText('Pinned: 2 threads.')).toBeInTheDocument()
    expect(screen.queryByRole('toolbar')).toBeNull()
    await waitFor(() => expect(session.threadMenu.calls.map((call) => call.threadId).sort()).toEqual(['t-landing', 't-voices']))
    expect(session.threadMenu.calls.every((call) => call.method === 'threads.pin' && call.value === true)).toBe(true)
  })

  it('asks before archiving a working thread, and can archive only the others', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: /^Working · / }))
    fireEvent.click(card('Phone app redesign'))
    fireEvent.click(screen.getByRole('button', { name: 'Archive 2 threads' }))
    const dialog = await screen.findByRole('dialog', { name: 'This thread is still working' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive 1 thread, keep working ones' }))
    expect(await screen.findByText('Archived “Landing page copy”.')).toBeInTheDocument()
    expect(session.threadMenu.calls).toEqual([{ method: 'threads.archive', threadId: 't-landing', value: true }])

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(session.threadMenu.calls.at(-1)).toEqual({ method: 'threads.archive', threadId: 't-landing', value: false }))
  })

  it('marks unread threads read, and starts from a row’s options', async () => {
    const connection = renderGranted()
    await screen.findByText('Relay reconnect backoff')
    const session = await studio(connection)
    fireEvent.keyDown(card('Relay reconnect backoff'), { key: 'F10', shiftKey: true })
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('menuitem', { name: /Select/ }))
    expect(card('Relay reconnect backoff')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(await screen.findByRole('button', { name: 'Mark 1 thread read' }))
    await waitFor(() => expect(session.threadMenu.calls).toEqual([{ method: 'routed.threads.markSeen', threadId: 't-relay' }]))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Unread, / })).toHaveAccessibleName('Unread, 0 threads'))
  })
})

describe('the selection bar', () => {
  it('unarchives archived threads picked together, with Undo, and offers them no Pin', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    fireEvent.click(screen.getByRole('button', { name: 'Archive Scratch notes' }))
    expect(await screen.findByText('Archived “Scratch notes”.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Archived/ }))
    await holdCard('Landing page copy')
    fireEvent.click(card('Swap lucide for Hugeicons'))
    const bar = screen.getByRole('toolbar')
    // With an open thread picked too, the bar pins and archives that one, as Pin pins until every one is pinned.
    expect(within(bar).getByRole('button', { name: 'Pin 1 thread' })).toBeEnabled()
    expect(within(bar).getByRole('button', { name: 'Archive 1 thread' })).toBeEnabled()
    expect(within(bar).queryByRole('button', { name: /^Unarchive/ })).toBeNull()

    fireEvent.click(card('Landing page copy'))
    fireEvent.click(card('Scratch notes'))
    expect(within(bar).queryByRole('button', { name: /^(Pin|Unpin|Archive) / })).toBeNull()
    fireEvent.click(within(bar).getByRole('button', { name: 'Unarchive 2 threads' }))
    expect(await screen.findByText('Unarchived: 2 threads.')).toBeInTheDocument()
    expect(screen.queryByRole('toolbar')).toBeNull()
    const unarchived = [{ method: 'threads.archive', threadId: 't-icons', value: false }, { method: 'threads.archive', threadId: 't-scratch', value: false }]
    await waitFor(() => expect(session.threadMenu.calls.slice(1)).toEqual(unarchived))

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(session.threadMenu.calls.slice(3)).toEqual(unarchived.map((call) => ({ ...call, value: true }))))
  })

  it('shows Mark read only while a picked thread shows Done', async () => {
    const connection = renderGranted()
    await screen.findByText('Relay reconnect backoff')
    await studio(connection)
    await holdCard('Landing page copy')
    await wait(50)
    const bar = screen.getByRole('toolbar')
    expect(within(bar).queryByRole('button', { name: /^Mark / })).toBeNull()
    fireEvent.click(card('Relay reconnect backoff'))
    expect(await within(bar).findByRole('button', { name: 'Mark 1 thread read' })).toHaveAttribute('title', 'Mark read')
  })

  it('names each button when held, without acting, and greys none of them out', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    const bar = screen.getByRole('toolbar')
    for (const button of within(bar).getAllByRole('button')) {
      expect(button).toBeEnabled()
      expect(button.title).not.toBe('')
    }
    const archive = within(bar).getByRole('button', { name: 'Archive 1 thread' })
    fireEvent.pointerDown(archive, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 800 })
    await wait(LONG_PRESS_MS + 60)
    expect(within(archive).getByText('Archive')).toBeInTheDocument()
    fireEvent.pointerUp(archive, { pointerType: 'touch', isPrimary: true })
    fireEvent.click(archive)
    await wait(BAR_TIP_MS)
    expect(within(archive).queryByText('Archive')).toBeNull()
    expect(session.threadMenu.calls).toEqual([])
    expect(screen.getByRole('toolbar')).toBeInTheDocument()
  })
})

describe('the selection bar under changes and fingers', () => {
  it('does nothing on a lift when another device changed what the pressed button does', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    const button = within(screen.getByRole('toolbar')).getByRole('button', { name: 'Archive 1 thread' })
    fireEvent.pointerDown(button, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 800 })
    // The desktop archives the thread while the finger is down: the same button now says Unarchive.
    await act(() => session.threadMenu.archive('t-landing', true))
    await waitFor(() => expect(button).toHaveAccessibleName('Unarchive 1 thread'))
    const before = session.threadMenu.calls.length
    fireEvent.pointerUp(button, { pointerType: 'touch', isPrimary: true })
    fireEvent.click(button)
    await wait(50)
    expect(session.threadMenu.calls).toHaveLength(before)
    expect(screen.getByRole('toolbar')).toBeInTheDocument()

    // A new tap does what the button says now.
    fireEvent.pointerDown(button, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 800 })
    fireEvent.pointerUp(button, { pointerType: 'touch', isPrimary: true })
    fireEvent.click(button)
    await waitFor(() => expect(session.threadMenu.calls.at(-1)).toEqual({ method: 'threads.archive', threadId: 't-landing', value: false }))
  })

  it('keeps a held button’s name on screen at either edge', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    await studio(connection)
    await holdCard('Landing page copy')
    const width = window.innerWidth
    // Where each name would land centred over its button: the first one starts left of the screen, the last ends right of it.
    const measured = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const at = this.textContent === 'Done selecting' ? -18 : this.textContent === 'Options' ? width - 40 : 100
      return { left: at, right: at + 100, top: 0, bottom: 30, width: 100, height: 30, x: at, y: 0, toJSON: () => ({}) } as DOMRect
    })
    onTestFinished(() => measured.mockRestore())
    const bar = screen.getByRole('toolbar')
    const holdButton = async (name: string) => {
      const button = within(bar).getByRole('button', { name })
      fireEvent.pointerDown(button, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 800 })
      await wait(LONG_PRESS_MS + 60)
      fireEvent.pointerUp(button, { pointerType: 'touch', isPrimary: true })
      return button.querySelector('.m-select-bar__tip') as HTMLElement
    }
    expect((await holdButton('Done selecting')).style.getPropertyValue('--tip-shift')).toBe('26px')
    expect((await holdButton('Options for Landing page copy')).style.getPropertyValue('--tip-shift')).toBe('-68px')
    expect((await holdButton('Archive 1 thread')).style.getPropertyValue('--tip-shift')).toBe('')
  })

  it('lets a tap on another button through right after a held one let go', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    const bar = screen.getByRole('toolbar')
    const archive = within(bar).getByRole('button', { name: 'Archive 1 thread' })
    fireEvent.pointerDown(archive, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 800 })
    await wait(LONG_PRESS_MS + 60)
    expect(within(archive).getByText('Archive')).toBeInTheDocument()
    fireEvent.pointerCancel(archive, { pointerType: 'touch', isPrimary: true })
    fireEvent.click(within(bar).getByRole('button', { name: 'Done selecting' }))
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(session.threadMenu.calls).toEqual([])
  })

  describe('Copy reference', () => {
    const STUDIO = `cmp_${'0123456789abcdefghjkmnpqrs'}` as ComputerId
    /** The phone's clipboard; `refuse` makes every way to write it fail. */
    function clipboard(refuse = false) {
      const writeText = vi.fn(async (_text: string) => { if (refuse) throw new Error('refused') })
      const before = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
      onTestFinished(() => {
        if (before) Object.defineProperty(navigator, 'clipboard', before)
        else Reflect.deleteProperty(navigator, 'clipboard')
      })
      return writeText
    }

    it('copies the picked thread’s link, which names its computer the same on every device, and ends selection', async () => {
      const writeText = clipboard()
      await appComputerPins().pin('node-studio', 'enrollment', STUDIO)
      onTestFinished(() => appComputerPins().forget('node-studio'))
      renderFake()
      await screen.findByText('Landing page copy')
      await holdCard('Landing page copy')
      const button = within(screen.getByRole('toolbar')).getByRole('button', { name: 'Copy reference to 1 thread' })
      expect(button).toHaveAttribute('title', 'Copy reference')
      fireEvent.click(button)
      expect(writeText.mock.calls).toEqual([[`mousse://thread/${STUDIO}:t-landing`]])
      expect(await screen.findByText('Reference copied')).toBeInTheDocument()
      expect(screen.queryByRole('toolbar')).toBeNull()
    })

    it('copies several as one link per line, by the thread’s own id where the computer has not proved its id', async () => {
      const writeText = clipboard()
      renderFake()
      await screen.findByText('Landing page copy')
      await holdCard('Landing page copy')
      fireEvent.click(card('Relay reconnect backoff'))
      fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Copy references to 2 threads' }))
      expect(writeText.mock.calls[0]![0].split('\n').sort()).toEqual(['mousse://thread/t-landing', 'mousse://thread/t-relay'])
      expect(await screen.findByText('References copied')).toBeInTheDocument()
    })

    it('says so when the phone refuses the copy', async () => {
      clipboard(true)
      renderFake()
      await screen.findByText('Landing page copy')
      await holdCard('Landing page copy')
      fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Copy reference to 1 thread' }))
      expect(await screen.findByText('Could not copy')).toBeInTheDocument()
    })
  })

  it('keeps the other buttons in place when Mark read goes because Done cleared elsewhere', async () => {
    const connection = renderGranted()
    await screen.findByText('Relay reconnect backoff')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    fireEvent.click(card('Relay reconnect backoff'))
    const bar = screen.getByRole('toolbar')
    await within(bar).findByRole('button', { name: 'Mark 1 thread read' })
    // The actions sit at the bar's right end: a button keeps its place while the ones to its right stay the same.
    const rightOfPin = () => {
      const names = within(bar).getAllByRole('button').map((button) => button.getAttribute('aria-label'))
      return names.slice(names.indexOf('Pin 1 thread') + 1)
    }
    const before = rightOfPin()
    await act(() => session.threadMenu.markSeen('t-relay'))
    await waitFor(() => expect(within(bar).queryByRole('button', { name: /^Mark / })).toBeNull())
    expect(rightOfPin()).toEqual(before)
  })
})

describe('swipe to archive', () => {
  it('archives a thread swiped to the left, with Undo, and the lift does not open it', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    const row = card('Landing page copy')
    fireEvent.pointerDown(row, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 100 })
    fireEvent.pointerMove(row, { pointerType: 'touch', isPrimary: true, clientX: 240, clientY: 102 })
    fireEvent.pointerMove(row, { pointerType: 'touch', isPrimary: true, clientX: 150, clientY: 104 })
    fireEvent.pointerUp(row, { pointerType: 'touch', isPrimary: true })
    fireEvent.click(row)
    // A toast over the dock says so, with Undo; nothing is added under the search.
    const archived = await screen.findByText('Archived “Landing page copy”.')
    const toasts = screen.getByRole('region', { name: 'Notifications' })
    expect(toasts).toContainElement(archived)
    expect(within(toasts).getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(document.querySelector('.m-home .m-notice')).toBeNull()
    expect(screen.queryByLabelText('Message')).toBeNull()
    expect(session.threadMenu.calls).toEqual([{ method: 'threads.archive', threadId: 't-landing', value: true }])
  })

  it('a short drag does nothing, and screen readers get the same action by name', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    const row = card('Landing page copy')
    fireEvent.pointerDown(row, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 100 })
    fireEvent.pointerMove(row, { pointerType: 'touch', isPrimary: true, clientX: 260, clientY: 100 })
    fireEvent.pointerUp(row, { pointerType: 'touch', isPrimary: true })
    // The drag's lift swallows its own click for a moment, as a swipe's does.
    await wait(450)
    expect(session.threadMenu.calls).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: /^Working · / }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive Phone app redesign' }))
    expect(await screen.findByRole('dialog', { name: 'This thread is still working' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Archive and stop' }))
    await waitFor(() => expect(session.threadMenu.calls).toEqual([{ method: 'threads.archive', threadId: 't-redesign', value: true, force: true }]))
  })
})

describe('a thread the computer will not archive', () => {
  const feed = () => within(document.querySelector<HTMLElement>('.m-sidebar__panel > .m-sb-feed')!)

  it('says what is left in it and hides it instead, for as long as picked, with Undo', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    const at = new Date()
    at.setHours(23, 59, 0, 0)
    session.background.set('t-landing', { work: { providerWork: false, items: [{ id: 'w', kind: 'wake', description: 'Check', until: at.toISOString() }] } })
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    const dialog = await screen.findByRole('dialog', { name: 'Not archived' })
    expect(dialog).toHaveTextContent(`Archiving “Landing page copy” stops: Wake-up at ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`)
    expect(feed().getByText('Landing page copy')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide instead' }))
    const hide = screen.getByRole('dialog', { name: 'Hide “Landing page copy”' })
    expect(within(hide).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['For 1 hour', 'For 4 hours', 'For 1 day', 'For 1 week', 'Until reply', 'Forever'])
    fireEvent.click(within(hide).getByRole('menuitem', { name: 'Until reply' }))
    expect(await screen.findByText('Hid “Landing page copy” until reply.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(feed().queryByText('Landing page copy')).toBeNull()
    expect(session.threadMenu.calls).toEqual([
      { method: 'threads.archive', threadId: 't-landing', value: true },
      { method: 'threads.setHide', threadId: 't-landing', value: { mode: 'until_reply' } },
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(feed().getByText('Landing page copy')).toBeInTheDocument())
    expect(session.threadMenu.calls.at(-1)).toEqual({ method: 'threads.setHide', threadId: 't-landing', value: null })
  })

  it('leaves the thread as it was when either step is closed, one Back each', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    session.threadMenu.busyAlso.add('t-landing')
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    expect(await screen.findByRole('dialog', { name: 'Not archived' })).toHaveTextContent('stops: npm run dev.')
    fireEvent.click(screen.getByRole('button', { name: 'Hide instead' }))
    act(() => { expect(takeBack()).toBe(true) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(takeBack()).toBe(false)
    expect(feed().getByText('Landing page copy')).toBeInTheDocument()
    expect(session.threadMenu.calls).toHaveLength(1)
  })

  it('archives the picked threads that can be and offers to hide the refused ones together', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    session.threadMenu.busyAlso.add('t-landing').add('t-relay')
    await holdCard('Landing page copy')
    fireEvent.click(card('Relay reconnect backoff'))
    fireEvent.click(card('Scratch notes'))
    fireEvent.click(screen.getByRole('button', { name: 'Archive 3 threads' }))
    const dialog = await screen.findByRole('dialog', { name: '2 threads not archived' })
    expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual(titles().filter((title) => ['Landing page copy', 'Relay reconnect backoff'].includes(title)).map((title) => `${title}: npm run dev`))
    expect(await screen.findByText('Archived “Scratch notes”.')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide instead' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Hide 2 threads' })).getByRole('menuitem', { name: 'Forever' }))
    expect(await screen.findByText('Hid: 2 threads.')).toBeInTheDocument()
    expect(session.threadMenu.calls.filter((call) => call.method === 'threads.setHide').map((call) => call.threadId).sort()).toEqual(['t-landing', 't-relay'])
  })

  it('offers to hide a thread that shows working too, and archives the others', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: /^Working · / }))
    fireEvent.click(card('Phone app redesign'))
    fireEvent.click(screen.getByRole('button', { name: 'Archive 2 threads' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'This thread is still working' })).getByRole('button', { name: 'Archive 1 thread, hide working ones' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Hide “Phone app redesign”' })).getByRole('menuitem', { name: 'For 1 hour' }))
    await waitFor(() => expect(session.threadMenu.calls).toHaveLength(2))
    expect(session.threadMenu.calls).toEqual(expect.arrayContaining([
      { method: 'threads.archive', threadId: 't-landing', value: true },
      expect.objectContaining({ method: 'threads.setHide', threadId: 't-redesign' }),
    ]))
  })

  it('asks about one refusal at a time', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    session.threadMenu.busyAlso.add('t-landing').add('t-scratch')
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive Scratch notes' }))
    await waitFor(() => expect(session.threadMenu.calls).toHaveLength(2))
    expect(await screen.findByRole('dialog', { name: 'Not archived' })).toHaveTextContent('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'Hide instead' }))
    // The second refusal does not take the sheet from under a finger.
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Hide “Landing page copy”' })).getByRole('menuitem', { name: 'Forever' }))
    expect(await screen.findByRole('dialog', { name: 'Not archived' })).toHaveTextContent('Scratch notes')
  })

  it('shows the thread again, with the reason, when the computer refuses to hide it', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    session.threadMenu.busyAlso.add('t-landing')
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Hide instead' }))
    session.threadMenu.failNext = 'Disk full'
    fireEvent.click(screen.getByRole('menuitem', { name: 'Forever' }))
    expect(await screen.findByText('Disk full')).toBeInTheDocument()
    expect(feed().getByText('Landing page copy')).toBeInTheDocument()
  })

  it('does not offer Hide where the computer has none', async () => {
    const connection = renderFake()
    connection.setThreadMenuSupport('node-studio', { regenerateTitle: true, expiry: true, markSeen: false, archiveGuard: true, mute: true, hide: false })
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    session.threadMenu.busyAlso.add('t-landing')
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    const dialog = await screen.findByRole('dialog', { name: 'Not archived' })
    expect(within(dialog).queryByRole('button', { name: 'Hide instead' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive and stop' }))
    await waitFor(() => expect(session.threadMenu.calls.at(-1)).toEqual({ method: 'threads.archive', threadId: 't-landing', value: true, force: true }))
  })
})

describe('Back on the list', () => {
  const back = () => { let took = false; act(() => { took = takeBack() }); return took }

  it('ends selection first, after a sheet open over it, and only then leaves', async () => {
    renderFake()
    await screen.findByText('Landing page copy')
    expect(back()).toBe(false)
    await holdCard('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'Filter threads' }))
    expect(back()).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('toolbar', { name: '1 thread selected' })).toBeInTheDocument()
    expect(back()).toBe(true)
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(back()).toBe(false)
  })

  it('leaves a search before it leaves the app', async () => {
    renderFake()
    await screen.findByText('Landing page copy')
    fireEvent.change(screen.getByPlaceholderText('Search threads'), { target: { value: 'landing' } })
    await holdCard('Landing page copy')
    expect(back()).toBe(true)
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.getByPlaceholderText('Search threads')).toHaveValue('landing')
    expect(back()).toBe(true)
    expect(screen.getByPlaceholderText('Search threads')).toHaveValue('')
    expect(back()).toBe(false)
  })
})

describe('new thread, project first', () => {
  it('lists every computer’s projects and moves to the computer that has the one picked', async () => {
    const at = Date.now() - 60_000
    // What this phone saved from Travel laptop (offline): a project Studio Mac does not have, and one it does.
    localStorage.setItem('mousse.lists.v2::node-laptop', JSON.stringify({
      projects: [{ id: 'p-notes', name: 'notes', order: 0, pinned: false }, { id: 'p-m', name: 'Mousse', order: 1, pinned: false }],
      threads: [], chats: [], bots: [], status: {}, receivedAt: at,
    }))
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Project, mousse' }))
    const projects = await screen.findByRole('dialog', { name: 'Project' })
    // "mousse" on Studio Mac and "Mousse" on the laptop are one choice.
    expect(within(projects).getByText('Studio Mac, Travel laptop (offline)')).toBeInTheDocument()
    fireEvent.click(within(projects).getByText('notes'))
    expect(await screen.findByRole('button', { name: 'Computer, Travel laptop' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Project, notes' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Computer, Travel laptop' }))
    const computers = await screen.findByRole('dialog', { name: 'Run on' })
    expect(within(computers).getByText('Online · No notes here')).toBeInTheDocument()
    expect(within(computers).getByText('Offline · Has notes')).toBeInTheDocument()
  })
})

describe('archive safeguards and results', () => {
  it('does not take a lost archive answer as “still working”: it checks the thread and says it could not confirm', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    session.threadMenu.failNext = 'outcome_uncertain'
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    expect(await screen.findByText('The computer couldn’t confirm this. Check the thread list, then try again.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(session.threadMenu.calls).toEqual([{ method: 'threads.archive', threadId: 't-landing', value: true }])
    expect(within(document.querySelector('.m-sidebar__panel > .m-sb-feed')!).getByText('Landing page copy')).toBeInTheDocument()
  })

  it('counts an archive whose answer was lost as done when the thread is archived now', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    session.threadMenu.uncertainNext = true
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    expect(await screen.findByText('Archived “Landing page copy”.')).toBeInTheDocument()
    expect(session.threadMenu.calls).toEqual([{ method: 'threads.archive', threadId: 't-landing', value: true }])
  })

  it('on an older computer asks before archiving even an idle thread, then archives with its say-so', async () => {
    const connection = renderFake()
    connection.setThreadMenuSupport('node-studio', { regenerateTitle: true, expiry: true, markSeen: false, archiveGuard: false, mute: true, hide: true })
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    const dialog = await screen.findByRole('dialog', { name: 'Stop and archive?' })
    expect(session.threadMenu.calls).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive and stop' }))
    await waitFor(() => expect(session.threadMenu.calls).toEqual([{ method: 'threads.settle', threadId: 't-landing', value: true }]))
  })

  it('keeps Undo for the threads that changed when others were refused, and counts the refusals', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    await holdCard('Landing page copy')
    fireEvent.click(card('Scratch notes'))
    session.threadMenu.failNext = 'Disk full'
    fireEvent.click(screen.getByRole('button', { name: 'Archive 2 threads' }))
    expect(await screen.findByText('Archived: 1 thread. 1 thread didn’t change: Disk full.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(session.threadMenu.calls.at(-1)).toMatchObject({ method: 'threads.archive', value: false }))
  })

  it('offers Undo after a swipe unarchives a thread', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    fireEvent.click(screen.getByRole('button', { name: /Archived/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive Swap lucide for Hugeicons' }))
    expect(await screen.findByText('Unarchived “Swap lucide for Hugeicons”.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(session.threadMenu.calls.at(-1)).toEqual({ method: 'threads.archive', threadId: 't-icons', value: true }))
  })

  it('offers Undo only for the newest archive or unarchive: starting one takes back the older ones', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    await screen.findByText('Archived “Landing page copy”.')
    fireEvent.click(screen.getByRole('button', { name: /^Archived/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Unarchive Landing page copy' }))
    await screen.findByText('Unarchived “Landing page copy”.')
    fireEvent.click(await screen.findByRole('button', { name: 'Archive Landing page copy' }))
    await waitFor(() => expect(session.threadMenu.calls).toHaveLength(3))
    await waitFor(() => expect(currentToasts().map((toast) => toast.message)).toEqual(['Archived “Landing page copy”.']))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(session.threadMenu.calls.map((call) => call.value)).toEqual([true, false, true, false]))
  })

  it('gives no Undo to an older change that finishes after a newer one started', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    // The computer takes its time over the first archive.
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const archive = session.threadMenu.archive.bind(session.threadMenu)
    session.threadMenu.archive = async (threadId, archived, force) => {
      if (threadId === 't-landing') await held
      return archive(threadId, archived, force)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive Scratch notes' }))
    await screen.findByText('Archived “Scratch notes”.')
    release()
    await screen.findByText('Archived “Landing page copy”.')
    const offered = currentToasts().map((toast) => [toast.message, toast.action?.label])
    expect(offered).toContainEqual(['Archived “Landing page copy”.', undefined])
    expect(offered).toContainEqual(['Archived “Scratch notes”.', 'Undo'])
  })

  it('takes back the Undo when the list is left for Settings', async () => {
    renderFake()
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    await screen.findByText('Archived “Landing page copy”.')
    expect(currentToasts().some((toast) => toast.action?.label === 'Undo')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await screen.findByRole('heading', { name: 'Settings' })
    expect(currentToasts().some((toast) => toast.action?.label === 'Undo')).toBe(false)
  })

  it('takes back the Undo when a thread opens over the list', async () => {
    renderFake()
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'Archive Landing page copy' }))
    await screen.findByText('Archived “Landing page copy”.')
    // The drag's lift swallows its own click for a moment.
    await wait(450)
    fireEvent.click(card('Scratch notes'))
    await screen.findByLabelText('Message')
    expect(currentToasts().some((toast) => toast.action?.label === 'Undo')).toBe(false)
  })

  it('clears Unread at once when marking read, before the computer answers', async () => {
    const connection = renderGranted()
    await screen.findByText('Relay reconnect backoff')
    const session = await studio(connection)
    await holdCard('Relay reconnect backoff')
    fireEvent.click(await screen.findByRole('button', { name: 'Mark 1 thread read' }))
    // Within a moment, well before the computer answers (the demo computer takes its time).
    await waitFor(() => expect(screen.getByRole('button', { name: /^Unread, / })).toHaveAccessibleName('Unread, 0 threads'), { timeout: 100, interval: 5 })
    expect(session.threadMenu.calls).toEqual([{ method: 'routed.threads.markSeen', threadId: 't-relay' }])
  })

  it('hides Mark read when no picked thread’s computer offers it', async () => {
    const connection = renderFake()
    connection.setThreadMenuSupport('node-studio', { regenerateTitle: true, expiry: true, markSeen: false, archiveGuard: true, mute: true, hide: true })
    await screen.findByText('Relay reconnect backoff')
    await studio(connection)
    await holdCard('Relay reconnect backoff')
    await wait(50)
    expect(screen.queryByRole('button', { name: /^Mark / })).toBeNull()
  })
})

describe('swipe and taps', () => {
  it('drops only the swiped row’s click, so a tap elsewhere right after still works', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    await studio(connection)
    const row = card('Landing page copy')
    fireEvent.pointerDown(row, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 100 })
    fireEvent.pointerMove(row, { pointerType: 'touch', isPrimary: true, clientX: 150, clientY: 100 })
    fireEvent.pointerUp(row, { pointerType: 'touch', isPrimary: true })
    // No lift click arrived on the row; the next tap opens another thread at once.
    fireEvent.click(card('Scratch notes'))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
  })
})

describe('new thread, offline computer', () => {
  it('can pick a project from another computer while the remembered one is offline with nothing saved', async () => {
    localStorage.setItem('mousse.newThread.computer', 'node-laptop')
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }))
    expect(await screen.findByRole('button', { name: 'Computer, Travel laptop' })).toBeInTheDocument()
    const project = await screen.findByRole('button', { name: /^Project, / })
    await waitFor(() => expect(project).not.toBeDisabled())
    fireEvent.click(project)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Project' })).getByText('website'))
    expect(await screen.findByRole('button', { name: 'Computer, Studio Mac' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Project, website' })).toBeInTheDocument()
  })
})

describe('gestures and the new thread composer', () => {
  it('does not archive when the finger that started selection moves on', async () => {
    const connection = renderFake()
    await screen.findByText('Landing page copy')
    const session = await studio(connection)
    const row = card('Landing page copy')
    fireEvent.pointerDown(row, { pointerType: 'touch', isPrimary: true, clientX: 300, clientY: 100 })
    await wait(600)
    expect(screen.getByRole('toolbar', { name: '1 thread selected' })).toBeInTheDocument()
    fireEvent.pointerMove(row, { pointerType: 'touch', isPrimary: true, clientX: 150, clientY: 100 })
    fireEvent.pointerUp(row, { pointerType: 'touch', isPrimary: true })
    // Past the hold's guard on the lift's click, which would take the next test's first tap.
    await wait(450)
    expect(session.threadMenu.calls).toEqual([])
  })

  it('keeps the composer, and what it holds, when another project on the same computer is picked', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }))
    const project = await screen.findByRole('button', { name: /^Project, / }, { timeout: 5_000 })
    await waitFor(() => expect(project).not.toBeDisabled(), { timeout: 5_000 })
    const field = screen.getByLabelText('Message')
    fireEvent.click(project)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Project' })).getByText('website'))
    expect(await screen.findByRole('button', { name: 'Project, website' }, { timeout: 5_000 })).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toBe(field)
  }, 20_000)
})
