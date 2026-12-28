import { useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { isAudience, joinNames, reasonWords } from './audience'
import type { ChannelInfo, GroupAudience, GroupInfo } from './contract'
import { channelBots } from './groupMentions'
import { goesOut, useChange, useRead } from './permissionCalls'
import { Roster, roster } from './Roster'
import type { Directory } from './useGroups'

/**
 * Lets more people or bots into a private conversation. They read what comes after, and a bot brings its owner: all of
 * them are named before it is done. Nobody is taken out here: that needs new keys, which no client makes yet.
 */
export function AddPeopleSheet({ directory, group, channel, conversationId, audience, done, onClose }: {
  directory: Directory; group: GroupInfo; channel: ChannelInfo; conversationId: string; audience: GroupAudience; done(): void; onClose(): void
}) {
  // For the readers it was opened with: others since, and it is chosen anew.
  const [before] = useState(audience)
  const [memberIds, setMemberIds] = useState<string[]>([])
  const [botIds, setBotIds] = useState<string[]>([])
  const { groupId } = group, { channelId } = channel
  const { request } = directory.session
  const { busy, trouble, held, run, again } = useChange(request, `people:${conversationId}`, () => goesOut(directory, groupId))
  const reads = new Set(before.readers.map(reader => reader.memberId)), there = new Set(before.bots.map(bot => bot.botId))
  const all = roster(group), here = new Set(channelBots(group, channel).map(bot => bot.botId))
  const people = all.people.filter(person => !reads.has(person.id) && (channel.isGeneral || channel.memberIds.includes(person.id)))
  const bots = all.bots.filter(bot => here.has(bot.id) && !there.has(bot.id))
  const chosen = memberIds.length + botIds.length > 0
  // Only those to come are asked about: whom each of them brings along.
  const them = { memberIds: [...memberIds].sort(), botIds: [...botIds].sort() }
  const preview = useRead(directory, chosen ? JSON.stringify(them) : undefined, async () => {
    const answer: unknown = await request('groups.private.preview', { groupId, channelId, ...them })
    if (!isAudience(answer) || answer.unconfirmed) throw { code: 'cannot_check' }
    return answer
  })
  const added = preview.value ? [...preview.value.readers.filter(reader => !reads.has(reader.memberId)).map(reader => {
    const why = reasonWords(reader, preview.value!.bots)
    return why ? `${reader.name} (${why})` : reader.name
  }), ...preview.value.bots.filter(bot => !there.has(bot.botId)).map(bot => bot.name)] : []
  const stale = !held && audience.version !== before.version
  async function add() {
    if (held ? await again() : await run('add', 'groups.private.people', { groupId, conversationId, audienceVersion: before.version, ...them })) done()
  }
  return (
    <Sheet open title="Add people" onClose={onClose} dismissible={!busy}
      footer={<Button variant="primary" busy={busy} disabled={!held && (!chosen || !preview.value || stale)} onClick={() => void add()}>{held && !busy ? 'Try again' : 'Add'}</Button>}>
      <div className="mg-sheet mg-stack">
        {(trouble || stale) && <Notice>{stale ? 'Who can read this changed. Close this and look again.' : trouble}</Notice>}
        <p>They read only what comes after. What was written before stays closed to them.</p>
        <fieldset className="mg-lock" disabled={busy || !!held}>
          {bots.length > 0 && <Roster title="Bots" entries={bots} selection={{ ids: botIds, set: setBotIds }} />}
          {people.length > 0 && <Roster title="People" entries={people} selection={{ ids: memberIds, set: setMemberIds }} />}
          {!bots.length && !people.length && <p>Everybody in #{channel.name} is here already.</p>}
        </fieldset>
        {chosen && <p role="status">{preview.value ? `${joinNames(added)} will read this from now on.` : preview.loading ? 'Checking who can read this…' : 'Can’t check who may read this right now.'}</p>}
      </div>
    </Sheet>
  )
}
