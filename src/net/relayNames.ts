// How the phone names relays. A hosted relay reads "Mousse relay" and its address never shows in the app: not on
// screen, not in copied diagnostics. Only a relay the engine marks as the owner's own (`own`: it came from the
// computer's pairing ticket) shows its address. Any other relay reads "Address hidden": a hosted relay may still be
// addressed by IP, so not being a mousse.work name is never enough to show an address.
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

/** Whether a relay reach is one the computer's owner set up, so its address may show. A hosted name never is. */
function isOwnRelay(reach: EngineReach): boolean {
  return reach.kind === 'relay' && reach.own === true && !isMousseRelayHost(reach.host)
}

/**
 * What the phone shows for one saved reach: a direct or tunnel address as it is, the owner's own relay by its address
 * (relays have no saved name), any other relay only by name.
 */
export function reachText(reach: EngineReach): string {
  if (reach.kind !== 'relay' || isOwnRelay(reach)) return reach.host
  return isMousseRelayHost(reach.host) ? 'Mousse relay' : 'Address hidden'
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * `text` with every address of the relays in `reaches` (with any port) replaced by the relay's name, for anything shown
 * or copied. The owner's own relays keep their address, unless another relay that is not theirs has the same host.
 */
export function withoutRelayAddresses(text: string, reaches: readonly EngineReach[]): string {
  let out = text
  for (const reach of reaches) {
    if (reach.kind !== 'relay' || isOwnRelay(reach)) continue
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

/** Free-form diagnostics can mention a relay absent from the saved reaches. */
export function redactConnectionDiagnostics(text: string, reaches: readonly EngineReach[]): string {
  const visibleHosts = new Set(reaches.filter((reach) => reach.kind !== 'relay' || isOwnRelay(reach)).map((reach) => bareHost(reach.host)))
  const ipv4 = String.raw`(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?`
  const ipv6 = String.raw`(?:[\da-f]{0,4}:){2,}[\da-f:.]*(?:%[\w-]+)?`
  const bracketedIp = String.raw`\[[\da-f.]*:[\da-f:.]+(?:%[\w-]+)?\](?::\d+)?`
  const address = new RegExp(String.raw`(?<![\w.:])(?:${bracketedIp}|${ipv6}|${ipv4})(?![\w:]|\.\w)`, 'gi')
  return withoutRelayAddresses(text, reaches).replace(address, (match) =>
    // A time of day (`8:02:44`) has the look of an IPv6 address and is none: that has eight groups, or a `::`.
    /^\d{1,2}:\d\d:\d\d$/.test(match) || visibleHosts.has(bareHost(match)) ? match : 'Address hidden',
  )
}
