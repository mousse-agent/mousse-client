import { CapacitorHttp } from '@capacitor/core'
import { sha256 } from '../../net/crypto'
import { plusLinked, type MousseNetPluginInterface } from '../../net/engine/contract'
import { pictureUrl } from '../../plus/profile'

/**
 * The picture of the Mousse ID that is signed in, as Groups have it. `mark` says whose it is without telling the Group
 * who that is. Without `picture` (the SHA-256 of its bytes) nobody chose one.
 */
export type MainPicture = { mark: string; picture?: string; url?: string }
/** Both ask Mousse ID at that moment, and fail when it gives no answer. */
export type MousseIdPicture = {
  now(): Promise<MainPicture>
  /** In base64, exactly as Mousse ID has them, so every device of this person puts the same into a Group. */
  bytes(main: MainPicture): Promise<string>
}

/** What a Group takes. */
const MOST_BYTES = 100 * 1024
/** Every picture of a Mousse ID has the SHA-256 of its bytes for an address. */
const ADDRESS = /\/v1\/avatars\/([0-9a-f]{64})\.webp$/
/** The picture Mousse ID shows for who never chose one. It can't say that nobody did. */
const NOT_CHOSEN = 'lilac'
const LOAD_MS = 20_000
const UNREACHABLE = { code: 'unreachable' }

const fingerprint = (bytes: Uint8Array) => Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
/** The same on every device of that Mousse ID. `account`: its ID, in 32 hex digits. */
export const markOf = (account: string) => fingerprint(new TextEncoder().encode('mousse-id-picture:' + account))

export function mousseIdPicture(engine: MousseNetPluginInterface): MousseIdPicture {
  let loaded: { picture: string; data: string } | undefined
  return {
    async now() {
      const status = await engine.plusStatus!()
      if (!plusLinked(status)) throw UNREACHABLE
      const [{ avatarUrl }, { account }, { defaults }] = await Promise.all([
        engine.plusProfile!(status.url ? { url: status.url } : {}), engine.accountStatus!(), engine.plusAvatarDefaults!(),
      ])
      if (!/^[0-9a-f]{32}$/.test(account ?? '')) throw UNREACHABLE
      const mark = markOf(account!)
      if (avatarUrl === null || defaults.some(one => one.id === NOT_CHOSEN && one.url === avatarUrl)) return { mark }
      const url = pictureUrl(avatarUrl, status.url), picture = url && ADDRESS.exec(url)?.[1]
      if (!picture) throw UNREACHABLE
      return { mark, picture, url }
    },
    async bytes({ picture, url }) {
      if (loaded?.picture !== picture) {
        // Not the page's own fetch: Mousse ID gives its pictures to no other site.
        const { status, data } = await CapacitorHttp.get({ url: url!, responseType: 'blob', disableRedirects: true, connectTimeout: LOAD_MS, readTimeout: LOAD_MS })
        const bytes = Uint8Array.from(status === 200 && typeof data === 'string' ? atob(data) : '', letter => letter.charCodeAt(0))
        if (bytes.length > MOST_BYTES || fingerprint(bytes) !== picture) throw UNREACHABLE
        // Android breaks it into lines.
        loaded = { picture: picture!, data: (data as string).replace(/\s/g, '') }
      }
      return loaded!.data
    },
  }
}
