import { useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { isAudience, joinNames, reasonWords } from './audience'
import type { ChannelInfo, GroupAudience, GroupInfo, PrivateWith } from './contract'
import { choicesOf, PeopleChoice, stillThere } from './PeopleChoice'
import { goesOut, useChange, useRead, type Features } from './permissionCalls'
import type { Directory } from './useGroups'

/**
 * Lets more people or bots into a private conversation. They read what comes after, and a bot brings its owner: all of
 * them are named before it is done. Nobody is taken out here: that needs new keys, which no client makes yet.
 */
export function AddPeopleSheet({ directory, features, group, channel, conversationId, before, audience, done, onClose }: {
  directory: Directory; features: Features; group: GroupInfo; channel: ChannelInfo; conversationId: string; done(): void; onClose(): void
  /** The readers it was opened with: others since, and it is chosen anew. */
  before: GroupAudience
  /** The readers now. Missing while they are read again: what is chosen stays, and nothing goes. */
  audience?: GroupAudience
}) {
  const [to, setTo] = useState<PrivateWith>({ memberIds: [], botIds: [] })
  const { groupId } = group, { channelId } = channel
  const { request } = directory.session
  const { busy, trouble, held, run, again } = useChange(request, `people:${conversationId}`, () => goesOut(directory, groupId))
  const reads = new Set(before.readers.map(reader => reader.memberId)), there = new Set(before.bots.map(bot => bot.botId))
  const choices = choicesOf(group, channel, { there: { memberIds: [...reads], botIds: [...there] } })
  const { memberIds, botIds } = stillThere(to, choices)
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
  const stale = !held && !!audience && audience.version !== before.version
  async function add() {
    if (held ? await again() : await run('add', 'groups.private.people', { groupId, conversationId, audienceVersion: before.version, ...them })) done()
  }
  return (
    <Sheet open title="Add people" onClose={onClose} dismissible={!busy}
      footer={<Button variant="primary" busy={busy} disabled={!held && (!chosen || !preview.value || !audience || stale)} onClick={() => void add()}>{held && !busy ? 'Try again' : 'Add'}</Button>}>
      <div className="mg-sheet mg-stack">
        {(trouble || stale) && <Notice>{stale ? 'Who can read this changed. Close this and look again.' : trouble}</Notice>}
        <p>They read only what comes after. What was written before stays closed to them.</p>
        <fieldset className="mg-lock" disabled={busy || !!held}>
          <PeopleChoice directory={directory} features={features} groupId={groupId} choices={choices} to={{ memberIds, botIds }} set={setTo} />
          {!choices.bots.length && !choices.people.length && <p>Everybody in #{channel.name} is here already.</p>}
        </fieldset>
        {chosen && <p role="status">{preview.value ? `${joinNames(added)} will read this from now on.` : preview.loading ? 'Checking who can read this…' : 'Can’t check who may read this right now.'}</p>}
      </div>
    </Sheet>
  )
}
