import { act, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { vi } from 'vitest'
import { bindGroupsScope, chatKey, groupsCache } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { ChannelChat } from '../../src/ui/groups/ChannelChat'
import type { Changed, ChannelInfo, GroupInfo, Request } from '../../src/ui/groups/contract'
import { idOf, World } from './groupWorld'
import { savedMessages } from './whole'

type Held = { op: string; input: Record<string, unknown>; answer(): Promise<void>; give(value: unknown): Promise<void>; refuse(code: string): Promise<void> }
/** The chat of Atlas' #design for Jo, on a made-up server. `count`: how many messages Sam wrote there, `m1` with the ID `id1` and so on. */
export function worldChat({ count = 0, most = 50 }: { count?: number; most?: number } = {}) {
  const world = new World({ page: most }), me = idOf('Jo')
  const group = world.addGroup({ name: 'Atlas', people: ['Jo', 'Sam', 'Lee'], bots: [{ name: 'Scout' }], channels: ['general', 'design'] }), channel = group.channels[1]!
  const place = { groupId: group.groupId, channelId: channel.channelId }, where = 'Atlas #design'
  const say = (...numbers: number[]) => { for (const n of numbers) world.say('Sam', where, { messageId: `id${n}`, text: `m${n}` }) }
  say(...Array.from({ length: count }, (_, i) => i + 1))
  /** Calls the test answers itself: from what stood when they were asked, or (`later`) reaching the server only then. */
  const held = new Set<string>(), later = new Set<string>(), waiting: Held[] = []
  const settle = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
  const request = vi.fn(async (op: string, input: Record<string, unknown>) => {
    const ask = () => structuredClone(world.ask(me, op, input))
    if (!held.has(op) && !later.has(op)) return ask()
    let said: unknown, refused: unknown
    const reach = () => { try { said = ask() } catch (reason) { refused = reason } }
    if (held.has(op)) reach()
    return new Promise((resolve, reject) => waiting.push({
      op, input,
      answer: async () => { if (!held.has(op)) reach(); if (refused) reject(refused); else resolve(said); await settle() },
      give: async value => { resolve(value); await settle() },
      refuse: async code => { reject({ code }); await settle() },
    }))
  }) as unknown as Request
  const scope = groupsCache(memoryThreadCacheBackend()).scope('acct', `node${Math.random()}`)
  bindGroupsScope(request, scope)
  let heard: ((event: Changed) => void) | undefined, stop: (() => void) | undefined
  const cut = () => { stop?.(); stop = undefined }
  /** The live updates begin, from `from`, or from now on. */
  const live = (from?: string) => act(async () => {
    cut()
    const watch = world.watch(me, { groupId: place.groupId, channelIds: [place.channelId], places: from ? { [place.channelId]: from } : {} }, event => heard?.(event))
    stop = watch.stop
    heard?.({ groupId: place.groupId, reason: 'coverage', channels: watch.ack.channels })
    for (const event of watch.missed) heard?.(event)
  })
  return {
    world, group, channel, place, where, me, request, held, later, waiting, settle, live, cut,
    say: (...numbers: number[]) => act(async () => say(...numbers)),
    does: (work: () => unknown) => act(async () => { work() }),
    asked: (op: string) => (request as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([one]) => one === op).map(([, input]) => input),
    saved: () => savedMessages(scope.peek(chatKey(place.groupId, place.channelId)))?.map(m => m.messageId),
    async open({ writable = true, ...props }: Partial<ComponentProps<typeof ChannelChat>> = {}) {
      const hear = (_g: string, _c: string, on: (event: Changed) => void) => { heard = on; return () => { heard = undefined } }
      const chat = (more?: Partial<ComponentProps<typeof ChannelChat>>) => (
        <ChannelChat group={world.ask(me, 'groups.info', place) as GroupInfo} channel={world.ask(me, 'groups.channels.info', place) as ChannelInfo} request={request} writable={writable} hear={hear} {...props} {...more} />
      )
      const view = render(chat())
      await settle()
      return { ...view, async shows(more?: Partial<ComponentProps<typeof ChannelChat>>) { view.rerender(chat(more)); await settle() } }
    },
  }
}
