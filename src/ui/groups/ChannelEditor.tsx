import { useRef, useState } from 'react'
import { Sheet } from '../components/Sheet'
import { Button } from '../components/primitives'
import { channelName, validName, type ChannelInfo, type GroupInfo, type Input } from './contract'
import { Roster, roster, totals } from './Roster'

type Draft = Pick<Input<'groups.channels.create'>, 'name' | 'memberIds' | 'botIds'>

export function ChannelEditor({ group, channel, save, busy, writable = true }: {
  group: GroupInfo
  channel?: ChannelInfo
  save(draft: Draft): void
  busy: boolean
  writable?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(channel?.name ?? '')
  const [members, setMembers] = useState(channel?.memberIds ?? [group.myMemberId])
  const [bots, setBots] = useState(channel?.botIds ?? [])
  const [invalid, setInvalid] = useState(false)
  const [review, setReview] = useState(false)
  const { people, bots: registered } = roster(group)
  const inactiveBots = new Set(group.bots.filter(b => b.inactive || b.active === false).map(b => b.botId))
  const selectableBots = registered.filter(b => !inactiveBots.has(b.id) || channel?.botIds.includes(b.id))
  const removed = [
    ...people.filter(p => channel?.memberIds.includes(p.id) && !members.includes(p.id)).map(p => p.name),
    ...registered.filter(b => channel?.botIds.includes(b.id) && !bots.includes(b.id)).map(b => b.name + ' (bot)'),
  ]

  function submit(confirmed = false) {
    const name = channelName(value, group.channels, channel?.channelId)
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
      {invalid && <p role="alert">{validName(value) ? 'Choose a different channel name.' : 'Use 1 to 120 characters without control characters.'}</p>}
      <p>Only selected people and bots can see this channel. New members can read earlier messages in this channel.</p>
      <Roster title="People" entries={people} selection={{ ids: members, set: setMembers }} />
      <Roster title="Bots" entries={selectableBots} selection={{ ids: bots, set: setBots }} />
      <p>A bot can process messages on the device where it runs. Adding a bot does not add its owner.</p>
      <div className="mg-save">
        <span role="status">{totals(members.length, bots.length)}</span>
        <Button type="submit" variant="primary" busy={busy}>{channel ? 'Save changes' : 'Create channel'}</Button>
      </div>
      {review && (
        <Sheet open title="Remove access?" onClose={() => setReview(false)}>
          <p>Remove {removed.join(', ')} from #{channel?.name} in {group.name}? They will stay in the Group.</p>
          <Button variant="danger" disabled={!writable} onClick={() => submit(true)}>Remove and save</Button>
          <Button onClick={() => setReview(false)}>Cancel</Button>
        </Sheet>
      )}
    </form>
  )
}
