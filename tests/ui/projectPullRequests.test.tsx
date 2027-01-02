import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { NetError } from '../../src/net/errors'
import type { GitHubApi } from '../../src/connection/github'
import { openPullRequestsOf } from '../../src/github/threadPullRequests'
import type { PullRequestWatch } from '../../src/github/watch'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeGitHub } from '../../src/ui/dev/fakeGitHub'
import { forgetOpenPullRequests, useOpenPullRequests } from '../../src/ui/github/useOpenPullRequests'
import { forgetPages } from '../../src/ui/github/usePage'
import { WatchButton, watchLine } from '../../src/ui/github/Watch'
import { currentToasts } from '../../src/ui/toast/toastStore'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => {
  installMatchMedia()
  forgetPages()
  forgetOpenPullRequests()
  localStorage.clear()
})
afterEach(() => vi.restoreAllMocks())

const open = (threadId: string) => {
  const at = { name: 'thread' as const, nodeId: 'node-studio', threadId }
  const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, at, { ...at, panel: 'choose' }, { ...at, panel: 'pullRequest' }] })
  return () => (connection as FakeMousseConnection).sessions.get('node-studio')!.github
}
const press = (name: string | RegExp) => fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!)
const sheet = () => screen.getByRole('dialog')
const page = (title: string) => screen.findByRole('heading', { level: 2, name: title })
const refusal = (reason: string, message: string) => new NetError('pull_request_unavailable', message, { details: { reason } })

describe('the open pull requests of the thread’s project', () => {
  const region = () => screen.findByRole('region', { name: 'Open in mousse-client' })

  it('show where the thread’s branch has none, and one opens over them', async () => {
    open('t-icons')
    const list = await region()
    const row = await within(list).findByRole('button', { name: /Thread panels on the phone/ })
    expect(row).toHaveTextContent(/#412 · sam-okafor · 20m ago · 1 check failed$/)
    // Only a thread's own have known checks; a robot goes by its name.
    expect(within(list).getByRole('button', { name: /Update the icon set/ })).toHaveTextContent(/#421 · update-helper · 3h ago$/)
    expect(within(list).getByRole('button', { name: /two-pane/ })).toHaveTextContent('#419 · Draft · amara-diallo')
    fireEvent.click(within(list).getByRole('button', { name: /A quieter haptic/ }))
    await page('A quieter haptic on long press')
    // On the way back they don't wait for the branch to be looked up again.
    vi.spyOn(FakeGitHub.prototype, 'find').mockReturnValue(new Promise(() => undefined))
    press('Back')
    expect(await screen.findByRole('button', { name: /A quieter haptic/ })).toBeInTheDocument()
  })

  it('open from a page’s menu as a step, and Back returns to them as they were left', async () => {
    open('t-redesign')
    await page('Thread panels on the phone')
    await waitFor(() => { press('More'); expect(within(sheet()).getByRole('button', { name: /All open pull requests/ })).toHaveTextContent('mousse-client') })
    press(/All open pull requests/)
    expect(await screen.findByRole('heading', { level: 1, name: 'Open pull requests' })).toBeInTheDocument()
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Find a pull request' }), { target: { value: 'redraws' } })
    const rows = () => [...document.querySelectorAll('.m-gh-open .m-row__title')].map((row) => row.textContent)
    expect(rows()).toEqual(['Fewer redraws while a reply streams'])
    document.querySelector('.m-gh-open')!.closest('[data-overscroll]')!.scrollTop = 120
    press(/Fewer redraws/)
    await page('Fewer redraws while a reply streams')
    press('Back')
    await screen.findByRole('heading', { level: 1, name: 'Open pull requests' })
    expect(rows()).toEqual(['Fewer redraws while a reply streams'])
    expect(document.querySelector('.m-gh-open')!.closest('[data-overscroll]')!.scrollTop).toBe(120)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a pull request' }), { target: { value: 'nothing like it' } })
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument()
    press('Back')
    await page('Thread panels on the phone')
  })

  it('keep the search while it holds words, when fewer are left than it is there for', async () => {
    open('t-icons')
    const list = await region()
    const field = () => within(list).queryByRole('searchbox', { name: 'Find a pull request' })
    await within(list).findByRole('button', { name: /A quieter haptic/ })
    fireEvent.change(field()!, { target: { value: 'redraws' } })
    const few = (await new FakeGitHub().openPullRequests('p-client')).slice(0, 3)
    vi.spyOn(FakeGitHub.prototype, 'openPullRequests').mockResolvedValue(few)
    press('Refresh the list')
    expect(await within(list).findByText('Nothing matches.')).toBeInTheDocument()
    press('Clear search')
    expect(within(list).getByRole('button', { name: /Thread panels on the phone/ })).toBeInTheDocument()
    expect(field()).toBeNull()
  })

  it('say that none is open', async () => {
    open('t-landing')
    expect(await within(await screen.findByRole('region', { name: 'Open in website' })).findByText('No open pull requests.')).toBeInTheDocument()
  })

  it('say why they can’t be read, and are read again on asking; what was read stays when a later read fails', async () => {
    const read = vi.spyOn(FakeGitHub.prototype, 'openPullRequests').mockRejectedValueOnce(refusal('unauthenticated', 'gh is not logged in'))
    open('t-icons')
    expect(await within(await region()).findByRole('alert')).toHaveTextContent('GitHub isn’t signed in on this computer.')
    press('Try again')
    expect(await screen.findByRole('button', { name: /A quieter haptic/ })).toBeInTheDocument()
    expect(read.mock.calls.at(-1)).toEqual(['p-client', true])
    read.mockRejectedValueOnce(refusal('error', 'GitHub did not answer in time.'))
    press('Refresh the list')
    expect(await screen.findByText('GitHub did not answer in time. This list was read just now.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /A quieter haptic/ })).toBeInTheDocument()
  })

  it('leave the panel as it was with a computer that does not list them, and for a thread in no project', async () => {
    vi.spyOn(FakeGitHub.prototype, 'listsOpen').mockResolvedValue(false)
    open('t-icons')
    await screen.findByText('This thread’s branch has no pull request.')
    expect(screen.queryByRole('region', { name: /^Open in/ })).toBeNull()
    vi.restoreAllMocks()
    document.body.replaceChildren()
    open('t-scratch')
    await screen.findByText('This thread’s branch has no pull request.')
    expect(screen.queryByRole('region', { name: /^Open in/ })).toBeNull()
  })

  it('show too where no branch is checked out', async () => {
    vi.spyOn(FakeGitHub.prototype, 'find').mockResolvedValue({ state: 'unavailable', reason: 'no-branch', message: 'There is no branch checked out.' })
    open('t-icons')
    expect(await screen.findByText('There is no branch checked out.')).toBeInTheDocument()
    expect(await region()).toBeInTheDocument()
  })

  it('are not asked for where the thread’s own lookup says what is wrong', async () => {
    const read = vi.spyOn(FakeGitHub.prototype, 'openPullRequests')
    vi.spyOn(FakeGitHub.prototype, 'find').mockResolvedValue({ state: 'unavailable', reason: 'error', message: 'fatal: not a git repository (or any of the parent directories): .git' })
    open('t-icons')
    expect(await screen.findByText('This project has no Git repository.')).toBeInTheDocument()
    expect(read).not.toHaveBeenCalled()
  })
})

describe('the kept list of open pull requests', () => {
  const entry = (number: number) => openPullRequestsOf([{ number, title: `Change ${number}`, url: `https://github.com/acme/garden/pull/${number}`, author: 'noor' }])
  /** Reads answered by hand, in the order they began. */
  const held = () => {
    const answers: Array<(number: number) => Promise<void>> = []
    const api = { openPullRequests: () => new Promise((resolve) => { answers.push(async (number) => { await act(async () => resolve(entry(number))) }) }) } as unknown as GitHubApi
    const mount = (nodeId = 'node-a') => renderHook(() => useOpenPullRequests(api, nodeId, 'p1'))
    /** What one that opens now shows before its own read is answered. */
    const kept = (nodeId?: string) => { const { result, unmount } = mount(nodeId); const numbers = result.current.list?.map(({ number }) => number); unmount(); return numbers }
    return { answers, mount, kept }
  }

  it('is the one read last, whichever answer comes last', async () => {
    const { answers, mount, kept } = held()
    mount().unmount()
    const { result } = mount()
    await answers[1]!(2)
    await answers[0]!(1)
    expect(result.current.list?.map(({ number }) => number)).toEqual([2])
    expect(kept()).toEqual([2])
  })

  it('stays forgotten when an answer comes after the phone lost the computer', async () => {
    const { answers, mount, kept } = held()
    mount()
    forgetOpenPullRequests('node-a')
    await answers[0]!(1)
    expect(kept()).toBeUndefined()
    mount()
    await answers.at(-1)!(2)
    expect(kept()).toEqual([2])
  })

  it('takes the answer of another computer that was under way then', async () => {
    const { answers, mount, kept } = held()
    mount()
    mount('node-b')
    forgetOpenPullRequests('node-a')
    await answers[0]!(1)
    await answers[1]!(2)
    expect([kept(), kept('node-b')]).toEqual([undefined, [2]])
  })
})

describe('the bell of a pull request', () => {
  const bell = (name = 'Watch this pull request') => screen.findByRole('button', { name })

  it('turns the thread’s watch on, over to the agent and off, and does not promise a notification', async () => {
    const set = vi.spyOn(FakeGitHub.prototype, 'setWatch')
    open('t-redesign')
    fireEvent.click(await bell())
    const choices = within(sheet()).getAllByRole('radio')
    expect(choices.map((row) => [row.textContent, row.getAttribute('aria-checked')])).toEqual([
      ['OffNothing is written in the thread', 'true'], ['Tell meA line in the thread when it changes', 'false'], ['Wake the agentIt acts on reviews, checks and conflicts', 'false'],
    ])
    expect(sheet()).toHaveTextContent('This phone gets no notification. What changed is in the thread when you open it.')
    fireEvent.click(choices[1]!)
    await bell('Watching: tells you when it changes')
    expect(sheet()).toHaveTextContent(/Watching, next check in \d+s/)
    fireEvent.click(within(sheet()).getByRole('radio', { name: /Wake the agent/ }))
    await bell('Watching: wakes the agent when it changes')
    fireEvent.click(within(sheet()).getByRole('radio', { name: /Off/ }))
    await bell()
    const target = expect.objectContaining({ nameWithOwner: 'mousse-agent/mousse-client', number: 412 })
    expect(set.mock.calls).toEqual([['t-redesign', target, 'notify'], ['t-redesign', target, 'wake'], ['t-redesign', target, 'off']])
  })

  it('links the thread to one it does not watch yet, and says what that ends', async () => {
    const github = open('t-icons')
    const row = await screen.findByRole('button', { name: /A quieter haptic/ })
    await github().setWatch('t-icons', { host: 'github.com', nameWithOwner: 'mousse-agent/mousse-client', number: 423 }, 'wake')
    const set = vi.spyOn(FakeGitHub.prototype, 'setWatch').mockRejectedValueOnce(new NetError('too_many_watches', 'At most 50 threads can watch a pull request at once.'))
    fireEvent.click(row)
    await page('A quieter haptic on long press')
    fireEvent.click(await bell())
    expect(sheet()).toHaveTextContent('This thread watches #423 now. Watching this one stops that.')
    fireEvent.click(within(sheet()).getByRole('radio', { name: /Tell me/ }))
    expect(await within(sheet()).findByText('At most 50 threads can watch a pull request at once.')).toBeInTheDocument()
    expect(within(sheet()).getByRole('radio', { name: /Off/ })).toBeChecked()
    expect(set).toHaveBeenCalledWith('t-icons', expect.objectContaining({ number: 420 }), 'notify')
  })

  it('says so when the thread is linked to another one by now, and nothing was set', async () => {
    vi.spyOn(FakeGitHub.prototype, 'setWatch').mockResolvedValue(undefined)
    open('t-redesign')
    fireEvent.click(await bell())
    fireEvent.click(within(sheet()).getByRole('radio', { name: /Tell me/ }))
    expect(await screen.findByText('This thread is linked to another pull request now, so nothing was changed.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Watch this pull request' })).toBeNull()
  })

  const target = (number: number) => ({ host: 'github.com', nameWithOwner: 'acme/garden', number })
  const OFF: PullRequestWatch = { mode: 'off', state: 'off' }
  const show = (over: Partial<GitHubApi>) => {
    const api = { watch: async () => OFF, onWatch: () => () => undefined, ...over } as unknown as GitHubApi
    const at = (number: number) => <WatchButton api={api} threadId="t1" target={target(number)} onNews={() => undefined} />
    const { rerender, unmount } = render(at(7))
    return { turnTo: (number: number) => rerender(at(number)), unmount }
  }

  it('says when a choice was made for the one the thread had moved to, also once the page is gone', async () => {
    const said = () => currentToasts().map(({ message }) => message)
    const moved = (instead: ReturnType<typeof target>, was: PullRequestWatch, now: PullRequestWatch | undefined) => {
      let set = false
      let answer: () => void = () => undefined
      const shown = show({ watch: async () => (set ? now : was), setWatch: () => new Promise((resolve) => { answer = () => { set = true; resolve({ ...OFF, instead }) } }) })
      return { ...shown, answer: () => act(async () => answer()) }
    }
    const pick = (name: RegExp) => fireEvent.click(within(sheet()).getByRole('radio', { name }))
    const off = moved(target(431), { mode: 'wake', state: 'watching' }, { ...OFF, other: 431 })
    fireEvent.click(await bell('Watching: wakes the agent when it changes'))
    pick(/^Off/)
    await off.answer()
    expect(said()[0]).toBe('The thread follows #431 now. Its bell was turned off.')
    // How things stand is read again.
    expect(sheet()).toHaveTextContent('This thread watches #431 now.')
    off.unmount()
    for (const [name, words] of [[/^Tell me/, 'was set to Tell me'], [/^Wake/, 'was set to Wake the agent']] as const) {
      const on = moved({ ...target(7), nameWithOwner: 'acme/kitchen' }, OFF, undefined)
      fireEvent.click(await bell())
      pick(name)
      on.unmount()
      await on.answer()
      expect(said()[0]).toBe(`The thread follows acme/kitchen#7 now. Its bell ${words}.`)
    }
  })

  it('keeps what was set for one pull request off the next one the page shows', async () => {
    let wrote: (watch: PullRequestWatch) => void = () => undefined
    let read: (watch: PullRequestWatch) => void = () => undefined
    const { turnTo } = show({
      setWatch: () => new Promise((resolve) => { wrote = resolve }),
      watch: async (_threadId, { number }) => (number === 7 ? OFF : new Promise((resolve) => { read = resolve })),
    })
    fireEvent.click(await bell())
    fireEvent.click(within(sheet()).getByRole('radio', { name: /Wake the agent/ }))
    turnTo(8)
    await act(async () => wrote({ mode: 'wake', state: 'watching' }))
    expect(screen.queryByRole('button', { name: /^Watch/ })).toBeNull()
    // Nor is what was asked for the next one taken for old.
    await act(async () => read({ mode: 'notify', state: 'watching' }))
    await bell('Watching: tells you when it changes')
  })

  it('asks ever less often how a check went that it hears nothing of, and not once the sheet is closed', async () => {
    vi.useFakeTimers()
    try {
      const watch = vi.fn(async (): Promise<PullRequestWatch> => { throw new NetError('deadline_exceeded') })
      watch.mockResolvedValueOnce({ mode: 'notify', state: 'watching', nextCheckAt: new Date(Date.now() + 10_000).toISOString() })
      show({ watch })
      const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      await pass(0)
      fireEvent.click(screen.getByRole('button', { name: /^Watching/ }))
      const asked = async (ms: number) => { const before = watch.mock.calls.length; await pass(ms); return watch.mock.calls.length - before }
      expect(await asked(9_000)).toBe(0)
      expect(await asked(60_000)).toBeLessThanOrEqual(6)
      expect(await asked(300_000)).toBeLessThanOrEqual(10)
      expect(await asked(60_000)).toBeGreaterThan(0)
      fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
      expect(await asked(300_000)).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the page and the watch again when the watch saw something change', async () => {
    let tell: (news: boolean) => void = () => undefined
    vi.spyOn(FakeGitHub.prototype, 'onWatch').mockImplementation((_threadId, listener) => { tell = listener; return () => undefined })
    const github = open('t-redesign')
    await bell()
    const reads = () => github().calls.filter(({ method }) => method === 'own').length
    const asked = vi.spyOn(FakeGitHub.prototype, 'watch')
    const before = reads()
    tell(false)
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
    expect(reads()).toBe(before)
    tell(true)
    await waitFor(() => expect(reads()).toBe(before + 1))
  })

  it('is not there for a merged one, nor where the computer has none to set', async () => {
    const watch = vi.spyOn(FakeGitHub.prototype, 'watch').mockResolvedValue(undefined)
    open('t-redesign')
    await page('Thread panels on the phone')
    await waitFor(() => expect(watch).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Watch this pull request' })).toBeNull()
    watch.mockClear()
    press(/^4 pull requests in this thread/)
    press(/A list of panels over the thread/)
    await page('A list of panels over the thread')
    expect(watch).not.toHaveBeenCalled()
  })

  it('says how the watch stands in the desktop’s words', () => {
    const now = Date.parse('2026-12-08T10:00:00Z')
    const say = (watch: Partial<PullRequestWatch>) => watchLine({ mode: 'notify', state: 'watching', ...watch }, now)
    expect(say({ nextCheckAt: '2026-12-08T10:00:40Z' })).toBe('Watching, next check in 40s')
    expect(say({ nextCheckAt: '2026-12-08T09:59:59Z' })).toBe('Watching, checking now')
    expect(say({})).toBe('Watching, checking now')
    expect(say({ state: 'paused', paused: 'rate-limited', nextCheckAt: '2026-12-08T10:20:00Z' })).toMatch(/^Paused until \d+:\d\d.*: GitHub’s request limit is used up$/)
    expect(say({ state: 'paused', paused: 'signed-out' })).toBe('Paused: GitHub CLI isn’t signed in')
    expect(say({ mode: 'off', state: 'ended', ended: 'id_cap' })).toBe('Ended: it has too many comments to follow')
    expect(say({ mode: 'off', state: 'ended', ended: 'something new' as never })).toBe('Ended')
    expect(say({ mode: 'off', state: 'off' })).toBeUndefined()
  })
})
