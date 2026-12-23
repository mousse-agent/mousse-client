// The Mousse Plus calls the screens use, over the engine plugin's optional Plus methods
// (docs/mousse-net-bridge-contract.md, "Mousse Plus"). The demo build passes a fake one (src/ui/dev/fakePlus.ts).
import type {
  AccountStatus,
  AvatarDefault,
  PlusProfile,
  UsernameCheck,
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
  /**
   * The Mousse ID profile. These reject as unimplemented where the engine has no profile calls yet; the app then shows
   * no profile (`profileOf`).
   */
  profile?(url?: string): Promise<PlusProfile>
  /** `url`: the Plus URL the write means, as on `unlink`; another one open fails with `plus_switched`. */
  setProfile?(change: { username?: string; defaultId?: string }, url?: string): Promise<PlusProfile>
  /**
   * Uploads a picture (PNG, JPEG or WebP, at most 5 MB) and answers its URL. The screen makes it small first
   * (`prepareAvatar`): Plus keeps only a 256×256 square.
   */
  uploadAvatar?(picture: Blob, url?: string): Promise<string>
  avatarDefaults?(): Promise<AvatarDefault[]>
  /** Whether `username` is free now (`GET /v1/account/username?check=`), with a suggestion when it isn't. */
  checkUsername?(username: string): Promise<UsernameCheck>
}

/** The code a rejected Plus call carries (`PlusErrorCode`), if any. */
export function plusErrorCode(cause: unknown): string | undefined {
  const code = (cause as { code?: unknown } | undefined)?.code
  return typeof code === 'string' && code ? code : undefined
}

/** The seconds Plus asked to wait before trying again (`rate_limited`, `unavailable`), when it said. */
export function plusRetryAfter(cause: unknown): number | undefined {
  const data = (cause as { data?: { retryAfter?: unknown } } | undefined)?.data
  const wait = data?.retryAfter
  return typeof wait === 'number' && Number.isFinite(wait) && wait >= 0 ? wait : undefined
}

/** A Plus failure in plain words. */
export function plusErrorText(cause: unknown): string {
  switch (plusErrorCode(cause)) {
    case 'unreachable': return 'Couldn’t reach Mousse ID. Check your internet connection.'
    case 'bad_url': return 'The Mousse ID address in Advanced isn’t valid.'
    case 'plus_off': return 'Mousse ID isn’t set up on this phone yet.'
    case 'bad_code': return 'That doesn’t look like a sign-in code. Check it and try again.'
    case 'code_rejected': return 'That code didn’t work. Check it and try again.'
    case 'plus_switched': return 'Mousse ID switched to another address meanwhile. Try again.'
    case 'code_dropped': return 'This sign-in can’t take more codes from the browser. Enter the code from the page instead.'
    case 'no_link': return 'This sign-in has ended. Start again.'
    case 'not_linked': return 'This phone isn’t signed in to Mousse ID.'
    case 'clock_skew': return 'This phone’s clock is wrong. Set the correct time, then try again.'
  }
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  return message || 'Something went wrong with Mousse ID.'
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
    if (typeof method !== 'function') throw Object.assign(new Error('Mousse ID isn’t in this version of the app.'), { code: 'UNIMPLEMENTED' })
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
    profile: async (url) => (await need('plusProfile')(url ? { url } : {})) as PlusProfile,
    setProfile: async (change, url) => (await need('plusSetProfile')({ ...change, ...(url ? { url } : {}) })) as PlusProfile,
    uploadAvatar: async (picture, target) => {
      const { url } = (await need('plusUploadAvatar')({ data: await base64Of(picture), type: picture.type, ...(target ? { url: target } : {}) })) as { url: string }
      return url
    },
    avatarDefaults: async () => ((await need('plusAvatarDefaults')()) as { defaults: AvatarDefault[] }).defaults,
    checkUsername: async (username) => (await need('plusCheckUsername')({ username })) as UsernameCheck,
    onAccountChanged: (listener) => listen('accountChanged', listener),
  }
}

/** `blob` as base64, for the plugin bridge. */
async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }
  return btoa(binary)
}

/**
 * `api`'s profile at the Plus URL `url` (another one open fails as `plus_switched`), or null where this build has no
 * profile calls, or Plus has none yet (`profile_unavailable`). Other failures reject.
 */
export async function profileOf(api: PlusApi, url?: string): Promise<PlusProfile | null> {
  if (!api.profile) return null
  try {
    return await api.profile(url)
  } catch (cause) {
    // A Plus with no profiles yet (it answers 404) is the same as an engine without the calls.
    if (!implemented(cause) || plusErrorCode(cause) === 'profile_unavailable') return null
    throw cause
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
