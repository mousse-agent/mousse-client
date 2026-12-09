// The bot page's Secrets (Settings tab): what was shared with the bot with `/secform` and is still kept, with Revoke.
// A share outlives its line in the chat (a cleared chat keeps it, and one that never expires stays usable), so it is
// listed here from the bot's computer (`bots.secrets.list`), as the desktop lists shared secrets in Settings → Secrets
// with Revoke. Names, times and states only.
import { useEffect, useState } from 'react'
import type { SecretShareView } from '../../connection/botSecrets'
import { isBotsUnsupported, type ComputerBots, type ListBot } from '../../connection/bots'
import { Lock } from '../components/icons'
import { Spinner } from '../components/primitives'
import { PageSection } from './BotAboutSections'
import { secretSharesChanged } from './SecretShareChip'
import { secretShareStatus } from './secform'

const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong.')

export function BotSecretsSection({ bot, bots, onError }: { bot: ListBot; bots: ComputerBots; onError(message: string): void }) {
  const [shares, setShares] = useState<SecretShareView[]>()
  const [read, setRead] = useState<'reading' | 'failed' | 'unsupported'>('reading')
  const [revoking, setRevoking] = useState<string>()

  useEffect(() => {
    setShares(undefined)
    setRead('reading')
    if (!bots.secretShares) return undefined
    let live = true
    bots.secretShares(bot.id).then(
      (next) => { if (live) setShares(next) },
      (error) => { if (live) setRead(isBotsUnsupported(error) ? 'unsupported' : 'failed') },
    )
    return () => { live = false }
  }, [bot.id, bots])

  // A computer without secrets for phones has nothing to list.
  if (!bots.secretShares || read === 'unsupported') return null
  const now = Date.now()
  // Kept as the computer says: the phone's clock may run ahead of the computer's, which ends a share.
  const kept = shares?.filter((share) => share.state === 'saved')

  const revoke = async (share: SecretShareView) => {
    if (!bots.revokeSecretShare) return
    setRevoking(share.shareId)
    try {
      const next = await bots.revokeSecretShare(bot.id, share.shareId)
      setShares((current) => current?.map((entry) => (entry.shareId === next.shareId ? next : entry)))
      secretSharesChanged(bot.id)
    } catch (error) {
      onError(errorText(error))
    } finally {
      setRevoking(undefined)
    }
  }

  return (
    <PageSection icon={Lock} title="Secrets" {...(kept?.length ? { summary: `${kept.length} kept` } : {})}>
      {!kept ? (
        read === 'failed' ? <p className="bot-about__empty">Couldn’t read them from the computer.</p> : <Spinner size={16} label="Loading" />
      ) : kept.length === 0 ? (
        <p className="bot-about__empty">None kept. Type /secform in the chat to share one.</p>
      ) : (
        <div className="bot-about-surface">
          {kept.map((share) => {
            const names = share.names.join(', ')
            return (
              <div key={share.shareId} className="bot-about__row" data-testid="bot-about-secret">
                <Lock size={15} aria-hidden />
                <span>
                  <span className="bot-about__title-line">{names}</span>
                  <small>{secretShareStatus(share, now)}</small>
                </span>
                <div className="bot-about__controls">
                  <button type="button" aria-label={`Revoke ${names}`} disabled={revoking === share.shareId} onClick={() => void revoke(share)}>
                    Revoke
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </PageSection>
  )
}
