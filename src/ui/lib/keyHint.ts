// "Looks like a key." under the composer (the desktop's key plan): a draft holding something shaped like a key or
// token (`pastedSecretShape`) gets one quiet hint with Save as secret and Send as is. It never blocks Send; sending
// with the hint showing counts as Send as is. Once Send as is is chosen, the hint does not come back in that chat on
// this device: remembered here in local storage, by the computer's node id and the thread's or bot's id. Nothing here
// ever holds a value.
import { newId } from '../../net/canonical'
import { DEFAULT_SECRET_KEEP, type SecretAnswerOutcome, type SecretAnswerSender } from '../../connection/secretRequests'

/** What Save as secret ends with: the name the key is kept under, or plain words of why not (never the value). */
export type KeySaveResult = { ok: true; name: string } | { ok: false; message: string }

const STORAGE_PREFIX = 'mousse.keyHint.sendAsIs.'

/** A thread's chat, for remembering Send as is. */
export const threadKeyChat = (nodeId: string, threadId: string): string => `${nodeId}:thread:${threadId}`

/** A bot's chat, for remembering Send as is. */
export const botKeyChat = (nodeId: string, botId: string): string => `${nodeId}:bot:${botId}`

/** Whether Send as is was chosen in this chat on this device. */
export function sentAsIs(chat: string): boolean {
  try {
    return localStorage.getItem(STORAGE_PREFIX + chat) === '1'
  } catch {
    return false
  }
}

/** Remembers Send as is for this chat only. */
export function rememberSendAsIs(chat: string): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + chat, '1')
  } catch {
    // Storage full or unavailable: the hint may come back, which is harmless.
  }
}

/** The plain words for a Save that ended without a name. */
export function keySaveWords(outcome: Exclude<SecretAnswerOutcome, { ok: true }>): string {
  switch (outcome.reason) {
    case 'refused':
      return outcome.message
    case 'closed':
      return 'This thread is no longer on the computer. Nothing was saved.'
    case 'answer_on_computer':
      return 'This computer doesn’t take keys from the phone. Nothing was saved.'
    case 'uncertain':
      return 'This may have been saved. Check the secrets on the computer before you try again.'
    case 'not_sent':
      return 'Couldn’t reach the computer. Nothing was saved.'
  }
}

/**
 * Keeps a key pasted in a thread's or a bot's composer as its secret (`secrets.keepPasted`), through the computer's
 * secret sender: one idempotency key for every try, retried quietly while the computer is busy or offline. `value` is
 * the key as pasted (an AWS pair whole): the computer picks the secret out of it, as at a window.
 */
export async function keepPastedKey(sender: SecretAnswerSender, of: { threadId: string } | { botId: string }, value: string): Promise<KeySaveResult> {
  const requestId = `pasted:${newId('rpc')}`
  const choice = { kind: 'pasted' as const, value, keep: DEFAULT_SECRET_KEEP, ...('botId' in of ? { botId: of.botId } : {}) }
  const outcome = await sender.send({ threadId: 'threadId' in of ? of.threadId : '', requestId, choice })
  sender.forget(requestId)
  if (outcome.ok) return outcome.name ? { ok: true, name: outcome.name } : { ok: false, message: 'This may have been saved. Check the secrets on the computer before you try again.' }
  return { ok: false, message: keySaveWords(outcome) }
}
