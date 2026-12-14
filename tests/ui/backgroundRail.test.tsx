import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeBackground } from '../../src/ui/dev/fakeBackground'
import { NetError } from '../../src/net/errors'
import { dueIn, elapsed } from '../../src/ui/components/BackgroundRail'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())
afterEach(() => vi.restoreAllMocks())

const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }]
const OTHER = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }]

const rail = () => screen.findByRole('region', { name: 'Background work' })
const pills = (region: HTMLElement) => within(region).getAllByRole('button')
const backgroundOf = (connection: unknown) => (connection as FakeMousseConnection).sessions.get('node-studio')!.background
const hour = 3_600_000

describe('the background work rail', () => {
  it('shows one pill per job, each with a ring that turns only while it works and a short time', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    const region = await rail()
    const buttons = pills(region)
    expect(buttons.map((pill) => pill.querySelector('.m-bg-pill__title')?.textContent)).toEqual(['Review the tablet layout', 'npm test', 'Deploy log', 'Check CI'])
    // No word for a state on screen: it is in each pill's label.
    expect(buttons[0]).toHaveAccessibleName(/^Subagent: Review the tablet layout, running, 2m 1\ds$/)
    expect(buttons[1]).toHaveAccessibleName(/^Command: npm test, running, 1m 1\ds$/)
    expect(buttons[2]).toHaveAccessibleName(/^Monitor: Deploy log, running, 10m 0\ds$/)
    expect(buttons[3]).toHaveAccessibleName('Wake-up: Check CI, waiting to wake, when acme/mobile-app#128 merges')
    expect(region.textContent).not.toMatch(/running|waiting/i)
    // Each kind has its colour; a wake-up that only waits does not turn.
    const rings = buttons.map((pill) => pill.querySelector('.m-bg-ring')!)
    expect(rings.map((ring) => ring.getAttribute('data-tone'))).toEqual(['agent', 'command', 'monitor', 'wake'])
    expect(rings.map((ring) => ring.hasAttribute('data-turning'))).toEqual([true, true, true, false])
    // The rail sits in the composer's area, above the composer.
    const composerArea = region.closest('.m-thread__composer')!
    expect(composerArea).not.toBeNull()
    expect(region.compareDocumentPosition(within(composerArea as HTMLElement).getByLabelText('Message')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is hidden when nothing runs, slides in when work starts and out when it ends', async () => {
    const { connection } = renderApp({ signedIn: true, routes: OTHER })
    await screen.findByLabelText('Message')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('region', { name: 'Background work' })).not.toBeInTheDocument()

    backgroundOf(connection).set('t-voices', { work: { providerWork: false, items: [{ id: 'b', kind: 'background', description: 'build', startedAt: new Date().toISOString(), until: new Date(Date.now() + hour).toISOString() }] } })
    const region = await rail()
    expect(region).toHaveAttribute('data-enter')

    backgroundOf(connection).set('t-voices', { work: { providerWork: false, items: [] } })
    await waitFor(() => expect(region).toHaveAttribute('data-state', 'leaving'))
    fireEvent.animationEnd(region)
    expect(screen.queryByRole('region', { name: 'Background work' })).not.toBeInTheDocument()
  })

  it('comes and goes at once with reduced motion', async () => {
    installMatchMedia((query) => query.includes('reduced-motion'))
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await rail()
    expect(region).not.toHaveAttribute('data-enter')
    backgroundOf(connection).set('t-redesign', { subagents: [], work: { providerWork: false, items: [] } })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Background work' })).not.toBeInTheDocument())
  })

  it('shows nothing when the computer does not send background work to phones', async () => {
    vi.spyOn(FakeBackground.prototype, 'access').mockResolvedValue(undefined)
    renderApp({ signedIn: true, routes: THREAD })
    await screen.findByLabelText('Message')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('region', { name: 'Background work' })).not.toBeInTheDocument()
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
    fireEvent.click(pills(await rail())[0]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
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

  it('turns only the ring: the kind’s icon in the middle stays still, in the sheet and on the rail', async () => {
    // The selectors that set the turning animation, as app.css writes them (jsdom does not load the stylesheet).
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    const turning = [...css.matchAll(/([^{}]+)\{[^}]*animation:\s*m-bg-turn/g)].map((rule) => rule[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim())
    expect(turning.length).toBeGreaterThan(0)
    const turns = (element: Element) => turning.some((selector) => element.matches(selector))

    renderApp({ signedIn: true, routes: THREAD })
    const region = await rail()
    fireEvent.click(pills(region)[0]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
    const rings = [...list.querySelectorAll('.m-bg-ring[data-turning]'), ...region.querySelectorAll('.m-bg-ring[data-turning]')]
    expect(rings.length).toBeGreaterThan(0)
    for (const ring of rings) {
      // The ring's own drawing turns, and nothing else in it does.
      expect(turns(ring.querySelector(':scope > .m-bg-ring__svg')!)).toBe(true)
      expect([...ring.querySelectorAll('*')].filter(turns)).toEqual([ring.querySelector(':scope > .m-bg-ring__svg')])
    }
    // A kind's icon, or a subagent's provider logo (on the rail too).
    const marks = [...list.querySelectorAll('.m-bg-ring__icon'), ...region.querySelectorAll('.m-bg-ring__icon')]
    expect(marks.length).toBeGreaterThan(rings.length / 2)
    for (const icon of marks) {
      expect(icon.closest('.m-bg-ring__svg')).toBeNull()
      expect(turns(icon.firstElementChild!)).toBe(false)
    }
  })

  it('keeps every pill’s text inside it: the title gives way first, a long wait ends in “…”, and larger text makes it taller', () => {
    // jsdom lays nothing out, so this reads the rules as app.css writes them (the browser and emulator checks are in the PR).
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    const rule = (selector: string) => {
      const found = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((match) => match[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim() === selector)
      expect(found, selector).toBeDefined()
      return Object.fromEntries(found![2]!.replace(/\/\*[\s\S]*?\*\//g, '').split(';').map((part) => part.split(':')).filter((pair) => pair.length > 1).map(([name, ...value]) => [name!.trim(), value.join(':').trim()]))
    }
    const shrink = (declarations: Record<string, string>) => Number(declarations.flex?.split(/\s+/)[1])
    const face = rule('.m-bg-pill__face')
    const title = rule('.m-bg-pill__title')
    const meta = rule('.m-bg-pill__meta')
    // Nothing shows outside the pill; it grows taller with larger text instead of cutting it, and wider with it too.
    expect(face.overflow).toBe('hidden')
    expect(face.height).toBeUndefined()
    expect(face['min-height']).toBe('32px')
    expect(face['max-width']).toMatch(/\d+em/)
    // The 48-tall tap stays.
    expect(rule('.m-bg-pill')['min-height']).toBe('48px')
    // The title shrinks first and ends in "…"; the time or wait beside it may shrink too, up to a cap, and ends in "…".
    expect(title['text-overflow']).toBe('ellipsis')
    expect(shrink(title)).toBeGreaterThan(shrink(meta))
    expect(shrink(meta)).toBeGreaterThan(0)
    expect(meta).toMatchObject({ 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' })
    expect(meta['max-width']).toBeDefined()
    // The sheet's rows too: a long wait never pushes the title or the buttons out.
    expect(rule('.m-bg-row__meta')).toMatchObject({ 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis' })
    expect(rule('.m-bg-row__meta')['max-width']).toBeDefined()
  })

  it('says what a wake-up waits for once in the sheet, under its title', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(pills(await rail())[3]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
    const row = within(list).getAllByRole('listitem')[3]!
    expect(within(row).getAllByText('when acme/mobile-app#128 merges')).toHaveLength(1)
    expect(row.querySelector('.m-bg-row__detail')).toHaveTextContent('when acme/mobile-app#128 merges')
    expect(row.querySelector('.m-bg-row__meta')).toBeNull()
    // Whole, on as many lines as it takes (the pill may cut it short); other details keep to one line.
    expect(row.querySelector('.m-bg-row__detail')).toHaveAttribute('data-wrap')
    expect(within(list).getAllByRole('listitem')[2]!.querySelector('.m-bg-row__detail')).not.toHaveAttribute('data-wrap')
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/app.css'), 'utf8')
    expect(css).toMatch(/\.m-bg-row__detail\[data-wrap\] \{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/)
  })

  it('keeps a paused job’s mark out of the shrinking text', async () => {
    const { connection } = renderApp({ signedIn: true, routes: OTHER })
    await screen.findByLabelText('Message')
    backgroundOf(connection).set('t-voices', { work: { providerWork: false, items: [], jobs: [{ id: 'j', name: 'Daily digest', schedule: { kind: 'daily' }, nextRunAt: null, paused: true }] } })
    const pill = pills(await rail())[0]!
    expect(pill.querySelector('svg.m-bg-pill__paused')).not.toBeNull()
    expect(pill.querySelector('.m-bg-pill__meta')).toBeNull()
  })

  it('shows a subagent’s provider logo in its ring, on the rail and in the sheet: its own provider, else its thread’s', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await rail()
    const markOf = (element: Element) => element.querySelector('.m-bg-ring__icon [data-mark]')?.getAttribute('data-mark')
    // The demo subagent runs on another account than its thread (OpenAI's): that provider's logo, in a ring that turns.
    const [subagent, command] = pills(region)
    await waitFor(() => expect(markOf(subagent!)).toBe('openai'))
    expect(subagent!.querySelector('.m-bg-ring')).toHaveAttribute('data-turning')
    expect(subagent!).toHaveAccessibleName(/^Subagent: Review the tablet layout, running/)
    // Other kinds keep their small ring, with no mark in it.
    expect(command!.querySelector('.m-bg-ring__icon')).toBeNull()

    // A subagent that inherited its thread's provider, and the provider's own helper agent, show the thread's logo.
    backgroundOf(connection).set('t-redesign', {
      subagents: [{ childThreadId: 'c', title: 'Inherits', state: 'working', provider: null, createdAt: new Date().toISOString(), tasks: [] }],
      work: { providerWork: true, items: [], providerTasks: [{ id: 'a', kind: 'agent', description: 'Explore' }] },
    })
    await waitFor(() => expect(pills(region).map((pill) => pill.querySelector('.m-bg-pill__title')?.textContent)).toEqual(['Inherits', 'Explore']))
    expect(pills(region).map(markOf)).toEqual(['anthropic', 'anthropic'])
    fireEvent.click(pills(region)[0]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
    expect(within(list).getAllByRole('listitem').map(markOf)).toEqual(['anthropic', 'anthropic'])
  })

  it('draws a subagent on another computer from its own instance id only, never from this thread’s provider', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await rail()
    const markOf = (element: Element) => element.querySelector('.m-bg-ring__icon [data-mark]')?.getAttribute('data-mark')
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
    await waitFor(() => expect(pills(region).map((pill) => pill.querySelector('.m-bg-pill__title')?.textContent)).toEqual(['Default there', 'Codex there', 'Account there']))
    await waitFor(() => expect(pills(region).map(markOf)).toEqual(['mousse', 'openai', 'mousse']))
  })

  it('stops a command, cancels a wake-up and opens or stops a subagent from the sheet', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(pills(await rail())[1]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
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
    const region = await rail()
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
    await waitFor(() => expect(pills(region)).toHaveLength(3))
    fireEvent.click(pills(region)[0]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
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
    fireEvent.click(pills(region)[0]!)
    fireEvent.click(within(await screen.findByRole('list', { name: 'What runs in the background' })).getByRole('button', { name: 'Open Far work on Studio PC' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Fetch extra Kokoro voices on first use' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Relay reconnect backoff' })).not.toBeInTheDocument()
  })

  it('opens a subagent on a computer this phone knows by its node id, though its lists leave the thread out, and never by name', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const region = await rail()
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
    await waitFor(() => expect(pills(region)).toHaveLength(3))
    const open = vi.spyOn((connection as FakeMousseConnection).sessions.get('node-studio')!, 'openThread')
    const sheet = async () => {
      fireEvent.click(pills(region)[0]!)
      return screen.findByRole('list', { name: 'What runs in the background' })
    }
    // A computer this phone pairs with but can't reach now: why it can't open.
    fireEvent.click(within(await sheet()).getByRole('button', { name: 'Open Away on Travel laptop' }))
    expect(await screen.findByText(/Travel laptop is offline/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    // Only the name matches a computer here: it says it can't tell, and reads nothing from Studio Mac.
    fireEvent.click(within(await sheet()).getByRole('button', { name: 'Open Same name on Studio Mac' }))
    expect(await screen.findByText("This phone can't tell which of your computers is Studio Mac. Open the thread in Mousse on Studio Mac.")).toBeInTheDocument()
    expect(open).not.toHaveBeenCalledWith('t-sub-namesake', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    // One it reaches: its thread there, read by its id, not its stand-in here (Relay reconnect backoff).
    fireEvent.click(within(await sheet()).getByRole('button', { name: 'Open Hidden there on Studio Mac' }))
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
    // All of them finished: the rail lists none of them (only what waits on the person, the thread's questions, leads it).
    expect(document.querySelectorAll('.m-bg-rail .m-bg-pill:not([data-needs-you])')).toHaveLength(0)
  })

  it('says why a Stop failed', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(pills(await rail())[0]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
    backgroundOf(connection).failNext = new NetError('peer_offline')
    fireEvent.click(within(list).getByRole('button', { name: 'Stop Review the tablet layout' }))
    expect(await screen.findByText('The computer didn’t answer.')).toBeInTheDocument()
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
  })

  it('offers no Stop or Cancel when the computer lets this phone view threads only', async () => {
    vi.spyOn(FakeBackground.prototype, 'access').mockResolvedValue({ act: false })
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(pills(await rail())[0]!)
    const list = await screen.findByRole('list', { name: 'What runs in the background' })
    expect(within(list).queryByRole('button', { name: /^(Stop|Cancel) / })).not.toBeInTheDocument()
    expect(within(list).getByRole('button', { name: 'Open Review the tablet layout' })).toBeInTheDocument()
    expect(screen.getByText(/view its threads only/)).toBeInTheDocument()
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
