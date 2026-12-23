import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronRight, Info, Lock, Plus } from '../components/icons'
import { Sheet } from '../components/Sheet'
import { Button, IconButton, Notice } from '../components/primitives'
import { JoinGroupSheet } from './JoinGroupSheet'
import { UnfinishedDepartures } from './LeaveGroup'
import { CreateGroupSheet } from './CreateGroupSheet'
import { GroupSheet, type Target } from './GroupSheet'
import { Portrait } from './Roster'
import { shortly, whyFailed } from './problems'
import { canCreate, visibleChannels, type GroupSummary, type Input, type Reply } from './contract'
import type { Directory } from './useGroups'
import './groups.css'

type Choice = { expanded: boolean; selected?: string }

function remembered(key: string): Choice {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof value?.expanded === 'boolean') return value
  } catch { /* Navigation still works without storage. */ }
  return { expanded: true }
}

function navigationKey(profileId: string, group: GroupSummary) {
  return JSON.stringify(['groups.navigation', profileId, group.groupId, group.myMemberId])
}

function arrows(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement)) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
  const index = rows.indexOf(event.target)
  if (index < 0) return
  const disclosure = event.target.closest('section')?.querySelector<HTMLButtonElement>('[aria-expanded]')
  if (event.key === 'ArrowDown') rows[index + 1]?.focus()
  else if (event.key === 'ArrowUp') rows[index - 1]?.focus()
  else if (event.key === 'ArrowLeft' && disclosure) {
    if (disclosure === event.target && disclosure.getAttribute('aria-expanded') === 'true') disclosure.click()
    disclosure.focus()
  } else if (event.key === 'ArrowRight' && disclosure) {
    if (disclosure.getAttribute('aria-expanded') === 'false') disclosure.click()
    else rows[rows.indexOf(disclosure) + 1]?.focus()
  } else return
  event.preventDefault()
}

export function matchingGroups(directory: Directory, needle: string) {
  return directory.groups.filter(group => group.name.toLowerCase().includes(needle)
    || group.channels.some(c => c.name.toLowerCase().includes(needle)))
}

type TreeProps = { directory: Directory; needle?: string }

export function GroupsTree(props: TreeProps) {
  const { session, sessionVersion } = props.directory
  return <SessionTree key={JSON.stringify([session.profileId, session.sessionId, sessionVersion])} {...props} />
}

type CreateInput = Input<'groups.channels.create'>

function submittedInput(input: CreateInput) {
  const copy = { ...input, memberIds: [...input.memberIds], botIds: [...input.botIds] }
  Object.freeze(copy.memberIds)
  Object.freeze(copy.botIds)
  return Object.freeze(copy)
}

type Creation = {
  input: Readonly<CreateInput>
  retry?: boolean
  memberId: string
  version: number
  saved?: Reply<'groups.channels.create'>
  failed?: boolean
}

function SessionTree({ directory, needle = '' }: TreeProps) {
  const [creatingGroup, setCreatingGroup] = useState(false)
  const [joining, setJoining] = useState(false)
  const [creation, setCreation] = useState<Creation>()
  const attempt = useRef<Creation>()
  const revalidation = useRef<{ opId: string; version: number }>()
  const [target, setTarget] = useState<Target>()
  const [message, setMessage] = useState('')
  const [choices, setChoices] = useState(new Map<string, Choice>())
  const { session, groups, status } = directory
  const keyOf = (group: GroupSummary) => navigationKey(session.profileId, group)
  const choice = (group: GroupSummary) => choices.get(keyOf(group)) ?? remembered(keyOf(group))
  function remember(group: GroupSummary, update: Partial<Choice>) {
    const key = keyOf(group)
    const next = { ...choice(group), ...update }
    setChoices(previous => new Map(previous).set(key, next))
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* In-memory only. */ }
  }

  const active = groups.find(g => g.groupId === target?.groupId)
  const lostAccess = creation && (!active || active.groupId !== creation.input.groupId
    || active.myMemberId !== creation.memberId || !canCreate(active))

  function track(next?: Creation) {
    attempt.current = next
    setCreation(next)
  }

  // A list invalidation replaces the sheet, but need not cancel a submitted create.
  // Navigation drops the operation token so a late reply cannot select anything.
  async function create(input: CreateInput) {
    const prior = attempt.current
    if (!directory.canWrite() || !active || !canCreate(active) || input.groupId !== active.groupId
      || (prior && (!prior.retry || prior.input.opId !== input.opId || prior.memberId !== active.myMemberId))) {
      throw { code: 'access_denied' }
    }

    // Keep the original revision and selections even if the write committed
    // before the timeout. A manual retry asks for that operation's receipt.
    const operation = {
      input: prior?.input ?? submittedInput(input),
      memberId: active.myMemberId,
      version: prior?.version ?? directory.version,
    }
    track(operation)
    try {
      const saved = await session.request('groups.channels.create', operation.input)
      if (!saved?.channelId) throw { code: 'access_denied' }
      if (attempt.current === operation) track({ ...operation, saved })
      return saved
    } catch (error) {
      if (attempt.current === operation) {
        if ((error as { code?: string } | null)?.code === 'timeout') track({ ...operation, retry: true })
        else if (directory.current() && operation.version === directory.version) track()
        else track({ ...operation, failed: true })
      }
      throw error
    }
  }

  function show(next?: Target) {
    setCreatingGroup(false)
    track()
    setMessage('')
    setTarget(next)
    const group = groups.find(g => g.groupId === next?.groupId)
    if (group && next && !next.fallbackFor) remember(group, next.channelId ? { expanded: true, selected: next.channelId } : { expanded: true })
  }

  useEffect(() => {
    if (status !== 'ready' || !directory.current()) return
    for (const group of groups) {
      const selected = choice(group).selected
      if (selected && !group.channels.some(c => c.channelId === selected)) remember(group, { selected: undefined })
    }
    if (creation) {
      if (!active || lostAccess || creation.failed) {
        show()
        if (creation.failed) setMessage('Could not confirm the channel. Check the Group before trying again.')
      } else if (creation.saved) {
        // A fast list can render before React commits a state update from this effect.
        // Claim this operation synchronously and only trust a list started after its reply.
        const check = revalidation.current
        if (!check || check.opId !== creation.input.opId) {
          revalidation.current = { opId: creation.input.opId, version: directory.version }
          directory.refresh()
          return
        }
        if (directory.version <= check.version) return
        const { channelId, revision } = creation.saved
        const authorized = typeof revision === 'string' && /^\d+$/.test(revision)
          && BigInt(active.revision) >= BigInt(revision)
          && active.channels.some(c => !c.isGeneral && c.channelId === channelId)
        show(authorized ? { groupId: active.groupId, channelId } : undefined)
      }
      return
    }
    if (target?.fallbackFor) {
      const general = active?.channels.find(c => c.isGeneral)
      if (active && active.myMemberId === target.fallbackFor && general) {
        show({ groupId: active.groupId, channelId: general.channelId })
      } else setTarget(undefined)
      return
    }
    if (!active) setTarget(undefined)
    else if (active.unreachable) return
    else if (target?.channelId && !active.channels.some(c => c.channelId === target.channelId)) {
      setTarget({ groupId: active.groupId, channelId: active.channels.find(c => c.isGeneral)!.channelId })
    } else if (target?.create && !canCreate(active)) setTarget(undefined)
  }, [directory, target, creation, lostAccess])

  // Keep the sheet mounted while a post-create read replaces the directory.
  const hosted = session.creation?.port.kind === 'hosted'
  const joiner = !hosted && session.manage && !target && (
    <>
      <button className="mg-link" disabled={directory.status !== 'ready'} onClick={() => setJoining(true)}>
        <Plus size={16} />Join a Group
      </button>
      {joining && (
        <JoinGroupSheet profileId={session.profileId} request={session.request} close={() => setJoining(false)}
          joined={() => {
            setJoining(false)
            directory.refresh()
          }} />
      )}
    </>
  )
  const creator = session.creation && !target && (
    <>
      <button className="mg-link" disabled={status !== 'ready'} onClick={() => setCreatingGroup(true)}>
        <Plus size={16} />{session.creation.pending ? 'Check Group status' : 'New Group'}
      </button>
      {creatingGroup && (
        <CreateGroupSheet directory={directory} session={session.creation} close={() => setCreatingGroup(false)}
          select={(group, channelId) => {
            remember(group, { expanded: true, selected: channelId })
            setMessage('')
            setTarget({ groupId: group.groupId, channelId })
          }} />
      )}
    </>
  )
  if (status === 'loading') return <>{creator}{joiner}<p className="m-sb-empty" role="status">Loading Groups…</p></>
  if (status === 'failed') return (
    <>
      {creator}
      {joiner}
      <Notice>{whyFailed(directory.problem ?? 'unknown')}</Notice>
      <Button onClick={directory.refresh}>Try loading Groups again</Button>
    </>
  )

  return (
    <>
      {creator}
      {joiner}
      {session.manage && <UnfinishedDepartures profileId={session.profileId} listed={directory.groups.map(g => g.groupId)} request={session.request} refresh={directory.refresh} />}
      {message && <Notice>{message}</Notice>}
      <div className="mg-tree" onKeyDown={arrows}>
        {matchingGroups(directory, needle).map(group => {
          const { groupId, name: label, unreachable } = group
          const problem = unreachable && shortly(unreachable)
          const closed = group.discovered || !!problem
          const channels = visibleChannels(group)
          const unread = channels.reduce((sum, c) => sum + c.unread, 0)
          const { expanded, selected } = choice(group)
          return (
            <section key={groupId} aria-label={label}>
              <div className="mg-line">
                <button className="mg-link" aria-label={`Group info for ${label}${problem ? `, not reachable right now: ${problem}` : ''}`} onClick={() => show({ groupId })}>
                  <Portrait name={label} group>#</Portrait><strong>{label}</strong>
                  {problem && <small className="mg-off">{problem}</small>}
                  {!closed && !expanded && unread > 0 && <small aria-label={`${unread} unread`}>{unread}</small>}
                </button>
                {!closed && (
                  <IconButton label={`${expanded ? 'Collapse' : 'Expand'} ${label}`} aria-expanded={expanded}
                    onClick={() => remember(group, { expanded: !expanded })}>
                    {expanded ? <ChevronDown /> : <ChevronRight />}
                  </IconButton>
                )}
              </div>
              {!closed && expanded && (
                <div className="mg-branches">
                  {channels.map(({ channelId, name, isGeneral, unread }) => (
                    <div key={channelId} className="mg-line" data-active={(selected ?? channels[0].channelId) === channelId}>
                      <button className="mg-link" aria-label={`Open #${name}`}
                        aria-current={(selected ?? channels[0].channelId) === channelId || undefined}
                        onClick={() => show({ groupId, channelId })}>
                        {isGeneral ? <b aria-hidden="true">#</b> : <Lock size={16} />}
                        <span>{name}</span>{unread > 0 && <small aria-label={`${unread} unread`}>{unread}</small>}
                      </button>
                      <IconButton label={`Channel info for #${name}`} onClick={() => show({ groupId, channelId })}>
                        <Info size={18} />
                      </IconButton>
                    </div>
                  ))}
                  {!hosted && canCreate(group) && (
                    <button className="mg-link" disabled={!directory.canWrite()} onClick={() => show({ groupId, create: true })}>
                      <Plus size={16} />Add channel
                    </button>
                  )}
                </div>
              )}
            </section>
          )
        })}
      </div>
      {creation && !creation.retry && (creation.version !== directory.version || creation.saved) ? (
        <Sheet open title="Create channel" onClose={() => show()}>
          <p role="status">Creating channel…</p>
        </Sheet>
      ) : target && !lostAccess && !target.fallbackFor && active && (active.discovered || active.unreachable || !target.channelId || active.channels.some(c => c.channelId === target.channelId)) && (
        <GroupSheet key={JSON.stringify([directory.sessionVersion, target])}
          retryCreate={creation?.retry && creation.version !== directory.version ? creation.input : undefined}
          create={create} summary={active} directory={directory} target={target} show={show}
          reload={(next, notice) => {
            show(next)
            setMessage(notice ?? '')
            directory.refresh()
          }} />
      )}
    </>
  )
}
