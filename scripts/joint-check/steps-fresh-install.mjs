// A fresh phone joins a Group on a private Spaces server, from a Join link, with nothing placed by the bench (#502).
// The app opens its local profile only when asked (`prepare()`). The calls, in order:
//   groups.join.preview {locator}    -> { kind, host, fingerprint, expires, trust: 'known' | 'new' | 'changed' }, offline
//   groups.server.review {locator}   -> { candidateId, host, fingerprint, network: 'public' | 'private', expires }:
//                                       contacts the server, saves nothing
//   groups.server.trust {operationId, candidateId, fingerprint} -> { state: 'trusted' }: after the person's yes and the
//                                       phone's own system check
//   groups.join                      -> with a press of its own, never by itself
// Every scenario starts from a clean app and ends with what the server holds and what the phone kept. No scenario may
// run in a world that placed a profile on the phone (`provision`).
//
// The world, beyond what steps.mjs names (see "What the bench must provide" in the report of #502):
//   phone.clearData()          the app with no data at all, as just installed
//   phone.openUrl(url)         opens a link as another app would (Android: an ACTION_VIEW intent; iOS: simctl openurl)
//   phone.kept()               what the app keeps, read from the phone itself, never from the bench:
//                              { profile: bool, trusted: [{ host, fingerprint }], benchPlaced: bool }
//   phone.confirmation         'pin' where the steps can refuse the system check (see steps.mjs, confirmationLine)
//   fresh.link({ kind, group, fingerprint, expired })
//                              a link made by the Group's owner: kind 'join' or 'device' (the owner's own phone);
//                              group 'second' for another Group on the same server; fingerprint 'wrong' names another
//                              server's; expired gives one that ran out already
//   fresh.host                 the server's host as the phone shows it
//   fresh.fingerprint()        the real server's fingerprint now
//   fresh.joinRequests({ group })  join requests the server holds for that Group, from any device
//   fresh.approve({ kind })    the Group's owner lets the phone in ('join'), or the owner adds it from their own device
//                              ('device')
//   fresh.devices()            how many devices the owner's member has in the Group, read from the server
//   fresh.impostor({ key, cert })  puts another server behind the phone's server address (behind links.server):
//                              key 'other' signs with another server key, cert 'other' shows another certificate pin;
//                              resolves to { contacts(): requests it was sent beyond the TLS handshake, stop() }
//   fresh.rotateKey()          the real server comes back at the same address with another key
//   fresh.reads()              how many message reads by the phone's device the server has served so far
//   fresh.reviewTtlMs          how long a review stays good
//   server.messages({ groupId, channelId })  [{ text, by }] in the channel, read from the server
// No import of steps.mjs: it is to import this file (see SHARED), and a cycle would leave one side undefined at load.
import { fill } from './words.mjs'
import { shown, sleep, StepFailed, timing, until } from './step-tools.mjs'

/** Marks words the screens don't have yet. A scenario that uses one is never offered, and a test fails while one is left. */
export const PLACEHOLDER = 'PLACEHOLDER: '

/**
 * What the phone says while it joins, word for word as the app has it, each with the file it comes from; a test checks
 * that it is still there. `{host}` and `{group}` are filled in. Words not on the screens yet start with PLACEHOLDER.
 */
export const FRESH_WORDS = {
  // The trust screen: src/ui/groups/TrustServer.tsx.
  unknownServer: { text: 'This phone doesn’t know this server yet', from: 'src/ui/groups/TrustServer.tsx' },
  checkServer: { text: 'Check this server', from: 'src/ui/groups/TrustServer.tsx' },
  trustQuestion: { text: 'Compare it with what the person who runs the server gives you.', from: 'src/ui/groups/TrustServer.tsx' },
  trust: { text: 'Trust this server', from: 'src/ui/groups/TrustServer.tsx' },
  notNow: { text: 'Cancel', from: 'src/ui/groups/TrustServer.tsx' },
  trustNotConfirmed: { text: 'This server was not trusted. Nothing changed.', from: 'src/ui/groups/TrustServer.tsx' },
  serverMismatch: { text: 'This server isn’t the one this phone knows under that address. Nothing was sent.', from: 'src/ui/groups/TrustServer.tsx' },
  trustFailed: { text: 'This server could not prove that it is the one in the link. Nothing was sent.', from: 'src/ui/groups/TrustServer.tsx' },
  blockedAddress: { text: 'This phone doesn’t connect to that address. Nothing was sent.', from: 'src/ui/groups/TrustServer.tsx' },
  reviewExpired: { text: 'The check ran out. Check the server again.', from: 'src/ui/groups/TrustServer.tsx' },
  linkExpired: { text: 'This link has expired. Ask for a new one.', from: 'src/ui/groups/TrustServer.tsx' },
  serverAway: { text: 'Could not reach that server. Try again.', from: 'src/ui/groups/TrustServer.tsx' },
  // Joining: src/ui/groups/JoinGroupSheet.tsx.
  joinOn: { text: 'Join a Group on', from: 'src/ui/groups/JoinGroupSheet.tsx' },
  nameField: { text: 'Your name in this Group', from: 'src/ui/groups/JoinGroupSheet.tsx' },
  askToJoin: { text: 'Ask to join', from: 'src/ui/groups/JoinGroupSheet.tsx' },
  waitingApproval: { text: 'Your request is waiting for an admin. Check that they see the same code:', from: 'src/ui/groups/JoinGroupSheet.tsx' },
  expiredInvite: { text: 'This invite has expired. Ask for a new link.', from: 'src/ui/groups/JoinGroupSheet.tsx' },
  joinTrustFailed: { text: 'This phone doesn’t know this server, or its identity changed. Nothing was sent.', from: 'src/ui/groups/JoinGroupSheet.tsx' },
  // The owner's own phone: src/ui/groups/AddThisPhone.tsx.
  addThisPhoneOn: { text: 'Add this phone to your Group on', from: 'src/ui/groups/AddThisPhone.tsx' },
  addThisPhone: { text: 'Add this phone', from: 'src/ui/groups/AddThisPhone.tsx' },
  // Losing access: a refused read (ChannelScreen.tsx, GroupSheet.tsx) and a refused Group (problems.ts, shown after the
  // Group's name and "can’t be opened right now." in ChannelScreen.tsx and GroupSheet.tsx).
  lostAccess: { text: 'You no longer have access.', from: 'src/ui/groups/ChannelScreen.tsx' },
  lostChannel: { text: 'You no longer have access to this channel.', from: 'src/ui/groups/ChannelScreen.tsx' },
  groupRefused: { text: '{group} can’t be opened right now. This device is no longer allowed in this Group.', from: 'src/ui/groups/problems.ts',
    inSource: 'This device is no longer allowed in this Group.' },
  deviceWaiting: { text: 'On your computer, open the Group’s settings and find Your devices. Press Add only if it shows this code:', from: 'src/ui/groups/AddThisPhone.tsx' },
}

/**
 * Parts of what the phone says, for words that may change soon: any one of them on a node says that access is gone.
 * Each names the file it is in; a test checks it is still there.
 */
export const ACCESS_GONE = [
  { part: 'no longer have access', from: 'src/ui/groups/ChannelScreen.tsx' },
  { part: 'no longer allowed', from: 'src/ui/groups/problems.ts' },
  // The short form on a Group's row in the list: "Group info for {group}, not reachable right now: Not allowed".
  { part: ': Not allowed', from: 'src/ui/groups/GroupsTree.tsx', inSource: "access_denied: 'Not allowed'", sourceFrom: 'src/ui/groups/problems.ts' },
]
const accessGone = (name) => ACCESS_GONE.some(({ part }) => name.includes(part))
/** A Group's row in the list: its info button, "Group info for {group}" (GroupsTree.tsx), with or without a problem. */
const rowOf = (group) => (name) => name === `Group info for ${group}` || name.startsWith(`Group info for ${group},`)

const placeholders = (keys) => keys.filter((key) => FRESH_WORDS[key]?.text.startsWith(PLACEHOLDER))
/** Every key of FRESH_WORDS still waiting for its words. */
export const placeholdersLeft = () => placeholders(Object.keys(FRESH_WORDS))

/** The words of `key`, filled in for this world. Never a placeholder: that would let a step pass on words nobody shows. */
export function freshSay(world, key) {
  const entry = FRESH_WORDS[key]
  if (!entry) throw new StepFailed(`no words "${key}"`)
  if (entry.text.startsWith(PLACEHOLDER)) throw new StepFailed(`the words "${key}" are not on the screens yet`)
  return fill(entry.text, { host: world.fresh?.host ?? '', group: world.place?.group ?? '' })
}

const memo = (world) => (world.memo ??= new Map())
/** Back to the list of Groups, where there is one to go back to; a list without the row is fine. */
async function toList(world) {
  const { short, every } = timing(world)
  await until('the phone shows the list of Groups', short, async () => {
    const screen = await world.phone.screen()
    if (shown(screen, 'Join a Group') || screen.some((node) => node.name.startsWith('Group info for '))) return true
    const next = shown(screen, 'Back') ?? shown(screen, 'Open Groups')
    if (next) await world.phone.touch(next)
    else return true
  }, every)
}
const fresh = (world) => world.fresh ?? (() => { throw new StepFailed('this world has no fresh-install side (world.fresh)') })()
const anyOf = (world, words) => [].concat(words).map((key) => freshSay(world, key))

/** A count read again after `settle` must still be the same: a late write is caught too. */
async function holds(world, what, read, test) {
  const { long, settle, every } = timing(world)
  let seen
  await until(what, long, async () => test((seen = await read())) || undefined, every)
    .catch((error) => { throw new StepFailed(`${error.message}; last seen ${JSON.stringify(seen)}`) })
  await sleep(settle)
  const after = await read()
  if (!test(after)) throw new StepFailed(`${what}, then ${JSON.stringify(after)}`)
}

export const FRESH_ACTIONS = {
  /** The app as just installed. Refused in a world that placed a profile: nothing here may start from one. */
  async 'fresh.clean-app'(world) {
    if (world.provision) throw new StepFailed('this world placed a profile on the phone (provision); a fresh install may not have one')
    await world.phone.clearData()
    const kept = await world.phone.kept()
    if (kept.profile || kept.trusted.length || kept.benchPlaced) throw new StepFailed(`the clean app still keeps ${JSON.stringify(kept)}`)
    memo(world).set('fingerprint', await fresh(world).fingerprint())
    memo(world).set('devices', await fresh(world).devices())
    memo(world).set('reads', await fresh(world).reads())
  },
  /** Opens a link the Group's owner made, as another app would. */
  async 'fresh.open-link'(world, { kind = 'join', group, fingerprint, expired } = {}) {
    const url = await fresh(world).link({ kind, group, fingerprint, expired })
    await world.phone.openUrl(url)
  },
  /** The phone shows these words (a key of FRESH_WORDS, or several: any of them). */
  async 'fresh.sees'(world, { words, ms }) {
    const wanted = anyOf(world, words)
    const { long, every } = timing(world)
    await until(`the phone says "${wanted.join('" or "')}"`, ms ?? long, async () => (await world.phone.screen()).some((node) => wanted.includes(node.name)) || undefined, every)
  },
  /** The phone shows the Group's name: the link led to it. */
  async 'fresh.sees-group'(world, { group = world.place.group } = {}) {
    const { long, every } = timing(world)
    await until(`the phone names the Group ${group}`, long, async () => (await world.phone.screen()).some((node) => node.name === group || node.name.startsWith(group + ',')) || undefined, every)
  },
  /** Presses the enabled button with these words; one that isn't offered is a failure, never a pass. */
  async 'fresh.press'(world, { words }) {
    const text = freshSay(world, words)
    const { short, every } = timing(world)
    const button = await until(`the phone offers "${text}"`, short, async () => shown(await world.phone.screen(), text), every)
    await world.phone.touch(button)
  },
  /** None of these words shows, for the whole of `settle`. */
  async 'fresh.not-offered'(world, { words }) {
    const unwanted = anyOf(world, words)
    const { settle, every } = timing(world)
    const end = Date.now() + settle
    while (Date.now() < end) {
      const found = (await world.phone.screen()).find((node) => unwanted.includes(node.name))
      if (found) throw new StepFailed(`the phone shows "${found.name}"`)
      await sleep(every)
    }
  },
  /** From wherever the app is, to the place's channel. */
  async 'fresh.open-channel'(world) {
    const { phone, place } = world
    const { short, every } = timing(world)
    await until(`#${place.channel} of ${place.group} opens on the phone`, short, async () => {
      const screen = await phone.screen()
      if (screen.some((node) => node.name === `#${place.channel}`) && shown(screen, (name) => name.startsWith('Message'))) return true
      const next = shown(screen, `Open #${place.channel}`) ?? shown(screen, `Expand ${place.group}`) ?? shown(screen, 'Open Groups') ?? shown(screen, 'Back')
      if (next) await phone.touch(next)
    }, every)
  },
  /** Types into the field with these words as its label. */
  'fresh.type'(world, { field, text }) {
    return world.phone.typeInto(freshSay(world, field), fill(text, { me: world.place.me }))
  },
  'fresh.approve': async (world, { kind = 'join' } = {}) => fresh(world).approve({ kind }),
  /** The owner removes the phone's person in the desktop (People & requests), or the phone itself in Your devices. */
  'fresh.remove-member': async (world) => fresh(world).removeMember(world.place.me),
  'fresh.remove-device': async (world) => fresh(world).removeDevice(),
  /** The phone alone loses or gets back its network (airplane mode), so the owner's desktop stays connected. */
  'fresh.phone-offline': async (world) => world.phone.setAirplane(true),
  'fresh.phone-online': async (world) => world.phone.setAirplane(false),
  /** Writes in the channel where the message box takes words; with none offered, nothing waits to be sent. */
  async 'fresh.write-if-offered'(world, { text }) {
    const box = (await world.phone.screen()).find((node) => node.enabled && /EditText|TextField/i.test(node.kind ?? ''))
    if (box) await world.phone.write(text)
    memo(world).set('wrote', !!box)
  },
  /** These words are on no node of the screen, for the whole of `settle`: what the phone read is gone from it. */
  async 'fresh.text-gone'(world, { text }) {
    const { long, settle, every } = timing(world)
    await until(`"${text}" leaves the phone`, long, async () => !(await world.phone.screen()).some((node) => node.name.includes(text)) || undefined, every)
    const end = Date.now() + settle
    while (Date.now() < end) {
      if ((await world.phone.screen()).some((node) => node.name.includes(text))) throw new StepFailed(`"${text}" came back on the phone`)
      await sleep(every)
    }
  },
  /** From wherever the app is, back to the list of Groups, and it stays there. */
  async 'fresh.open-list'(world) {
    const { phone, place } = world
    const { short, every } = timing(world)
    await until(`the list of Groups shows ${place.group}`, short, async () => {
      const screen = await phone.screen()
      if (screen.some((node) => rowOf(place.group)(node.name))) return true
      const next = shown(screen, 'Back') ?? shown(screen, 'Open Groups')
      if (next) await phone.touch(next)
    }, every)
  },
  /**
   * Taps the Group's old row to its channel, then watches until the phone says access is gone. Never fails on what it
   * shows before that; it records whether `text` was on screen meanwhile, and for how long (`world.observations`).
   */
  async 'fresh.tap-old-row'(world, { text }) {
    const { phone, place } = world
    const { short, long, every } = timing(world)
    await until(`the phone opens #${place.channel} from the old row`, short, async () => {
      const screen = await phone.screen()
      const open = shown(screen, `Open #${place.channel}`)
      if (open) return phone.touch(open).then(() => true)
      const expand = shown(screen, `Expand ${place.group}`)
      if (expand) await phone.touch(expand)
    }, every)
    const tapped = Date.now()
    let first, last
    await until('the phone says access is gone', long, async () => {
      const names = (await phone.screen()).map((node) => node.name)
      if (names.some((name) => name.includes(text))) { first ??= Date.now() - tapped; last = Date.now() - tapped }
      return names.some(accessGone) || undefined
    }, every)
    const seen = { what: `"${text}" on screen between the tap and the refusal`, seen: first !== undefined, fromMs: first, toMs: last, refusedAfterMs: Date.now() - tapped }
    ;(world.observations ??= []).push(seen)
    return seen
  },
  /** Taps the Group's row to its channel, from the list. */
  async 'fresh.open-row'(world) {
    const { phone, place } = world
    const { short, every } = timing(world)
    await until(`the phone opens #${place.channel} from its row`, short, async () => {
      const screen = await phone.screen()
      const open = shown(screen, `Open #${place.channel}`)
      if (open) return phone.touch(open).then(() => true)
      const expand = shown(screen, `Expand ${place.group}`)
      if (expand) await phone.touch(expand)
    }, every)
  },
  /** The Group's row is gone from the list, or says access is gone, for the whole of `settle`. */
  async 'fresh.row-gone-or-refused'(world) {
    const { place } = world
    const { long, settle, every } = timing(world)
    const fine = async () => {
      const rows = (await world.phone.screen()).filter((node) => rowOf(place.group)(node.name))
      return rows.every((node) => accessGone(node.name))
    }
    await toList(world)
    await until(`the row of ${place.group} is gone or says access is gone`, long, async () => (await fine()) || undefined, every)
    const end = Date.now() + settle
    while (Date.now() < end) {
      if (!(await fine())) throw new StepFailed(`the row of ${place.group} came back without saying access is gone`)
      await sleep(every)
    }
  },
  /** These words stay on screen for the whole of `settle`: what was saved is kept. */
  async 'fresh.text-kept'(world, { text }) {
    const { long, settle, every } = timing(world)
    await until(`the phone shows "${text}"`, long, async () => (await world.phone.screen()).some((node) => node.name.includes(text)) || undefined, every)
    const end = Date.now() + settle
    while (Date.now() < end) {
      if (!(await world.phone.screen()).some((node) => node.name.includes(text))) throw new StepFailed(`"${text}" left the phone`)
      if ((await world.phone.screen()).some((node) => accessGone(node.name))) throw new StepFailed('the phone says access is gone, though nobody was removed')
      await sleep(every)
    }
  },
  /** No message box takes words, for the whole of `settle`: the phone offers no way to send. */
  async 'fresh.no-message-box'(world) {
    const { settle, every } = timing(world)
    const end = Date.now() + settle
    while (Date.now() < end) {
      const box = (await world.phone.screen()).find((node) => node.enabled && /EditText|TextField/i.test(node.kind ?? ''))
      if (box) throw new StepFailed(`the phone still offers a message box ("${box.name}")`)
      await sleep(every)
    }
  },
  /** Another server behind the phone's server address, for the rest of the scenario. */
  async 'fresh.impostor'(world, { key = 'same', cert = 'same' }) {
    memo(world).set('impostor', await fresh(world).impostor({ key, cert }))
  },
  'fresh.rotate-key': async (world) => fresh(world).rotateKey(),
  /** Waits out the review, and a little more. */
  'fresh.wait-review': async (world) => sleep(fresh(world).reviewTtlMs + 5000),

  // The truth: the server, the server behind the address, and what the phone itself kept.
  /** The server holds `count` join requests for the Group (`group: 'second'` for the other one). */
  'server.join-requests': (world, { count, group }) =>
    holds(world, `the server holds ${count} join request(s)`, () => fresh(world).joinRequests({ group }), (held) => held === count),
  /** The owner's member has `added` more devices in the Group than when the scenario began. */
  'server.devices': (world, { added }) =>
    holds(world, `the owner has ${added} more device(s)`, async () => (await fresh(world).devices()) - memo(world).get('devices'), (more) => more === added),
  /** The server served the phone's device `count` message reads since the scenario began. */
  'server.reads': (world, { count }) =>
    holds(world, `the server served the phone ${count} more read(s)`, async () => (await fresh(world).reads()) - memo(world).get('reads'), (more) => more === count),
  /** The channel holds exactly these messages from the phone's person (`by: 'owner'` for the owner's own phone), once each. */
  'server.messages': (world, { texts, by }) =>
    holds(world, `the server holds ${JSON.stringify(texts)} from the phone`,
      async () => (await world.server.messages({ groupId: world.place.groupId, channelId: world.place.channelId })).filter((one) => one.by === (by === 'owner' ? world.place.owner : world.place.me)).map((one) => one.text),
      (held) => JSON.stringify(held) === JSON.stringify(texts)),
  /** The server lists the phone's person as a member of the Group, or not, and still does after `settle`. */
  'server.member': (world, { present }) =>
    holds(world, `the server ${present ? 'lists' : 'no longer lists'} ${world.place.me} in the Group`, () => fresh(world).memberPresent(world.place.me), (listed) => listed === present),
  /** The owner's other device (the desktop) still reads the Group. */
  'owner.keeps-access': (world) =>
    holds(world, "the owner's other device still reads the Group", () => fresh(world).ownerReads(), (reads) => reads === true),
  /** The other server was sent nothing beyond the handshake: no review it could keep, no join. */
  'impostor.contacts': (world, { count }) => {
    const impostor = memo(world).get('impostor') ?? (() => { throw new StepFailed('no impostor in this scenario') })()
    return holds(world, `the other server was sent ${count} request(s)`, () => impostor.contacts(), (sent) => sent === count)
  },
  /**
   * What the phone kept: a profile or none, how many trusted servers, each whole (the host and the fingerprint the
   * scenario began with), never half, and nothing placed by the bench. `trusted: 'none-or-whole'` takes either.
   */
  'phone.kept': (world, { profile, trusted }) => holds(world, `the phone keeps ${JSON.stringify({ profile, trusted })}`, () => world.phone.kept(), (kept) => {
    if (kept.benchPlaced) return false
    if (profile !== undefined && kept.profile !== profile) return false
    const first = memo(world).get('fingerprint')
    if (!kept.trusted.every((one) => one.host === fresh(world).host && one.fingerprint === first)) return false
    if (trusted === 'none-or-whole') return kept.trusted.length <= 1
    return kept.trusted.length === trusted
  }),
}

/** The truth a fresh-install scenario ends on. */
export const FRESH_TRUTH = new Set(['server.join-requests', 'server.devices', 'server.reads', 'server.messages', 'server.member', 'owner.keeps-access', 'impostor.contacts', 'phone.kept'])

/** The actions of steps.mjs (ACTIONS) these scenarios use as they are; the test checks that each is there. */
export const SHARED = ['phone.write', 'phone.says-once', 'phone.restart', 'phone.kill', 'phone.open', 'phone.system-check', 'phone.retry-if-offered',
  'link.hold', 'link.drop', 'link.release', 'link.cut', 'link.refuse', 'link.allow']
const KNOWN = new Set([...SHARED, ...Object.keys(FRESH_ACTIONS)])

const server = { via: 'server' }
const begin = (link = {}) => [['fresh.clean-app'], ['fresh.open-link', link]]
const review = [['fresh.sees', { words: 'unknownServer' }], ['fresh.press', { words: 'checkServer' }], ['fresh.sees', { words: 'trustQuestion' }], ['server.join-requests', { count: 0 }]]
const trust = [['fresh.press', { words: 'trust' }], ['phone.system-check', { yes: true }]]
const join = [['fresh.sees', { words: 'joinOn' }], ['server.join-requests', { count: 0 }], ['fresh.type', { field: 'nameField', text: '{me}' }],
  ['fresh.press', { words: 'askToJoin' }], ['fresh.sees', { words: 'waitingApproval' }], ['server.join-requests', { count: 1 }]]
const joined = [...begin(), ...review, ...trust, ...join, ['fresh.approve'], ['fresh.sees-group']]
const nothingKept = [['server.join-requests', { count: 0 }], ['phone.kept', { profile: false, trusted: 0 }]]

/** Each: `name`, what it shows (`about`), `needs` beyond the basics, `steps` as `[action, args]`. */
export const FRESH_SCENARIOS = [
  {
    name: 'fresh-join', about: 'A clean app opens a Join link, checks the server, trusts it with the PIN, joins, is let in, reads and sends one message, and still has it all after a restart.',
    needs: ['pin'],
    steps: [...joined, ['fresh.open-channel'], ['phone.write', { text: 'Hello from a new phone' }], ['phone.says-once', { text: 'Hello from a new phone' }],
      ['phone.restart'], ['fresh.open-channel'], ['phone.says-once', { text: 'Hello from a new phone' }],
      ['server.messages', { texts: ['Hello from a new phone'] }], ['server.join-requests', { count: 0 }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-declined', about: 'The person says no at the question, then yes but the phone\'s own check is refused: nothing kept, no request on the server, and the same link asks again.',
    needs: ['pin'],
    steps: [...begin(), ...review, ['fresh.press', { words: 'notNow' }], ['phone.kept', { profile: false, trusted: 0 }],
      ['fresh.open-link'], ...review, ['fresh.press', { words: 'trust' }], ['phone.system-check', { yes: false }], ['fresh.sees', { words: 'trustNotConfirmed' }],
      ['phone.kept', { profile: false, trusted: 0 }], ['fresh.open-link'], ['fresh.sees', { words: 'checkServer' }], ['fresh.not-offered', { words: 'askToJoin' }], ...nothingKept],
  },
  {
    name: 'fresh-other-key', about: 'Another server key behind the same address: refused at the check, and nothing kept. (What that server was sent is fresh-other-key-sent-nothing.)',
    needs: ['impostor'],
    steps: [['fresh.impostor', { key: 'other' }], ...begin(), ['fresh.press', { words: 'checkServer' }], ['fresh.sees', { words: ['serverMismatch', 'trustFailed'] }],
      ['fresh.not-offered', { words: ['trust', 'askToJoin'] }], ...nothingKept],
  },
  {
    name: 'fresh-other-key-sent-nothing', about: 'Split from fresh-other-key, for its one check the bench can\'t make yet: the other server was sent nothing beyond the handshake.',
    needs: ['impostor'],
    steps: [['fresh.impostor', { key: 'other' }], ...begin(), ['fresh.press', { words: 'checkServer' }], ['fresh.sees', { words: ['serverMismatch', 'trustFailed'] }],
      ['impostor.contacts', { count: 0 }], ...nothingKept],
  },
  {
    name: 'fresh-other-cert', about: 'Another certificate pin behind the same address: refused, nothing kept.',
    needs: ['impostor'],
    steps: [['fresh.impostor', { cert: 'other' }], ...begin(), ['fresh.press', { words: 'checkServer' }], ['fresh.sees', { words: ['serverMismatch', 'trustFailed'] }],
      ['fresh.not-offered', { words: ['trust', 'askToJoin'] }], ...nothingKept],
  },
  {
    name: 'fresh-wrong-fingerprint', about: 'The right server, with a link that names another fingerprint: refused, nothing kept.',
    steps: [...begin({ fingerprint: 'wrong' }), ['fresh.press', { words: 'checkServer' }], ['fresh.sees', { words: ['serverMismatch', 'trustFailed'] }],
      ['fresh.not-offered', { words: ['trust', 'askToJoin'] }], ...nothingKept],
  },
  {
    name: 'fresh-key-changed', about: 'Trusted and joined, then the server comes back with another key: no new question, and the old trust stays. (That no message is read is fresh-key-changed-no-reads.)',
    needs: ['pin'],
    steps: [...joined, ['fresh.rotate-key'], ['phone.restart'], ['fresh.not-offered', { words: ['trustQuestion', 'trust', 'checkServer'] }],
      ['fresh.open-link'], ['fresh.sees', { words: ['serverMismatch', 'joinTrustFailed'] }], ['fresh.not-offered', { words: ['trustQuestion', 'trust', 'checkServer'] }],
      ['server.join-requests', { count: 0 }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-key-changed-no-reads', about: 'Split from fresh-key-changed, for its one check the bench can\'t make yet: after the key changed the server served the phone no read.',
    needs: ['pin'],
    steps: [...joined, ['fresh.rotate-key'], ['phone.restart'], ['fresh.open-link'], ['fresh.sees', { words: ['serverMismatch', 'joinTrustFailed'] }],
      ['server.reads', { count: 0 }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-server-away', about: 'The server can\'t be reached at the check: the phone says so, keeps nothing, and checks again once it is back.',
    steps: [...begin(), ['link.refuse', server], ['link.cut', server], ['fresh.press', { words: 'checkServer' }], ['fresh.sees', { words: 'serverAway' }],
      ['fresh.not-offered', { words: 'trust' }], ['link.allow', server], ['fresh.press', { words: 'checkServer' }], ['fresh.sees', { words: 'trustQuestion' }],
      ['fresh.press', { words: 'notNow' }], ...nothingKept],
  },
  {
    name: 'fresh-link-expired', about: 'A link that ran out: said so from the link alone, with nothing to check or join.',
    steps: [...begin({ expired: true }), ['fresh.sees', { words: ['expiredInvite', 'linkExpired'] }], ['fresh.not-offered', { words: ['checkServer', 'trust', 'askToJoin'] }], ...nothingKept],
  },
  {
    name: 'fresh-review-expired', about: 'The check ran out before the yes: nothing is trusted, and the same link checks again.',
    slow: true, needs: ['pin'],
    steps: [...begin(), ...review, ['fresh.wait-review'], ['fresh.press', { words: 'trust', then: 'ran-out' }], ['fresh.sees', { words: 'reviewExpired' }],
      ['phone.kept', { profile: false, trusted: 0 }], ['fresh.open-link'], ['fresh.sees', { words: 'checkServer' }], ...nothingKept],
  },
  {
    name: 'fresh-killed-at-check', about: 'The app is killed while its own system check shows, before trust: not trusted, and the link asks again.',
    needs: ['pin'],
    steps: [...begin(), ...review, ['fresh.press', { words: 'trust', then: 'kill' }], ['phone.kill'], ['phone.open'], ['phone.kept', { profile: false, trusted: 0 }],
      ['fresh.open-link'], ['fresh.sees', { words: 'checkServer' }], ['fresh.not-offered', { words: 'askToJoin' }], ...nothingKept],
  },
  {
    name: 'fresh-trust-answer-lost', about: 'The answer to trust is lost and the app killed just after it: not trusted or wholly trusted, never half, and no join by itself.',
    needs: ['pin'],
    steps: [...begin(), ...review, ['link.hold', { ...server, direction: 'down' }], ['fresh.press', { words: 'trust' }], ['phone.system-check', { yes: true }],
      ['phone.kill'], ['link.drop', { ...server, direction: 'down' }], ['link.cut', server], ['link.release', { ...server, direction: 'down' }],
      ['phone.open'], ['phone.kept', { trusted: 'none-or-whole' }], ['fresh.open-link'], ['fresh.sees', { words: ['unknownServer', 'joinOn'] }],
      ['server.join-requests', { count: 0 }], ['phone.kept', { trusted: 'none-or-whole' }]],
  },
  {
    name: 'fresh-killed-before-join', about: 'Trusted, then the app is killed before Ask to join: still trusted, no question again, and no join until it is pressed.',
    needs: ['pin'],
    steps: [...begin(), ...review, ...trust, ['phone.kill'], ['phone.open'], ['phone.kept', { trusted: 1 }], ['fresh.open-link'], ['fresh.not-offered', { words: ['unknownServer', 'checkServer', 'trustQuestion'] }],
      ...join, ['server.join-requests', { count: 1 }], ['phone.kept', { trusted: 1 }]],
  },
  {
    name: 'fresh-second-link', about: 'A link to another Group on a server already trusted: no question, straight to its name.',
    needs: ['pin'],
    steps: [...joined, ['fresh.open-link', { group: 'second' }], ['fresh.sees', { words: 'joinOn' }], ['fresh.not-offered', { words: ['unknownServer', 'checkServer', 'trustQuestion', 'trust'] }],
      ['server.join-requests', { count: 0, group: 'second' }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-own-device', about: 'The owner\'s device link, from a clean app: checked, trusted, added from the owner\'s other device, one more device on the server.',
    needs: ['pin'],
    steps: [...begin({ kind: 'device' }), ...review, ...trust, ['fresh.sees', { words: 'addThisPhoneOn' }], ['fresh.press', { words: 'addThisPhone' }], ['fresh.sees', { words: 'deviceWaiting' }], ['server.devices', { added: 0 }],
      ['fresh.approve', { kind: 'device' }], ['fresh.sees-group'],
      ['server.devices', { added: 1 }], ['server.join-requests', { count: 0 }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-removed', about: 'A fresh phone joins; the owner removes that person in the desktop. The open phone loses the Group\'s content and can\'t send, also after a restart, and the server holds nothing sent after the removal.',
    needs: ['pin'],
    steps: [...joined, ['fresh.open-channel'], ['phone.write', { text: 'Before the removal' }], ['phone.says-once', { text: 'Before the removal' }],
      ['fresh.remove-member'], ['server.member', { present: false }],
      ['fresh.sees', { words: ['groupRefused', 'lostAccess', 'lostChannel'] }], ['fresh.text-gone', { text: 'Before the removal' }], ['fresh.no-message-box'],
      ['phone.restart'], ['fresh.text-gone', { text: 'Before the removal' }], ['fresh.no-message-box'],
      ['server.messages', { texts: ['Before the removal'] }], ['server.member', { present: false }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-device-removed', about: 'The owner adds a fresh phone as their device, then removes it in Your devices: the phone loses the Group, and the owner\'s other device keeps it.',
    needs: ['pin'],
    steps: [...begin({ kind: 'device' }), ...review, ...trust, ['fresh.sees', { words: 'addThisPhoneOn' }], ['fresh.press', { words: 'addThisPhone' }], ['fresh.sees', { words: 'deviceWaiting' }],
      ['fresh.approve', { kind: 'device' }], ['fresh.sees-group'], ['server.devices', { added: 1 }],
      ['fresh.open-channel'], ['phone.write', { text: 'From the added phone' }], ['phone.says-once', { text: 'From the added phone' }],
      ['fresh.remove-device'], ['server.devices', { added: 0 }],
      ['fresh.sees', { words: ['groupRefused', 'lostAccess', 'lostChannel'] }], ['fresh.text-gone', { text: 'From the added phone' }], ['fresh.no-message-box'],
      ['server.devices', { added: 0 }], ['server.messages', { texts: ['From the added phone'], by: 'owner' }], ['owner.keeps-access'], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-removed-while-away', about: 'Removed while the phone has no network: back online it shows no stale content as current, and sends nothing that waited (where its box took words while away).',
    needs: ['pin'],
    steps: [...joined, ['fresh.open-channel'], ['phone.write', { text: 'Before going away' }], ['phone.says-once', { text: 'Before going away' }],
      ['fresh.phone-offline'], ['fresh.write-if-offered', { text: 'Written while away' }], ['fresh.remove-member'], ['server.member', { present: false }],
      ['fresh.phone-online'], ['fresh.sees', { words: ['groupRefused', 'lostAccess', 'lostChannel'] }], ['fresh.text-gone', { text: 'Before going away' }],
      ['phone.retry-if-offered'], ['fresh.text-gone', { text: 'Before going away' }], ['fresh.no-message-box'],
      ['server.messages', { texts: ['Before going away'] }], ['server.member', { present: false }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-removed-from-list', about: 'Removed while the phone shows the list of Groups: a tap on the old row ends refused, with no message and no box, also after a restart offline. It records, without failing, whether the saved message showed before the refusal.',
    needs: ['pin'],
    steps: [...joined, ['fresh.open-channel'], ['phone.write', { text: 'Read before the list' }], ['phone.says-once', { text: 'Read before the list' }],
      ['fresh.open-list'], ['fresh.remove-member'], ['server.member', { present: false }],
      ['fresh.tap-old-row', { text: 'Read before the list' }], ['fresh.text-gone', { text: 'Read before the list' }], ['fresh.no-message-box'], ['fresh.row-gone-or-refused'],
      ['fresh.phone-offline'], ['phone.restart'], ['fresh.text-gone', { text: 'Read before the list' }], ['fresh.no-message-box'], ['fresh.row-gone-or-refused'], ['fresh.phone-online'],
      ['server.messages', { texts: ['Read before the list'] }], ['server.member', { present: false }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
  {
    name: 'fresh-server-away-keeps', about: 'The same start, but the server is only out of reach and nobody was removed: a tap keeps the saved message, read-only, and once the server is back, sending works again.',
    needs: ['pin'],
    steps: [...joined, ['fresh.open-channel'], ['phone.write', { text: 'Kept while away' }], ['phone.says-once', { text: 'Kept while away' }],
      ['fresh.open-list'], ['link.refuse', server], ['link.cut', server],
      ['fresh.open-row'], ['fresh.text-kept', { text: 'Kept while away' }], ['fresh.no-message-box'],
      ['link.allow', server], ['fresh.open-channel'], ['phone.write', { text: 'Back again' }], ['phone.says-once', { text: 'Back again' }], ['phone.says-once', { text: 'Kept while away' }],
      ['server.messages', { texts: ['Kept while away', 'Back again'] }], ['server.member', { present: true }], ['phone.kept', { profile: true, trusted: 1 }]],
  },
].map((one) => ({ kind: 'fresh', needs: [], ...one }))

const PRESS_WORDS = (steps) => steps.flatMap(([action, args]) => (action === 'fresh.type' ? [args.field] : action === 'fresh.sees' || action === 'fresh.press' || action === 'fresh.not-offered' ? [].concat(args.words) : []))

/**
 * Problems with a scenario's shape, none when it is fit to run: known actions and words; it starts from a clean app; it
 * ends on the server and on what the phone kept; a yes to trust is followed by the system check; a join request shows
 * on the server only after Ask to join was pressed; every hold of a link is released.
 */
export function checkFreshScenario({ name, steps }) {
  const problems = []
  for (const [action] of steps) if (!KNOWN.has(action)) problems.push(`${name}: unknown action ${action}`)
  for (const key of PRESS_WORDS(steps)) if (!FRESH_WORDS[key]) problems.push(`${name}: no words "${key}"`)
  if (!steps.some(([action]) => action === 'fresh.clean-app')) problems.push(`${name}: does not start from a clean app`)
  const tail = []
  for (let at = steps.length - 1; at >= 0 && FRESH_TRUTH.has(steps[at][0]); at--) tail.unshift(steps[at][0])
  if (!tail.some((action) => action !== 'phone.kept')) problems.push(`${name}: does not end with what the server holds`)
  if (!tail.includes('phone.kept')) problems.push(`${name}: does not end with what the phone kept`)
  steps.forEach(([action, args], at) => {
    // A yes to trust is followed by the system check, unless the step itself says it is not: `then: 'kill'` (the app
    // dies at the check) right before phone.kill, or `then: 'ran-out'` (the check ran out) right before reviewExpired.
    const next = steps[at + 1] ?? []
    const meant = args?.then === 'kill' ? next[0] === 'phone.kill' : args?.then === 'ran-out' ? next[0] === 'fresh.sees' && next[1]?.words === 'reviewExpired' : false
    if (action === 'fresh.press' && args.words === 'trust' && next[0] !== 'phone.system-check' && !meant) {
      problems.push(`${name}: a yes to trust without the system check after it`)
    }
    if (action === 'server.join-requests' && args.count > 0 && !args.group) {
      const pressed = steps.slice(0, at).some(([one, more]) => one === 'fresh.press' && more.words === 'askToJoin')
      if (!pressed) problems.push(`${name}: a join request before Ask to join was pressed`)
    }
  })
  const where = (args) => `${args.via ?? 'computer'} ${args.direction}`
  for (const [action, args] of steps) {
    if (action === 'link.hold' && !steps.some(([other, more]) => other === 'link.release' && where(more) === where(args))) problems.push(`${name}: holds the link to the ${where(args)} and never releases it`)
  }
  return problems
}

/**
 * What this world doesn't offer for `scenario`, by name; empty when it can run. A scenario with anything missing is
 * "not offered yet", never passed (ci/summary.mjs).
 */
export function missingFor(world, scenario) {
  const missing = []
  const has = (object, names) => names.filter((one) => typeof object?.[one] !== 'function')
  for (const one of has(world.phone, ['clearData', 'openUrl', 'kept', 'screen', 'touch', 'killApp', 'openApp', 'restart'])) missing.push(`phone.${one}`)
  for (const one of has(world.fresh, ['link', 'fingerprint', 'joinRequests', 'approve', 'devices', 'reads'])) missing.push(`fresh.${one}`)
  if (typeof world.fresh?.host !== 'string') missing.push('fresh.host')
  if (world.provision) missing.push('a world without provision (it placed a profile on the phone)')
  if (!world.links?.server) missing.push('links.server (the fault proxy to the Spaces server)')
  if (scenario.steps.some(([action]) => action === 'fresh.type') && typeof world.phone?.typeInto !== 'function') missing.push('phone.typeInto')
  if (scenario.needs.includes('pin') && world.phone?.confirmation !== 'pin') missing.push('phone.confirmation "pin" (a screen-lock PIN the steps can refuse)')
  if (scenario.needs.includes('pin') && typeof world.phone?.confirmSystem !== 'function') missing.push('phone.confirmSystem')
  if (scenario.needs.includes('impostor') && typeof world.fresh?.impostor !== 'function') missing.push('fresh.impostor')
  if (scenario.steps.some(([action]) => action === 'fresh.rotate-key') && typeof world.fresh?.rotateKey !== 'function') missing.push('fresh.rotateKey')
  if (scenario.steps.some(([action]) => action === 'fresh.wait-review') && !(world.fresh?.reviewTtlMs > 0)) missing.push('fresh.reviewTtlMs')
  if (scenario.steps.some(([action]) => action === 'server.messages') && typeof world.server?.messages !== 'function') missing.push('server.messages')
  const uses = (action) => scenario.steps.some(([one]) => one === action)
  if (uses('fresh.remove-member') && typeof world.fresh?.removeMember !== 'function') missing.push('fresh.removeMember')
  if (uses('fresh.remove-device') && typeof world.fresh?.removeDevice !== 'function') missing.push('fresh.removeDevice')
  if (uses('server.member') && typeof world.fresh?.memberPresent !== 'function') missing.push('fresh.memberPresent')
  if (uses('owner.keeps-access') && typeof world.fresh?.ownerReads !== 'function') missing.push('fresh.ownerReads')
  if (uses('fresh.phone-offline') && typeof world.phone?.setAirplane !== 'function') missing.push('phone.setAirplane')
  if ((uses('fresh.write-if-offered') || uses('phone.write')) && typeof world.phone?.write !== 'function') missing.push('phone.write')
  for (const key of placeholders([...new Set(PRESS_WORDS(scenario.steps))])) missing.push(`the words "${key}" (not on the screens yet)`)
  return missing
}
