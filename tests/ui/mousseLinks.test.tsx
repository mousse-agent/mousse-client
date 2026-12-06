import { describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { linkLabel, parseMousseLink, splitBareLinks } from '../../src/ui/lib/mousseLinks'
import { linkTarget, type LinkSource } from '../../src/ui/lib/linkTargets'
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

describe('splitBareLinks', () => {
  it('finds bare addresses at word starts and drops sentence punctuation', () => {
    const pieces = splitBareLinks('See mousse://thread/t-1. Also xmousse://thread/t-2 and (mousse://bot/b).')
    expect(pieces).toEqual([
      'See ', { link: expect.objectContaining({ id: 't-1' }), text: 'mousse://thread/t-1' },
      '. Also xmousse://thread/t-2 and (', { link: expect.objectContaining({ kind: 'bot', id: 'b' }), text: 'mousse://bot/b' }, ').',
    ])
    expect(splitBareLinks('mousse://pair#abc')).toEqual(['mousse://pair#abc'])
    expect(splitBareLinks('mousse://thread/t-ü')).toEqual(['mousse://thread/t-ü'])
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
    expect(linkTarget(parseMousseLink(`mousse://thread/${NODE}:t-1`)!, undefined, 'n1', sources)).toMatchObject({ status: 'Other computer', open: { notice: { title: 'A thread on another computer' } } })
  })

  it('opens shared bots and explains the rest', () => {
    expect(linkTarget(parseMousseLink('mousse://bot/b1')!, undefined, 'n1', sources)).toMatchObject({ label: 'Pip', status: 'Working', open: { route: { name: 'bot', nodeId: 'n1', botId: 'b1' } } })
    expect(linkTarget(parseMousseLink('mousse://bot/b2')!, undefined, undefined, sources)).toMatchObject({ status: 'Offline', open: { notice: { title: 'Ada' } } })
    expect(linkTarget(parseMousseLink('mousse://bot/zz')!, 'Zed', 'n1', sources)).toMatchObject({ status: "Can't open here", open: { notice: { title: '@Zed' } } })
  })

  it('opens a thread on a computer whose lists are not read yet', () => {
    expect(linkTarget(parseMousseLink('mousse://thread/t-x')!, undefined, 'n3', [{ nodeId: 'n3', name: 'X', offline: false }])).toMatchObject({ open: { route: { nodeId: 'n3', threadId: 't-x' } } })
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
