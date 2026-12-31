// `/secform` in a thread from the phone: the person shares named secrets with a thread of the computer, reads the chips
// of what was shared and revokes them, with the computer's `secrets.share`, `secrets.shares.list` and
// `secrets.shares.revoke` (mousse/src/mms/secrets/registerMethods.ts), as the desktop's form does. A bot's go by its own
// calls (botSecrets.ts), with the same shapes.
//
// A value is sent in `values`, apart from the names in `fields`. Nothing here keeps one after the call returns, logs one
// or puts one in an error. One submission is one request id (the call's id and idempotency key) however often it is
// sent, so the computer keeps it once: it matches a repeat on that id and the names, never the values, and answers it
// with the first share. So a lost answer is asked for by sending the submission again with its values left empty.
import { canonicalJson } from '../net/canonical'
import {
  SECRET_SHARE_MAX_PARAMS_BYTES,
  SECRET_SHARE_TOO_LARGE,
  SecretShareUncertainError,
  secretShareOf,
  secretSharesOf,
  type BotSecretShare,
  type SecretShareForm,
  type SecretShareView,
} from './botSecrets'
import { secretRefusalOf, withoutSecret } from './secretRequests'

/** A computer from before `/secform` for its threads on other devices, or one that doesn't take it from this phone. */
export const THREAD_SHARE_UPDATE = 'Mousse on this computer can’t take secrets from the phone yet. Update it there, or use /secform on the computer.'

export interface ThreadSecretShares {
  /** Shares a form's secrets with the thread. Throws `SecretShareUncertainError` when it may have been kept. */
  share(threadId: string, share: BotSecretShare, requestId: string): Promise<SecretShareView>
  /**
   * What became of an earlier `share` by its request id, without its values: the share, or undefined when it was not
   * kept. Throws `SecretShareUncertainError` while the computer can't be asked.
   */
  result(threadId: string, form: SecretShareForm, requestId: string): Promise<SecretShareView | undefined>
  list(threadId: string): Promise<SecretShareView[]>
  revoke(threadId: string, shareId: string): Promise<SecretShareView>
}

type Rpc = (method: string, params: Record<string, unknown>, options?: { id?: string; idem?: string; replay?: boolean }) => Promise<unknown>

/** `secrets.share`'s params. The computer matches a repeat on all of it but `values`. */
function shareParams(threadId: string, form: SecretShareForm, values: readonly string[]): Record<string, unknown> {
  return {
    threadId,
    fields: form.fields.map(({ name, label }) => ({ name, ...(label ? { label } : {}) })),
    values,
    expiry: form.expiry,
    ...(form.singleUse ? { singleUse: true } : {}),
  }
}

const NOT_OFFERED = new Set(['unknown_method', 'method_not_found', 'forbidden'])

/** A failed call: undefined when it may have been kept, else the refusal in words that never repeat a value. */
function refusalOf(error: unknown, values: readonly string[]): Error | undefined {
  const refusal = secretRefusalOf(error)
  if (!refusal || refusal.ok || refusal.code === 'outcome_uncertain') return undefined
  if (NOT_OFFERED.has(refusal.code)) return Object.assign(new Error(THREAD_SHARE_UPDATE), { notOffered: true as const })
  if (refusal.code === 'thread_not_found' || refusal.code === 'stream_unknown') return new Error('This thread is gone from the computer.')
  return new Error(values.reduce<string>((words, value) => withoutSecret(words, value), withoutSecret(refusal.message, undefined)))
}

/** `secrets.share*` over a computer session. */
export class SessionThreadSecretShares implements ThreadSecretShares {
  constructor(private readonly rpc: Rpc) {}

  async share(threadId: string, share: BotSecretShare, requestId: string): Promise<SecretShareView> {
    const values = share.fields.map((field) => field.value)
    const params = shareParams(threadId, share, values)
    if (canonicalJson(params).byteLength > SECRET_SHARE_MAX_PARAMS_BYTES) throw new Error(SECRET_SHARE_TOO_LARGE)
    return this.send(params, requestId, values)
  }

  async result(threadId: string, form: SecretShareForm, requestId: string): Promise<SecretShareView | undefined> {
    try {
      return await this.send(shareParams(threadId, form, form.fields.map(() => '')), requestId, [])
    } catch (error) {
      // Not let in any more, the phone was not told what became of the first send.
      if (error instanceof SecretShareUncertainError || (error as { notOffered?: true }).notOffered) throw new SecretShareUncertainError()
      // Refused: empty values keep nothing, so the first send never arrived.
      return undefined
    }
  }

  async list(threadId: string): Promise<SecretShareView[]> {
    return secretSharesOf(await this.rpc('secrets.shares.list', { threadId }))
  }

  async revoke(threadId: string, shareId: string): Promise<SecretShareView> {
    return secretShareOf('secrets.shares.revoke', await this.rpc('secrets.shares.revoke', { threadId, shareId }, { idem: crypto.randomUUID() }))
  }

  private async send(params: Record<string, unknown>, requestId: string, values: readonly string[]): Promise<SecretShareView> {
    let reply: unknown
    try {
      // A path lost on the way does not send the values again by itself.
      reply = await this.rpc('secrets.share', params, { id: requestId, idem: requestId, replay: false })
    } catch (error) {
      throw refusalOf(error, values) ?? new SecretShareUncertainError()
    }
    try {
      return secretShareOf('secrets.share', reply)
    } catch {
      throw new SecretShareUncertainError()
    }
  }
}
