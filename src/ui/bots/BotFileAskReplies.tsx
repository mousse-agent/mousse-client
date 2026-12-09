// A folder ask as quick replies under the bot's bubble, after mousse/src/renderer/components/bots/BotFileAskReplies.tsx:
// the bot's reason, how far to allow it (the folder, its drive or the whole computer, starting at the folder), and Read
// only, Read and write or Don't allow. Read only and Read and write change the bot's file access on its computer with the
// ask's id (`bots.fileAccess.set`), which answers the card there; Don't allow is the ask's Not now.
import { useState } from 'react'
import type { BotAskCard, BotFileAccessLevel, BotFileAskScope } from '../../connection/bots'
import { fileAccessWords, fileAskScopes } from './botAsks'

export function BotFileAskReplies({ ask, onAllow, onDecline }: {
  ask: BotAskCard & { files: NonNullable<BotAskCard['files']> }
  /** Read only or Read and write; resolves to why it was refused, or nothing once it is allowed. */
  onAllow?(scope: BotFileAskScope, access: BotFileAccessLevel): Promise<string | undefined>
  /** Don't allow: the ask's Not now (`bots.asks.answer`). */
  onDecline(): Promise<unknown> | void
}) {
  const [scope, setScope] = useState<BotFileAskScope>('folder')
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | undefined>()
  const { folder, access: asked, reason } = ask.files
  const scopes = fileAskScopes(folder)
  const allow = async (access: BotFileAccessLevel) => {
    if (!onAllow) return
    setBusy(true)
    setRefused(undefined)
    try {
      setRefused(await onAllow(scope, access))
    } finally {
      setBusy(false)
    }
  }
  const decline = async () => {
    setBusy(true)
    try { await onDecline() } finally { setBusy(false) }
  }
  const off = onAllow ? undefined : 'Update Mousse on the computer to allow folders from your phone.'
  return (
    <div className="bot-ask-replies bot-file-ask">
      {reason && <p className="bot-file-ask__note">{reason}</p>}
      <div className="bot-file-ask__scopes" role="radiogroup" aria-label="How far to allow" title="Allow this folder, its drive or the whole computer">
        {scopes.map((option) => (
          <button key={option.value} type="button" role="radio" aria-checked={option.value === scope} disabled={busy || !onAllow}
            className="bot-file-ask__scope" onClick={() => setScope(option.value)}>
            {option.label}
          </button>
        ))}
      </div>
      <div className="bot-ask-buttons" role="group" aria-label={`Answer: ${ask.title}`}>
        {(['read', 'readWrite'] as const).map((access) => (
          <button key={access} type="button" className={access === asked ? 'is-primary' : undefined} disabled={busy || !onAllow} title={off}
            onClick={() => void allow(access)}>{fileAccessWords(access)}</button>
        ))}
        <button type="button" disabled={busy} onClick={() => void decline()}>Don't allow</button>
      </div>
      {off && <p className="bot-ask-refusal" role="note">{off}</p>}
      {refused && <p className="bot-file-ask__refused" role="alert">{refused}</p>}
    </div>
  )
}
