import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { bareLinkLength, bareLinkStart, linkLabel, parseMousseLink, threadLink } from '../../src/ui/lib/mousseLinks'
import { launchReady, linkTarget, threadOnComputer, type LinkSource } from '../../src/ui/lib/linkTargets'
import { agentOriginOf } from '../../src/connection/mousseNotices'
import { LinksContext, takeLaunchUrlOnce, type LinksValue } from '../../src/ui/links/MousseLinks'
import { Markdown } from '../../src/ui/timeline/Markdown'
import type { ComputerLists } from '../../src/connection/types'
import { installMatchMedia, renderApp } from './helpers'

const NODE = 'nod_abcdefghjkmnpqrstvwxyz0123'

describe('parseMousseLink', () => {
  it('reads thread and bot addresses, qualified or not', () => {
    expect(parseMousseLink('mousse://thread/t-1')).toEqual({ kind: 'thread', href: 'mousse://thread/t-1', id: 't-1' })
    expect(parseMousseLink(`MOUSSE://Thread/${NODE}:t_2/`)).toEqual({ kind: 'thread', href: `mousse://thread/${NODE}:t_2`, id: 't_2', node: NODE })
    expect(parseMousseLink('mousse://bot/b1')).toEqual({ kind: 'bot', href: 'mousse://bot/b1', id: 'b1' })
    expect(parseMousseLink(`mousse://bot/${NODE}:b1/message/m9`)).toEqual({ kind: 'bot', href: `mousse://bot/${NODE}:b1/message/m9`, id: 'b1', node: NODE, message: 'm9' })
  })

  it('refuses everything else', () => {
    for (const href of [
      'mousse://pair#abc', 'mousse://net/join?x', 'mousse://oauth/callback', 'https://x.dev', 'mousse://thread/', 'mousse://thread/a b',
      'mousse://thread/nod_bad:t', 'mousse://bot/b1/other/x', 'mousse://thread/t-ü', `mousse://thread/${'a'.repeat(201)}`, undefined,
    ]) expect(parseMousseLink(href)).toBeUndefined()
  })
})

describe('bare links', () => {
  it('finds bare addresses at word starts and drops sentence punctuation', () => {
    expect(bareLinkStart('See mousse://thread/t-1.')).toBe(4)
    expect(bareLinkLength('mousse://thread/t-1.')).toBe('mousse://thread/t-1'.length)
    expect(bareLinkStart('xmousse://thread/t-2')).toBe(-1)
    expect(bareLinkStart('a', 'x')).toBe(-1)
    expect(bareLinkLength('mousse://pair#abc')).toBe(0)
    expect(bareLinkLength('mousse://thread/t-ü')).toBe(0)
  })

  it('labels drop a mention @ and addresses', () => {
    const link = parseMousseLink('mousse://bot/b')!
    expect(linkLabel('@Alpha', link)).toBe('Alpha')
    expect(linkLabel('mousse://bot/b', link)).toBeUndefined()
    expect(linkLabel('  ', link)).toBeUndefined()
  })
})

const lists = (over: Partial<ComputerLists> = {}): ComputerLists => ({ projects: [], threads: [], chats: [], bots: [], status: {}, receivedAt: 0, ...over })
const thread = (id: string, title: string) => ({ id, title, createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true })

describe('linkTarget', () => {
  const sources: LinkSource[] = [
    { nodeId: 'n1', name: 'Studio', offline: false, lists: lists({ threads: [thread('t-1', 'Relay')], status: { 't-1': { state: 'processing' } }, bots: [{ id: 'b1', name: 'Pip', chat: { activationId: 'a' } } as never] }) },
    { nodeId: 'n2', name: 'Laptop', offline: true, lists: lists({ threads: [thread('t-2', 'Notes')], bots: [{ id: 'b2', name: 'Ada' } as never] }) },
  ]

  it('opens listed threads with their status', () => {
    const target = linkTarget(parseMousseLink('mousse://thread/t-1')!, undefined, 'n1', sources)
    expect(target).toMatchObject({ label: 'Relay', status: 'Working', open: { route: { name: 'thread', nodeId: 'n1', threadId: 't-1' } } })
    expect(linkTarget(parseMousseLink('mousse://thread/t-2')!, 'Mine', undefined, sources)).toMatchObject({ label: 'Mine', status: 'Offline', open: { route: { nodeId: 'n2' } } })
  })

  it('says why a thread cannot open', () => {
    expect(linkTarget(parseMousseLink('mousse://thread/t-9')!, undefined, 'n1', sources)).toMatchObject({ status: "Can't open here", quiet: true, open: { notice: { title: "Can't open this thread here" } } })
    expect(linkTarget(parseMousseLink(`mousse://thread/${NODE}:t-404`)!, undefined, 'n1', sources)).toMatchObject({ status: 'Other computer', open: { notice: { title: 'A thread on another computer' } } })
  })

  it("opens a link a computer wrote with its own node id on that computer, not as another computer's", () => {
    // The computer names its own thread `<its node id>:<thread>`; the phone pairs with it by another id (n1).
    const own = 'nod_3sgqzw1bm3zhskkjv5bza33apt'
    expect(linkTarget(parseMousseLink(`mousse://thread/${own}:t-1`)!, 'Direct QUIC', 'n1', sources)).toMatchObject({ label: 'Direct QUIC', status: 'Working', icon: 'thread', open: { route: { name: 'thread', nodeId: 'n1', threadId: 't-1' } } })
    // Once learned, that node id stands for the computer: a thread it doesn't list can't open here, but is not elsewhere.
    expect(linkTarget(parseMousseLink(`mousse://thread/${own}:t-gone`)!, undefined, 'n1', sources)).toMatchObject({ status: "Can't open here", open: { notice: { text: expect.stringContaining('Studio') } } })
    expect(linkTarget(parseMousseLink(`mousse://bot/${own}:b1`)!, undefined, undefined, sources)).toMatchObject({ label: 'Pip', open: { route: { name: 'bot', nodeId: 'n1', botId: 'b1' } } })
  })

  it('opens shared bots and explains the rest', () => {
    expect(linkTarget(parseMousseLink('mousse://bot/b1')!, undefined, 'n1', sources)).toMatchObject({ label: 'Pip', status: 'Working', open: { route: { name: 'bot', nodeId: 'n1', botId: 'b1' } } })
    expect(linkTarget(parseMousseLink('mousse://bot/b2')!, undefined, undefined, sources)).toMatchObject({ status: 'Offline', open: { notice: { title: 'Ada' } } })
    expect(linkTarget(parseMousseLink('mousse://bot/zz')!, 'Zed', 'n1', sources)).toMatchObject({ status: "Can't open here", open: { notice: { title: '@Zed' } } })
  })

  it('opens a thread on a computer whose lists are not read yet', () => {
    expect(linkTarget(parseMousseLink('mousse://thread/t-x')!, undefined, 'n3', [{ nodeId: 'n3', name: 'X', offline: false }])).toMatchObject({ open: { route: { nodeId: 'n3', threadId: 't-x' } } })
  })

  it('reads a reference by its computer id and opens it on the pairing that proved that id', () => {
    const studio = 'cmp_0123456789abcdefghjkmnpqrs'
    const proven: LinkSource[] = sources.map((source) => (source.nodeId === 'n1' ? { ...source, computer: studio } : source))
    expect(parseMousseLink(`mousse://thread/${studio}:t-1`)).toEqual({ kind: 'thread', href: `mousse://thread/${studio}:t-1`, id: 't-1', computer: studio })
    expect(parseMousseLink(`mousse://bot/${studio}:b1`)).toMatchObject({ kind: 'bot', id: 'b1', computer: studio })
    // Opened from the other computer's thread: the reference, not the thread it sits in, names the computer.
    expect(linkTarget(parseMousseLink(`mousse://thread/${studio}:t-1`)!, undefined, 'n2', proven)).toMatchObject({ label: 'Relay', open: { route: { name: 'thread', nodeId: 'n1', threadId: 't-1' } } })
    expect(linkTarget(parseMousseLink(`mousse://bot/${studio}:b1`)!, undefined, undefined, proven)).toMatchObject({ open: { route: { name: 'bot', nodeId: 'n1', botId: 'b1' } } })
    // Two pairings proving one id name neither.
    const twice = proven.map((source) => ({ ...source, computer: studio }))
    expect(linkTarget(parseMousseLink(`mousse://thread/${studio}:t-1`)!, undefined, 'n1', twice)).toMatchObject({ status: 'Other computer' })
    // A launch link that names a computer id waits for the pins.
    expect(launchReady(parseMousseLink(`mousse://thread/${studio}:t-1`)!, proven, true, false)).toBe(false)
    expect(launchReady(parseMousseLink(`mousse://thread/${studio}:t-1`)!, proven, true, true)).toBe(true)
    // The computer that lists the thread proved another id: the link is not opened there.
    const other = parseMousseLink('mousse://thread/cmp_zzzzzzzzzzzzzzzzzzzzzzzzzz:t-1')!
    expect(linkTarget(other, undefined, 'n1', [proven[0]!])).toMatchObject({ status: 'Other computer' })
    // Another one that never proved its id may be the one named, so the phone does not say it is elsewhere.
    expect(linkTarget(other, undefined, 'n1', proven)).toMatchObject({ status: "Can't open here", open: { notice: { title: "Can't open this thread here" } } })
  })

  it('opens a reference on a computer reached through the account, which never proves its id', () => {
    const own = 'cmp_1111111111111111111111aaaa'
    const link = (path: string) => parseMousseLink(`mousse://${path}`)!
    // Nothing places the id yet: not called another computer, as it may be this one.
    expect(linkTarget(link(`thread/${own}:t-gone`), 'Old work', 'n1', sources)).toMatchObject({ label: 'Old work', status: "Can't open here" })
    // Two computers list the thread (a copied profile): neither is taken on a guess.
    const copied = [sources[0]!, { ...sources[0]!, nodeId: 'n9', name: 'Copy' }]
    expect(linkTarget(link(`thread/${own}:t-1`), undefined, 'n1', copied)).toMatchObject({ status: "Can't open here" })
    expect(linkTarget(link(`thread/${own}:t-1`), 'Direct QUIC', 'n1', sources)).toMatchObject({ label: 'Direct QUIC', status: 'Working', icon: 'thread', open: { route: { name: 'thread', nodeId: 'n1', threadId: 't-1' } } })
    // Learned from that link: one it no longer lists is on that computer, and a bot of it opens.
    expect(linkTarget(link(`thread/${own}:t-gone`), 'Old work', 'n1', sources)).toMatchObject({ status: "Can't open here", open: { notice: { text: expect.stringContaining('Studio') } } })
    expect(linkTarget(link(`bot/${own}:b1`), undefined, undefined, sources)).toMatchObject({ label: 'Pip', open: { route: { name: 'bot', nodeId: 'n1', botId: 'b1' } } })
    // A proof is stronger than what was learned.
    const proven = [{ ...sources[0]!, computer: 'cmp_2222222222222222222222aaaa' }, { nodeId: 'n8', name: 'Desk', offline: false, computer: own }]
    expect(linkTarget(link(`thread/${own}:t-1`), 'Direct QUIC', 'n1', proven)).toMatchObject({ open: { route: { nodeId: 'n8' } } })
  })

  it('opens the thread of an agent on another computer that wrote here, by the id that computer proved', () => {
    const laptop = 'cmp_0123456789abcdefghjkmnpqrs'
    // The computer's own name for the sender's computer means nothing to the phone.
    const origin = { kind: 'agent', from: { node: 'nod_7sgqzw1bm3zhskkjv5bza33apt', computer: laptop, thread: 't-far', run: 'r', title: 'Plan the release' } }
    const agent = agentOriginOf(origin)!
    const link = threadLink(agent.threadId!, agent.computer)!
    const paired = (over: Partial<LinkSource>): LinkSource[] => [sources[0]!, { nodeId: 'n2', name: 'Laptop', offline: false, computer: laptop, ...over }]
    const opens = { label: 'Plan the release', open: { route: { name: 'thread', nodeId: 'n2', threadId: 't-far' } } }
    // Its lists are not read yet, or keep the thread out of the sidebar.
    expect(linkTarget(link, 'Plan the release', 'n1', paired({}))).toMatchObject(opens)
    expect(linkTarget(link, 'Plan the release', 'n1', paired({ lists: lists({ unlisted: [thread('t-far', 'Plan')] }) }))).toMatchObject(opens)
    // Gone there: it says which computer, not that the phone isn't paired with it.
    expect(linkTarget(link, 'Plan the release', 'n1', paired({ lists: lists() }))).toMatchObject({ status: "Can't open here", open: { notice: { text: expect.stringContaining('Laptop') } } })
    // Offline, its saved lists can't tell: it says that, not that the thread is not shared.
    expect(linkTarget(link, 'Plan the release', 'n1', paired({ offline: true, lists: lists() }))).toMatchObject({ status: 'Offline', open: { notice: { text: expect.stringContaining('Laptop is offline') } } })
    // A pairing that has not proved its id yet is still found by the thread it lists; without either the phone can't tell.
    expect(linkTarget(link, 'Plan the release', 'n1', paired({ computer: undefined, lists: lists({ threads: [thread('t-far', 'Plan')] }) }))).toMatchObject(opens)
    expect(linkTarget({ ...link, node: 'nod_8sgqzw1bm3zhskkjv5bza33apt' }, 'Plan the release', 'n1', paired({ computer: undefined, lists: lists() }))).toMatchObject({ status: "Can't open here" })
  })

  it('opens a subagent on the computer that proved the id its row names, whatever the other computer calls it', () => {
    const studio = 'cmp_0123456789abcdefghjkmnpqrs'
    const proven: LinkSource[] = sources.map((source) => (source.nodeId === 'n1' ? { ...source, computer: studio } : source))
    // The lists leave a subagent's thread out, and `node` is the other computer's own name for that one.
    const far = { node: 'nod_9999999999999999999999999a', name: 'Studio' }
    expect(threadOnComputer({ ...far, computer: studio }, 't-sub', proven)).toEqual({ route: { name: 'thread', nodeId: 'n1', threadId: 't-sub' } })
    // Without the id, with one nobody proved, or with one two pairings proved, it can't tell.
    const cannotTell = { notice: { title: "Can't open this thread here" } }
    expect(threadOnComputer(far, 't-sub', proven)).toMatchObject(cannotTell)
    expect(threadOnComputer({ ...far, computer: 'cmp_zzzzzzzzzzzzzzzzzzzzzzzzzz' }, 't-sub', proven)).toMatchObject(cannotTell)
    expect(threadOnComputer({ ...far, computer: studio }, 't-sub', proven.map((source) => ({ ...source, computer: studio })))).toMatchObject(cannotTell)
  })
})

describe('link chips in a thread', () => {
  it('shows chips that open threads and bots, and explains unavailable ones', async () => {
    installMatchMedia()
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
    const relay = await screen.findByRole('button', { name: /^Thread: the relay work/ })
    await screen.findByRole('button', { name: /^Thread: Fetch extra Kokoro voices/ })
    await screen.findByRole('button', { name: /^Bot: Pip/ })
    fireEvent.click(await screen.findByRole('button', { name: "Thread: A thread, Can't open here" }))
    const dialog = await screen.findByRole('dialog', { name: "Can't open this thread here" })
    expect(within(dialog).getByRole('button', { name: 'Copy link' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Thread: A thread on another computer, Other computer' }))
    const far = await screen.findByRole('dialog', { name: 'A thread on another computer' })
    fireEvent.click(within(far).getByRole('button', { name: 'Close' }))
    fireEvent.click(relay)
    await waitFor(() => expect(screen.getAllByText('Relay reconnect backoff').length).toBeGreaterThan(0))
  })
})

function renderMarkdown(text: string) {
  const opened: string[] = []
  const value: LinksValue = {
    target: (link, label) => ({ label: label ?? link.id, tone: 'neutral', icon: link.kind === 'bot' ? 'bot' : 'thread', open: { notice: { title: '', text: '' } } }),
    open: (link) => { opened.push(link.href) },
    threadTitle: () => undefined,
    openOn: (_computer, _threadId, href) => { opened.push(href) },
  }
  const utils = render(<LinksContext.Provider value={value}><Markdown text={text} /></LinksContext.Provider>)
  return { ...utils, opened }
}

describe('link chips in Markdown', () => {
  it('keeps Markdown inside a bare address part of it', () => {
    const { container, opened } = renderMarkdown('Open mousse://thread/_draft_ now, not `mousse://thread/code` or xmousse://thread/no.')
    const chips = container.querySelectorAll('.m-link-chip')
    expect(chips).toHaveLength(1)
    expect(container.querySelector('em')).toBeNull()
    expect(container.querySelector('code')?.textContent).toBe('mousse://thread/code')
    fireEvent.click(chips[0])
    expect(opened).toEqual(['mousse://thread/_draft_'])
  })

  it('never puts a chip inside a link', () => {
    const { container } = renderMarkdown('[mousse://thread/t-relay](https://example.com) and [see mousse://bot/b](mousse://thread/t-1)')
    expect(container.querySelectorAll('a .m-link-chip, .m-link-chip .m-link-chip')).toHaveLength(0)
    expect(container.querySelector('a')?.textContent).toBe('mousse://thread/t-relay')
    expect(container.querySelectorAll('.m-link-chip')).toHaveLength(1)
  })
})

describe('launch links', () => {
  const link = parseMousseLink('mousse://thread/t-new')!
  const saved: LinkSource = { nodeId: 'n1', name: 'Studio', offline: false, lists: lists({ threads: [thread('t-old', 'Old')] }) }

  it('waits for the live list before a saved list miss is final', () => {
    expect(launchReady(link, [saved], true)).toBe(false)
    expect(launchReady(link, [{ ...saved, current: true }], true)).toBe(true)
    expect(launchReady(link, [{ ...saved, offline: true }], true)).toBe(true)
    expect(launchReady(link, [saved], false)).toBe(false)
    expect(launchReady(parseMousseLink('mousse://thread/t-old')!, [saved], true)).toBe(true)
  })

  it('reads the URL that started the app only once', async () => {
    const read = async () => ({ url: 'mousse://thread/t-1' })
    expect(await takeLaunchUrlOnce(read)).toBe('mousse://thread/t-1')
    expect(await takeLaunchUrlOnce(read)).toBeUndefined()
  })
})

describe('threads a bot started', () => {
  it('show the launched thread status', () => {
    const source: LinkSource = { nodeId: 'n1', name: 'S', offline: false, current: true, lists: lists({ bots: [{ id: 'b', name: 'Pip', threads: [{ threadId: 't-b', title: 'Child', status: 'needs_input' }] } as never] }) }
    expect(linkTarget(parseMousseLink('mousse://thread/t-b')!, undefined, 'n1', [source])).toMatchObject({ label: 'Child', status: 'Waiting', tone: 'waiting' })
  })
})

describe('review follow-ups', () => {
  it('chip labels show the visible text of the link words', () => {
    const { container } = renderMarkdown('[R&amp;D](mousse://thread/t-1) and [*Relay*](mousse://thread/t-2)')
    expect([...container.querySelectorAll('.m-link-chip__label')].map((chip) => chip.textContent)).toEqual(['R&D', 'Relay'])
  })

  it('an offline computer without lists gives a bot link no route', () => {
    const target = linkTarget(parseMousseLink('mousse://bot/b')!, 'Pip', 'n1', [{ nodeId: 'n1', name: 'Laptop', offline: true }])
    expect(target).toMatchObject({ status: 'Offline', quiet: true, open: { notice: { title: '@Pip' } } })
  })
  it('opening an available target closes an open notice', async () => {
    installMatchMedia()
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
    const relay = await screen.findByRole('button', { name: /^Thread: the relay work/ })
    fireEvent.click(await screen.findByRole('button', { name: "Thread: A thread, Can't open here" }))
    await screen.findByRole('dialog', { name: "Can't open this thread here" })
    // A launch link can arrive while the notice is open; a chip click stands in for it here.
    fireEvent.click(relay)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
