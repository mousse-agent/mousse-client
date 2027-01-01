// A Group whose server is older than this app, or the app older than it, and the update of either: what this phone kept
// shows all the while, and what was written waits and goes by itself. A lost message, or a Group that looks gone, would
// be the harm. Inputs: a chat saved earlier, one opened anew, a message written before and during, a restart of the app,
// and the update.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { Changed, GroupsSource, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups } from '../../src/ui/groups/useGroups'
import { idOf, World } from './groupWorld'

// The phone's own Groups: only those are saved.
vi.mock('../../src/ui/groups/native', async original => ({ ...await original<object>(), nativeGroups: vi.fn() }))

let person = 0
beforeEach(() => { person++ })
afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends(); vi.useRealTimers() })

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** Atlas with #design for Jo, and one message of Sam's there. The app starts with `start`, again after a restart. */
function phone() {
  vi.useFakeTimers()
  const world = new World(), me = idOf('Jo'), where = 'Atlas #design'
  const group = world.addGroup({ name: 'Atlas', people: ['Jo', 'Sam'], channels: ['general', 'design'] }), { groupId } = group
  world.say('Sam', where, { text: 'Which poster?' })
  let changed: ((event: Changed) => void) | undefined, stop: (() => void) | undefined
  let watching: { channelIds: string[]; places?: Record<string, string> } | undefined
  /** As the phone's client keeps a watch: it says why there is none, and tries again. */
  const begin = (reason: 'coverage' | 'resumed') => {
    stop?.()
    stop = undefined
    if (!watching) return
    try {
      const watch = world.watch(me, { groupId, ...watching }, event => changed?.(event))
      stop = watch.stop
      changed?.({ groupId, reason, channels: watch.ack.channels })
      for (const event of watch.missed) changed?.(event)
    } catch (reason) {
      changed?.({ groupId, reason: 'ended', error: (reason as { code: string }).code })
    }
  }
  const signIn = { profileId: `person${person}`, sessionId: 's' }
  const source: GroupsSource = {
    session: async () => ({
      ...signIn, writable: true, chat: true, request: world.request(me) as Request,
      watch: async (_groupId, channelIds, places) => { watching = { channelIds, places }; queueMicrotask(() => begin('coverage')) },
      unwatch: async () => { watching = undefined; stop?.() },
    }),
    listen: async notify => { changed = notify; return () => { changed = undefined } },
  }
  vi.mocked(nativeGroups).mockReturnValue(source)
  function Chats() {
    const directory = useGroups(true)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  return {
    world, group,
    async start() {
      cleanup()
      watching = undefined
      render(<Chats />)
      await settle()
    },
    /** What is too old now, if anything. The watch hears it when it tries again. */
    async becomes(old: boolean | 'app') {
      group.old = old
      await act(async () => begin('resumed'))
      await settle()
    },
    async open() {
      if (!screen.queryByLabelText('Open #design')) fireEvent.click(screen.getByLabelText('Expand Atlas'))
      fireEvent.click(screen.getByLabelText('Open #design'))
      await settle()
    },
    async write(text: string) {
      fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await settle()
    },
    kept: () => group.channels[1]!.messages.map(m => m.text),
  }
}
const row = () => within(screen.getByRole('region', { name: 'Atlas' }))

it.each([
  ['server', true, 'This Group’s server needs an update.', 'Needs an update'],
  ['app', 'app', 'This Group needs a newer version of Mousse.', 'Update Mousse'],
] as const)('keeps what is there and what is written while the %s is the older one, and goes on by itself', async (_which, old, words, short) => {
  const at = phone()
  await at.start()
  await at.open()
  expect(screen.getByText('Which poster?')).toBeVisible()
  // It is on when an app that is newer than the server, or the other way round, finds out.
  await at.becomes(old)
  expect(row().getByText(short)).toBeInTheDocument()
  expect(screen.getByText('Which poster?')).toBeVisible()
  // Said once, over what is there.
  expect(screen.getAllByText(words, { exact: false })).toHaveLength(1)
  await at.write('The blue one')
  expect(screen.getByText('The blue one')).toBeVisible()
  await settle(3 * 60_000)
  expect(screen.getAllByRole('img', { name: 'Sending' })).toHaveLength(1)
  expect(screen.queryByText(/Not sent|Waiting for/)).toBeNull()
  expect(at.kept()).toEqual(['Which poster?'])

  // The app is closed and opened again: what it kept shows, says why nothing new does, and the message still waits.
  await at.start()
  expect(row().getByText('Atlas')).toBeVisible()
  await at.open()
  expect(screen.getByText('Which poster?')).toBeVisible()
  expect(screen.getAllByText(words, { exact: false })).toHaveLength(1)
  await settle(3 * 60_000)
  expect(screen.getByText('The blue one')).toBeVisible()
  expect(screen.queryByText(/Not sent|Waiting for/)).toBeNull()

  // Updated: it goes at once, by itself, and nothing is said of it any more. An app that is updated starts anew.
  at.world.say('Sam', 'Atlas #design', { text: 'Anybody?' })
  if (old === 'app') {
    at.group.old = false
    await at.start()
  } else await at.becomes(false)
  await settle(1000)
  expect(at.kept()).toEqual(['Which poster?', 'Anybody?', 'The blue one'])
  if (old === 'app') await at.open()
  expect(screen.getByText('Anybody?')).toBeVisible()
  expect(screen.getAllByText('The blue one')).toHaveLength(1)
  expect(screen.queryByText(words, { exact: false })).toBeNull()
  expect(row().queryByText(short)).toBeNull()
})
