import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Info } from '../components/icons'
import { Button, IconButton, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { ChannelChat, forgetChannel } from './ChannelChat'
import { details, RANK, type Target } from './GroupSheet'
import type { ChannelInfo, GroupInfo, GroupSummary } from './contract'
import { whyFailed } from './problems'
import type { Directory } from './useGroups'

/** A channel's chat, full height on its own, as the desktop app's main pane. Its info opens from the header. */
export function ChannelScreen({ directory, summary, target, show, reload }: {
  directory: Directory
  summary: GroupSummary
  target: Target & { channelId: string }
  show(target?: Target & { info?: boolean; fromChat?: boolean }): void
  reload(target?: Target, message?: string, quiet?: boolean): void
}) {
  const { request } = directory.session
  const { groupId, channelId } = target
  const [loaded, setData] = useState<{ group: GroupInfo; channel?: ChannelInfo }>()
  const [failed, setError] = useState('')
  // Try again reads the channel anew also when the list it reads again has not changed.
  const [attempt, setAttempt] = useState(0)
  // A stale answer reads the list again once by itself. Should list and channel keep disagreeing, Try again is there.
  const staleReads = useRef(0)
  const live = useRef(false)
  const current = () => live.current && directory.current()
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  // Out of reach: nothing read before stays, as on the info page.
  const { unreachable } = summary
  const data = unreachable ? undefined : loaded
  const error = unreachable ? `${summary.name} can’t be opened right now. ${whyFailed(unreachable)}` : failed
  const listed = summary.channels.find(c => c.channelId === channelId)

  const channelIds = summary.channels.map(c => c.channelId).sort().join()
  const facts = JSON.stringify([summary.revision, summary.myMemberId, summary.role, summary.unreachable, channelIds])
  useEffect(() => {
    let active = true
    setError('')
    if (summary.unreachable) {
      setData(undefined)
      return
    }
    void details(request, summary, target).then(result => {
      if (!active || !current()) return
      staleReads.current = 0
      setData(result)
    }, reason => {
      if (!active || !current()) return
      const code = (reason as { code?: string } | null)?.code
      // A settings change elsewhere: the chat stays while the list is read again behind it, once.
      if (code === 'stale_revision' && staleReads.current++ < 1) {
        if (loaded) return reload({ groupId, channelId }, undefined, true)
        // Nothing shown yet: an ordinary read of the list, whose failure the list says with its own Try again.
        setError('This channel changed.')
        return reload({ groupId, channelId })
      }
      // What was read before may no longer hold, posting rights included.
      setData(undefined)
      if (code === 'access_denied') {
        forgetChannel(groupId, channelId)
        // Do not carry the denied ID or an old general ID into the next authorized list.
        reload(listed && !listed.isGeneral ? { groupId, fallbackFor: summary.myMemberId } : undefined, 'You no longer have access.')
      } else if (code === 'stale_revision') {
        // Read again with the newer list. Should that list be no newer, the person can still try again.
        setError('This channel changed.')
      } else setError('Could not load this channel.')
    })
    return () => { active = false }
    // New unread counts change nothing here.
  }, [directory.current, facts, groupId, channelId, attempt])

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

  const name = data?.channel?.name ?? listed?.name ?? ''
  const title = (
    <span className="mg-chat__title">
      <strong>#{name}</strong>
      <small>{summary.name}</small>
    </span>
  )
  return (
    <Sheet open title={title} onClose={() => show()}
      actions={<IconButton label={`Channel info for #${name}`} onClick={() => show({ groupId, channelId, info: true, fromChat: true })}><Info size={20} /></IconButton>}>
      <div className="mg-sheet mg-chat">
        {late && <Notice tone="info">New messages do not show by themselves here. This Group’s server needs an update.</Notice>}
        {error && (
          <div className="mg-stack">
            <Notice>{error}</Notice>
            <Button onClick={() => { setAttempt(n => n + 1); reload(target) }}>Try again</Button>
          </div>
        )}
        {!data && !error && <p role="status">Loading…</p>}
        {data?.channel && (
          // Never more than the list says the person may do, while a newer read is on its way.
          <ChannelChat group={RANK[summary.role] < RANK[data.group.role] ? { ...data.group, role: summary.role } : data.group} channel={data.channel} request={request} hear={directory.hear}
            recount={directory.recount} writable={directory.status === 'ready'} />
        )}
      </div>
    </Sheet>
  )
}
