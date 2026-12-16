// How the phone names relays. A relay's address never shows in the app: not on screen, not in copied diagnostics.
// A hosted relay reads "Mousse relay". The phone cannot tell any other relay from a hosted one that is still
// addressed by IP (their routes look the same), so no relay address is shown at all.
import type { EngineReach } from './engine/contract'

/** Mousse's hosted relays are named under this domain. */
const HOSTED_RELAY_DOMAIN = 'mousse.work'

/** The host of `host:port`, `[v6]:port`, a bare IPv6 or a name, lower-cased, without brackets or a trailing dot. */
function bareHost(host: string): string {
  const text = host.trim().toLowerCase()
  if (text.startsWith('[')) {
    const end = text.indexOf(']')
    return end > 0 ? text.slice(1, end) : text.slice(1)
  }
  const colon = text.indexOf(':')
  // One colon is `host:port`; more is a bare IPv6 with no port.
  const name = colon > 0 && colon === text.lastIndexOf(':') ? text.slice(0, colon) : text
  return name.replace(/\.$/, '')
}

/** Whether `host` (as a reach gives it) is one of Mousse's hosted relays. */
export function isMousseRelayHost(host: string): boolean {
  const name = bareHost(host)
  return name === HOSTED_RELAY_DOMAIN || name.endsWith(`.${HOSTED_RELAY_DOMAIN}`)
}

/** What the phone shows for one saved reach: a direct or tunnel address as it is, a relay only by name. */
export function reachText(reach: EngineReach): string {
  if (reach.kind !== 'relay') return reach.host
  return isMousseRelayHost(reach.host) ? 'Mousse relay' : 'Address hidden'
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `text` with every address of the relays in `reaches` (with any port) replaced by the relay's name, for anything shown or copied. */
export function withoutRelayAddresses(text: string, reaches: readonly EngineReach[]): string {
  let out = text
  for (const reach of reaches) {
    if (reach.kind !== 'relay') continue
    const bare = bareHost(reach.host)
    if (bare.length < 2) continue
    const name = isMousseRelayHost(reach.host) ? 'Mousse relay' : 'relay'
    const host = escape(bare)
    // Whole addresses only, with any port: `10.0.0.2` leaves `10.0.0.25` alone. An IPv6 address takes a port only
    // after its closing bracket and never ends before another colon (`2001:db8::5` leaves `2001:db8::5:6` alone); a
    // name may keep its trailing dot (`relay.example.net.:443`).
    const pattern = bare.includes(':')
      ? `(?<![\\w.:-])\\[${host}\\](?::\\d{1,5})?(?![\\w.-])|(?<![\\w.:[])${host}(?![\\w.:\\]])`
      : `(?<![\\w.:-])${host}\\.?(?::\\d{1,5})?(?![\\w.-])`
    const address = new RegExp(pattern, 'gi')
    out = out.replace(address, name)
  }
  return out
}
