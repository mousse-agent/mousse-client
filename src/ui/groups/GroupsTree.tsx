import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, Info, Lock, Plus } from '../components/icons'
import { Collapse } from '../components/Collapse'
import { EmptyState } from '../components/EmptyState'
import { Sheet } from '../components/Sheet'
import { Button, IconButton, Notice } from '../components/primitives'
import { useHeldFor } from '../hooks/useHeldFor'
import { JoinGroupSheet } from './JoinGroupSheet'
import { canPrepare, prepareGroups, watchPreparable } from './native'
import { UnfinishedDepartures } from './LeaveGroup'
import { CreateGroupSheet } from './CreateGroupSheet'
import { hasText } from './ChannelChat'
import { ChannelScreen } from './ChannelScreen'
import { GroupSheet, type Target } from './GroupSheet'
import { usePrivateUnread, type PrivateUnread } from './privateUnread'
import { UnsentMessages } from './UnsentMessages'
import { useWaiting, WaitingList } from './Waiting'

/** What is open: a channel's chat, or with `info` its info page, which goes back to the chat when opened from it. */
type Route = Target & { info?: boolean; fromChat?: boolean; conversationId?: string; botId?: string }
import { Portrait } from './Roster'
import { codeOf, passes, shortly, whyFailed } from './problems'
import { cachedGroups, GROUPS_LIST_KEY, groupsScopeOf } from '../../connection/groupsCache'
import { canCreate, visibleChannels, type ChannelSummary, type GroupSummary, type Input, type Reply, type Session } from './contract'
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

const GROUPS_ARE = 'A Group is a shared chat for people, with channels for different topics.'

/** No Groups of this phone's own: what they are and how to get them, or `line` of it under the `others` there are. */
function NoGroups({ title, body, line, actions, others }: { title: string; body: string; line: string; actions?: ReactNode; others?: ReactNode }) {
  if (!others) return <EmptyState title={title} body={`${GROUPS_ARE} ${body}`.trim()} actions={actions} />
  return <>{others}<p className="m-sb-empty">{line}</p>{actions && <div className="mg-actions">{actions}</div>}</>
}

const ON_COMPUTER = 'You can make Groups in Mousse on your computer.'

/** Asked for with "Join a Group with a link": the tree of the session that comes of it opens the join sheet once. */
let joinOnceOpened = false
/** Whether a session was asked for to join with a link, and no tree has opened the sheet yet. */
export const joinWanted = () => joinOnceOpened

/**
 * "Join a Group with a link" on a phone with no Groups of its own: opens them, then the join sheet once their session is
 * here. Only a build that can open them, and only while the phone has none: never beside Mousse Plus Groups.
 */
export function useJoinWithLink() {
  const preparable = useSyncExternalStore(watchPreparable, canPrepare)
  // `failed`: the code it was refused with. `opened`: they were, and their session is on its way.
  const [state, setState] = useState<{ failed?: string; opened?: true }>()
  // Opened, and there is still no session: nothing came of it.
  const failed = state?.failed ?? (state?.opened && preparable ? 'unavailable' : undefined)
  useEffect(() => { if (failed) joinOnceOpened = false }, [failed])
  // What is saved there can't be read, and is never replaced: another try changes nothing.
  const broken = failed === 'broken_profile'
  /** Their session is here. `drop`: the person went elsewhere meanwhile, so no sheet opens by itself. */
  const arrived = useCallback((drop: boolean) => { if (drop) joinOnceOpened = false; setState(undefined) }, [])
  return {
    arrived,
    offered: preparable && !broken,
    opening: !!state && !failed,
    trouble: failed && (broken ? 'Groups saved on this phone can’t be read, so they can’t be opened. Nothing was changed.'
      : failed === 'storage_unavailable' ? 'This phone can’t save Groups right now. Try again later.' : 'Couldn’t open Groups on this phone. Try again.'),
    open() {
      joinOnceOpened = true
      setState({})
      prepareGroups().then(() => setState({ opened: true }), reason => { joinOnceOpened = false; setState({ failed: codeOf(reason) }) })
    },
  }
}
export const OPENING = 'Opening Groups on this phone…'
export const JOIN_WITH_LINK = 'Join a Group with a link'

/** Groups are still loading, or this phone has none to open. `children`: the Groups listed here all the same. */
export function NoGroupsHere({ searching, onSignIn, children }: { searching?: boolean; onSignIn?(): void; children?: ReactNode }) {
  const loaded = useHeldFor(true, 1_500)
  const link = useJoinWithLink()
  if (searching) return <>{children}</>
  // Until the session it opened is read, and then its list: nothing in between says Groups aren't here.
  if (link.opening) return <>{children}<p className="m-sb-empty" role="status">{OPENING}</p></>
  if (!loaded) return <>{children}<p className="m-sb-empty" role="status">Loading Groups…</p></>
  const join = link.offered && <Button variant={onSignIn ? 'secondary' : 'primary'} onClick={link.open}>{JOIN_WITH_LINK}</Button>
  return <>
    {link.trouble && <Notice>{link.trouble}</Notice>}
    {onSignIn
      ? <NoGroups others={children} title="Chat in Groups" body="Sign in to see yours or make one." line="Sign in to see your own Groups or make one."
          actions={<><Button variant="primary" onClick={onSignIn}>Sign in with Mousse ID</Button>{join}</>} />
      : <NoGroups others={children} title="No Groups on this phone yet" body={ON_COMPUTER} line={ON_COMPUTER} actions={join || undefined} />}
  </>
}

type Way = 'create' | 'join'
/** On Mousse Plus, a link to a private Groups server: words, never a sheet that can't join it. */
type Offer = Way | 'link'
/** How a Group gets onto this phone: made here, or joined by its link. */
export const waysIn = ({ creation, manage }: Session): Way[] =>
  [...(creation ? ['create' as const] : []), ...(manage && creation?.port.kind !== 'hosted' ? ['join' as const] : [])]

/**
 * `add`: a button elsewhere adds Groups (the dock's), so the tree lists no buttons for it; a new number is a tap on it.
 * `onSignIn`: signs in with Mousse ID, for a list that failed because this phone no longer is.
 * `children`: other Groups, listed after these.
 */
type TreeProps = { directory: Directory; needle?: string; add?: number; onSignIn?(): void; children?: ReactNode }

export function GroupsTree(props: TreeProps) {
  const { session, sessionVersion } = props.directory
  return <SessionTree key={JSON.stringify([session.profileId, session.sessionId, sessionVersion])} {...props} />
}

/** One Group of the tree, with the private messages in it that this person has not read. */
function WithPrivateUnread({ directory, group, covered, children }: { directory: Directory; group: GroupSummary; covered: boolean; children(secret: PrivateUnread): ReactNode }) {
  return <>{children(usePrivateUnread(directory, group, covered))}</>
}

/**
 * Hears a Group live for as long as the list is on screen, so its numbers are those of now. Draws nothing. It begins once
 * the Group can be read, never for one that is out of reach. One that stops answering later is left to the engine, which
 * waits longer after each try.
 */
function HeardInList({ directory, group: { groupId, unreachable, channels } }: { directory: Directory; group: GroupSummary }) {
  const { watch, unwatch } = directory.session
  const ids = useRef<string[]>([])
  // One that does not answer for now is listed without its channels.
  if (directory.status === 'ready' && !(unreachable && passes(unreachable))) ids.current = channels.map(channel => channel.channelId)
  const on = ids.current.length > 0
  useEffect(() => {
    if (!on) return
    void watch?.(groupId, ids.current, {}, 'list').catch(() => {})
    return () => { void unwatch?.(groupId, 'list').catch(() => {}) }
  }, [groupId, on])
  return null
}

/** Its messages and the replies that count for this person. */
const unreadIn = ({ unread, unreadReplies = 0 }: Pick<ChannelSummary, 'unread' | 'unreadReplies'>) => unread + unreadReplies
/** What is unread in a channel, or in a folded Group. Private messages count apart, with a lock: the channel's own count leaves them out. */
function Unread({ id, open, secret }: { id: string; open: number; secret: number }) {
  if (!open && !secret) return null
  return (
    <span className="mg-unread" id={id}>
      {secret > 0 && <small aria-label={`${secret} unread private`}><Lock size={12} aria-hidden />{secret}</small>}{' '}
      {open > 0 && <small aria-label={`${open} unread`}>{open}</small>}
    </span>
  )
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

function SessionTree({ directory, needle = '', add, onSignIn, children }: TreeProps) {
  const [adding, setAdding] = useState<Offer | 'pick'>()
  const added = useRef(add)
  useEffect(() => {
    if (added.current !== add) setAdding('pick')
    added.current = add
  }, [add])
  const [creation, setCreation] = useState<Creation>()
  const attempt = useRef<Creation>()
  const revalidation = useRef<{ opId: string; version: number }>()
  const [target, setTarget] = useState<Route>()
  const [message, setMessage] = useState('')
  const waiting = useWaiting(directory, !target)
  const unreadId = useId()
  // A chat covers the tree, also with the info opened from it.
  const covered = !!target?.channelId && (!target.info || !!target.fromChat)
  const [choices, setChoices] = useState(new Map<string, Choice>())
  const { session, groups, status } = directory
  const saved = cachedGroups(groupsScopeOf(session.request)?.peek(GROUPS_LIST_KEY))
  /** A Group that gives no answer now, or waits for an update, lists no channels: it stays as it was last read, to read what is saved and to write. */
  const lastRead = (group: GroupSummary) => (group.unreachable && passes(group.unreachable) && saved?.find(({ groupId }) => groupId === group.groupId)) || group
  const keyOf = (group: GroupSummary) => navigationKey(session.profileId, lastRead(group))
  const choice = (group: GroupSummary) => choices.get(keyOf(group)) ?? remembered(keyOf(group))
  function remember(group: GroupSummary, update: Partial<Choice>) {
    const key = keyOf(group)
    const next = { ...choice(group), ...update }
    setChoices(previous => new Map(previous).set(key, next))
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* In-memory only. */ }
  }

  // The sign-in check whose list is ready. Each one (a return to the app, also in the same sign-in) opens Group info and its
  // forms anew against that list: they hold the Group as it was read, and a save would put back what changed meanwhile.
  // Only the chat stays.
  const readyCheck = useRef(directory.signInCheck)
  if (status === 'ready') readyCheck.current = directory.signInCheck
  const active = groups.find(g => g.groupId === target?.groupId)
  // The last list entry of each Group, so a chat holding what the person wrote outlives its Group's leaving the list.
  const seen = useRef(new Map<string, GroupSummary>())
  if (active) seen.current.set(active.groupId, active)
  // An open chat holding unsent text stays open to show it, also when its channel or its whole Group is gone.
  const holding = !!target?.channelId && !target.info && !target.create && hasText(target.groupId, target.channelId)
  const left = !active && holding ? seen.current.get(target!.groupId) : undefined
  const shown = active ?? (left && { ...left, unreachable: 'access_denied' as const, channels: [] })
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

  function show(next?: Route) {
    setAdding(undefined)
    track()
    setMessage('')
    // The same place keeps its target, so what is open there is not read again against a list that is still on its way.
    setTarget(now => now && next && JSON.stringify(now) === JSON.stringify(next) ? now : next)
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
    // Not over what the person tapped after this list was shown and before this ran.
    const instead = (next?: Route) => setTarget(now => now === target ? next : now)
    if (target?.fallbackFor) {
      const general = active?.channels.find(c => c.isGeneral)
      if (active && active.myMemberId === target.fallbackFor && general) {
        show({ groupId: active.groupId, channelId: general.channelId })
      } else instead()
      return
    }
    if (!active) { if (!left) instead() }
    else if (active.unreachable) return
    else if (holding) return
    else if (target?.channelId && !active.channels.some(c => c.channelId === target.channelId)) {
      instead({ groupId: active.groupId, channelId: active.channels.find(c => c.isGeneral)!.channelId })
    } else if (target?.create && !canCreate(active)) instead()
  }, [directory, target, creation, lostAccess])

  // `quiet`: what is on screen stays while the list is read again behind it.
  function reload(next?: Route, notice?: string, quiet?: boolean) {
    show(next)
    setMessage(notice ?? '')
    if (quiet && directory.reread) directory.reread()
    else directory.refresh()
  }
  const chatOf = (route: Route) => route.info && route.fromChat && route.channelId ? { groupId: route.groupId, channelId: route.channelId } : undefined

  const hosted = session.creation?.port.kind === 'hosted'
  const ways = waysIn(session)
  const names = { create: session.creation?.pending ? 'Check Group status' : 'New Group', join: 'Join a Group' }
  const opened = adding === 'pick' && ways.length === 1 ? ways[0] : adding
  // The way in that a fresh phone asked for: once its own session is here.
  useEffect(() => {
    if (!joinOnceOpened) return
    joinOnceOpened = false
    if (waysIn(session).includes('join')) setAdding('join')
  }, [session])
  const close = () => setAdding(undefined)
  const empty = add !== undefined && status === 'ready' && !groups.length && !needle
  // Keep the sheet mounted while a post-create read replaces the directory.
  const adder = !target && (
    <>
      {!empty && ways.filter(way => add === undefined || (way === 'create' && session.creation?.pending)).map(way => (
        <button key={way} className="mg-link" disabled={status !== 'ready'} onClick={() => setAdding(way)}>
          <Plus size={16} />{names[way]}
        </button>
      ))}
      {opened === 'pick' && (
        <Sheet open title="Add a Group" onClose={close}>
          <div className="m-options">
            {ways.map(way => (
              <button key={way} type="button" className="m-option" onClick={() => setAdding(way)}>
                <span className="m-option__body">
                  <span className="m-option__title">{names[way]}</span>
                  <span className="m-option__detail">{way === 'create' ? 'Make one and invite people' : 'With a link someone sent you'}</span>
                </span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {opened === 'create' && session.creation && (
        <CreateGroupSheet directory={directory} session={session.creation} close={close}
          select={(group, channelId) => {
            remember(group, { expanded: true, selected: channelId })
            setMessage('')
            setTarget({ groupId: group.groupId, channelId })
          }} />
      )}
      {opened === 'link' && (
        <Sheet open title="A link to a private Groups server" onClose={close}>
          <div className="mg-sheet mg-stack">
            <p>This phone is signed in to Mousse Plus, so it shows Groups on Mousse Plus only. A link to a private Groups server can’t be opened here.</p>
            <p>On a phone that isn’t signed in to Mousse Plus, the link works with “Join a Group with a link”.</p>
            <Button variant="primary" onClick={close}>OK</Button>
          </div>
        </Sheet>
      )}
      {opened === 'join' && (
        <JoinGroupSheet profileId={session.profileId} request={session.request} longNames={session.longNames} close={close}
          joined={() => {
            close()
            directory.refresh()
          }} />
      )}
    </>
  )
  // Saved Groups show while the list is read.
  if (status === 'loading' && !groups.length) return <>{adder}<p className="m-sb-empty" role="status">Loading Groups…</p>{children}</>
  const failure = status === 'failed' && (
    <div className="mg-stack">
      <Notice>{whyFailed(directory.problem ?? 'unknown')}</Notice>
      {directory.problem === 'signed_out' && onSignIn
        ? <Button variant="primary" onClick={onSignIn}>Sign in with Mousse ID</Button>
        : <Button onClick={directory.refresh}>Try loading Groups again</Button>}
    </div>
  )
  if (status === 'failed' && !groups.length) return <>{adder}{failure}{children}</>

  return (
    <>
      {adder}
      {/* Saved Groups stay below, read-only, when the list could not be read. */}
      {failure}
      {session.manage && status === 'ready' && <UnfinishedDepartures profileId={session.profileId} listed={directory.groups.map(g => g.groupId)} request={session.request} refresh={directory.refresh} />}
      {message && <Notice>{message}</Notice>}
      {waiting.value && !needle && <WaitingList directory={directory} waiting={waiting.value} failed={!!waiting.failed} show={show} />}
      {empty && (
        <NoGroups others={children} title="Start a Group" body={ways.length ? '' : ON_COMPUTER} line={ways.length ? 'A Group is a shared chat for people.' : ON_COMPUTER}
          actions={ways.length > 0 && ways.map((way, index) => <Button key={way} variant={index ? 'secondary' : 'primary'} onClick={() => setAdding(way)}>{names[way]}</Button>)} />
      )}
      <div className="mg-tree" onKeyDown={arrows}>
        {matchingGroups(directory, needle).map(group => {
          const { groupId, name: label, unreachable } = group
          const behind = directory.behind?.get(groupId), problem = unreachable ? shortly(unreachable) : behind && shortly(behind)
          const channels = visibleChannels(lastRead(group))
          const closed = group.discovered || (!!unreachable && !channels.length)
          const unread = channels.reduce((sum, c) => sum + unreadIn(c), 0)
          const { expanded, selected } = choice(group)
          return (
            <WithPrivateUnread key={groupId} directory={directory} group={group} covered={covered}>{secret => (
            <section aria-label={label}>
              <div className="mg-line">
                <button className="mg-link" aria-label={`Group info for ${label}${problem ? `, ${unreachable ? 'not reachable right now: ' : ''}${problem}` : ''}`}
                  aria-describedby={closed || expanded ? undefined : `${unreadId}-${groupId}`} onClick={() => show({ groupId })}>
                  <Portrait name={label} /><strong>{label}</strong>
                  {problem && <small className="mg-off">{problem}</small>}
                  {!closed && !expanded && <Unread id={`${unreadId}-${groupId}`} open={unread} secret={channels.reduce((sum, c) => sum + (secret.get(c.channelId) ?? 0), 0)} />}
                </button>
                {!closed && (
                  <IconButton label={`${expanded ? 'Collapse' : 'Expand'} ${label}`} aria-expanded={expanded}
                    onClick={() => remember(group, { expanded: !expanded })}>
                    <ChevronDown className={'m-sb-chevron' + (expanded ? ' is-open' : '')} />
                  </IconButton>
                )}
              </div>
              {!closed && (
                <Collapse open={expanded}>
                  <div className="mg-branches">
                    {channels.map(({ channelId, name, isGeneral, ...counts }) => (
                      <div key={channelId} className="mg-line" data-active={(selected ?? channels[0].channelId) === channelId}>
                        <button className="mg-link" aria-label={`Open #${name}`} aria-describedby={`${unreadId}-${groupId}-${channelId}`}
                          data-unread={unreadIn(counts) > 0 || !!secret.get(channelId) || undefined}
                          aria-current={(selected ?? channels[0].channelId) === channelId || undefined}
                          onClick={() => show({ groupId, channelId })}>
                          {isGeneral ? <b aria-hidden="true">#</b> : <Lock size={16} />}
                          <span>{name}</span><Unread id={`${unreadId}-${groupId}-${channelId}`} open={unreadIn(counts)} secret={secret.get(channelId) ?? 0} />
                        </button>
                        <IconButton label={`Channel info for #${name}`} onClick={() => show({ groupId, channelId, info: true })}>
                          <Info size={18} />
                        </IconButton>
                      </div>
                    ))}
                    {!hosted && canCreate(group) && directory.canWrite() && (
                      <button className="mg-link" onClick={() => show({ groupId, create: true })}>
                        <Plus size={16} />Add channel
                      </button>
                    )}
                  </div>
                </Collapse>
              )}
            </section>
            )}</WithPrivateUnread>
          )
        })}
      </div>
      {status === 'ready' && !needle && <UnsentMessages />}
      {/* Plus lists Plus Groups only: a private server's link gets plain words, not a sheet that can't join it. */}
      {hosted && status === 'ready' && !needle && <button className="mg-link" onClick={() => setAdding('link')}>Have a link to a private Groups server?</button>}
      {!empty && children}
      {creation && !creation.retry && (creation.version !== directory.version || creation.saved) ? (
        <Sheet open title="Create channel" onClose={() => show()}>
          <p role="status">Creating channel…</p>
        </Sheet>
      ) : target && !lostAccess && !target.fallbackFor && shown && (shown.discovered || shown.unreachable || !target.channelId
        || shown.channels.some(c => c.channelId === target.channelId) || holding) && (
        target.channelId && !target.info && !target.create && !shown.discovered && session.chat ? (
          <ChannelScreen key={JSON.stringify([directory.sessionVersion, target])}
            summary={shown} directory={directory} target={{ ...target, channelId: target.channelId }} show={show} reload={reload} />
        ) : (
          <GroupSheet key={JSON.stringify([directory.sessionVersion, readyCheck.current, target])}
            retryCreate={creation?.retry && creation.version !== directory.version ? creation.input : undefined}
            create={create} summary={shown} directory={directory} target={target}
            // Channel info closes back to its chat, and stays the info page when it is read again.
            show={next => show(next ?? chatOf(target))}
            reload={(next, notice, quiet) => reload(next && target.info && next.channelId === target.channelId && !next.create ? { ...next, info: true, fromChat: target.fromChat } : next, notice, quiet)} />
        )
      )}
      {!target && groups.map(group => <HeardInList key={group.groupId} directory={directory} group={group} />)}
    </>
  )
}
