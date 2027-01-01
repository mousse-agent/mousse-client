import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NetError } from '../../src/net/errors'
import { foldActivity, type ActivityEntry } from '../../src/github/activityLogic'
import type { PullRequestChange } from '../../src/github/changes'
import type { PullRequestDetail } from '../../src/github/types'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeGitHub } from '../../src/ui/dev/fakeGitHub'
import { draftOf, saveDraft } from '../../src/ui/github/drafts'
import { GitHubText, RemarkPageContext } from '../../src/ui/github/GitHubText'
import { ThreadPullRequests } from '../../src/ui/github/ThreadPullRequests'
import { forgetPages } from '../../src/ui/github/usePage'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => {
  installMatchMedia()
  forgetPages()
  localStorage.clear()
})
afterEach(() => vi.restoreAllMocks())

const ROUTES = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign', panel: 'pullRequest' as const }]
async function open() {
  const { connection } = renderApp({ signedIn: true, routes: ROUTES })
  await screen.findByRole('heading', { level: 2, name: 'Thread panels on the phone' })
  const github = (connection as FakeMousseConnection).sessions.get('node-studio')!.github
  return { github, changes: () => github.calls.flatMap(({ change }) => change ?? []) }
}
const press = (name: string | RegExp, within_: HTMLElement = document.body) => fireEvent.click(within(within_).getAllByRole('button', { name }).at(-1)!)
const sheet = () => screen.getByRole('dialog')
const type = (words: string) => fireEvent.change(within(sheet()).getByRole('textbox'), { target: { value: words } })
const refusal = () => new NetError('pull_request_unavailable', 'GitHub said no.')

describe('a pull request’s page', () => {
  it('changes labels in one go: they show at once, and go back when GitHub refuses', async () => {
    const { changes } = await open()
    let refuse: (error: Error) => void = () => undefined
    vi.spyOn(FakeGitHub.prototype, 'change').mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject }))
    const pick = async () => {
      press(/^Labels/)
      fireEvent.click(await within(sheet()).findByRole('checkbox', { name: /^bug/ }))
      fireEvent.click(within(sheet()).getByRole('checkbox', { name: /^phone/ }))
      press('Save 2 changes', sheet())
    }
    const row = () => screen.getByRole('button', { name: /^Labels/ })
    await pick()
    await waitFor(() => expect(row()).toHaveTextContent('Labelsfeatureneeds designbug'))
    refuse(refusal())
    await waitFor(() => expect(row()).toHaveTextContent('Labelsfeaturephoneneeds design'))
    expect(await screen.findByText('GitHub said no.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await pick()
    await waitFor(() => expect(changes()).toEqual([{ type: 'labels', add: ['bug'], remove: ['phone'] }]))
  })

  it('keeps a comment that could not be sent, and sends it again as the same one', async () => {
    const { changes } = await open()
    const send = vi.spyOn(FakeGitHub.prototype, 'change').mockRejectedValueOnce(refusal())
    press('Comment')
    type('It works.')
    press('Comment', sheet())
    expect(await within(sheet()).findByText('GitHub said no.')).toBeInTheDocument()
    const first = (send.mock.calls[0]![2] as Extract<PullRequestChange, { type: 'comment' }>).send
    // Left and opened again, as after a restart: the words and their key are still there.
    press('Close', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    press('Go on with your comment')
    expect(within(sheet()).getByRole('textbox')).toHaveValue('It works.')
    press('Comment', sheet())
    await waitFor(() => expect(changes()).toHaveLength(1))
    const again = (changes()[0] as Extract<PullRequestChange, { type: 'comment' }>).send
    expect(again.key).toBe(first.key)
    expect(again.tried).toBeTruthy()
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Activity' })).getByText('It works.')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Comment' })).toBeInTheDocument()
  })

  it('sends a review with the comments made on lines, for the commit that was shown', async () => {
    const { changes } = await open()
    fireEvent.click(screen.getByRole('tab', { name: /Files/ }))
    fireEvent.click(await screen.findByRole('button', { name: /useSwipeOpen\.ts/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Line 10, added' }))
    fireEvent.click(screen.getByRole('button', { name: 'Line 11, added' }))
    press('Comment', screen.getByRole('region', { name: 'src/ui/hooks/useSwipeOpen.ts' }))
    type('One ref?')
    press('Add to review', sheet())
    expect(await screen.findByText('Goes with your review')).toBeInTheDocument()
    expect(changes()).toEqual([])
    press('Back to the files')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    press(/^Review ?1/)
    fireEvent.click(within(sheet()).getByRole('radio', { name: /Request changes/ }))
    // A request for changes says what.
    expect(within(sheet()).getByRole('button', { name: 'Send review' })).toBeDisabled()
    type('One question.')
    press('Send review', sheet())
    await waitFor(() => expect(changes()).toHaveLength(1))
    expect(changes()[0]).toMatchObject({ type: 'review', verdict: 'request_changes', body: 'One question.', head: 'b41f7c20d9e84a5b8f0c6e2d7a913f45c8e06b12', comments: [{ path: 'src/ui/hooks/useSwipeOpen.ts', line: 11, startLine: 10, side: 'RIGHT', body: 'One ref?' }] })
    expect((changes()[0] as { comments: object[] }).comments[0]).not.toHaveProperty('head')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument())
  })

  it('sends a review whose answer was lost again as the same one, also after it was closed; a changed one is another', async () => {
    const { changes } = await open()
    const send = vi.spyOn(FakeGitHub.prototype, 'change').mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal())
    const review = (at: number) => (send.mock.calls[at]![2] as Extract<PullRequestChange, { type: 'review' }>).send
    press('Review')
    type('Reads well.')
    press('Send review', sheet())
    expect(await within(sheet()).findByText('GitHub said no.')).toBeInTheDocument()
    press('Close', sheet())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    press('Review')
    expect(within(sheet()).getByRole('textbox')).toHaveValue('Reads well.')
    press('Send review', sheet())
    expect(await within(sheet()).findByText('GitHub said no.')).toBeInTheDocument()
    expect(review(1)).toEqual({ key: review(0).key, tried: expect.any(String) })
    type('Reads very well.')
    press('Send again', sheet())
    await waitFor(() => expect(changes()).toHaveLength(1))
    expect(review(2).key).not.toBe(review(0).key)
    expect(review(2).tried).toBeUndefined()
  })

  it('stays open while it sends, and its answer clears only what was sent', async () => {
    await open()
    let arrive: () => void = () => undefined
    vi.spyOn(FakeGitHub.prototype, 'change').mockImplementationOnce(() => new Promise((resolve) => { arrive = () => resolve({} as never) }))
    press('Comment')
    type('On its way.')
    press('Comment', sheet())
    await waitFor(() => expect(within(sheet()).queryByRole('button', { name: 'Close' })).toBeNull())
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(document.querySelector('.m-sheet')!)
    expect(within(sheet()).getByRole('textbox')).toBeDisabled()
    // Written elsewhere meanwhile, as after a link in the words was followed and the page opened again.
    const place = 'node-studio/github.com/mousse-agent/mousse-client#412'
    expect(draftOf(place, 'comment')?.text).toBe('On its way.')
    saveDraft(place, 'comment', { text: 'Something newer' })
    arrive()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    press('Go on with your comment')
    expect(within(sheet()).getByRole('textbox')).toHaveValue('Something newer')
    expect(within(sheet()).getByRole('button', { name: 'Close' })).toBeInTheDocument()
  })

  it('shows no code of newer commits under a page that is still at the older one', async () => {
    const { github } = await open()
    const [page, files] = [await github.own('t-redesign'), await github.files('t-redesign', { host: 'github.com', nameWithOwner: 'o/r', number: 412 })]
    const head = 'f'.repeat(40)
    vi.spyOn(FakeGitHub.prototype, 'files').mockResolvedValue({ ...files, headSha: head })
    const own = vi.spyOn(FakeGitHub.prototype, 'own').mockRejectedValue(refusal())
    fireEvent.click(screen.getByRole('tab', { name: /Files/ }))
    fireEvent.click(await screen.findByRole('button', { name: /useSwipeOpen\.ts/ }))
    const file = screen.getByRole('region', { name: 'src/ui/hooks/useSwipeOpen.ts' })
    expect(await within(file).findByText('New commits came in since you opened this page.')).toBeInTheDocument()
    expect(within(file).queryByRole('button', { name: /^Line / })).toBeNull()
    // Asked for before the page itself was read again.
    own.mockResolvedValue({ ...page, headSha: head } as PullRequestDetail)
    press('Show them', file)
    await waitFor(() => expect(within(file).getByRole('button', { name: 'Line 10, added' })).toBeInTheDocument())
    expect(within(file).queryByText(/^New commits came in/)).toBeNull()
  })

  it('keeps showing the commit it was opened at until newer ones are asked for, and merges that one', async () => {
    const { github } = await open()
    const page = await github.own('t-redesign')
    const next = { ...page, headSha: 'f'.repeat(40), mergeState: 'clean', reviewDecision: 'approved', checkCounts: { ...page.checkCounts, failed: 0, pending: 0 }, reviews: [] } as PullRequestDetail
    vi.spyOn(FakeGitHub.prototype, 'own').mockResolvedValue(next)
    const merge = vi.spyOn(FakeGitHub.prototype, 'merge').mockResolvedValue()
    press('More')
    press('Refresh', sheet())
    expect(await screen.findByText('The commits changed since you opened this')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull()
    // Nor are the commits it doesn't have offered for reading, as a review would not be about them.
    const listed = await github.commits('t-redesign')
    const at = (sha: string) => ({ ...listed, commits: [{ ...listed.commits[0]!, sha: next.headSha, title: 'Come in later' }, ...listed.commits.map((commit, index) => (index ? commit : { ...commit, sha }))] })
    const read = vi.spyOn(FakeGitHub.prototype, 'commits').mockResolvedValue(at(page.headSha))
    fireEvent.click(screen.getByRole('tab', { name: /Commits/ }))
    expect(await screen.findByRole('button', { name: new RegExp(listed.commits[0]!.title) })).toBeInTheDocument()
    expect(screen.queryByText('Come in later')).toBeNull()
    // Rewritten by a force push: none of them is the page's own.
    fireEvent.click(screen.getByRole('tab', { name: /Overview/ }))
    read.mockResolvedValue(at('e'.repeat(40)))
    fireEvent.click(screen.getByRole('tab', { name: /Commits/ }))
    expect(await screen.findByText('New commits came in since you opened this page.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Overview/ }))
    press('Show')
    press('Merge')
    expect(await within(sheet()).findByText(/as one squashed commit/)).toBeInTheDocument()
    press('Merge', sheet())
    await waitFor(() => expect(merge).toHaveBeenCalledWith('t-redesign', expect.objectContaining({ number: 412 }), next.headSha, 'squash'))
  })

  it('puts what the agent is to fix into the thread’s message box, unsent', async () => {
    await open()
    fireEvent.click(within(screen.getByRole('region', { name: 'Checks' })).getByRole('button', { name: /unit tests/ }))
    await within(sheet()).findByText('Run npm test')
    press('Fix', sheet())
    const box = await screen.findByLabelText('Message')
    await waitFor(() => expect((box as HTMLTextAreaElement).value ?? box.textContent).toContain('Fix the failing check below, from pull request #412.'))
    expect((box as HTMLTextAreaElement).value ?? box.textContent).toContain('> AssertionError: expected "onOpen"')
  })

  it('hides what bots wrote until asked, and folds a resolved thread', async () => {
    await open()
    const activity = screen.getByRole('region', { name: 'Activity' })
    expect(within(activity).queryByText(/Three files changed/)).toBeNull()
    expect(within(activity).queryByText('Yes, sheets are at 40.')).toBeNull()
    press('Show 1 from bots', activity)
    expect(within(activity).getByText(/Three files changed/)).toBeInTheDocument()
    press(/app\.css:4/, activity)
    expect(within(activity).getByText('Yes, sheets are at 40.')).toBeInTheDocument()
  })

  it('puts resolved threads in a row together, up to one that is open', () => {
    const entry = (key: string, resolved: boolean) => ({ type: 'thread', key, at: '2026-12-01T10:00:00Z', thread: { key, host: { resolved } } }) as unknown as ActivityEntry
    const rows = foldActivity([entry('a', true), entry('b', true), entry('c', true), entry('d', false), entry('e', false), entry('f', true)])
    expect(rows.map((row) => (row.type === 'threads' ? row.threads.map(({ key }) => key).join('') : row.type))).toEqual(['abc', 'd', 'e', 'f'])
  })

  it('opens an issue its text links over it, and Back returns to the pull request', async () => {
    await open()
    fireEvent.click(screen.getAllByRole('link', { name: '#398' })[0]!)
    expect(await screen.findByRole('heading', { level: 2, name: /Reach a thread’s files/ })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /Files/ })).toBeNull()
    fireEvent.click(document.querySelector('.thread-page-layer .m-topbar [aria-label="Back"]')!)
    expect(await screen.findByRole('heading', { level: 2, name: 'Thread panels on the phone' })).toBeInTheDocument()
  })
})

describe('the words of a comment', () => {
  const draw = (text: string, copies?: Record<string, string>) => render(
    <RemarkPageContext.Provider value={{ page: { url: 'https://github.com/o/r/pull/7', repository: 'o/r', ref: 'abc' }, renew: () => undefined, ...(copies ? { copies } : {}) }}><GitHubText text={text} /></RemarkPageContext.Provider>,
  ).container

  it('draws what GitHub draws, and nothing that runs', () => {
    const box = draw('> [!WARNING]\n> Careful\n\n<details><summary>More</summary>\n\n**bold** #12 @ann\n\n</details>\n\n<script>alert(1)</script><a href="javascript:alert(1)" onclick="alert(1)">x</a><iframe src="https://evil.example"></iframe>')
    expect(box.querySelector('.m-gh-note')).toHaveTextContent('WarningCareful')
    expect(box.querySelector('details summary')).toHaveTextContent('More')
    expect([...box.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['https://github.com/o/r/issues/12', 'https://github.com/ann'])
    expect(box.querySelector('script, iframe, [onclick]')).toBeNull()
    expect(box).not.toHaveTextContent('alert')
  })

  it('loads pictures and videos from GitHub alone; one from elsewhere is a link', () => {
    const attached = 'https://github.com/user-attachments/assets/7d1f0a4c-7c2e-4a53-9a43-3f1f0f0a1c11'
    const box = draw(`![mine](https://user-images.githubusercontent.com/1/a.gif) ![spy](https://evil.example/a.png)\n\n${attached}`, { [attached]: 'https://private-user-images.githubusercontent.com/1/a.mp4' })
    expect([...box.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual(['https://user-images.githubusercontent.com/1/a.gif'])
    expect(within(box).getByRole('link', { name: 'spy' })).toHaveAttribute('href', 'https://evil.example/a.png')
    expect(box.querySelector('video')?.getAttribute('src')).toContain('https://private-user-images.githubusercontent.com/1/a.mp4')
  })
})

describe('a thread with several pull requests', () => {
  it('says how they stand over the one that shows, and opens another over it', async () => {
    await open()
    const others = screen.getByRole('button', { name: /^4 pull requests in this thread/ })
    expect(others).toHaveTextContent('1 open · 1 draft · 2 merged')
    fireEvent.click(others)
    const rows = () => within(sheet()).getAllByRole('button').filter((row) => row.textContent?.includes('#'))
    // Newest first, by repository; the one on screen is marked.
    expect(rows().map((row) => row.textContent)).toEqual([
      'Panels: bigger touch targets#415 · Draft · checks passed', 'Thread panels on the phone#412 · Open · 1 check failed', 'A list of panels over the thread#409 · Merged',
      'Open pull request links in the Pull request panel#2931 · Merged',
    ])
    expect(within(rows()[1]!).getByLabelText('On screen')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'mousse-agent/mousse' })).toContainElement(rows()[3]!)
    fireEvent.click(rows()[3]!)
    expect(await screen.findByRole('heading', { level: 2, name: 'Open pull request links in the Pull request panel' })).toBeInTheDocument()
    // Back returns to the one it was opened from.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    press('Back')
    expect(await screen.findByRole('heading', { level: 2, name: 'Thread panels on the phone' })).toBeInTheDocument()
  })

  it('the one on screen only closes the list', async () => {
    const { github } = await open()
    fireEvent.click(screen.getByRole('button', { name: /^4 pull requests in this thread/ }))
    const reads = github.calls.length
    fireEvent.click(within(sheet()).getByRole('button', { name: /Thread panels on the phone/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(github.calls).toHaveLength(reads)
  })

  it('has the one on screen as its page says, ahead of the thread’s row', async () => {
    const page = await new FakeGitHub().own('t-redesign')
    vi.spyOn(FakeGitHub.prototype, 'own').mockResolvedValue({ ...page, title: 'Thread panels, at last', state: 'merged' })
    renderApp({ signedIn: true, routes: ROUTES })
    const others = await screen.findByRole('button', { name: /^4 pull requests in this thread/ })
    expect(others).toHaveTextContent('1 draft · 3 merged')
    fireEvent.click(others)
    expect(within(sheet()).getByRole('button', { name: /Thread panels, at last/ })).toHaveTextContent('#412 · Merged')
  })

  it('opens one with the same number in a repository of the same name on another host', () => {
    const onOpen = vi.fn()
    const entry = (host: string) => ({ number: 7, url: `https://${host}/acme/garden/pull/7`, nameWithOwner: 'acme/garden', title: `On ${host}` })
    render(<ThreadPullRequests entries={[entry('github.com'), entry('code.acme.example')]} shown={{ host: 'github.com', nameWithOwner: 'Acme/Garden', number: 7 }} onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: /^2 pull requests in this thread/ }))
    fireEvent.click(within(sheet()).getByRole('button', { name: /On code/ }))
    expect(onOpen).toHaveBeenCalledWith({ host: 'code.acme.example', nameWithOwner: 'acme/garden', number: 7, url: 'https://code.acme.example/acme/garden/pull/7' })
  })

  it('lists them where the thread’s branch has none', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-landing', panel: 'pullRequest' as const }] })
    expect(await screen.findByText('This thread’s branch has no pull request.')).toBeInTheDocument()
    const list = screen.getByRole('region', { name: 'From this thread' })
    expect(within(list).getAllByRole('button').map((row) => row.textContent)).toEqual(['A bolder headline#88 · Closed', 'Shorter words on the landing page#87 · Merged'])
    fireEvent.click(within(list).getByRole('button', { name: /A bolder headline/ }))
    expect(await screen.findByRole('heading', { level: 2, name: 'A bolder headline' })).toBeInTheDocument()
  })
})
