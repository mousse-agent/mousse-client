import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from '../components/icons'
import { Button, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { RightsEditor, unread, type RolesRead } from './BotSheet'
import type { ChannelInfo, GroupInfo, JoinableBot } from './contract'
import { asShown, changeOf, live, startOf, unfinished, type Form } from './holders'
import { goesOut, settled, useChange, useRead } from './permissionCalls'
import { Switch } from './Roster'
import type { Directory } from './useGroups'

/** Adds one of this person's own bots: which, what for, who can use it, and where. New abilities start at Only me. */
export function AddBotSheet({ directory, offered, group, roles: listing, channels, done, onClose }: {
  directory: Directory; /** The Group offers it now. */ offered: boolean; group: GroupInfo; roles: RolesRead
  channels: Pick<ChannelInfo, 'channelId' | 'name' | 'isGeneral'>[]
  done(): void; onClose(): void
}) {
  const { groupId } = group
  const { request } = directory.session
  const read = useRead(directory, offered ? groupId : undefined, () => request('groups.personal.list', { groupId }), { keep: true, ready: settled(directory, groupId) })
  const list = read.value
  const roles = listing.value?.roles ?? []
  // The bot, and the list its sheet was opened with. A yes is to that one: another is never put in its place unsaid.
  const [opened, setOpened] = useState<{ bot: JoinableBot; snapshotId: string; rolesVersion: number }>()
  const [changed, setChanged] = useState<Form>()
  const [channelId, setChannelId] = useState('')
  // From a press until all it depends on was read again.
  const [checking, setChecking] = useState(false)
  const { busy, trouble, held, lost, input, run, again } = useChange(request, `add:${groupId}`, () => goesOut(directory, groupId))
  const there = opened && list?.bots.find(one => one.mousseBotId === opened.bot.mousseBotId)
  // One that was sent stays as it was sent. Else it may have gone, or be here already, from another computer.
  const bot = held ? opened?.bot : there && !there.joined ? there : undefined
  const start = bot && list && startOf(list.template, bot.about)
  // Nobody and no role that is gone is carried along, nor one that can't be looked up.
  const form = start && (held ? changed ?? start : asShown(live(changed ?? start, start), group, roles))
  const missing = form && !held ? unfinished(form) : undefined
  const channel = channels.find(one => one.channelId === channelId)
  const moved = !held && !!bot && !!list && !!opened && (list.snapshotId !== opened.snapshotId || list.rolesVersion !== opened.rolesVersion)
  // The roles on screen are those the list was made with. If not, both are read once more, and again when asked to.
  const apart = !!list && !!listing.value && list.rolesVersion !== listing.value.version
  const refresh = () => Promise.all([listing.again(), read.again()])
  const latest = useRef(refresh)
  latest.current = refresh
  const pair = apart ? `${list?.snapshotId}:${listing.value?.version}` : ''
  useEffect(() => { if (pair) void latest.current() }, [pair])
  const stuck = !held && settled(directory, groupId) && (unread(listing) || (apart && !read.loading && !listing.loading))
  // A yes is to what is on screen, which is what there is now.
  const ready = !!form && !moved && !apart && !!listing.value && !listing.failed && !missing && !!channel && !checking && !read.loading && !read.failed && settled(directory, groupId)
  /** One yes, one try. Refused, it is used up: what there is now is read, and only another press sends it, as a new one. */
  async function add() {
    let made: boolean
    if (held) {
      setChecking(true)
      made = await again()
    } else {
      if (!ready || !form || !opened) return
      setChecking(true)
      setChanged(form)
      made = !!await run('add', 'groups.personal.add', { groupId, channelId, mousseBotId: opened.bot.mousseBotId, snapshotId: opened.snapshotId, ...changeOf(form, true) })
    }
    if (made) return done()
    directory.reread?.()
    await refresh()
    setChecking(false)
  }
  const back = () => { if (bot && !held) { setOpened(undefined); setChanged(undefined) } else onClose() }
  /** What there is now takes the place of what the sheet was opened with, before their eyes. */
  const look = () => { if (there && list) { setOpened({ bot: there, snapshotId: list.snapshotId, rolesVersion: list.rolesVersion }); setChanged(form) } }
  return (
    <Sheet open title={bot ? `Add ${bot.name}` : 'Add your bot'} onClose={onClose} onBack={back} dismissible={!busy}
      footer={moved ? <div className="mg-actions"><Button variant="primary" disabled={checking || apart} onClick={look}>Look again</Button></div>
        : bot ? <div className="mg-actions"><Button variant="primary" busy={busy} disabled={!offered || (!held && !ready)} onClick={() => void add()}>{lost ? 'Try again' : channel ? `Add to #${channel.name}` : 'Choose a channel'}</Button></div> : undefined}>
      <div className="mg-sheet mg-stack">
        {(moved || trouble) && <Notice>{moved ? 'Something changed, so nothing was added. This is how it is now: go through it again.' : trouble}</Notice>}
        {stuck && <><Notice>{apart ? 'The roles changed just now, so nothing can be added yet.' : 'Could not read the roles, so nothing can be added now.'}</Notice><Button onClick={() => void refresh()}>Read the roles again</Button></>}
        {missing && !moved && <p role="status">{missing}</p>}
        {held && !bot && <Button busy={busy} onClick={() => void add()}>Try again</Button>}
        {!list && (read.failed ? <><Notice>Could not load your bots.</Notice><Button onClick={() => void read.again()}>Try again</Button></> : <p role="status">Loading…</p>)}
        {list && !bot && (
          <>
            <p>It starts fresh here: none of its memory, instructions or files come along.</p>
            <div className="mg-card">
              {list.bots.length === 0 && <p>You have no bots of your own yet.</p>}
              {list.bots.map(one => {
                // Sent, with no answer: nobody knows yet whether it is here, whatever this list says.
                const open = !!held && input?.mousseBotId === one.mousseBotId
                return (
                  <button key={one.mousseBotId} type="button" className="mg-row" disabled={one.joined || !!held}
                    onClick={() => { setOpened({ bot: one, snapshotId: list.snapshotId, rolesVersion: list.rolesVersion }); setChanged(undefined) }}>
                    <span className="mg-name">{one.name}<small className="mg-plain">{open ? 'Not confirmed yet' : one.joined ? 'Already here' : one.about}</small></span>{!one.joined && <ChevronRight size={18} aria-hidden />}
                  </button>
                )
              })}
            </div>
          </>
        )}
        {bot && list && form && (
          <>
            <RightsEditor whose="mine" rights={{ ...list.template, personal: true, canEdit: true }} form={form} set={setChanged} group={group} roles={roles} disabled={busy || !!held || moved} />
            <section aria-label="Where">
              <h3>Where?</h3>
              <div className="mg-card">{channels.map(one => <Switch key={one.channelId} label={`#${one.name}`} disabled={busy || !!held || moved} checked={one.channelId === channelId} toggle={() => setChannelId(one.channelId === channelId ? '' : one.channelId)} />)}</div>
              <p>You will read every conversation in the Group that {bot.name} is in.</p>
            </section>
          </>
        )}
      </div>
    </Sheet>
  )
}
