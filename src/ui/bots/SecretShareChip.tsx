// The line a `/secform` leaves in a bot's chat or a thread, ported from
// mousse/src/renderer/components/secrets/SecretShareChip.tsx: "Shared 2 secrets: GITHUB_TOKEN, DB_PASS · expires in 1 day
// Revoke", saved, expired or revoked. Names only, read from the computer (`bots.secrets.list`, `secrets.shares.list`) and
// kept in memory while the chat is open: never a value, never saved. A share outlives its line (a cleared chat): a bot's
// page lists what is still kept, with Revoke (BotSecretsSection).
import { createContext, useCallback, useEffect, useMemo, useState } from 'react'
import type { SecretShareView } from '../../connection/botSecrets'
import type { ComputerBots } from '../../connection/bots'
import { Lock } from '../components/icons'
import { secretShareStatus, secretShareTitle } from './secform'
import './bots.css'

const changes = new Set<(botId: string) => void>()

/** Says a bot's shares changed here (Revoke on its page): its chat reads them again. */
export function secretSharesChanged(botId: string): void {
  for (const listener of [...changes]) listener(botId)
}

/** Where a chat's shared secrets are read and revoked. */
export interface SecretSharesSource {
  /** Rejects on a computer that lists none. */
  list(): Promise<SecretShareView[]>
  revoke(shareId: string): Promise<SecretShareView>
}

/** What a chat knows of its shared secrets: each form's state now, a form just shared, and Revoke. */
export interface SecretShares {
  get(shareId: string): SecretShareView | undefined
  /** A form the computer just kept (Save securely's answer), shown before its line is read again. */
  put(share: SecretShareView): void
  revoke(shareId: string): Promise<void>
  /** Reads them again. */
  refresh(): void
}

/** A thread's shared secrets, for the chips in its timeline and the form above its message box. */
export const SecretSharesContext = createContext<SecretShares | undefined>(undefined)

/**
 * The chat's shared secrets, read from their computer while the chat shows a `/secform` line: when the lines change (a
 * form shared here or from another device), when the app comes back to the screen (one revoked elsewhere meanwhile), on
 * `refresh`, and when `after` changes (a reply ended: it may have used up a single-use one). `lines` names the lines'
 * share ids. A read that fails keeps what is shown. `source` is the same object while the chat is.
 */
export function useSecretShares(source: SecretSharesSource | undefined, lines: string, after?: unknown): SecretShares {
  const [shares, setShares] = useState<SecretShareView[]>([])
  const [reads, setReads] = useState(0)
  const refresh = useCallback(() => setReads((count) => count + 1), [])

  useEffect(() => setShares([]), [source])

  useEffect(() => {
    const shown = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', shown)
    return () => document.removeEventListener('visibilitychange', shown)
  }, [refresh])

  useEffect(() => {
    if (!lines || !source) return undefined
    let live = true
    source.list().then(
      (next) => { if (live) setShares(next) },
      () => undefined,
    )
    return () => { live = false }
  }, [source, lines, reads, after])

  const put = useCallback((share: SecretShareView) => {
    setShares((current) => (current.some((entry) => entry.shareId === share.shareId)
      ? current.map((entry) => (entry.shareId === share.shareId ? share : entry))
      : [...current, share]))
  }, [])

  return useMemo(() => ({
    get: (shareId: string) => shares.find((share) => share.shareId === shareId),
    put,
    revoke: async (shareId: string) => {
      if (source) put(await source.revoke(shareId))
    },
    refresh,
  }), [shares, put, source, refresh])
}

/** A bot's shared secrets, read again too when one is revoked on the bot's page here. */
export function useBotSecretShares(bots: ComputerBots, botId: string, lines: string): SecretShares {
  const source = useMemo((): SecretSharesSource => ({
    list: async () => (await bots.secretShares?.(botId)) ?? [],
    revoke: (shareId) => bots.revokeSecretShare?.(botId, shareId) ?? Promise.reject(new Error('This computer can’t revoke secrets from the phone.')),
  }), [bots, botId])
  const shares = useSecretShares(source, lines)
  const { refresh } = shares
  useEffect(() => {
    const changed = (of: string) => { if (of === botId) refresh() }
    changes.add(changed)
    return () => { changes.delete(changed) }
  }, [botId, refresh])
  return shares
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
 * One form's chip. A form the chat does not know yet shows the `names` its line has (a thread's); a bot's line has none,
 * and waits for the form's. `onRevoke` says itself why a Revoke did not go through.
 */
export function SecretShareChip({ share, names = [], onRevoke }: { share?: SecretShareView; names?: readonly string[]; onRevoke(shareId: string): Promise<void> }) {
  const now = useMinute()
  const [busy, setBusy] = useState(false)
  const shown = share?.names.length ? share.names : names
  if (!shown.length) return null
  // Its state as the computer says: the phone's clock may run ahead of the computer's, which ends a share.
  const state = share?.state
  return (
    <p className={`bot-secret-share${state && state !== 'saved' ? ' is-ended' : ''}`} data-testid="secret-share-chip" data-state={state ?? 'unknown'} role="note">
      <Lock size={13} aria-hidden />
      <span className="bot-secret-share__title">{secretShareTitle(shown)}</span>
      {share && <span className={`bot-secret-share__status is-${state}`}>· {secretShareStatus(share, now)}</span>}
      {share && state === 'saved' && (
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
