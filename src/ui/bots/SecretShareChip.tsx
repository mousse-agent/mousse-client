// The line a `/secform` leaves in a bot's chat, ported from mousse/src/renderer/components/secrets/SecretShareChip.tsx:
// "Shared 2 secrets: GITHUB_TOKEN, DB_PASS · expires in 1 day  Revoke", saved, expired or revoked. Names only, read
// from the bot's computer (`bots.secrets.list`) and kept in memory while the chat is open: never a value, never saved.
// A share outlives its line (a cleared chat): the bot's page lists what is still kept, with Revoke (BotSecretsSection).
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { SecretShareView } from '../../connection/botSecrets'
import type { ComputerBots } from '../../connection/bots'
import { Lock } from '../components/icons'
import { secretShareStatus, secretShareTitle } from './secform'

const changes = new Set<(botId: string) => void>()

/** Says a bot's shares changed here (Revoke on its page): its chat reads them again. */
export function secretSharesChanged(botId: string): void {
  for (const listener of [...changes]) listener(botId)
}

/** What a bot chat knows of its shared secrets: each form's state now, a form just shared, and Revoke. */
export interface BotSecretShares {
  get(shareId: string): SecretShareView | undefined
  /** A form the computer just kept (Save securely's answer), shown before its line is read again. */
  put(share: SecretShareView): void
  revoke(shareId: string): Promise<void>
}

/**
 * The bot's shared secrets, read from its computer while the chat shows a `/secform` line: when the lines change (a
 * form shared here or from another device), when the app comes back to the screen (one revoked elsewhere meanwhile) and
 * when one is revoked on the bot's page here. `lines` names the lines' share ids. A read that fails keeps what is shown.
 * A computer without `bots.secrets.list` has none to read.
 */
export function useBotSecretShares(bots: ComputerBots, botId: string, lines: string): BotSecretShares {
  const [shares, setShares] = useState<SecretShareView[]>([])
  const [reads, setReads] = useState(0)

  useEffect(() => setShares([]), [bots, botId])

  useEffect(() => {
    const again = () => setReads((count) => count + 1)
    const changed = (of: string) => { if (of === botId) again() }
    const shown = () => { if (document.visibilityState === 'visible') again() }
    changes.add(changed)
    document.addEventListener('visibilitychange', shown)
    return () => {
      changes.delete(changed)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [botId])

  useEffect(() => {
    if (!lines || !bots.secretShares) return undefined
    let live = true
    bots.secretShares(botId).then(
      (next) => { if (live) setShares(next) },
      () => undefined,
    )
    return () => { live = false }
  }, [bots, botId, lines, reads])

  const put = useCallback((share: SecretShareView) => {
    setShares((current) => (current.some((entry) => entry.shareId === share.shareId)
      ? current.map((entry) => (entry.shareId === share.shareId ? share : entry))
      : [...current, share]))
  }, [])

  return useMemo(() => ({
    get: (shareId: string) => shares.find((share) => share.shareId === shareId),
    put,
    revoke: async (shareId: string) => {
      if (!bots.revokeSecretShare) return
      put(await bots.revokeSecretShare(botId, shareId))
    },
  }), [shares, put, bots, botId])
}

/** A minute is the finest the chip says ("expires in 40 minutes"), so it is read again each minute. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

/**
 * One form's chip. A line whose form the chat does not know yet shows nothing: it names nothing itself, and waits for
 * the form's names. `onRevoke` says itself why a Revoke did not go through.
 */
export function SecretShareChip({ share, onRevoke }: { share?: SecretShareView; onRevoke(shareId: string): Promise<void> }) {
  const now = useMinute()
  const [busy, setBusy] = useState(false)
  if (!share?.names.length) return null
  // Its state as the computer says: the phone's clock may run ahead of the computer's, which ends a share.
  const state = share.state
  return (
    <p className={`bot-secret-share${state !== 'saved' ? ' is-ended' : ''}`} data-testid="secret-share-chip" data-state={state} role="note">
      <Lock size={13} aria-hidden />
      <span className="bot-secret-share__title">{secretShareTitle(share.names)}</span>
      <span className={`bot-secret-share__status is-${state}`}>· {secretShareStatus({ ...share, state }, now)}</span>
      {state === 'saved' && (
        <button
          type="button"
          className="bot-secret-share__revoke"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void onRevoke(share.shareId).finally(() => setBusy(false))
          }}
        >
          Revoke
        </button>
      )}
    </p>
  )
}
