// What the iOS driver reads from Apple's tools, made into plain values. No side effects, so it is tested on any computer.

/** Kinds of element that take typed text. They read as the Android bench's `EditText`, so its screen helpers apply. */
const TYPED = new Set(['textField', 'secureTextField', 'textView', 'searchField'])

/**
 * Everything named on the screen, in reading order, from the driver's `/tree` snapshot: the shape of the Android bench's
 * `readScreen` (`{ name, kind, enabled, x, y }`, the middle of the element in screen points), so that the same steps and
 * screen helpers read both phones. A field's `name` is what is typed in it, and empty while it shows only its placeholder.
 */
export function readTree(tree) {
  const nodes = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    const [left = 0, top = 0, width = 0, height = 0] = Array.isArray(node.frame) ? node.frame.map(Number) : []
    const typed = TYPED.has(node.type)
    const value = typeof node.value === 'string' ? node.value : ''
    const name = typed ? (value && value !== node.placeholder ? value : '') : (node.label || value || node.title || '').trim()
    if ((name || typed) && width > 0 && height > 0 && node.type !== 'application' && node.type !== 'window') {
      nodes.push({
        name,
        kind: typed ? 'EditText' : node.type,
        enabled: node.enabled !== false,
        x: Math.round(left + width / 2),
        y: Math.round(top + height / 2),
        ...(typed ? { label: node.label ?? '', focus: !!node.focus } : {}),
      })
    }
    for (const child of Array.isArray(node.children) ? node.children : []) walk(child)
  }
  walk(tree)
  return nodes
}

/** The field labelled `label` (its accessible name, as `aria-label` gives it), or undefined. */
export const fieldOf = (nodes, label) => nodes.findLast((node) => node.kind === 'EditText' && node.label === label && node.enabled)

/** The newest available iOS runtime in `xcrun simctl list runtimes -j`. */
export function pickRuntime(json) {
  const runtimes = (JSON.parse(json).runtimes ?? []).filter((one) => one.isAvailable && /^iOS\b/.test(one.name ?? '') && one.platform !== 'watchOS')
  runtimes.sort((a, b) => compareVersions(b.version, a.version))
  if (!runtimes.length) throw new Error('No available iOS simulator runtime')
  return runtimes[0].identifier
}

/** An iPhone (not Plus/Max/mini, for a common screen size) from `xcrun simctl list devicetypes -j`, the newest first. */
export function pickDeviceType(json, runtimeJson) {
  const types = JSON.parse(json).devicetypes ?? []
  const allowed = runtimeJson ? new Set(supportedTypes(runtimeJson)) : undefined
  const phones = types.filter((one) => /^iPhone \d+( Pro)?$/.test(one.name) && (!allowed || allowed.has(one.identifier)))
  phones.sort((a, b) => number(b.name) - number(a.name) || a.name.length - b.name.length)
  if (!phones.length) throw new Error('No iPhone simulator type')
  return phones[0].identifier
}

function supportedTypes(runtimeJson) {
  return (JSON.parse(runtimeJson).runtimes ?? []).flatMap((one) => (one.supportedDeviceTypes ?? []).map((type) => type.identifier))
}

const number = (name) => Number(/\d+/.exec(name)?.[0] ?? 0)

export function compareVersions(a = '0', b = '0') {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** The state of the simulator `udid` in `xcrun simctl list devices -j`, or undefined when there is none. */
export function deviceState(json, udid) {
  for (const devices of Object.values(JSON.parse(json).devices ?? {})) {
    const found = devices.find((one) => one.udid === udid)
    if (found) return found.state
  }
  return undefined
}

/** The process ID of the app in `launchctl list` as run inside the simulator, or undefined when it does not run. */
export function appPid(text, bundleId) {
  for (const line of text.split('\n')) {
    const [pid, , label] = line.trim().split(/\s+/)
    if (label?.startsWith(`UIKitApplication:${bundleId}[`) && /^\d+$/.test(pid)) return Number(pid)
  }
  return undefined
}

/**
 * The crash reports of this app since `since` (a Date), from `.ips` files: `{ name, text }` each. An `.ips` file starts
 * with one line of JSON that names the app and the time. One that can't be read is kept: it may be ours.
 */
export function crashReports(files, bundleId, since) {
  return files.filter(({ name, text }) => {
    if (!name.endsWith('.ips')) return false
    let head
    try { head = JSON.parse(text.slice(0, text.indexOf('\n') < 0 ? undefined : text.indexOf('\n'))) } catch { return text.includes(bundleId) }
    if (head.bundleID !== bundleId) return false
    const when = Date.parse(String(head.timestamp ?? '').replace(/^(\S+) (\S+) ([+-]\d{4})$/, '$1T$2$3'))
    return !Number.isFinite(when) || when >= since.getTime()
  })
}

/**
 * The TCP peers `host:port` of open connections in `lsof -nP -a -p PID -iTCP -sTCP:ESTABLISHED` output. The joint check
 * uses it to see that the phone reaches its computer only through the fault proxy.
 */
export function tcpPeers(text) {
  const peers = []
  for (const line of text.split('\n')) {
    const match = /\s(\S+?):(\d+)->(\S+?):(\d+)\s+\(ESTABLISHED\)/.exec(line)
    if (match) peers.push({ host: match[3].replace(/^\[|\]$/g, ''), port: Number(match[4]) })
  }
  return peers
}
