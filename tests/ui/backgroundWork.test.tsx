import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeBackground } from '../../src/ui/dev/fakeBackground'
import { NetError } from '../../src/net/errors'
import { dueIn, elapsed } from '../../src/ui/components/BackgroundWork'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())
afterEach(() => vi.restoreAllMocks())

const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }]
const OTHER = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }]

const row = () => screen.findByRole('group', { name: 'Background work' })
const words = (of: HTMLElement) => within(of).getByRole('button', { name: /^(Subagent|Command|Monitor|Wake-up|Waiting|Scheduled job): / })
/** The sheet with one line per job, from a tap on the row. */
const openSheet = async () => {
  fireEvent.click(words(await row()))
  return screen.findByRole('list', { name: 'What runs in the background' })
}
const titles = (list: HTMLElement) => [...list.querySelectorAll('.m-bg-row__title')].map((title) => title.childNodes[1]!.textContent)
const backgroundOf = (connection: unknown) => (connection as FakeMousseConnection).sessions.get('node-studio')!.background
const hour = 3_600_000

describe('background work above the message box', () => {
  it('is one row for all of it: how many run, their names, and a ring each that turns only while it works', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    const region = await row()
    expect(region.querySelector('.m-box-row__title')).toHaveTextContent('4 in the background')
    expect(region.querySelector('.m-box-row__detail')).toHaveTextContent('Review the tablet layout, npm test, Deploy log, Check CI')
    // Each job's kind, state and time are in the row's name.
    expect(words(region)).toHaveAccessibleName(/^Subagent: Review the tablet layout, running, 2m 1\ds\. Command: npm test, running, 1m 1\ds\. Monitor: Deploy log, running, 10m 0\ds\. Wake-up: Check CI, waiting to wake, when acme\/mobile-app#128 merges$/)
    // Three rings at most, each in its kind's colour.
    expect([...region.querySelectorAll('.m-bg-ring')].map((ring) => ring.getAttribute('data-tone'))).toEqual(['agent', 'command', 'monitor'])
    // A wake-up that only waits does not turn.
    const list = await openSheet()
    expect([...list.querySelectorAll('.m-bg-ring')].map((ring) => ring.hasAttribute('data-turning'))).toEqual([true, true, true, false])
    // The row is over the message box, in its area.
    const composerArea = region.closest('.m-thread__composer')!
    expect(composerArea).not.toBeNull()
    expect(region.compareDocumentPosition(within(composerArea as HTMLElement).getByLabelText('Message')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('names one job and its time, says “running” of several only when all of them run, and goes when the work ends', async () => {
    const { connection } = renderApp({ signedIn: true, routes: OTHER })
    await screen.findByLabelText('Message')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('group', { name: 'Background work' })).not.toBeInTheDocument()

    const item = (id: string) => ({ id, kind: 'background' as const, description: id, startedAt: new Date().toISOString(), until: new Date(Date.now() + hour).toISOString() })
    backgroundOf(connection).set('t-voices', { work: { providerWork: false, items: [item('build')] } })
    const region = await row()
    expect(region.querySelector('.m-box-row__title')).toHaveTextContent('build')
    expect(region.querySelector('.m-box-row__detail')?.textContent).toMatch(/^Command · \ds$/)

    backgroundOf(connection).set('t-voices', { work: { providerWork: false, items: [item('build'), item('lint')] } })
    await waitFor(() => expect(region.querySelector('.m-box-row__title')).toHaveTextContent('2 running'))

    backgroundOf(connection).set('t-voices', { work: { providerWork: false, items: [] } })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Background work' })).not.toBeInTheDocument())
    expect(document.querySelector('.m-box-bar')).toBeNull()
  })

  it('shows nothing when the computer does not send background work to phones', async () => {
    vi.spyOn(FakeBackground.prototype, 'offered').mockResolvedValue(false)
    renderApp({ signedIn: true, routes: THREAD })
    await screen.findByLabelText('Message')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('group', { name: 'Background work' })).not.toBeInTheDocument()
  })

  it('lists every kind in the sheet with its own icon, and a timed wake-up’s wait as a bar', async () => {
    const { connection } = renderApp({ signedIn: true, routes: OTHER })
    await screen.findByLabelText('Message')
    const now = Date.now()
    const iso = (ms: number) => new Date(now + ms).toISOString()
    backgroundOf(connection).set('t-voices', {
      work: {
        providerWork: false,
        items: [
          { id: 'h', kind: 'keep_working', description: 'Waiting on CI', startedAt: iso(-60_000), until: iso(hour) },
          { id: 'w', kind: 'wake', description: 'Look again', startedAt: iso(-hour), until: iso(hour) },
        ],
        jobs: [{ id: 'j', name: 'Daily digest', schedule: { kind: 'daily' }, nextRunAt: null, paused: true }],
      },
    })
    const list = await openSheet()
    const rows = within(list).getAllByRole('listitem')
    expect(rows.every((row) => row.querySelector('.m-bg-ring__icon svg'))).toBe(true)
    // Each row's kind is read out, as its icon shows it.
    expect(rows.map((row) => row.querySelector('.m-bg-row__title')?.textContent)).toEqual([
      'Waiting: Waiting on CI, running',
      'Wake-up: Look again, waiting to wake',
      'Scheduled job: Daily digest, paused',
    ])
    const bar = within(rows[1]!).getByRole('progressbar', { name: 'Look again: time waited' })
    expect(Number(bar.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(49)
    expect(within(rows[1]!).getByText(/^in (59|60)m$|^in 1h 00m$/)).toBeInTheDocument()
    // A scheduled job outlives the thread: nothing to stop or cancel here.
    expect(within(rows[2]!).queryByRole('button')).not.toBeInTheDocument()
  })

  it('turns only the ring: the kind’s icon in the middle stays still, in the sheet and in the row', async () => {
    // The selectors that set the turning animation, as app.css writes them (jsdom does not load the stylesheet).
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    const turning = [...css.matchAll(/([^{}]+)\{[^}]*animation:\s*m-bg-turn/g)].map((rule) => rule[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim())
    expect(turning.length).toBeGreaterThan(0)
    const turns = (element: Element) => turning.some((selector) => element.matches(selector))

    renderApp({ signedIn: true, routes: THREAD })
    const region = await row()
    const list = await openSheet()
    const rings = [...list.querySelectorAll('.m-bg-ring[data-turning]'), ...region.querySelectorAll('.m-bg-ring[data-turning]')]
    expect(rings.length).toBeGreaterThan(0)
    for (const ring of rings) {
      // The ring's own drawing turns, and nothing else in it does.
      expect(turns(ring.querySelector(':scope > .m-bg-ring__svg')!)).toBe(true)
      expect([...ring.querySelectorAll('*')].filter(turns)).toEqual([ring.querySelector(':scope > .m-bg-ring__svg')])
    }
    // A kind's icon, or a subagent's provider logo (in the row too).
    const marks = [...list.querySelectorAll('.m-bg-ring__icon'), ...region.querySelectorAll('.m-bg-ring__icon')]
    expect(marks.length).toBeGreaterThan(rings.length / 2)
    for (const icon of marks) {
      expect(icon.closest('.m-bg-ring__svg')).toBeNull()
      expect(turns(icon.firstElementChild!)).toBe(false)
    }
  })

  it('keeps a long wait in the sheet from pushing out the title or the buttons', () => {
    // jsdom lays nothing out, so this reads the rule as app.css writes it (the row itself is in layout/boxBar.layout.test.tsx).
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    const meta = css.match(/\.m-bg-row__meta \{([^}]*)\}/)![1]!
    expect(meta).toMatch(/min-width: 0;/)
    expect(meta).toMatch(/max-width: /)
    expect(meta).toMatch(/overflow: hidden; text-overflow: ellipsis;/)
  })

  it('says what a wake-up waits for once in the sheet, under its title', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    const list = await openSheet()
    const row = within(list).getAllByRole('listitem')[3]!
    expect(within(row).getAllByText('when acme/mobile-app#128 merges')).toHaveLength(1)
    expect(row.querySelector('.m-bg-row__detail')).toHaveTextContent('when acme/mobile-app#128 merges')
    expect(row.querySelector('.m-bg-row__meta')).toBeNull()
    // Whole, on as many lines as it takes (the row may cut it short); other details keep to one line.
    expect(row.querySelector('.m-bg-row__detail')).toHaveAttribute('data-wrap')
    expect(within(list).getAllByRole('listitem')[2]!.querySelector('.m-bg-row__detail')).not.toHaveAttribute('data-wrap')
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    expect(css).toMatch(/\.m-bg-row__detail\[data-wrap\] \{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/)
  })

  it('says a paused job is paused', async () => {
    const { connection } = renderApp({ signedIn: true, routes: OTHER })
    await screen.findByLabelText('Message')
    backgroundOf(connection).set('t-voices', { work: { providerWork: false, items: [], jobs: [{ id: 'j', name: 'Daily digest', schedule: { kind: 'daily' }, nextRunAt: null, paused: true }] } })
    const region = await row()
    expect(region.querySelector('.m-box-row__title')).toHaveTextContent('Daily digest')
    expect(region.querySelector('.m-box-row__detail')).toHaveTextContent('Scheduled job · paused')
  })

  it('shows a subagent’s provider logo in its ring, in the row and in the sheet: its own provider, else its thread’s', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await row()
    const markOf = (element: Element) => element.querySelector('[data-mark]')?.getAttribute('data-mark')
    const rings = () => [...region.querySelectorAll('.m-bg-ring')]
    // The demo subagent runs on another account than its thread (OpenAI's): that provider's logo, in a ring that turns.
    await waitFor(() => expect(markOf(rings()[0]!)).toBe('openai'))
    expect(rings()[0]).toHaveAttribute('data-turning')
    // Other kinds have their icon in it.
    expect(markOf(rings()[1]!)).toBeUndefined()
    expect(rings()[1]!.querySelector('.m-bg-ring__icon svg')).not.toBeNull()

    // A subagent that inherited its thread's provider, and the provider's own helper agent, show the thread's logo.
    backgroundOf(connection).set('t-redesign', {
      subagents: [{ childThreadId: 'c', title: 'Inherits', state: 'working', provider: null, createdAt: new Date().toISOString(), tasks: [] }],
      work: { providerWork: true, items: [], providerTasks: [{ id: 'a', kind: 'agent', description: 'Explore' }] },
    })
    await waitFor(() => expect(region.querySelector('.m-box-row__detail')).toHaveTextContent('Inherits, Explore'))
    expect(rings().map(markOf)).toEqual(['anthropic', 'anthropic'])
    const list = await openSheet()
    expect(within(list).getAllByRole('listitem').map(markOf)).toEqual(['anthropic', 'anthropic'])
  })

  it('draws a subagent on another computer from its own instance id only, never from this thread’s provider', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await row()
    const marks = () => [...region.querySelectorAll('.m-bg-ring__icon [data-mark]')].map((mark) => mark.getAttribute('data-mark'))
    const elsewhere = { node: 'node-pc', name: 'Studio PC', online: true }
    backgroundOf(connection).set('t-redesign', {
      subagents: [
        // On that computer's default, which this phone does not know: the generic mark, not this thread's Anthropic.
        { childThreadId: 'r1', title: 'Default there', state: 'working', provider: null, computer: elsewhere, createdAt: new Date().toISOString(), tasks: [] },
        { childThreadId: 'r2', title: 'Codex there', state: 'working', provider: 'codex', computer: elsewhere, createdAt: new Date().toISOString(), tasks: [] },
        // An account this computer lists is not looked up here: its id names no provider, so the generic mark.
        { childThreadId: 'r3', title: 'Account there', state: 'working', provider: 'pi-work', computer: elsewhere, createdAt: new Date().toISOString(), tasks: [] },
      ],
      work: { providerWork: false, items: [] },
    })
    await waitFor(() => expect(region.querySelector('.m-box-row__detail')).toHaveTextContent('Default there, Codex there, Account there'))
    await waitFor(() => expect(marks()).toEqual(['mousse', 'openai', 'mousse']))
  })

  it('stops a command, cancels a wake-up and opens or stops a subagent from the sheet', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const list = await openSheet()
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)

    fireEvent.click(within(list).getByRole('button', { name: 'Stop npm test' }))
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3))
    expect(within(list).queryByRole('button', { name: 'Stop npm test' })).not.toBeInTheDocument()
    fireEvent.click(within(list).getByRole('button', { name: 'Cancel Check CI' }))
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2))
    expect(within(list).getByRole('button', { name: 'Stop Review the tablet layout' })).toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: /^Cancel/ })).not.toBeInTheDocument()
    expect(backgroundOf(connection).stops.map((stop) => stop.key)).toEqual(['bg-tests', 'wake-ci'])

    // Open shows the subagent's thread.
    fireEvent.click(within(list).getByRole('button', { name: 'Open Review the tablet layout' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Relay reconnect backoff' })).toBeInTheDocument()
  })

  it('opens a subagent on another computer there, not its stand-in here, and says when it has nothing to open yet', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await row()
    const far = { node: 'nod_abcdefghjkmnpqrstvwxyz0123', name: 'Studio PC', online: true }
    const now = new Date().toISOString()
    backgroundOf(connection).set('t-redesign', {
      subagents: [
        // Its thread there is one this phone has (the link finds the computer that holds it); its stand-in here is not opened.
        { childThreadId: 't-relay', title: 'Far work', state: 'working', computer: { ...far, ref: `${far.node}:t-voices` }, createdAt: now, tasks: [] },
        { childThreadId: 't-landing', title: 'Not yet there', state: 'working', computer: far, createdAt: now, tasks: [] },
        { childThreadId: 't-private', title: 'Unpaired', state: 'working', computer: { ...far, ref: `${far.node}:t-unknown` }, createdAt: now, tasks: [] },
      ],
      work: { providerWork: false, items: [] },
    })
    await waitFor(() => expect(region.querySelector('.m-box-row__title')).toHaveTextContent('3 running'))
    const list = await openSheet()
    const [there, starting] = within(list).getAllByRole('listitem')
    expect(there).toHaveTextContent('On Studio PC')
    // Until that computer has made its thread: Open is off, and the row says why.
    expect(starting).toHaveTextContent('Starting on Studio PC')
    expect(within(starting!).getByRole('button', { name: 'Open Not yet there: not started on Studio PC yet' })).toBeDisabled()
    // A thread there on a computer this phone can't tell: a note says so.
    fireEvent.click(within(list).getByRole('button', { name: 'Open Unpaired on Studio PC' }))
    expect(await screen.findByText("This phone can't tell which of your computers is Studio PC. Open the thread in Mousse on Studio PC.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    // One it can: that thread, not the stand-in (Relay reconnect backoff).
    fireEvent.click(within(await openSheet()).getByRole('button', { name: 'Open Far work on Studio PC' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Fetch extra Kokoro voices on first use' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Relay reconnect backoff' })).not.toBeInTheDocument()
  })

  it('opens a subagent on a computer this phone knows by its node id, though its lists leave the thread out, and never by name', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await row()
    // Computers this phone pairs with by the node ids the subagents name, and subagent threads no list holds.
    const studio = { node: 'node-studio', name: 'Studio Mac', online: true }
    const laptop = { node: 'node-laptop', name: 'Travel laptop', online: false }
    // Another computer by Studio Mac's name, which this phone can't tell from it.
    const namesake = { node: 'nod_0123456789abcdefghjkmnpqrs', name: 'Studio Mac', online: true }
    const now = new Date().toISOString()
    backgroundOf(connection).set('t-redesign', {
      subagents: [
        { childThreadId: 't-relay', title: 'Hidden there', state: 'working', computer: { ...studio, ref: `${studio.node}:t-sub-hidden` }, createdAt: now, tasks: [] },
        { childThreadId: 't-landing', title: 'Away', state: 'working', computer: { ...laptop, ref: `${laptop.node}:t-sub-away` }, createdAt: now, tasks: [] },
        { childThreadId: 't-icons', title: 'Same name', state: 'working', computer: { ...namesake, ref: `${namesake.node}:t-sub-namesake` }, createdAt: now, tasks: [] },
      ],
      work: { providerWork: false, items: [] },
    })
    await waitFor(() => expect(region.querySelector('.m-box-row__title')).toHaveTextContent('3 running'))
    const open = vi.spyOn((connection as FakeMousseConnection).sessions.get('node-studio')!, 'openThread')
    // A computer this phone pairs with but can't reach now: why it can't open.
    fireEvent.click(within(await openSheet()).getByRole('button', { name: 'Open Away on Travel laptop' }))
    expect(await screen.findByText(/Travel laptop is offline/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    // Only the name matches a computer here: it says it can't tell, and reads nothing from Studio Mac.
    fireEvent.click(within(await openSheet()).getByRole('button', { name: 'Open Same name on Studio Mac' }))
    expect(await screen.findByText("This phone can't tell which of your computers is Studio Mac. Open the thread in Mousse on Studio Mac.")).toBeInTheDocument()
    expect(open).not.toHaveBeenCalledWith('t-sub-namesake', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    // One it reaches: its thread there, read by its id, not its stand-in here (Relay reconnect backoff).
    fireEvent.click(within(await openSheet()).getByRole('button', { name: 'Open Hidden there on Studio Mac' }))
    await waitFor(() => expect(open).toHaveBeenCalledWith('t-sub-hidden', expect.any(Function)))
    expect(screen.queryByRole('heading', { level: 1, name: 'Relay reconnect backoff' })).not.toBeInTheDocument()
  })

  it('gives a notice about one of the thread’s subagents its logo, from the computer’s list, finished ones too', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-showcase' }] })
    const row = async (name: RegExp) => (await screen.findByRole('button', { name })).querySelector('.m-notice__icon')!
    // On Codex here; on Claude Code on another computer, failed; one the list doesn't name keeps the robot.
    await waitFor(async () => expect((await row(/^Subagent, Resume test reviewer/)).querySelector('[data-mark]')).toHaveAttribute('data-mark', 'openai'))
    expect((await row(/^Subagent, Close handler porter/)).querySelector('[data-mark]')).toHaveAttribute('data-mark', 'claude')
    expect((await row(/^Subagent, Close handler porter/)).querySelector('.m-notice__dot')).toHaveAttribute('data-tone', 'failed')
    expect((await row(/^Subagent, Docs checker/)).querySelector('[data-mark]')).toBeNull()
    // All of them finished: none runs in the background.
    expect(screen.queryByRole('group', { name: 'Background work' })).toBeNull()
  })

  it('says why a Stop failed', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const list = await openSheet()
    backgroundOf(connection).failNext = new NetError('peer_offline')
    fireEvent.click(within(list).getByRole('button', { name: 'Stop Review the tablet layout' }))
    expect(await screen.findByText('The computer didn’t answer.')).toBeInTheDocument()
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
  })
})

describe('background work times', () => {
  it('reads as the desktop’s', () => {
    expect(elapsed(14_000)).toBe('14s')
    expect(elapsed(134_000)).toBe('2m 14s')
    expect(elapsed(3_900_000)).toBe('1h 05m')
    expect(dueIn(38 * 60_000)).toBe('in 38m')
    expect(dueIn(125 * 60_000)).toBe('in 2h 05m')
    expect(dueIn(72 * hour)).toBe('in 3d')
  })
})
