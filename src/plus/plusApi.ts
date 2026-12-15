// The Mousse Plus calls the screens use, over the engine plugin's optional Plus methods
// (docs/mousse-net-bridge-contract.md, "Mousse Plus"). The demo build passes a fake one (src/ui/dev/fakePlus.ts).
import type {
  AccountStatus,
  MousseNetPluginInterface,
  PlusChangedEvent,
  PlusLinkStart,
  PlusReturnEvent,
  PlusStatus,
} from '../net/engine/contract'

export interface PlusApi {
  /** Use Plus at `url`; the engine keeps it for the next start. */
  open(url: string): Promise<PlusStatus>
  status(): Promise<PlusStatus>
  /**
   * `url` on these four: the Plus URL the call means. A code the browser brought back may have switched the open URL;
   * then the call fails as `plus_switched` instead of acting on the other one.
   */
  linkStart(url?: string): Promise<PlusLinkStart>
  /** A code from the sign-in page's Show code. */
  linkCode(code: string, url?: string): Promise<void>
  linkCancel(url?: string): Promise<void>
  unlink(url?: string): Promise<void>
  onChanged(listener: (event: PlusChangedEvent) => void): () => void
  /** The browser brought a code back through the app link. */
  onReturn(listener: (event: PlusReturnEvent) => void): () => void
  /**
   * This phone's account state (`signed_out` while still linked: Plus refuses the link, as after an unlink in the
   * dashboard). Absent where there is no account trust.
   */
  accountStatus?(): Promise<AccountStatus>
  /** The account state or its devices changed. */
  onAccountChanged?(listener: () => void): () => void
}

/** The code a rejected Plus call carries (`PlusErrorCode`), if any. */
export function plusErrorCode(cause: unknown): string | undefined {
  const code = (cause as { code?: unknown } | undefined)?.code
  return typeof code === 'string' && code ? code : undefined
}

/** A Plus failure in plain words. */
export function plusErrorText(cause: unknown): string {
  switch (plusErrorCode(cause)) {
    case 'unreachable': return 'Couldn’t reach Mousse Plus. Check your internet connection.'
    case 'bad_url': return 'The Mousse Plus address in Advanced isn’t valid.'
    case 'plus_off': return 'Mousse Plus isn’t set up on this phone yet.'
    case 'bad_code': return 'That doesn’t look like a sign-in code. Check it and try again.'
    case 'code_rejected': return 'That code didn’t work. Check it and try again.'
    case 'plus_switched': return 'Mousse Plus switched to another address meanwhile. Try again.'
    case 'code_dropped': return 'This sign-in can’t take more codes from the browser. Enter the code from the page instead.'
    case 'no_link': return 'This sign-in has ended. Start again.'
    case 'not_linked': return 'This phone isn’t signed in to Mousse Plus.'
  }
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  return message || 'Something went wrong with Mousse Plus.'
}

/** Whether the plugin answers the Plus calls at all (a build without them rejects as unimplemented). */
function implemented(cause: unknown): boolean {
  const code = plusErrorCode(cause)
  return code !== 'UNIMPLEMENTED' && code !== 'UNAVAILABLE'
}

/**
 * The Plus calls of `plugin`. Capacitor answers every method name, so whether this build has them shows only when
 * `status()` rejects as unimplemented: `probePlus` tells.
 */
export function pluginPlusApi(plugin: MousseNetPluginInterface): PlusApi {
  const need = <K extends keyof MousseNetPluginInterface>(name: K) => {
    const method = plugin[name]
    if (typeof method !== 'function') throw Object.assign(new Error('Mousse Plus isn’t in this version of the app.'), { code: 'UNIMPLEMENTED' })
    return (method as (...args: unknown[]) => unknown).bind(plugin)
  }
  const listen = <E>(name: 'plusChanged' | 'plusReturn' | 'accountChanged', listener: (event: E) => void) => {
    let removed = false
    let handle: { remove(): Promise<void> } | undefined
    void (plugin.addListener as (n: string, l: (e: E) => void) => Promise<{ remove(): Promise<void> }>)(name, listener).then(
      (h) => { if (removed) void h.remove(); else handle = h },
      () => undefined,
    )
    return () => { removed = true; void handle?.remove() }
  }
  return {
    open: async (url) => (await need('plusOpen')({ url })) as PlusStatus,
    status: async () => (await need('plusStatus')()) as PlusStatus,
    linkStart: async (url) => (await need('plusLinkStart')(url ? { url } : {})) as PlusLinkStart,
    linkCode: async (code, url) => { await need('plusLinkCode')({ code, ...(url ? { url } : {}) }) },
    linkCancel: async (url) => { await need('plusLinkCancel')(url ? { url } : {}) },
    unlink: async (url) => { await need('plusUnlink')(url ? { url } : {}) },
    onChanged: (listener) => listen('plusChanged', listener),
    onReturn: (listener) => listen('plusReturn', listener),
    accountStatus: async () => (await need('accountStatus')()) as AccountStatus,
    onAccountChanged: (listener) => listen('accountChanged', listener),
  }
}

/** `api`'s status, or undefined when this build has no Plus calls. Other failures reject. */
export async function probePlus(api: PlusApi): Promise<PlusStatus | undefined> {
  try {
    return await api.status()
  } catch (cause) {
    if (!implemented(cause)) return undefined
    throw cause
  }
}
