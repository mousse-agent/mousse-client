// The changes of messages on this phone: those on their way (`groupChanges.ts`), the message whose words are in a box now,
// and what a removed one said. Module scope keeps them, so they go on with no chat of their channel open.
import { deviceNetworkSignals } from '../../connection/networkSignals'
import { cachedCopy, chatKey, groupsScopeOf, savedChat } from '../../connection/groupsCache'
import { showToast } from '../toast/toastStore'
import { clearBox, draftOf, editBox, fillBox, picks } from './boxDrafts'
import { operationId, type ChannelInfo, type ChannelMessage, type GroupInfo, type Message, type Request } from './contract'
import { createGroupChanges, type GroupEdit } from './groupChanges'
import { withMessages } from './groupCopy'
import { filesAgain, filesOf } from './groupFiles'
import { addFiles, channelOf } from './groupUploads'
import { draftPicks } from './privateDraftSync'
import { dropChange, saveChange } from './unsentStore'

/** Why a reply is not the answer that was chosen: other words came first, or another choice did. */
export type Missed = { questionId: string; why: 'edited' | 'other' }
/** An open chat of a channel, which shows what became of a change itself. */
type Chat = {
  slot: string
  put(messages: readonly ChannelMessage[]): void
  missed(replyId: string, why: Missed): void
  /** It is to say whether it may still be read. */
  reread(): void
}
const chats = new Set<Chat>()
export function joinChanges(chat: Chat) {
  chats.add(chat)
  return () => { chats.delete(chat) }
}
const chatsOf = (slot: string) => [...chats].filter(chat => chat.slot === slot)

const listeners = new Set<() => void>()
let version = 0
function tell() {
  version++
  for (const listener of [...listeners]) listener()
}
export function subscribeChanges(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
/** Another number after everything that happened here. */
export const changesNow = () => version

export const changes = createGroupChanges({
  changed: tell,
  answered(slot, request, message, by) {
    // A box opened since began with these very words.
    if (by.kind === 'edit' && message.text === by.input.text) for (const [box, one] of editing) if (one.message.messageId === message.messageId) editing.set(box, { ...one, seen: message.version })
    const open = chatsOf(slot)
    for (const chat of open) chat.put([message])
    if (!open.length) void intoSaved(slot, request, message)
  },
  refused(slot, request, { kind, input, why }, message) {
    const open = chatsOf(slot)
    if (kind === 'edit') return void (open.length || say('edit', 'A change to a Group message was not saved. Open its channel to see it.'))
    if (kind === 'remove') {
      removedHere.delete(input.messageId)
      tell()
      return say('remove', 'The message could not be deleted. It is still there for everyone.')
    }
    const { groupId, channelId, messageId, answer, seen } = input, other = why === 'changed' && (message?.answer?.version ?? '0') !== seen
    if (!answer || why !== 'changed' || !open.length) return say('answer', other ? 'You chose another answer on another device meanwhile.'
      : why === 'changed' ? 'A reply you chose in a Group was edited first, so it is not the answer yet.'
        : why === 'removed' || why === 'expired' ? 'That message is gone, so there is no answer to choose.'
          : `The answer was not ${answer ? 'chosen' : 'taken back'}. Try again in a moment.`)
    for (const chat of open) chat.missed(answer.messageId, { questionId: messageId, why: other ? 'other' : 'edited' })
    // Its new words can still be on their way here.
    if (!other) void request?.('groups.messages.get', { groupId, channelId, messageIds: [answer.messageId] }).then(({ messages }) => { for (const chat of chatsOf(slot)) chat.put(messages) }, () => {})
  },
  doubted(slot) { for (const chat of chatsOf(slot)) chat.reread() },
  save: saveChange,
  drop: dropChange,
  signals: deviceNetworkSignals,
})
const say = (what: string, message: string) => void showToast({ key: `groups.${what}`, tone: 'error', message })
/** With no chat of its channel open, what the phone saved of it has the message as it stands now: the next one opens with that. */
async function intoSaved(slot: string, request: Request, message: ChannelMessage) {
  const [groupId, channelId] = slot.split('/') as [string, string], key = chatKey(groupId, channelId), scope = groupsScopeOf(request)
  const since = scope?.mark(key), under = scope?.begin()
  const entry = await scope?.read(key).catch(() => undefined), copy = cachedCopy(entry)
  if (copy) scope!.write(key, savedChat(withMessages(copy, [message]), entry!.savedAt), since, under)
}

/** Where something is done with a message: the channel, and the message box of the list it stands in. */
export type Place = { group: GroupInfo; channel: ChannelInfo; request: Request; box: string }
const about = ({ group, channel, box }: Omit<Place, 'request'>) => ({ from: { memberId: group.myMemberId, group: group.name, channel: channel.name }, box })
const change = ({ group: { groupId }, channel: { channelId } }: Omit<Place, 'request'>, messageId: string) => ({ groupId, channelId, messageId, opId: operationId(), createdAt: Date.now() })
/** What was written in a message. Files without words have a line that only stands in for them. */
export const wordsOf = ({ text, fallback }: Message) => (fallback ? '' : text)

/**
 * A message whose words are being changed. `message`: as it stood. `seen`: which words of it the person has in front of
 * them. `newer`: since when those are another device's. `refused`: the edit that brought these words back.
 */
export type Editing = { message: ChannelMessage; seen: string; newer?: number; refused?: string }
/** By the box of the list it stands in: the words are changed there, in place of a new message. */
const editing = new Map<string, Editing>()
export const editingIn = (box: string) => editing.get(box)
/** Puts the words of a message in the box of its list. */
export function startEdit(place: Omit<Place, 'request'>, message: ChannelMessage, back?: GroupEdit) {
  const { box, group } = place, { messageId } = message, text = back ? back.input.text : wordsOf(message)
  if (editing.has(box)) stopEdit(box)
  editing.set(box, { message, seen: message.version, ...(back ? { refused: back.input.opId, ...(back.why === 'changed' ? { newer: Date.now() } : {}) } : {}) })
  fillBox(editBox(channelOf(box), messageId), text, draftPicks({ text, mentions: (back?.input ?? message).mentions ?? [] }, group.bots))
  tell()
}
function stopEdit(box: string) {
  const { message: { messageId } } = editing.get(box)!
  editing.delete(box)
  clearBox(editBox(channelOf(box), messageId))
}
/** The box is free again. An edit that had come back goes with its words. */
export function endEdit(box: string) {
  const { refused } = editing.get(box) ?? {}
  if (!editing.has(box)) return
  stopEdit(box)
  tell()
  if (refused) changes.discard(channelOf(box), refused)
}
/** Other words came while the box was open: the person has them in front of them now. */
export function sawWords(box: string, { version: seen }: ChannelMessage) {
  const one = editing.get(box)
  if (!one || one.seen === seen) return
  editing.set(box, { ...one, seen, newer: Date.now() })
  tell()
}
/** A message whose words are in a box is gone. What was changed of them stays, as an edit that was refused does. */
export function lostWords(place: Omit<Place, 'request'>, why: string) {
  const { box } = place, { message, seen, refused } = editing.get(box)!, text = draftOf(editBox(channelOf(box), message.messageId)) ?? ''
  const { mentions = [] } = message
  stopEdit(box)
  if (refused) changes.discard(channelOf(box), refused)
  if (text && text !== wordsOf(message)) changes.keep({ ...change(place, message.messageId), seen, text, mentions }, about(place), why)
  tell()
}
/** Whom else a message still names once its words are these. */
function stillNamed({ people, everyone }: ChannelMessage, text: string, { members }: GroupInfo) {
  const here = people?.filter(id => { const name = members.find(member => member.memberId === id)?.name; return name !== undefined && text.includes('@' + name) })
  return { ...(here?.length ? { people: here } : {}), ...(everyone && text.includes('@' + everyone) ? { everyone } : {}) }
}
/** Saves the words of the box as those of its message. The same ones change nothing. */
export function saveEdit(place: Omit<Place, 'request'>, now: ChannelMessage, text: string, mentions: string[]) {
  const { box } = place, { seen } = editing.get(box)!
  if (text === wordsOf(now) && [...mentions].sort().join() === [...now.mentions ?? []].sort().join()) return endEdit(box)
  stopEdit(box)
  changes.make({ kind: 'edit', input: { ...change(place, now.messageId), seen, text, mentions, ...stillNamed(now, text, place.group) } }, about(place))
}

/** What a message of one's own said that was removed here, for as long as the app runs. Only this phone has it. */
type Said = { box: string; text: string; mentions: string[]; files: Promise<File[]>; named: number }
const removedHere = new Map<string, Said>()
export const wasRemovedHere = (messageId: string) => removedHere.has(messageId)
/** Removes a message for everyone. `mine`: its writer can write it again. */
export function removeMessage(place: Place, message: ChannelMessage, mine: boolean) {
  const { box, request } = place, input = change(place, message.messageId), files = mine ? filesOf(message) : []
  if (editing.get(box)?.message.messageId === message.messageId) endEdit(box)
  // Once it is gone nobody can read its files any more.
  const read = filesAgain(request, input, files)
  if (mine) removedHere.set(message.messageId, { box, text: wordsOf(message), mentions: message.mentions ?? [], files: read, named: files.length })
  changes.make({ kind: 'remove', input }, about(place), files.length ? read : undefined)
}
/** Puts words after those of a box, and the keyboard with them. */
function toBox(box: string, { text, mentions }: { text: string; mentions: string[] }, bots: GroupInfo['bots']) {
  const before = draftOf(box), start = before ? before.length + 1 : 0, tokens = draftPicks({ text, mentions }, bots)
  fillBox(box, before ? `${before}\n${text}` : text, [...picks.get(box) ?? [], ...tokens.map(token => ({ ...token, start: token.start + start, end: token.end + start }))], true)
}
/** Puts what a removed message said back into the box it was removed from. Returns that box. */
export function writeAgain(messageId: string, bots: GroupInfo['bots']) {
  const { box, files, named, ...said } = removedHere.get(messageId)!, [groupId, channelId] = box.split('/') as [string, string]
  removedHere.delete(messageId)
  tell()
  toBox(box, said, bots)
  void files.then(found => {
    if (found.length) addFiles({ groupId, channelId }, found, box)
    if (found.length < named) say('files', 'Not all files of the message could be brought back.')
  })
  return box
}
/** Puts the words of an edit whose message is gone into its box, as a new message. */
export function writeNew(one: GroupEdit, bots: GroupInfo['bots']) {
  changes.discard(channelOf(one.box), one.input.opId)
  toBox(one.box, one.input, bots)
}

/** The person who asked chooses the answer, or takes it back. */
export function chooseAnswer(place: Omit<Place, 'request'>, question: ChannelMessage, reply: ChannelMessage | null) {
  changes.make({ kind: 'answer', input: { ...change(place, question.messageId), seen: question.answer?.version ?? '0', answer: reply && { messageId: reply.messageId, version: reply.version } } }, about(place))
}

/** The edits that came back, and are in no box now. */
export const lostEdits = (slot: string) => changes.list(slot).filter((one): one is GroupEdit => one.kind === 'edit' && one.state === 'refused' && editing.get(one.box)?.refused !== one.input.opId)

/** Access to a channel was lost. Its edits stay, for their words. */
export function loseChanges(slot: string) {
  changes.lose(slot)
  for (const [messageId, { box }] of removedHere) if (channelOf(box) === slot) removedHere.delete(messageId)
  tell()
}
/** Signed out, or, of one channel, removed by the person. */
export function forgetChanges(slot?: string) {
  if (slot === undefined) changes.signOut()
  else changes.forget(one => one === slot)
  for (const box of editing.keys()) if (slot === undefined || channelOf(box) === slot) editing.delete(box)
  for (const [messageId, { box }] of removedHere) if (slot === undefined || channelOf(box) === slot) removedHere.delete(messageId)
  tell()
}
