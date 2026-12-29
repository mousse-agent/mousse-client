/**
 * The lists mark the thread the person used last: the real app over the demo computer. Steps: Back to the list, another
 * thread, back to the marked one, a restart, a deleted and an archived thread, a chat, and the list beside the thread on
 * a wide screen.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComputerLists, ListThread } from '../../src/connection/types'
import { Sidebar } from '../../src/ui/sidebar/Sidebar'
import { useLastThread } from '../../src/ui/sidebar/lastThread'
import { installMatchMedia, renderApp } from './helpers'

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

let wide = false
beforeEach(() => {
  wide = false
  vi.stubGlobal('localStorage', memoryStorage())
  installMatchMedia((query) => wide && query.includes('min-width'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const RELAY = 'Relay reconnect backoff'
const KOKORO = 'Fetch extra Kokoro voices on first use'
const titles = (match: string) => [...document.querySelectorAll(`.m-sidebar ${match}`)].map((row) => row.querySelector('.m-sb-card__title, .m-sb-row__title')?.textContent)
const marked = () => titles('.is-last')
const current = () => titles('[aria-current="true"]')
const row = async (title: string) => (await waitFor(() => {
  const found = [...document.querySelectorAll('.m-sidebar .m-sb-card__title, .m-sidebar .m-sb-row__title')].find((entry) => entry.textContent === title)
  expect(found).toBeDefined()
  return found!
})).closest('button')!
const open = async (title: string) => fireEvent.click(await row(title))
const back = async () => fireEvent.click(await screen.findByRole('button', { name: 'Back' }))

it('marks the thread left for the list, and the next one after it', async () => {
  renderApp({ signedIn: true })
  await row(RELAY)
  expect(marked()).toEqual([])
  await open(RELAY)
  await back()
  await row(RELAY)
  expect(marked()).toEqual([RELAY])
  await open(KOKORO)
  await back()
  await row(RELAY)
  expect(marked()).toEqual([KOKORO])
  // The same thread in the list by project.
  fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
  for (const toggle of document.querySelectorAll('.m-sb-project__row[aria-expanded="false"]')) fireEvent.click(toggle)
  expect(marked()).toEqual([KOKORO])
})

it('holds over a restart, also with the thread on screen as the app closed', async () => {
  renderApp({ signedIn: true })
  await open(RELAY)
  await screen.findByRole('button', { name: 'Back' })
  cleanup()
  renderApp({ signedIn: true })
  await row(RELAY)
  expect(marked()).toEqual([RELAY])
})

it('beside an open thread, marks the one before it and never the open one', async () => {
  wide = true
  renderApp({ signedIn: true })
  await open(RELAY)
  expect([current(), marked()]).toEqual([[RELAY], []])
  await open(KOKORO)
  expect([current(), marked()]).toEqual([[KOKORO], [RELAY]])
  await open(RELAY)
  expect([current(), marked()]).toEqual([[RELAY], [KOKORO]])
})

const thread = (id: string, extra: Partial<ListThread> = {}): ListThread =>
  ({ id, title: id, createdAt: 1, updatedAt: 1, order: 0, pinned: false, settled: false, started: true, ...extra })
const listsOf = (threads: ListThread[], chats: ComputerLists['chats'] = []): ComputerLists => ({ projects: [], threads, chats, bots: [], status: {}, receivedAt: 1 })

/** The list with `open` beside it, over the computer's `lists` as they come. */
function List({ lists, open: selectedId }: { lists: ComputerLists; open?: string }) {
  return <Sidebar lists={lists} tab="threads" selectedId={selectedId} lastThread={useLastThread(selectedId, lists)} onOpenThread={() => undefined} onOpenChat={() => undefined} />
}

it('gives the mark of a deleted or archived thread to no other, and marks one opened from Archived there', () => {
  const [a, b] = [thread('a'), thread('b')]
  const view = render(<List lists={listsOf([a, b])} open="a" />)
  const show = (threads: ListThread[], selectedId?: string) => view.rerender(<List lists={listsOf(threads)} open={selectedId} />)
  show([a, b], 'b')
  show([a, b])
  expect(marked()).toEqual(['b'])
  show([a, thread('b', { settled: true })])
  fireEvent.click(screen.getByRole('button', { name: /^Archived/ }))
  expect(titles('.m-sb-card')).toEqual(['a', 'b'])
  expect(marked()).toEqual([])
  // Archive undone: it is the thread used last again.
  show([a, b])
  expect(marked()).toEqual(['b'])
  show([a])
  expect(marked()).toEqual([])
  show([a, thread('old', { settled: true })], 'old')
  show([a, thread('old', { settled: true })])
  expect(marked()).toEqual(['old'])
})

it('counts a new thread once it is sent, a subagent’s as its parent’s row, and a chat’s not at all', () => {
  const [a, b] = [thread('a'), thread('b')]
  const view = render(<List lists={listsOf([a, b])} open="a" />)
  const show = (threads: ListThread[], selectedId?: string, chats?: ComputerLists['chats']) => view.rerender(<List lists={listsOf(threads, chats)} open={selectedId} />)
  show([a, b, thread('new', { started: false })], 'new')
  show([a, b, thread('new', { started: false })])
  expect(marked()).toEqual(['a'])
  show([a, b, thread('new', { started: false })], 'new')
  show([a, b, thread('new')], 'new')
  expect([current(), marked()]).toEqual([['new'], ['a']])
  show([a, b, thread('new')])
  expect(marked()).toEqual(['new'])
  show([a, b, thread('sub', { parentId: 'b' })], 'sub')
  show([a, b, thread('sub', { parentId: 'b' })])
  expect(marked()).toEqual(['b'])
  // Opened before the lists say it is a chat's thread.
  show([a, b], 'talk')
  show([a, b], 'talk', [{ id: 'chat', kind: 'direct', name: 'Chat', threadId: 'talk', agents: [], updatedAt: 1 } as never])
  show([a, b])
  expect(marked()).toEqual(['b'])
})

it('draws only the rows it changes again', () => {
  const drawn: string[] = []
  const threads = Array.from({ length: 40 }, (_, index) => {
    const id = `t${index}`
    // A row reads whether its thread is muted each time it draws, and nothing else does.
    return Object.defineProperty(thread(id), 'muted', { get: () => { drawn.push(id); return false } })
  })
  const lists = listsOf(threads)
  const view = render(<List lists={lists} open="t1" />)
  view.rerender(<List lists={lists} open="t2" />)
  expect(new Set(drawn).size).toBe(40)
  drawn.length = 0
  view.rerender(<List lists={lists} open="t3" />)
  expect([...new Set(drawn)].sort()).toEqual(['t1', 't2', 't3'])
})
