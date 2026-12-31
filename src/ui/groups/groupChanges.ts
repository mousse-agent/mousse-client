// What a person does with messages that stand in a channel: they change their words, remove them, or choose the answer to
// a question. Each shows at once and is kept (`unsentStore.ts`) until the Group's server answered, also with no chat open
// and after the app was closed. The rules are the desktop's (`messageChanges.ts`).
import { onBack, type NetworkSignals } from '../../connection/networkSignals'
import { isChannelMessage, type Answer, type ChangeResult, type ChannelMessage, type ChooseAnswer, type EditMessage, type RemoveMessage, type Request } from './contract'
import type { GroupCopy } from './groupCopy'
import { PASSING, pauses, type Writer } from './groupOutbox'
import { channelOf } from './groupUploads'
import { codeOf, isRefusal, needsUpdate, noLongerRead } from './problems'

export type ChangeRequest =
  | { kind: 'edit'; input: EditMessage }
  | { kind: 'remove'; input: RemoveMessage }
  | { kind: 'answer'; input: ChooseAnswer }
type About = {
  readonly from: Writer
  /** The message box of the list it was done in. */
  readonly box: string
}
/**
 * `waiting`: on its way, for as long as that takes. `refused`: nothing was written. That is only kept of an edit, as its
 * words are nowhere else. `why`: `changed` when somebody was faster, then `message` is the newest; `removed` or `expired`
 * when there is nothing left to change; or the code of the refusal.
 */
export type GroupChange = ChangeRequest & About & { readonly order: number; readonly state: 'waiting' | 'refused'; readonly why?: string; readonly message?: ChannelMessage }
export type GroupEdit = Extract<GroupChange, { kind: 'edit' }>

/** The pauses between tries, and then the last one again and again. */
const PAUSES_MS = [1000, 2000, 4000, 8000, 15_000, 30_000, 60_000, 5 * 60_000]
/** How long a removal waits for the files it takes away to be read. */
const FILES_MS = 10_000
const NONE: readonly GroupChange[] = []

const ask = (request: Request, { kind, input }: ChangeRequest): Promise<ChangeResult> =>
  kind === 'edit' ? request('groups.messages.edit', input) : kind === 'remove' ? request('groups.messages.remove', input) : request('groups.messages.answer', input)
/** Whether a message has what a change was to bring. */
const brings = ({ kind, input }: ChangeRequest, { text, answer }: ChannelMessage) =>
  kind === 'edit' ? text === input.text
    : kind === 'answer' && (input.answer ? answer?.state === 'chosen' && answer.message?.messageId === input.answer.messageId : answer?.state === 'none')

/**
 * - Each goes out again unchanged until it is answered, so the server gives its first receipt and never does it over
 *   something newer.
 * - Those of one message go one after the other. An edit made while another waits builds on its words: it goes once the
 *   server has those, naming them as the ones it changes. So does a choice after another one.
 */
export function createGroupChanges(port: {
  /** Told of every change of a channel's list. */
  changed(slot: string): void
  /** The message as its server has it now. `by`: what was asked there. */
  answered(slot: string, request: Request, message: ChannelMessage, by: ChangeRequest): void
  refused(slot: string, request: Request | undefined, one: GroupChange, message?: ChannelMessage): void
  /** The server refused it. Whether the channel may be read is for a read of it to say. */
  doubted(slot: string): void
  /** To be kept as it stands now, for after the app was closed. */
  save(one: GroupChange): void
  drop(opId: string): void
  signals: NetworkSignals
}) {
  const lists = new Map<string, readonly GroupChange[]>()
  /** How each channel's server is asked, once it is known that it may be. */
  const links = new Map<string, Request>()
  /** No try was made of these since they were made here. Any other may have arrived. */
  const untried = new Set<string>()
  /** Removals that wait for files. */
  const held = new Set<string>()
  /** The messages whose changes are being sent, and those with a try that has no answer yet. */
  const busy = new Set<string>(), trying = new Set<string>()
  const { pause, wake } = pauses()
  let orders = 0, listens = false

  const list = (slot: string) => lists.get(slot) ?? NONE
  function put(slot: string, next: readonly GroupChange[]) {
    const before = list(slot)
    if (next.length) lists.set(slot, next)
    else lists.delete(slot)
    for (const one of next) if (!before.includes(one)) port.save(one)
    for (const { input: { opId } } of before) if (!next.some(one => one.input.opId === opId)) {
      untried.delete(opId)
      port.drop(opId)
    }
    port.changed(slot)
  }
  const without = (slot: string, ...gone: GroupChange[]) => list(slot).filter(one => !gone.includes(one))
  /** Nothing was written of `one`. `gone` goes with it. */
  function refuse(slot: string, one: GroupChange, why: string, { message, gone = one }: { message?: ChannelMessage; gone?: GroupChange } = {}) {
    const now: GroupChange = { ...one, state: 'refused', why, ...(message ? { message } : {}) }
    put(slot, one.kind === 'edit' ? without(slot, ...(gone === one ? [] : [gone])).map(other => (other === one ? now : other)) : without(slot, one, gone))
    port.refused(slot, links.get(slot), now, message)
  }

  function answered(slot: string, one: GroupChange, result: ChangeResult) {
    const { messageId } = one.input, message = result.state === 'gone' ? undefined : result.message
    const next = list(slot).find(other => other.input.messageId === messageId && other.order > one.order && other.state === 'waiting' && (other.kind === one.kind || other.kind === 'remove'))
    // Refused with the very thing that it brings: the same was done elsewhere, so nothing is lost.
    if (result.state !== 'saved' && one.kind !== 'remove' && !(message && brings(one, message))) {
      const why = result.state === 'gone' ? result.reason : 'changed'
      // The last words count.
      if (!next || next.kind === 'edit') refuse(slot, next ?? one, why, { message, gone: one })
      else put(slot, without(slot, one))
    } else if (one.kind === 'edit' && next?.kind === 'edit' && message?.text !== one.input.text) {
      // Somebody changed them again since, and the next edit was not written on those.
      refuse(slot, next, 'changed', { message, gone: one })
    } else {
      put(slot, without(slot, one).map((other): GroupChange => (other !== next || !message ? other
        : other.kind === 'edit' ? { ...other, input: { ...other.input, seen: message.version } }
          : other.kind === 'answer' && message.answer ? { ...other, input: { ...other.input, seen: message.answer.version } } : other)))
    }
  }

  /** Whether the server answered it, or nobody waits for that any more. */
  async function attempt(slot: string, one: GroupChange): Promise<boolean> {
    const request = links.get(slot), { opId, messageId } = one.input, stands = () => list(slot).includes(one)
    if (!request) return false
    untried.delete(opId)
    trying.add(messageId)
    try {
      const result = await ask(request, one)
      if (!stands()) return true
      if (result.state !== 'gone' && (!isChannelMessage(result.message) || result.message.messageId !== messageId)) return false
      // In its place first: then what stood over it goes without a trace.
      if (result.state !== 'gone') port.answered(slot, request, result.message, one)
      answered(slot, one, result)
    } catch (reason) {
      if (!stands()) return true
      const code = codeOf(reason)
      if (PASSING.has(code) || needsUpdate(code) || (noLongerRead(code) && !isRefusal(code))) return false
      refuse(slot, one, code)
      if (isRefusal(code)) port.doubted(slot)
    } finally {
      trying.delete(messageId)
    }
    return true
  }
  /** Sends what waits for this message, one after the other. */
  async function deliver(slot: string, messageId: string) {
    if (busy.has(messageId)) return
    busy.add(messageId)
    for (let tries = 0; ;) {
      const next = list(slot).find(one => one.input.messageId === messageId && one.state === 'waiting')
      if (!next || held.has(next.input.opId)) break
      if (await attempt(slot, next) || await pause(links.has(slot) ? PAUSES_MS[Math.min(tries, PAUSES_MS.length - 1)] : undefined)) tries = 0
      else tries++
    }
    busy.delete(messageId)
  }
  function listen() {
    if (!listens) onBack(port.signals, wake)
    listens = true
  }

  return {
    /** What this person did in a channel (`groupId/channelId`) and its server does not have, in its order. */
    list,
    slots: () => [...lists.keys()],
    waits: (slot: string) => list(slot).some(one => one.state === 'waiting'),
    /**
     * Shows a change at once and sends it. An edit takes the place of an earlier one of that message which did not get
     * through, a choice that of an earlier choice, and a removal that of both. `files`: it goes once these are read.
     */
    make(asked: ChangeRequest, about: About, files?: Promise<unknown>) {
      listen()
      const slot = channelOf(about.box), { kind, input: { messageId, opId } } = asked
      const older = list(slot).filter(one => one.input.messageId === messageId && one.kind !== 'remove' && (kind === 'remove' || one.kind === kind))
      // What was on screen came from the one before it, which stands on what that one had in front of it.
      const last = older.filter(one => one.state === 'waiting').at(-1)?.input
      const one = { ...asked, ...(kind !== 'remove' && last && 'seen' in last ? { input: { ...asked.input, seen: last.seen } } : {}), ...about, order: orders = Math.max(orders + 1, Date.now()), state: 'waiting' } as GroupChange
      const replaced = older.filter(other => other.state === 'refused' || untried.has(other.input.opId) || (kind === 'remove' && !trying.has(messageId)))
      untried.add(opId)
      if (files) {
        held.add(opId)
        void Promise.race([files, new Promise(resolve => setTimeout(resolve, FILES_MS))]).catch(() => {}).then(() => {
          held.delete(opId)
          void deliver(slot, messageId)
        })
      }
      put(slot, [...without(slot, ...replaced), one])
      wake()
      void deliver(slot, messageId)
    },
    /** The message whose words were being changed is gone. They stay as those of an edit that was refused do. */
    keep(input: EditMessage, about: About, why: string) {
      const slot = channelOf(about.box)
      put(slot, [...list(slot), { kind: 'edit', input, ...about, order: orders = Math.max(orders + 1, Date.now()), state: 'refused', why }])
    },
    /** What the phone kept, from before the app was closed, goes on in its place. */
    restore(kept: readonly GroupChange[]) {
      if (kept.length) listen()
      for (const one of kept) {
        const slot = channelOf(one.box)
        orders = Math.max(orders, one.order)
        lists.set(slot, [...list(slot), one].sort((a, b) => a.order - b.order))
        port.changed(slot)
        void deliver(slot, one.input.messageId)
      }
    },
    /** The person lets go of an edit that was refused. */
    discard(slot: string, opId: string) { put(slot, list(slot).filter(one => one.input.opId !== opId || one.state !== 'refused')) },
    /** Its server answers, and is asked this way from now on. */
    link(slot: string, request: Request) {
      const before = links.has(slot)
      links.set(slot, request)
      if (!before) wake()
    },
    /** Nobody can say now whether it may be asked. */
    unlink: (slot: string) => { links.delete(slot) },
    wake,
    /** The channel is refused: nothing goes there any more. The words of an edit stay. */
    lose(slot: string) {
      links.delete(slot)
      for (const one of list(slot)) if (one.state === 'waiting') refuse(slot, one, 'access_denied')
      wake()
    },
    /** Lets go of everything done in these channels. */
    forget(gone: (slot: string) => boolean = () => true) {
      for (const slot of [...lists.keys()]) if (gone(slot)) put(slot, NONE)
      wake()
    },
    /** Another person, or no one, from now on. */
    signOut() {
      links.clear()
      this.forget()
    },
  }
}

/** What a message answers: the one it replies to, or for a bot's among the channel's messages the one it was asked with. */
export const questionOf = ({ parentId, question }: Pick<ChannelMessage, 'parentId' | 'question'>) => parentId ?? question?.messageId

/** The messages of a channel with what this person did to them, which shows before the server has it. */
export function withChanges(copy: GroupCopy, changes: readonly GroupChange[], me: string): GroupCopy {
  const waiting = changes.filter(one => one.state === 'waiting')
  if (!waiting.length) return copy
  const messages = new Map(copy.messages)
  /** Where this message is the answer, that says so too. */
  const answers = (reply: ChannelMessage, state: 'changed' | 'removed') => {
    const question = messages.get(questionOf(reply) ?? '')
    if (question?.answer?.message?.messageId !== reply.messageId) return
    const { message: _, ...answer } = question.answer
    messages.set(question.messageId, { ...question, answer: { ...answer, state, ...(state === 'changed' ? { message: reply } : {}) } })
  }
  for (const { kind, input } of waiting) {
    const message = messages.get(input.messageId)
    if (!message || message.removed) continue
    if (kind === 'edit') {
      const { fallback: _, ...rest } = message
      const now: ChannelMessage = { ...rest, text: input.text, mentions: input.mentions, people: input.people, everyone: input.everyone, edited: input.createdAt, waits: true }
      messages.set(input.messageId, now)
      answers(now, 'changed')
    } else if (kind === 'answer') {
      const version = message.answer?.version ?? '0'
      const answer: Answer = input.answer ? { version, state: 'chosen', by: me, at: input.createdAt, message: messages.get(input.answer.messageId), waits: true } : { version, state: 'none', waits: true }
      messages.set(input.messageId, { ...message, answer })
    } else {
      const { edited: _edited, mentions: _mentions, people: _people, everyone: _everyone, files: _files, fallback: _fallback, reactions: _reactions, answer: _answer, ...rest } = message
      messages.set(input.messageId, { ...rest, text: '', removed: { by: me, at: input.createdAt }, waits: true })
      answers(message, 'removed')
    }
  }
  return { ...copy, messages }
}
