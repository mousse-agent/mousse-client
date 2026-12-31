import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Lock } from '../components/icons'
import { Button, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { channelAnswered, channelRead, keptText, loseChannel, loseChannelAfter, mayPost } from './ChannelChat'
import { ChannelEditor } from './ChannelEditor'
import { JoinRequests } from './JoinRequests'
import { useFeatures } from './permissionCalls'
import { ReadersLine, useReaders } from './Readers'
import { LeaveGroup } from './LeaveGroup'
import { RolesAndBots } from './RolesAndBots'
import { joinNames } from './audience'
import { useGroupCard } from './GroupCard'
import { GroupSettings, type Write } from './GroupSettings'
import { CardOf } from './GroupWho'
import { canWritePrivately } from './PrivateBox'
import { GroupPeople, Portrait, Roster, roster, Switch, totals } from './Roster'
import { YourDevices } from './YourDevices'
import { canCreate, NAME_REFUSED, operationId, type ChannelInfo, type GroupInfo, type GroupSummary, type Input, type Reply, type Request } from './contract'
import { codeOf, isRefusal, whyFailed } from './problems'
import { forgetSavedChannel, groupsScopeOf, isOfGroup } from '../../connection/groupsCache'
import type { Directory } from './useGroups'

/** `botId`: with Group info, the bot whose sheet opens over it. `person`: with a channel, whom to write to privately at once. */
export type Target = { groupId: string; channelId?: string; create?: boolean; fallbackFor?: string; botId?: string; person?: string }

type Details = { group: GroupInfo; channel?: ChannelInfo }

export async function details(request: Request, summary: GroupSummary, { groupId, channelId }: Target,
  /** `whole`: the Group itself was refused, not only this channel. */
  refused?: (reason: unknown, whole: boolean) => void): Promise<Details> {
  const reads = [
    // With each bot's shared look, so the chat shows its face (only given when asked, as on the desktop).
    request('groups.info', { groupId, includeLook: true }),
    channelId ? request('groups.channels.info', { groupId, channelId }) : Promise.resolve(undefined),
  ] as const
  // Told of every refusal, also one that comes after another failure (offline) has already ended this read.
  if (refused) for (const read of reads) read.catch(reason => { if (isRefusal(codeOf(reason))) refused(reason, read === reads[0]) })
  const [group, channel] = await Promise.all(reads)
  const me = group.members.find(m => m.memberId === summary.myMemberId)
  const members = new Set(group.members.map(m => m.memberId))
  const bots = new Set(group.bots.map(b => b.botId))
  if (group.groupId !== groupId || group.myMemberId !== summary.myMemberId || me?.role !== group.role || summary.role !== group.role
    || members.size !== group.members.length || bots.size !== group.bots.length
    || group.bots.some(b => !members.has(b.ownerMemberId))) throw { code: 'access_denied' }
  if (group.revision !== summary.revision || (channel && channel.revision !== group.revision)) throw { code: 'stale_revision' }
  if (channelId) {
    const row = group.channels.find(c => c.channelId === channelId)
    const listed = summary.channels.find(c => c.channelId === channelId)
    if (!channel || !row || !listed || row.isGeneral !== listed.isGeneral || row.name !== listed.name
      || channel.groupId !== groupId || channel.channelId !== channelId
      || channel.isGeneral !== row.isGeneral || channel.name !== row.name) throw { code: 'access_denied' }
    if (!channel.isGeneral && (!channel.memberIds.includes(group.myMemberId)
      || channel.memberIds.some(id => !members.has(id)) || channel.botIds.some(id => !bots.has(id))
      || new Set(channel.memberIds).size !== channel.memberIds.length
      || new Set(channel.botIds).size !== channel.botIds.length)) throw { code: 'access_denied' }
  }
  return { group, channel }
}

export const RANK = { member: 0, admin: 1, owner: 2 }

const typing = (element: Element | null) => element instanceof HTMLTextAreaElement
  || (element instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit'].includes(element.type))

export function GroupSheet({ directory, summary, target, show, reload, create, retryCreate }: {
  directory: Directory
  summary: GroupSummary
  target: Target
  retryCreate?: Readonly<Input<'groups.channels.create'>>
  create(input: Input<'groups.channels.create'>): Promise<Reply<'groups.channels.create'>>
  show(target?: Target): void
  /** `quiet`: what is on screen stays while the list is read again. */
  reload(target?: Target, message?: string, quiet?: boolean): void
}) {
  const { request } = directory.session
  const hosted = directory.session.creation?.port.kind === 'hosted'
  const writable = directory.canWrite()
  const [loaded, setData] = useState<Details>()
  /** The revision a change saved here answered with: details older than it no longer say who can read. */
  const [savedAt, setSavedAt] = useState<string>()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setError] = useState('')
  const [deniedTerminal, setDeniedTerminal] = useState(false)
  const [retry, setRetry] = useState<() => void>()
  /** Who the edit to try again was made as: it goes once this device is someone else in the Group. */
  const retryAs = useRef<string>()
  const pending = useRef(false)
  const caughtUp = useRef<string>()
  // An edit that ends after the list was read again behind it answers to the list now shown.
  const latest = useRef(directory)
  latest.current = directory
  const reloadNow = useRef(reload)
  reloadNow.current = reload
  // Edits, also one tried again, go through the list now shown: one read before refuses them.
  const send: Request = (method, input) => latest.current.session.request(method, input)
  const live = useRef(false)
  const errorBox = useRef<HTMLDivElement>(null)
  const groupId = target.groupId
  const channelId = target.channelId
  const close = () => show()
  const back = () => {
    if (!editing || retry || busy) return close()
    setEditing(false)
    setError('')
  }
  const current = () => live.current && directory.current()
  // A quiet reload can find the Group out of reach while it is open here. Nothing of it stays then: what was read
  // before may no longer be this device's to see. It is read again once the Group is back.
  const { unreachable } = summary
  const data = unreachable ? undefined : loaded
  const error = unreachable ? `${summary.name} can’t be opened right now. ${whyFailed(unreachable)}` : failed
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  // Not away from what the person is writing: the notice is an alert, and is heard all the same.
  useEffect(() => { if (error && !typing(document.activeElement)) errorBox.current?.focus() }, [error])

  function failure(reason: unknown) {
    const code = (reason as { code?: string } | null)?.code
    if (code === 'access_denied') {
      // Nothing saved of a channel that was refused stays. What the person wrote there does, to copy or remove.
      if (channelId) loseChannel(groupId, channelId)
      const saved = groupsScopeOf(directory.session.request)
      if (channelId) forgetSavedChannel(saved, groupId, channelId)
      else if (saved) void saved.retain(key => !isOfGroup(groupId, key))
      // Back to its chat, which shows what they wrote, with Copy and Remove.
      if (channelId && keptText(groupId, channelId)) return show({ groupId, channelId })
      // Do not carry the denied ID or an old general ID into the next authorized list.
      const limited = summary.channels.some(c => c.channelId === channelId && !c.isGeneral)
      reloadNow.current(limited ? { groupId, fallbackFor: summary.myMemberId } : undefined, 'You no longer have access.')
    } else if (code === 'stale_revision') reloadNow.current(undefined, 'This Group changed. Review the updated list before saving again.')
    else if (code === 'name_unavailable') setError('Choose a different name.')
    else if (code === 'invalid_name') setError(NAME_REFUSED)
    else setError('Could not complete that change. Check your connection and try again.')
  }

  // What is shown was read before the list now shown: no edits until it is read again, and no more than the list
  // allows meanwhile (a role taken away applies at once).
  const behind = !!data && (data.group.revision !== summary.revision || data.group.myMemberId !== summary.myMemberId
    || data.group.role !== summary.role)
  // Who can read a channel, said only of details just read against the list now shown, as its chat said it before,
  // and not of details older than a change saved here, while the list is read again or that read fails.
  const older = !!data && !!savedAt && /^\d+$/.test(data.group.revision) && BigInt(data.group.revision) < BigInt(savedAt)
  const confirmed = directory.status === 'ready' && !!data?.channel && !behind && !older
  // Where the phone's own client names a channel's readers, nothing is asked first.
  const features = useFeatures(directory, channelId && !directory.session.namesReaders ? groupId : '', confirmed)
  const readers = useReaders(directory, features, confirmed && channelId ? { groupId, channelId } : undefined, summary.myMemberId)
  const who = JSON.stringify([summary.myMemberId, summary.role])
  const whoNow = useRef(who)
  whoNow.current = who
  const behindNow = useRef(behind)
  behindNow.current = behind
  useEffect(() => {
    if (retry && retryAs.current !== who) {
      retryAs.current = undefined
      setRetry(undefined)
    }
  }, [who, retry])
  const channelIds = summary.channels.map(c => c.channelId).sort().join()
  // The Group's live watch while its page is open, as its chat keeps one: that this person or this device was removed
  // is heard at once (`ended` with a refusal), and the page lets go of the Group. Nothing reads the list on a timer.
  // Only once the page is loaded, as in the chat: the phone asks one thing at a time, and a watch that is still
  // starting would hold up the page's own read.
  const { watch, unwatch } = directory.session
  const general = summary.channels.find(c => c.isGeneral)?.channelId
  const watching = !!data && !summary.discovered && !!channelIds
  useEffect(() => {
    // The general channel first: an older server watches only the first few.
    const ids = channelIds.split(',').sort((a, b) => Number(b === general) - Number(a === general))
    if (watching) void watch?.(summary.groupId, ids).catch(() => {})
  }, [directory.sessionVersion, summary.groupId, watching, channelIds, general])
  const stopWatch = useRef(unwatch)
  stopWatch.current = unwatch
  useEffect(() => () => { void stopWatch.current?.(summary.groupId).catch(() => {}) }, [summary.groupId])
  const facts = JSON.stringify([summary.revision, summary.myMemberId, summary.role, summary.unreachable, summary.discovered, channelIds])
  useEffect(() => {
    let active = true
    setDeniedTerminal(false)
    if (summary.unreachable) {
      setData(undefined)
      setEditing(false)
      setError('')
      setRetry(undefined)
      return
    }
    if (summary.discovered) {
      // Opening a discovered-only Group enrolls a hardware device key on demand.
      // Terminal access_denied stops cleanly without retrying.
      void request('groups.info', { groupId }).then(info => {
        if (!active || !current()) return
        reload({ groupId: info.groupId || groupId })
      }, reason => {
        if (!active || !current()) return
        setDeniedTerminal(codeOf(reason) === 'access_denied')
        setError(`${summary.name} can’t be opened. ${whyFailed(codeOf(reason))}`)
      })
      return () => { active = false }
    }
    // Any refusal of a channel, also after another failure or once this sheet closed, takes its saved copy away.
    // Numbered like every read of what is saved, so a late refusal never takes away a copy saved from a later answer.
    const saved = target.channelId ? groupsScopeOf(request) : undefined
    const under = saved?.begin()
    // Refused, also late or once this page closed: nothing saved of the channel stays; what the person wrote there does.
    // Ordered with every other read of the channel: a refusal older than a read that answered changes nothing.
    const read = target.channelId ? channelRead(target.groupId, target.channelId) : 0
    const forget = target.channelId ? () => {
      forgetSavedChannel(saved, target.groupId, target.channelId!, under)
      loseChannelAfter(target.groupId, target.channelId!, read)
    } : undefined
    void details(request, summary, target, forget).then(result => {
      if (target.channelId && current()) channelAnswered(target.groupId, target.channelId, read)
      if (!active || !current()) return
      if (target.create && !canCreate(result.group)) return failure({ code: 'access_denied' })
      setData(result)
    }, reason => {
      if (isRefusal(codeOf(reason))) forget?.()
      if (!active || !current()) return
      // The Group changed again while what is on screen was read again behind it: keep that and read the list once
      // more, which reads this again. Once for each list, so two answers that disagree cannot go on for ever.
      if (reason?.code === 'stale_revision' && data) {
        if (caughtUp.current === facts) return
        caughtUp.current = facts
        return directory.reread ? directory.reread() : directory.refresh()
      }
      if (reason?.code === 'stale_revision') failure(reason)
      // Gone too: nothing of it stays. The watch, which starts only once the page is loaded, cannot say so.
      else if (isRefusal(codeOf(reason))) failure({ code: 'access_denied' })
      else setError('Could not load these details.')
    })
    return () => { active = false }
    // New unread counts change nothing here.
  }, [directory.current, facts, target])

  // Group info says which channels' new messages do not show by themselves, as the chat last learned from its watch.
  const notLive = (directory.notLive?.get(groupId) ?? []).filter(id => summary.channels.some(c => c.channelId === id))
  const late = !target.create && !summary.discovered && !channelId && !!data && notLive.length > 0
    && `New messages in ${notLive.length} of the channels do not show by themselves. This Group’s server needs an update.`

  const shown = () => live.current && latest.current.current()
  const write: Write = action => {
    if (!live.current || !latest.current.canWrite() || pending.current || !data || behind) return
    const edit = retryCreate ?? { groupId, opId: operationId(), expectedRevision: data.group.revision }
    async function submit() {
      if (!live.current || !latest.current.canWrite() || pending.current || behindNow.current) return
      if (retryAs.current !== undefined && retryAs.current !== whoNow.current) return
      // Used up: only a new timeout makes it a retry again.
      retryAs.current = undefined
      pending.current = true
      setBusy(true)
      setError('')
      setRetry(undefined)
      try {
        const result = await action(edit)
        if (target.create || !shown()) return
        const saved = 'channelId' in result ? result.channelId : undefined
        if ((channelId && saved && saved !== channelId)
          || ('revision' in result && (typeof result.revision !== 'string' || !/^\d+$/.test(result.revision)))) {
          return failure({ code: 'access_denied' })
        }
        // Saved: back from the editor, and the list is read again behind what is on screen.
        if ('revision' in result && typeof result.revision === 'string') setSavedAt(result.revision)
        setEditing(false)
        reloadNow.current({ groupId, channelId: saved ?? channelId }, undefined, true)
      } catch (reason) {
        // A replacement sheet delegates the retry state to the tree.
        if (retryCreate || !shown()) return
        if ((reason as { code?: string } | null)?.code === 'timeout') {
          setError('No confirmation yet. Check this change again before making another.')
          retryAs.current = who
          setRetry(() => submit)
        } else failure(reason)
      } finally {
        pending.current = false
        // Also when a quiet reload replaced the list meanwhile: a busy sheet cannot be closed.
        if (live.current) setBusy(false)
      }
    }
    // A new edit is no retry, whoever an older one was made as.
    retryAs.current = undefined
    void submit()
  }

  // What works here, where it was asked for the readers already: a card does not ask again.
  const { cardOf, card } = useGroupCard({ directory, features: features.known ? features : undefined, group: data?.group, message: (memberId, features) => {
    const { group, channel } = data!
    return channel && memberId !== group.myMemberId && canWritePrivately(features) && mayPost(group, channel) ? () => show({ groupId, channelId, person: memberId }) : undefined
  } })
  const title = target.create ? 'Create channel' : channelId
    ? editing ? 'Manage access' : 'Channel info'
    : editing ? 'Manage Group' : 'Group info'

  // An edit on its way holds the other edits, never the channel's messages and what the person is writing.
  const locked = busy || !!retry || behind || (!writable && (editing || target.create))
  const lock = (children: ReactNode) => <fieldset className="mg-lock" disabled={locked}>{children}</fieldset>

  function contents({ group, channel }: Details) {
    if (retryCreate) {
      return lock(
        <>
          <p>No confirmation yet for #{retryCreate.name} in {group.name}.</p>
          <Button disabled={!writable} onClick={() => write(() => create(retryCreate))}>Try again</Button>
        </>,
      )
    }
    if (target.create || (channel && editing && !channel.isGeneral && channel.canManage)) {
      return lock(
        <ChannelEditor group={group} channel={channel} busy={busy} writable={writable} longNames={directory.session.longNames} save={draft => write(edit => channel
          ? send('groups.channels.update', { ...edit, ...draft, channelId: channel.channelId })
          : create({ ...edit, ...draft }))} />,
      )
    }
    const all = roster(group)
    const limited = channel && !channel.isGeneral
    const people = limited ? all.people.filter(p => channel.memberIds.includes(p.id)) : all.people
    const bots = limited ? all.bots.filter(b => channel.botIds.includes(b.id)) : all.bots
    // A bot brings its owner along, who may be none of the people chosen.
    const owners = limited ? [...new Set(group.bots.filter(b => channel.botIds.includes(b.botId) && !channel.memberIds.includes(b.ownerMemberId)).map(b => b.ownerMemberId))]
      .map(id => group.members.find(m => m.memberId === id)?.name ?? 'Somebody') : []
    return (
      <>
        {lock(<div className="mg-hero">
          {channel ? <span className="mg-symbol" aria-hidden="true">{limited ? <Lock /> : '#'}</span> : <Portrait name={group.name} />}
          <strong>{channel ? '#' + channel.name : group.name}</strong>
          <p>{channel ? group.name : `${group.channels.length} ${group.channels.length === 1 ? 'channel' : 'channels'}`} · {totals(people.length, bots.length)}</p>
          {channel?.isGeneral && <p>Everyone in this Group</p>}
          <div className="mg-actions">
            {!hosted && !channel && !editing && <Button disabled={!writable} onClick={() => setEditing(true)}>Manage Group</Button>}
            {limited && channel.canManage && <Button disabled={!writable} onClick={() => setEditing(true)}>Manage access</Button>}
            {channel?.isGeneral && <Button onClick={() => show({ groupId })}>Group info</Button>}
          </div>
          {!channel && !editing && directory.session.manage && (
            <LeaveGroup profileId={directory.session.profileId} group={group} request={request} gone={() => { close(); directory.refresh() }} />
          )}
        </div>)}
        {lock(<>
        {!channel && !editing && directory.session.manage && <JoinRequests profileId={directory.session.profileId} group={group} request={request} />}
        {!channel && !editing && directory.session.manage && (
          <YourDevices profileId={directory.session.profileId} group={group} request={request} gone={() => { close(); directory.refresh() }} />
        )}
        {!channel && !editing && <RolesAndBots directory={directory} group={group} first={target.botId} />}
        {!channel ? <GroupSettings group={group} writable={writable} manage={editing} write={write} request={send} longNames={directory.session.longNames} /> : (
          <>
            <div className="mg-card">
              <Switch label="Mute notifications" disabled={!writable} checked={channel.muted}
                toggle={() => write(({ opId }) => send('groups.channels.mute', {
                  groupId, opId, channelId: channel.channelId, muted: !channel.muted,
                }))} />
              <Switch label="Only admins can post" checked={channel.adminsOnly} disabled={!writable || group.role === 'member'}
                toggle={() => write(edit => send('groups.channels.posting', {
                  ...edit, channelId: channel.channelId, adminsOnly: !channel.adminsOnly,
                }))} />
            </div>
            {/* With the Group's people and bots, so its list of readers shows each bot's own face, as in the chat. */}
            {readers && <div className="mg-card"><GroupPeople.Provider value={group}><ReadersLine shown={readers} place={summary.name} /></GroupPeople.Provider></div>}
            <Roster title="People" entries={people} />
            {bots.length > 0 && <Roster title="Bots" entries={bots} />}
            {limited && <p>Only these people{bots.length > 0 && ' and bots'} have access.{owners.length > 0 && ` ${joinNames(owners)} can read it too, as the owner${owners.length > 1 ? 's' : ''} of a bot here.`}</p>}
          </>
        )}
        </>)}
      </>
    )
  }

  return (
    <Sheet open title={title} onClose={close} onBack={back} dismissible={!busy}>
      <div className="mg-sheet">
        {!hosted && !writable && <Notice tone="info">Reconnect to make changes.</Notice>}
        {late && <Notice tone="info">{late}</Notice>}
        {error && (
          <div className="mg-stack" tabIndex={-1} ref={errorBox}>
            <Notice>{error}</Notice>
            {retry && <Button disabled={!writable || behind} onClick={retry}>Try again</Button>}
            {!data && !deniedTerminal && <Button onClick={() => retryCreate ? directory.refresh() : reload(target)}>Try again</Button>}
          </div>
        )}
        {!data && !error && <p role="status">Loading…</p>}
        {data && (
          <fieldset className="mg-stack" key={String(editing)}>
            <CardOf.Provider value={cardOf}>{contents(data)}</CardOf.Provider>
            {(editing || target.create) && lock(<Button variant="ghost" onClick={back}>Cancel</Button>)}
          </fieldset>
        )}
        {card}
      </div>
    </Sheet>
  )
}
