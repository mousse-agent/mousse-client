import { useState } from 'react'
import { ChevronRight, Eye, Lock } from '../components/icons'
import { Sheet } from '../components/Sheet'
import type { GroupAudience } from './groupPermissions'
import { settled, useRead, type Features } from './permissionCalls'
import { isAudience, readersWords, reasonWords } from './audience'
import { Portrait } from './Roster'
import type { Directory } from './useGroups'

export type Shown = { audience?: GroupAudience; loading: boolean }

/**
 * Who can read a conversation, as the Group itself confirms it for the list on screen. `undefined` where it cannot say
 * it at all: then nothing about readers shows. Saved, late, failed or incomplete answers name nobody.
 */
export function useReaders(directory: Directory, features: Features, place: { groupId: string; channelId: string; conversationId?: string } | undefined): Shown | undefined {
  const own = features.has('groups.audience') && !!place && settled(directory, place.groupId)
  const read = useRead(directory, own ? JSON.stringify(place) : undefined, async () => {
    const answer: unknown = await directory.session.request('groups.audience', place!)
    if (!isAudience(answer) || answer.unconfirmed) throw { code: 'cannot_check' }
    return answer
  })
  if (features.known && !features.has('groups.audience')) return undefined
  return { audience: read.value, loading: read.loading }
}

/** The line over a conversation that names who can read it, and opens the whole list. */
export function ReadersLine({ shown: { audience, loading }, place, isPrivate = false }: { shown: Shown; place: string; isPrivate?: boolean }) {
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
      <button type="button" className="mg-readers" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {isPrivate ? <Lock size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
        <span className="mg-readers__words">Can read:{' '}
          {audience.everyone ? `everyone in ${place}` : readersWords(audience, 4)}{audience.laterReadEarlier && ', and people added later'}
        </span>
        <ChevronRight size={16} aria-hidden />
      </button>
      {open && <ReadersSheet audience={audience} place={place} onClose={() => setOpen(false)} />}
    </>
  )
}

export function ReadersSheet({ audience, place, onClose }: { audience: GroupAudience; place: string; onClose(): void }) {
  return (
    <Sheet open title="Who can read" onClose={onClose}>
      <div className="mg-sheet mg-stack">
        <p>{audience.everyone ? `Everyone in ${place} can read this.` : `Only these people${audience.bots.length ? ' and bots' : ''} can read this.`}{' '}
          {audience.laterReadEarlier ? 'People added later can read what is here now, too.' : 'People added later read only what comes after.'}</p>
        <ReaderList audience={audience} />
      </div>
    </Sheet>
  )
}

/** Every reader by name, with why. Nobody is left out or counted. */
export function ReaderList({ audience }: { audience: GroupAudience }) {
  return (
    <>
      {audience.readers.length > 0 && (
        <section aria-label="People">
          <h3>{`People · ${audience.readers.length}`}</h3>
          <ul className="mg-card mg-list">
            {audience.readers.map(reader => (
              <li key={reader.memberId} className="mg-row">
                <Portrait name={reader.name} />
                <span className="mg-name">{reader.name}{reader.why === 'you' && ' (you)'}{reasonWords(reader, audience.bots) && <small className="mg-plain">{reasonWords(reader, audience.bots)}</small>}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {audience.bots.length > 0 && (
        <section aria-label="Bots">
          <h3>{`Bots · ${audience.bots.length}`}</h3>
          <ul className="mg-card mg-list">
            {audience.bots.map(bot => <li key={bot.botId} className="mg-row"><Portrait name={bot.name} /><span className="mg-name">{bot.name}</span></li>)}
          </ul>
        </section>
      )}
    </>
  )
}
