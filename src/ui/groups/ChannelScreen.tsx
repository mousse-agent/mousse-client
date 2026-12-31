import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { Info } from '../components/icons'
import { Button, IconButton, Notice } from '../components/primitives'
import { ChannelPage } from './ChannelPage'
import { channelAnswered, channelRead, ChannelChat, hasText, isLost, KeptText, keptText, loseChannel, loseChannelAfter, useDraftHandover } from './ChannelChat'
import { details, RANK, type Target } from './GroupSheet'
import { FILE_METHODS, type ChannelInfo, type GroupInfo, type GroupSummary } from './contract'
import { isRefusal, whyFailed } from './problems'
import { useFeatures } from './permissionCalls'
import { ReadersLine, useReaders } from './Readers'
import { useChannelPrivacy } from './ChannelPrivacy'
import type { Directory } from './useGroups'
import { cachedDetails, cachedGroups, chatKey, detailsKey, forgetSavedChannel, GROUPS_LIST_KEY, groupsScopeOf, isOfGroup, onGroupAnswered, onSavedChannelGone } from '../../connection/groupsCache'

const NO_ACCESS = 'You no longer have access to this channel.'
/** How long the details read waits for saved details on the phone, should reading them hang. */
const SAVED_DETAILS_WAIT_MS = 300

/** A channel's chat, full height on its own, as the desktop app's main pane. Its info opens from the header. */
export function ChannelScreen({ directory, summary, target, show, reload }: {
  directory: Directory
  summary: GroupSummary
  target: Target & { channelId: string; conversationId?: string }
  show(target?: Target & { info?: boolean; fromChat?: boolean }): void
  reload(target?: Target, message?: string, quiet?: boolean): void
}) {
  const { request } = directory.session
  const { groupId, channelId } = target
  const listed = summary.channels.find(c => c.channelId === channelId)
  // Out of reach for now (its server does not answer), not refused: what was shown or saved stays, read-only.
  const away = !!summary.unreachable && !isRefusal(summary.unreachable)
  // Saved details open the chat at once, read-only, while the computer is asked. Only for a Group this phone can read
  // and a channel still listed; details for another member (a new sign-in) are not shown.
  const fromCache = (entry: Parameters<typeof cachedDetails>[0]) => {
    const saved = cachedDetails(entry)
    if (!saved || summary.discovered || (summary.unreachable && !away)) return undefined
    if (saved.group.groupId !== groupId || saved.channel?.channelId !== channelId) return undefined
    // A Group out of reach lists neither its channels nor the person's place in it: the saved copy of this sign-in holds.
    if (!away && (!listed || saved.group.myMemberId !== summary.myMemberId)) return undefined
    return { ...saved, cached: true }
  }
  // `check`: the sign-in check it was read under. What was read before the latest one (a return to the app) only reads.
  const [loaded, setData] = useState<{ group: GroupInfo; channel?: ChannelInfo; cached?: boolean; provisional?: boolean; check?: number } | undefined>(
    () => fromCache(groupsScopeOf(request)?.peek(detailsKey(groupId, channelId))))
  // Set once the computer answered or refused: saved details read back later no longer show.
  const settled = useRef(false)
  // After a restart the details are first looked for on the phone, so a chat they open asks for its messages before the
  // details are asked again: the computer takes one call at a time. Never for longer than a moment.
  const [looked, setLooked] = useState(() => !!loaded)
  // One moment for the whole time the chat is open: a new request function (each list read) does not start it again.
  const lookedBy = useRef<number>()
  const [failed, setError] = useState('')
  // Try again reads the channel anew also when the list it reads again has not changed.
  const [attempt, setAttempt] = useState(0)
  // A stale answer reads the list again once by itself. Should list and channel keep disagreeing, Try again is there.
  const staleReads = useRef(0)
  const live = useRef(false)
  // Refused for sure: the channel is no longer listed, or its Group is refused or gone. What the person wrote stays.
  // Out of reach for now lists no channels either: that is not a refusal.
  const refusedHere = summary.unreachable ? !away : !listed
  // What was written changed to kept: show it now.
  const [, lost] = useState(0)
  useLayoutEffect(() => {
    if (!refusedHere || !hasText(groupId, channelId) || keptText(groupId, channelId)) return
    loseChannel(groupId, channelId)
    lost(n => n + 1)
  }, [refusedHere, groupId, channelId])
  const current = () => live.current && directory.current()
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  // This sign-in's place in the Group as last listed, for when the list says it is out of reach and so cannot say.
  const known = useRef<GroupSummary | undefined>(undefined)
  if (!summary.unreachable) known.current = summary
  else known.current ??= cachedGroups(groupsScopeOf(request)?.peek(GROUPS_LIST_KEY))?.find(group => group.groupId === groupId)
  // The Group answered while the list still says it is out of reach, and the channel was read again against that place:
  // the chat is usable again before the list catches up.
  const [back, setBack] = useState(false)
  // The list as it was when checking again found the Group changed: no new check until the list says something else, or
  // each quiet read of it would bring another check (a new request reads the chat again) and another read.
  const staleFor = useRef<string>()
  // Reachable again: a later time out of reach checks anew, also if the list then says the same as the last time.
  if (!summary.unreachable) staleFor.current = undefined
  // The whole Group was refused: nothing saved of its other channels stays either. Its row goes with the list, which is
  // read once this screen closes: read behind it, each list would have this screen ask again, and be refused again.
  const groupRefused = useRef(false)
  const forgetGroup = () => {
    // This channel's own copies went before, unless a later answer saved them.
    const own = [chatKey(groupId, channelId), detailsKey(groupId, channelId)]
    void groupsScopeOf(request)?.retain(key => !isOfGroup(groupId, key) || own.includes(key))
    groupRefused.current = true
  }
  const reread = useRef(directory.reread)
  reread.current = directory.reread
  useEffect(() => () => { if (groupRefused.current) reread.current?.() }, [])
  // Counts each time something said the channel is gone or refused, so a check that began before it shows nothing.
  const goneTicks = useRef(0)
  // Out of reach: nothing read before stays, as on the info page.
  const { unreachable } = summary
  // Refused for sure (no longer listed, or its Group refused or gone): nothing read before stays, nor can it be posted to,
  // also while newer reads are still on their way.
  const data = refusedHere ? undefined : loaded
  const error = unreachable && !(away && back) ? `${summary.name} can’t be opened right now. ${whyFailed(unreachable)}` : failed

  const channelIds = summary.channels.map(c => c.channelId).sort().join()
  const facts = JSON.stringify([summary.revision, summary.myMemberId, summary.role, summary.unreachable, channelIds])
  const waiting = !looked && !summary.discovered && !!groupsScopeOf(request)
  useEffect(() => {
    let active = true
    setError('')
    setBack(false)
    if (summary.unreachable) {
      setData(held => away && held ? { ...held, cached: true } : undefined)
      return
    }
    const cache = summary.discovered ? undefined : groupsScopeOf(request), key = detailsKey(groupId, channelId)
    if (waiting) return
    const since = cache?.mark(key), under = cache?.begin()
    // Refused: nothing saved of the channel shows again, neither its details nor its messages, also when this screen
    // closed meanwhile or another failure came first. Only a copy saved from a later answer stays.
    // Ordered with every other read of the channel: a refusal of one older than a read that answered changes nothing.
    const read = channelRead(groupId, channelId), check = directory.signInCheck
    const refused = (_reason?: unknown, whole = false) => {
      forgetSavedChannel(cache, groupId, channelId, under)
      // What the person wrote there stays, to copy or remove; posting stops. Also a late refusal shows at once.
      const lets = loseChannelAfter(groupId, channelId, read)
      // Also when a later read of the channel was refused first; not when one answered since.
      if (whole && (lets || isLost(groupId, channelId))) forgetGroup()
      if (lets && live.current) lost(n => n + 1)
    }
    void details(request, summary, target, refused).then(result => {
      if (!active || !current()) return
      channelAnswered(groupId, channelId, read)
      staleReads.current = 0
      settled.current = true
      setData({ ...result, check })
      if (cache && under !== undefined && !cache.outdated(under)) cache.write(key, { kind: 'details', ...result, savedAt: Date.now() }, since, under)
    }, reason => {
      const code = (reason as { code?: string } | null)?.code
      // Also a refusal the answers themselves show (no longer a member), and also once this screen is closed.
      if (isRefusal(code ?? '')) refused()
      if (!active || !current()) return
      // A settings change elsewhere: the chat stays while the list is read again behind it, once.
      if (code === 'stale_revision' && staleReads.current++ < 1) {
        if (loaded) return reload({ groupId, channelId }, undefined, true)
        // Nothing shown yet: an ordinary read of the list, whose failure the list says with its own Try again.
        setError('This channel changed.')
        return reload({ groupId, channelId })
      }
      // What was read before may no longer hold, posting rights included: on a refusal or a change it goes. While the
      // computer cannot be reached, what is shown stays, read-only like saved details, with what is being typed.
      setData(held => held && !isRefusal(code ?? '') && code !== 'stale_revision' ? { ...held, cached: true } : undefined)
      if (isRefusal(code ?? '')) {
        settled.current = true
        setData(undefined)
        // What the person wrote there stays on screen, to copy or remove, until they leave.
        if (keptText(groupId, channelId)) return setError(NO_ACCESS)
        // Do not carry the denied ID or an old general ID into the next authorized list.
        reload(listed && !listed.isGeneral ? { groupId, fallbackFor: summary.myMemberId } : undefined, 'You no longer have access.')
      } else if (code === 'stale_revision') {
        // Read again with the newer list. Should that list be no newer, the person can still try again.
        setError('This channel changed.')
      } else setError('Could not load this channel.')
    })
    return () => { active = false }
    // New unread counts change nothing here.
  }, [directory.current, facts, groupId, channelId, attempt, waiting])
  // Out of reach for now, but the Group answered: read the channel again, as the list last placed this sign-in in it. Its
  // answer is checked the same way, so posting comes back only for what the computer still allows.
  useEffect(() => {
    if (!away) return
    let active = true, checking = false
    const stop = onGroupAnswered(answered => {
      const place = known.current
      if (answered !== groupId || checking || !place || !live.current || staleFor.current === facts) return
      checking = true
      const cache = groupsScopeOf(request), under = cache?.begin(), since = goneTicks.current
      // Ordered with every other read of the channel: a refusal here keeps the person's text, as everywhere else.
      const read = channelRead(groupId, channelId), check = directory.signInCheck
      const refused = (_reason?: unknown, whole = false) => {
        forgetSavedChannel(cache, groupId, channelId, under)
        const lets = loseChannelAfter(groupId, channelId, read)
        if (whole && (lets || isLost(groupId, channelId))) forgetGroup()
        if (lets && live.current) lost(n => n + 1)
      }
      void details(request, place, target, refused).then(result => {
        if (!active || !live.current || goneTicks.current !== since) return
        if (!channelAnswered(groupId, channelId, read) && isLost(groupId, channelId)) return
        // Usable, but only until the list says otherwise: anything that takes the channel away takes this too.
        setData({ ...result, provisional: true, check })
        setBack(true)
      }, reason => {
        checking = false
        const code = (reason as { code?: string } | null)?.code ?? ''
        // The Group changed meanwhile: the list says how, read quietly behind what is on screen, once for this list.
        if (code === 'stale_revision' && active && live.current) {
          staleFor.current = facts
          return reload({ groupId, channelId }, undefined, true)
        }
        if (!isRefusal(code)) return
        refused()
        if (active && live.current) setData(undefined)
      })
    })
    return () => {
      active = false
      stop()
    }
  }, [away, request, groupId, channelId, facts])
  // Saved details on screen go as soon as anything says the channel is refused, also a screen opened before this one.
  useEffect(() => onSavedChannelGone((gone, channel) => {
    if (gone !== groupId || channel !== channelId || groupsScopeOf(request)?.peek(detailsKey(groupId, channelId))) return
    goneTicks.current++
    setData(held => held?.cached || held?.provisional ? undefined : held)
    setBack(false)
  }), [request, groupId, channelId])
  // After a restart the saved details are on disk, not yet in memory: they show unless the computer answered first.
  // Shown in the same render that lets the details be asked: the chat mounts in it, and asks first.
  useEffect(() => {
    const cache = groupsScopeOf(request), key = detailsKey(groupId, channelId)
    if (!cache || cache.peek(key)) return setLooked(true)
    const found = (entry?: Parameters<typeof cachedDetails>[0]) => {
      clearTimeout(late)
      const saved = fromCache(entry)
      if (saved && live.current && !settled.current) setData(held => held ?? saved)
      setLooked(true)
    }
    lookedBy.current ??= Date.now() + SAVED_DETAILS_WAIT_MS
    const late = setTimeout(found, Math.max(0, lookedBy.current - Date.now()))
    void cache.read(key).then(found, () => found())
    return () => clearTimeout(late)
  }, [request, groupId, channelId])

  // One live watch of all its channels for as long as the chat is open, the one on screen first: an older server
  // watches only the first few. The engine keeps it up and goes on where it was.
  const { watch, unwatch } = directory.session
  const watchable = !!data
  useEffect(() => {
    const ids = channelIds.split(',').sort((a, b) => Number(b === channelId) - Number(a === channelId))
    if (watchable && channelIds) void watch?.(groupId, ids).catch(() => {})
  }, [directory.sessionVersion, groupId, channelId, watchable, channelIds])
  const late = watchable && (directory.notLive?.get(groupId) ?? []).includes(channelId)
  const stop = useRef(unwatch)
  stop.current = unwatch
  useEffect(() => () => { void stop.current?.(groupId).catch(() => {}) }, [groupId])

  // Its name stays in the title once it is no longer listed, while the person still has what they wrote there.
  const named = useRef('')
  const name = data?.channel?.name ?? listed?.name ?? named.current
  // The notice on screen says access is refused for sure: the Group refused or gone, or this channel refused. Not a
  // failure for now, which keeps its Try again also while what the person wrote is kept.
  const refusalShown = unreachable ? !away : failed === NO_ACCESS
  named.current = name
  // Never more than the list says the person may do; while it says out of reach, what it last said.
  const role = away && back && known.current ? known.current.role : summary.role
  // The channel can no longer be read, and the person wrote something there. Read again once a handover drops it.
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  useDraftHandover(groupId, channelId, redraw)
  const kept = keptText(groupId, channelId)
  // Posting only on details read under the latest sign-in check and against the Group the list now shows (as last
  // reachable, while out of reach): details read against an older list, while a newer one loaded, only read.
  const place = unreachable ? known.current : summary
  const upToDate = !!data && data.check === directory.signInCheck
    && data.group.revision === place?.revision && data.group.myMemberId === place.myMemberId
  // Said only of what is confirmed now: saved, late or out of reach, nobody knows who can read it.
  const confirmed = directory.status === 'ready' && !data?.cached && upToDate
  const features = useFeatures(directory, groupId, true)
  // What it last said, while it is asked again and when the chat is opened again: the plus does not come and go.
  const takesFiles = useRef(FILE_METHODS.every(features.had))
  if (features.known) takesFiles.current = FILE_METHODS.every(features.has)
  const readers = useReaders(directory, features, confirmed ? { groupId, channelId } : undefined, summary.myMemberId)
  const hidden = useChannelPrivacy({ directory, features, group: data?.group, channel: data?.channel, writable: confirmed, first: target.conversationId })
  return (
    <ChannelPage title={`#${name}`} subtitle={summary.name} people={data?.group} onBack={() => show()}
      actions={<>{hidden.action}<IconButton label={`Channel info for #${name}`} onClick={() => show({ groupId, channelId, info: true, fromChat: true })}><Info size={20} /></IconButton></>}>
      <div className="mg-sheet mg-chat">
        {data?.channel && readers && <ReadersLine shown={readers} place={summary.name} />}
        {late && <Notice tone="info">New messages do not show by themselves here. This Group’s server needs an update.</Notice>}
        {/* Access is gone for sure and what the person wrote is kept below: that one calm line says it, with no second
            notice or Try again over it. A failure for now keeps its notice and Try again. */}
        {error && !(kept && !data && refusalShown) && (
          <div className="mg-stack">
            <Notice>{error}</Notice>
            <Button onClick={() => { setAttempt(n => n + 1); reload(target) }}>Try again</Button>
          </div>
        )}
        {!data && !error && !kept && <p role="status">Loading…</p>}
        {!data && kept && <KeptText groupId={groupId} channelId={channelId} removed={() => show()} />}
        {/* The same chat stays when live details replace saved ones: its messages are not read twice. */}
        {data?.channel && hidden.under(
          // Never more than the list says the person may do, while a newer read is on its way. Saved details only read.
          <ChannelChat group={RANK[role] < RANK[data.group.role] ? { ...data.group, role } : data.group} channel={data.channel} request={request} reacts={directory.session.reactions} takesFiles={takesFiles.current} hear={directory.hear}
            recount={directory.recount} writable={confirmed} privacy={hidden.privacy} door={hidden.door} holding={hidden.holding}
            longBody={() => directory.session.limits?.(data.group.groupId).longBody === true}
            unbounded={() => directory.session.limits?.(data.group.groupId).unbounded === true} />,
        )}
        {hidden.screens}
      </div>
    </ChannelPage>
  )
}
