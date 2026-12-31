import { useContext, useState, useSyncExternalStore } from 'react'
import { ChevronRight, Eye, Lock } from '../components/icons'
import { Sheet } from '../components/Sheet'
import type { GroupAudience } from './groupPermissions'
import { settled, useRead, type Features } from './permissionCalls'
import { everyoneWords, isAudience, readersWords, reasonWords } from './audience'
import { GroupPeople, Who } from './GroupWho'
import { PersonFace } from './PersonFace'
import { GroupBotFace } from './Roster'
import type { Directory } from './useGroups'

/** `checked`: when this was read, for a Group that does not tell this phone of changes at once. */
export type Shown = { audience?: GroupAudience; loading: boolean; checked?: string; again?(): void }

const watchNetwork = (changed: () => void) => {
  for (const event of ['online', 'offline']) window.addEventListener(event, changed)
  return () => { for (const event of ['online', 'offline']) window.removeEventListener(event, changed) }
}
/**
 * Whether who can read something can't be checked now: its answer failed, or the phone is offline or could not read the
 * list. Not asked yet is still being checked: it waits for the list, for what works here, and for its turn.
 */
export function useCannotCheck(directory: Directory | undefined, read: { failed?: string }) {
  const online = useSyncExternalStore(watchNetwork, () => navigator.onLine)
  return !!read.failed || directory?.status === 'failed' || !online
}

/**
 * Who can read a conversation, as the Group itself confirms it for the list on screen. `undefined` where it cannot say
 * it at all: then nothing about readers shows. Saved, late, failed or incomplete answers name nobody.
 */
export function useReaders(directory: Directory, features: Features, place: { groupId: string; channelId: string; conversationId?: string } | undefined, me: string): Shown | undefined {
  // Of a channel, the phone's own client says it: no Group is asked first whether that works there.
  const offered = features.has('groups.audience') || (!!directory.session.namesReaders && !place?.conversationId)
  const own = offered && !!place && settled(directory, place.groupId)
  const told = !!directory.session.watch
  const read = useRead(directory, own ? JSON.stringify(place) : undefined, async () => {
    const answer: unknown = await directory.session.request('groups.audience', place!)
    if (!isAudience(answer) || answer.unconfirmed) throw { code: 'cannot_check' }
    return { answer, at: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }
  })
  const cannot = useCannotCheck(directory, read)
  if (features.known && !offered) return undefined
  // Which reader is this person: the phone's own client names everybody alike.
  const answer = read.value?.answer
  const audience = answer && { ...answer, readers: answer.readers.map(reader => (reader.memberId === me ? { ...reader, why: 'you' as const } : reader)) }
  return { audience, loading: !cannot, ...(told ? {} : { checked: read.value?.at, again: () => void read.again() }) }
}

/** The line over a conversation that names who can read it, and opens the whole list. */
export function ReadersLine({ shown: { audience, loading, checked, again }, place, isPrivate = false }: { shown: Shown; place: string; isPrivate?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!audience) {
    return (
      <p className="mg-readers" role="status">
        <Eye size={16} aria-hidden /><span className="mg-readers__words">{loading ? 'Checking who can read this…' : 'Can’t check who can read this right now.'}</span>
      </p>
    )
  }
  return (
    <>
      <button type="button" className="mg-readers" aria-haspopup="dialog" onClick={() => { again?.(); setOpen(true) }}>
        {isPrivate ? <Lock size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
        <span className="mg-readers__words">{checked ? `Could read at ${checked}: ` : 'Can read: '}
          {audience.everyone ? everyoneWords(place, audience, 4) : readersWords(audience, 4)}{audience.laterReadEarlier && ', and people added later'}
        </span>
        <ChevronRight size={16} aria-hidden />
      </button>
      {open && <ReadersSheet audience={audience} checked={checked} place={place} onClose={() => setOpen(false)} />}
    </>
  )
}

export function ReadersSheet({ audience, checked, place, onClose }: { audience: GroupAudience; checked?: string; place: string; onClose(): void }) {
  return (
    <Sheet open title="Who can read" onClose={onClose}>
      <div className="mg-sheet mg-stack">
        <p>{audience.everyone ? `Everyone in ${place} can read this.` : `Only these people${audience.bots.length ? ' and bots' : ''} can read this.`}{' '}
          {audience.laterReadEarlier ? 'People added later can read what is here now, too.' : 'People added later read only what comes after.'}</p>
        {checked && <p>Checked at {checked}. Later changes may not show here yet.</p>}
        <ReaderList audience={audience} onOpen={onClose} />
      </div>
    </Sheet>
  )
}

/** Every reader by name, with why. Nobody is left out or counted. `onOpen`: a card opens in place of the list. */
export function ReaderList({ audience, onOpen }: { audience: GroupAudience; onOpen?(): void }) {
  const known = useContext(GroupPeople)?.bots
  return (
    <>
      {audience.readers.length > 0 && (
        <section aria-label="People">
          <h3>{`People · ${audience.readers.length}`}</h3>
          <ul className="mg-card mg-list">
            {audience.readers.map(reader => (
              <li key={reader.memberId} className="mg-row"><Who id={reader.memberId} className="mg-row__who" onOpen={onOpen}>
                <PersonFace id={reader.memberId} name={reader.name} />
                <span className="mg-name">{reader.name}{reader.why === 'you' && ' (you)'}{reasonWords(reader, audience.bots) && <small className="mg-plain">{reasonWords(reader, audience.bots)}</small>}</span>
              </Who></li>
            ))}
          </ul>
        </section>
      )}
      {audience.bots.length > 0 && (
        <section aria-label="Bots">
          <h3>{`Bots · ${audience.bots.length}`}</h3>
          <ul className="mg-card mg-list">
            {audience.bots.map(bot => <li key={bot.botId} className="mg-row"><Who id={bot.botId} className="mg-row__who" onOpen={onOpen}><GroupBotFace bot={known?.find(one => one.botId === bot.botId) ?? bot} /><span className="mg-name">{bot.name}</span></Who></li>)}
          </ul>
        </section>
      )}
    </>
  )
}
