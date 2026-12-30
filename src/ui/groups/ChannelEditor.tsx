import { useRef, useState } from 'react'
import { Sheet } from '../components/Sheet'
import { Button } from '../components/primitives'
import { channelName, nameRule, validName, type ChannelInfo, type GroupInfo, type Input } from './contract'
import { Roster, roster, totals } from './Roster'

type Draft = Pick<Input<'groups.channels.create'>, 'name' | 'memberIds' | 'botIds'>

export function ChannelEditor({ group, channel, save, busy, writable = true, longNames = false }: {
  group: GroupInfo
  channel?: ChannelInfo
  save(draft: Draft): void
  busy: boolean
  writable?: boolean
  longNames?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(channel?.name ?? '')
  const [members, setMembers] = useState(channel?.memberIds ?? [group.myMemberId])
  // Only the bots switched off here are kept, never a list of who had access: the Group may be read again while this is
  // open, and a bot that lost its access meanwhile must not get it back with this save.
  const [without, setWithout] = useState<string[]>([])
  const inChannel = channel?.botIds ?? []
  const bots = inChannel.filter(id => !without.includes(id))
  const [invalid, setInvalid] = useState(false)
  const [review, setReview] = useState(false)
  const { people, bots: registered } = roster(group)
  const channelBots = registered.filter(b => inChannel.includes(b.id))
  const removed = [
    ...people.filter(p => channel?.memberIds.includes(p.id) && !members.includes(p.id)).map(p => p.name),
    ...channelBots.filter(b => without.includes(b.id)).map(b => b.name + ' (bot)'),
  ]

  function submit(confirmed = false) {
    const name = channelName(value, group.channels, channel?.channelId, longNames)
    if (!name) {
      setInvalid(true)
      input.current?.focus()
      return
    }
    if (removed.length && !confirmed) return setReview(true)
    setReview(false)
    save({ name, memberIds: [...members].sort(), botIds: [...bots].sort() })
  }

  return (
    <form className="mg-stack" onSubmit={event => { event.preventDefault(); submit() }}>
      <strong>{group.name}{channel && ` / #${channel.name}`}</strong>
      <label>Channel name
        <input ref={input} className="m-input" value={value} aria-invalid={invalid}
          onChange={event => { setInvalid(false); setValue(event.target.value) }} />
      </label>
      {invalid && <p role="alert">{validName(value, longNames) ? 'Choose a different channel name.' : nameRule(longNames)}</p>}
      <p>Only selected people{inChannel.length > 0 && ' and bots'} can see this channel. New members can read earlier messages in this channel.</p>
      <Roster title="People" entries={people} selection={{ ids: members, set: setMembers }} />
      {channelBots.length > 0 && (
        <>
          <Roster title="Bots" entries={channelBots} selection={{ ids: bots, set: ids => setWithout(inChannel.filter(id => !ids.includes(id))) }} />
          <p>Switch a bot off to remove it from this channel. You can’t add it back here.</p>
        </>
      )}
      <div className="mg-save">
        <span role="status">{totals(members.length, bots.length)}</span>
        <Button type="submit" variant="primary" busy={busy}>{channel ? 'Save changes' : 'Create channel'}</Button>
      </div>
      {review && removed.length > 0 && (
        <Sheet open title="Remove access?" onClose={() => setReview(false)}>
          <p>Remove {removed.join(', ')} from #{channel?.name} in {group.name}? They will stay in the Group.</p>
          <Button variant="danger" disabled={!writable} onClick={() => submit(true)}>Remove and save</Button>
          <Button onClick={() => setReview(false)}>Cancel</Button>
        </Sheet>
      )}
    </form>
  )
}
