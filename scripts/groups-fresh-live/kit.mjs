// What the diagnosis and the refusal checks share with fresh-join.mjs: the server and the owner's native client, the
// phone, what the app keeps, and the join up to being let in. Taken from fresh-join.mjs as it passed in run 52333602176;
// fresh-join.mjs itself is left as it is. Debug APK only: the app's files with run-as, the page over its debug socket.
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { joinLinkFacts } from './locator.mjs'
import { Phone, sleep } from './phone.mjs'
import { Failed, NativeClient, opId, privateAddress, Server } from './spaces.mjs'

export const PROMPT = 'Confirm this change in your Group'
export const GROUP = 'Harbour Bakery'
export const WELCOME = 'Welcome to Harbour Bakery'
export const NAME = 'Jo'
export const SHOWN = { app: 'Android app (screen)', files: "Android app's own files (run-as)", plugin: "Android app's own plugin (asked over the debug socket)", server: 'server', serverCli: "server's own command line", client: 'native client', check: 'the check itself' }
export const SIMULATED = [
  'The phone is an Android emulator (google_apis x86_64, KVM), not a real phone.',
  'The app is the CI debug APK of the head under test: run-as and the WebView debug socket only work on such a build.',
  "Screen input is adb's `input tap` and `input text` at the places Android's accessibility tree gives; the screen is read from that tree. A Join link is put in as a paste would, through the WebView's debug socket (DevTools Input.insertText).",
  "The PIN is the emulator's real OS screen lock, typed by adb, with no secure hardware behind it.",
]

export function createKit({ serverBinary, clientBinary, out: outArg, apk, pin }) {
  const out = resolve(outArg)
  mkdirSync(out, { recursive: true })
  const phone = new Phone({ out, apk })
  const server = new Server({ binary: resolve(serverBinary), folder: join(out, 'server'), log: join(out, 'server.log') })
  const group = { name: GROUP }
  const ownerFolder = join(out, 'mina')
  let owner

  const kit = {
    out, phone, server, group, pin,
    get owner() { return owner },

    async bringUp() {
      await server.prepare(privateAddress())
      await server.keygen('mina.key')
      Object.assign(group, await server.makeGroup({ name: GROUP, owner: 'Mina', ownerKey: 'mina.key' }))
      await server.start()
      server.provision(ownerFolder, { groups: [group.group], keys: { [group.group]: 'mina.key' } })
      await kit.openOwner()
      await owner.request('groups.send', { groupId: group.clientId, channelId: group.general, clientMessageId: opId(), text: WELCOME, mentions: [] })
      return { address: server.address, fingerprint: server.fingerprint }
    },

    async openOwner() {
      if (owner) return
      owner = new NativeClient({ binary: resolve(clientBinary), folder: ownerFolder })
      await owner.ready
      const { groups = [] } = await owner.request('groups.list', {})
      const listed = groups.find((one) => one.name === GROUP)
      if (!listed || listed.unreachable) throw new Failed(`the native client lists ${JSON.stringify(groups.map((one) => one.name))}`)
      group.clientId = listed.groupId
      const info = await owner.request('groups.info', { groupId: group.clientId })
      group.general = (info.channels ?? listed.channels ?? []).find((one) => one.isGeneral || one.name === 'general')?.channelId
    },
    async stopOwner() { await owner?.stop(); owner = undefined },

    /** A new member invitation from the owner's native client, `expiresIn` ms from now. */
    async invite(expiresIn = 60 * 60_000) {
      await kit.openOwner()
      const answer = await owner.request('groups.invite', { groupId: group.clientId, opId: opId(), action: 'invite.issue', purpose: 'member', expires: Date.now() + expiresIn })
      const link = joinLinkFacts(answer.locator)
      if (link.origin !== `https://${server.address}` || link.fingerprint !== server.fingerprint) throw new Failed('the link names another server')
      return answer.locator
    },

    /** Join requests the owner's native client lists now. */
    async requests() {
      await kit.openOwner()
      return (await owner.request('groups.pending.list', { groupId: group.clientId })).requests ?? []
    },

    /**
     * Something done with the server's own command line under the owner's key, as the client README's standalone setup
     * does. The command line needs the server stopped: the owner's client stops first, and both start again after.
     */
    async withServerStopped(act, { reopen = true } = {}) {
      await kit.stopOwner()
      await server.stop()
      try {
        return await act()
      } finally {
        await server.start()
        if (reopen) await kit.openOwner()
      }
    },
    /** The Group as the server's own records show it: revision and members by name. Only while it is stopped. */
    async show() {
      const shown = await server.cli(server.data, 'mina.key', group.group, 'show')
      const revision = /revision (\d+)/.exec(shown)?.[1]
      const members = Object.fromEntries([...shown.matchAll(/^(?:owner|admin|member) ([0-9a-f]{32}) (.+)$/gm)].map(([, id, name]) => [name, id]))
      return { revision, members }
    },
    async removeMember(name) {
      return kit.withServerStopped(async () => {
        const { revision, members } = await kit.show()
        if (!members[name]) throw new Failed(`the server has no member ${name}: ${JSON.stringify(Object.keys(members))}`)
        await server.cli(server.data, 'mina.key', group.group, 'apply', await server.cli('op'), revision, 'remove', members[name])
        const after = await kit.show()
        if (after.members[name]) throw new Failed(`${name} is still a member after the removal`)
        return { removed: members[name], members: Object.keys(after.members) }
      })
    },
    /** The server comes back at the same address with another signing key; `restore` puts the first one back. */
    async changeKey() {
      return kit.withServerStopped(async () => {
        copyFileSync(server.file('server.key'), server.file('server.key.first'))
        const first = server.key
        server.key = await server.keygen('server.key.next')
        copyFileSync(server.file('server.key.next'), server.file('server.key'))
        return { first, now: server.key }
      // The owner's own client pins the first key too: it stays closed until the first key is back.
      }, { reopen: false })
    },
    async restoreKey(first) {
      return kit.withServerStopped(async () => {
        copyFileSync(server.file('server.key.first'), server.file('server.key'))
        server.key = first
      })
    },

    /** Connections the server has open now, counted on the runner. */
    async connections() {
      const { stdout } = await promisify(execFile)('ss', ['-Htn', 'state', 'established', `( sport = :${server.port} )`])
      return stdout.split('\n').filter(Boolean).length
    },

    /** The app's Groups folder: a profile placed from outside, its own local profile. */
    async kept() {
      const files = (await phone.asApp('ls -a no_backup/mousse-groups 2>/dev/null; true')).split(/\s+/).filter((name) => name && name !== '.' && name !== '..')
      const localId = (await phone.asApp('cat no_backup/mousse-groups/local-profile 2>/dev/null; true')).trim()
      return { groupsFolder: files.length > 0, profileJson: files.includes('profile.json'), localProfile: !!localId, files }
    },
    /** The servers the app's own client trusts (trusted_servers in its client.sqlite, from a copy with its -wal). */
    async trusted() {
      const localId = (await phone.asApp('cat no_backup/mousse-groups/local-profile 2>/dev/null; true')).trim()
      if (!localId) return []
      const where = `no_backup/mousse-groups/${localId}`
      const listed = (await phone.asApp(`ls ${where} 2>/dev/null; true`)).split(/\s+/)
      if (!listed.includes('client.sqlite')) return []
      const copy = join(out, 'kept-client.sqlite')
      for (const suffix of ['', '-wal']) if (listed.includes('client.sqlite' + suffix)) writeFileSync(copy + suffix, await phone.appFile(`${where}/client.sqlite${suffix}`))
      const db = new DatabaseSync(copy)
      try {
        return db.prepare('SELECT origin, lower(hex(fingerprint)) AS fingerprint FROM trusted_servers ORDER BY added').all()
          .map((row) => ({ origin: row.origin, fingerprint: row.fingerprint, whole: !!row.origin && /^[0-9a-f]{64}$/.test(row.fingerprint ?? '') }))
      } catch (error) {
        if (/no such table/.test(error.message)) return []
        throw error
      } finally {
        db.close()
        for (const suffix of ['', '-wal', '-shm']) rmSync(copy + suffix, { force: true })
      }
    },

    /** The app installed anew and started, on its first screen. */
    async clean() {
      // A freshly booted emulator may keep "Pixel Launcher isn't responding" up for a while: waited out until the screen
      // is clear twice in a row, as ci/groups-report does after a restart, before the app is installed and started.
      for (let clear = 0, waits = 0, i = 0; clear < 2 && i < 40; i++) {
        const busy = (await phone.screen().catch(() => [])).find((node) => /isn.t responding$/.test(node.name))
        if (busy) {
          clear = 0
          if (/Mousse/i.test(busy.name)) throw new Failed(`the app hangs: "${busy.name}"`)
          // Wait three times; a launcher still frozen then is closed, and Android starts it anew.
          const press = await phone.find(waits++ < 3 ? 'Wait' : 'Close app')
          if (press) await phone.shell(`input tap ${press.x} ${press.y}`)
        } else clear++
        await sleep(2000)
      }
      await phone.freshInstall()
      await phone.run(['logcat', '-c'])
      await phone.start()
      await phone.look('the first screen is up', 120_000, () => phone.find('Join a Group with a link'))
    },
    /** The join sheet, from the first screen or from Groups. */
    async openJoinSheet() {
      await phone.look('the join sheet', 60_000, async () => {
        const screen = await phone.screen()
        if (phone.field('Invite link', screen)) return true
        const next = ['Join a Group with a link', 'Join a Group', 'Open Groups'].map((name) => screen.findLast((node) => node.enabled && node.name === name)).find(Boolean)
        if (next) await phone.shell(`input tap ${next.x} ${next.y}`)
      }, 1500)
    },
    /** Puts `text` into the field as a paste would, through the page's own text input, and reads it back exactly. */
    async paste(label, text) {
      const field = await phone.look(`the field "${label}"`, 20_000, async () => phone.field(label, await phone.screen()))
      await phone.shell(`input tap ${field.x} ${field.y}`)
      await sleep(600)
      const page = await phone.page()
      try {
        await page.evaluate('(document.activeElement?.select?.(), true)')
        await page.send('Input.insertText', { text })
        const value = await page.evaluate('document.activeElement?.value ?? null')
        if (value !== text) throw new Failed(`the field holds ${JSON.stringify(value)?.slice(0, 80)}, not the link`)
      } finally { page.close() }
    },
    /** The OS PIN prompt after the app's own question: typed and confirmed (`kill`: the app is ended at that moment). */
    async answerPin({ kill } = {}) {
      await phone.look('the OS asks for the screen-lock PIN', 30_000, () => phone.says(PROMPT))
      if (kill === 'at-prompt') return phone.close()
      await phone.shell(`input text ${pin}`)
      await phone.shell('input keyevent 66')
      if (kill === 'after-pin') return phone.close()
      await phone.look('the OS prompt has gone', 30_000, async () => !(await phone.says(PROMPT)))
    },
    /** The link in, checked, trusted with the PIN: up to "Join a Group on". Gives the fingerprint the app showed. */
    async trustLink(locator) {
      await kit.openJoinSheet()
      await kit.paste('Invite link', locator)
      await phone.tap('Continue')
      await phone.look('"This phone doesn’t know this server yet"', 30_000, () => phone.says('This phone doesn’t know this server yet'))
      await phone.tap('Check this server')
      await phone.look('"Trust this server"', 45_000, () => phone.find('Trust this server'))
      await phone.tap('Trust this server')
      await kit.answerPin()
      await phone.look('"Join a Group on"', 45_000, () => phone.says('Join a Group on'))
    },
    /** From "Join a Group on": the name, Ask to join, and the code the app shows (12 hex digits). */
    async askToJoin() {
      await phone.typeInto('Your name in this Group', NAME)
      await phone.tap('Ask to join')
      await phone.look('the request waits', 45_000, () => phone.says('Your request is waiting for an admin'))
      return (await phone.screen()).map((node) => node.name).join(' ').replace(/\s+/g, '').toUpperCase()
    },
    /** The owner's native client decides the one request whose code the phone shows. */
    async decide(code, approve) {
      await kit.openOwner()
      const mine = (await kit.requests()).filter((one) => one.displayName === NAME && code.includes(one.comparison.toUpperCase()))
      if (mine.length !== 1) throw new Failed(`${mine.length} request(s) with the code on the phone`)
      const { revision } = await owner.request('groups.info', { groupId: group.clientId })
      await owner.request('groups.pending.decide', { groupId: group.clientId, opId: opId(), expectedRevision: revision, requestId: mine[0].requestId, approve })
      return mine[0].comparison
    },
    /** From wherever the app is, into #general, where the owner's message shows. */
    async openChannel() {
      await phone.look(`#general of ${GROUP} opens`, 60_000, async () => {
        const screen = await phone.screen()
        if (screen.some((node) => node.name === WELCOME || node.name.includes(WELCOME))) return true
        const next = ['Open #general', `Expand ${GROUP}`, 'Open Groups', 'Check status'].map((name) => screen.findLast((node) => node.enabled && node.name === name)).find(Boolean)
        if (next) await phone.shell(`input tap ${next.x} ${next.y}`)
      }, 1500)
    },
    /** A clean install joined and let in, in #general. */
    async joinedClean() {
      await kit.clean()
      const locator = await kit.invite()
      await kit.trustLink(locator)
      const code = await kit.askToJoin()
      await kit.decide(code, true)
      await kit.openChannel()
      return locator
    },
    /** Writes plain words in the message box and sends them. */
    async send(text) {
      const box = await phone.look('the message box', 20_000, async () => (await phone.screen()).findLast((node) => node.kind === 'EditText' && node.enabled))
      await phone.shell(`input tap ${box.x} ${box.y}`)
      await sleep(600)
      await phone.shell(`input text '${text.replace(/ /g, '%s')}'`)
      await sleep(600)
      await phone.tap('Send')
    },
  }
  return kit
}

export { Failed, sleep }
