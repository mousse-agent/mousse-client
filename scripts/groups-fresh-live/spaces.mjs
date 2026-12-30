// The other side of the fresh-install check: one private server from open-source mousse-spaces and the native client
// of the same commit, both built from the revision in scripts/prepare-spaces.mjs. No desktop app, no Mousse Plus.
//
// Adapted from the desktop's Groups bench at mousse-agent/mousse fca3fa6d51e5f71e2d56e25b9b5b30faf7efb778:
// scripts/groups-bench/server.mjs (certificates, keys, the server's command line, its starts and stops) and
// scripts/groups-bench/device.mjs (the native client over its pipe). Changed here: the server listens on the runner's
// own private address, never loopback, because mousse-spaces refuses a Join link to loopback and a loopback endpoint
// cannot issue an invitation (crates/mousse-spaces-client/README.md, `groups.invite`).
import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, createWriteStream } from 'node:fs'
import { connect, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

export class Failed extends Error {}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Waits until `probe` gives something other than undefined or false, every `every` ms, at most `ms`. */
export async function until(what, ms, probe, every = 250) {
  const end = Date.now() + ms
  for (;;) {
    const found = await probe()
    if (found !== undefined && found !== false) return found
    if (Date.now() >= end) throw new Failed(`${what}: not within ${Math.round(ms / 1000)} s`)
    await sleep(every)
  }
}

/** Runs a program to its end, at most `timeout` ms, and gives what it printed. Arguments are never logged: they hold keys. */
export function run(program, args, { cwd, timeout = 60_000 } = {}) {
  return new Promise((done, fail) => {
    execFile(program, args, { cwd, timeout, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, HOME: process.env.HOME }, maxBuffer: 16 << 20 }, (error, stdout, stderr) => {
      if (error) fail(new Failed(`${program.split('/').at(-1)} failed (${error.code ?? error.signal}): ${String(stderr).trim().split('\n').slice(-3).join(' ').slice(0, 400)}`))
      else done(stdout)
    })
  })
}

/** A free TCP port on `host`. */
export const freePort = (host) => new Promise((done, fail) => {
  const probe = createServer().once('error', fail).listen(0, host, () => {
    const { port } = probe.address()
    probe.close(() => done(port))
  })
})

const PRIVATE = [[10, 0, 8], [172, 16, 12], [192, 168, 16], [100, 64, 10]]
const inPrivate = (ip) => {
  const [a, b] = ip.split('.').map(Number)
  return PRIVATE.some(([x, y, bits]) => a === x && (bits === 8 || (b & (0xff << (16 - bits)) & 0xff) === y))
}
/** The runner's first private IPv4 address that isn't loopback: what the emulator reaches the server at. */
export function privateAddress(interfaces = networkInterfaces()) {
  for (const list of Object.values(interfaces)) for (const one of list ?? []) if (one.family === 'IPv4' && !one.internal && inPrivate(one.address)) return one.address
  throw new Failed('this runner has no private IPv4 address (a Join link to loopback is refused)')
}

const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']

/** The SHA-256 of the server's 65-byte public key (hex): the fingerprint a link names and the phone keeps. */
export const fingerprintOf = (key) => createHash('sha256').update(Buffer.from(key, 'hex')).digest('hex')

export class Server {
  constructor({ binary, folder, log }) {
    this.binary = binary
    this.folder = folder
    this.data = join(folder, 'data')
    this.log = log
    mkdirSync(this.data, { recursive: true, mode: 0o700 })
  }

  file(name) { return join(this.folder, name) }
  cli(...args) { return run(this.binary, args, { cwd: this.folder }).then((out) => out.trim()) }
  keygen(file) { return this.cli('keygen', file) }

  /** Certificates for the private address, the server's signing key and a creator key. */
  async prepare(address = privateAddress()) {
    this.host = address
    const openssl = (...args) => run('/usr/bin/openssl', args, { cwd: this.folder })
    writeFileSync(this.file('leaf.ext'), `subjectAltName=IP:${address}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`)
    await openssl('req', '-x509', ...EC, '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=groups-fresh-live', '-addext', 'basicConstraints=critical,CA:TRUE')
    await openssl('req', ...EC, '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=groups-fresh-live server')
    await openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-extfile', 'leaf.ext', '-days', '2', '-out', 'leaf.pem')
    await openssl('pkcs8', '-topk8', '-nocrypt', '-in', 'leaf.key', '-outform', 'der', '-out', 'leaf.p8')
    const leaf = new X509Certificate(readFileSync(this.file('leaf.pem')))
    writeFileSync(this.file('leaf.der'), leaf.raw)
    this.ca = new X509Certificate(readFileSync(this.file('ca.pem'))).raw
    this.spki = createHash('sha256').update(leaf.publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
    this.key = await this.keygen('server.key')
    this.creator = await this.keygen('creator.key')
    this.port = await freePort(address)
    this.address = `${address}:${this.port}`
  }

  get fingerprint() { return fingerprintOf(this.key) }

  /**
   * With the server stopped: a Group whose owner holds `ownerKey` (a key file in the server's folder), made with the
   * server's own command line, as the client README's standalone setup does. Gives its ID and that of #general.
   */
  async makeGroup({ name, owner, ownerKey }) {
    const [group, , general] = (await this.cli(this.data, ownerKey, 'create', await this.cli('op'), name, owner)).split(' ')
    if (![group, general].every((id) => /^[0-9a-f]{32}$/.test(id ?? ''))) throw new Failed('the server command line made no Group')
    return { group, general }
  }

  /** What a native client needs to reach this server, in its own folder: profile.json, the CA and its Group keys. */
  provision(folder, { profileId = randomBytes(16).toString('hex'), groups = [], keys = {} }) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(join(folder, 'ca.der'), this.ca, { mode: 0o600 })
    for (const group of Object.keys(keys)) copyFileSync(this.file(keys[group]), join(folder, group + '.key'))
    writeFileSync(join(folder, 'profile.json'), JSON.stringify({ version: 1, profileId, address: this.address, serverKey: this.key, spki: this.spki, groups }), { mode: 0o600 })
  }

  running() { return !!this.child && this.child.exitCode === null && this.child.signalCode === null }

  async start() {
    // `serve` binds loopback only; a LAN address needs `serve-public` with the host clients dial (mousse-spaces README,
    // "Standalone server"). The certificate names that host.
    const args = ['serve-public', this.data, this.address, this.host, this.file('leaf.der'), this.file('leaf.p8'), this.file('server.key'), this.creator]
    const out = createWriteStream(this.log, { flags: 'a' })
    this.child = spawn(this.binary, args, { cwd: this.folder, env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] })
    this.child.stdout.pipe(out, { end: false })
    this.child.stderr.pipe(out, { end: false })
    this.ended = new Promise((done) => this.child.once('close', (code, signal) => { out.end(`SERVER EXITED ${code ?? signal}\n`); done() }))
    await until('the server listens', 20_000, () => {
      if (!this.running()) throw new Failed('the server ended while starting')
      return new Promise((done) => {
        const socket = connect(this.port, this.host, () => (socket.destroy(), done(true)))
        socket.once('error', () => done(undefined))
      })
    })
  }

  async stop() {
    if (!this.running()) return
    this.child.kill('SIGTERM')
    await Promise.race([this.ended, sleep(10_000)])
    if (this.running()) { this.child.kill('SIGKILL'); await this.ended }
  }
}

/** The native client of mousse-spaces over its pipe (IPC v1, crates/mousse-spaces-client/README.md). */
export class NativeClient {
  /** `abilities`: what this host declares at hello (version 2), as a desktop whose readers take more does. */
  constructor({ binary, folder, abilities }) {
    if (!existsSync(join(folder, 'profile.json'))) throw new Failed(`no profile for the native client in ${folder}`)
    this.child = spawn(binary, ['stdio'], { cwd: folder, env: {}, stdio: ['pipe', 'pipe', 'ignore'] })
    this.next = 0
    this.waiting = new Map()
    this.closed = new Promise((done) => this.child.once('exit', (code, signal) => done(code ?? signal)))
    let held = Buffer.alloc(0)
    this.child.stdout.on('data', (data) => {
      held = Buffer.concat([held, data])
      while (held.length >= 4 && held.length >= 4 + held.readUInt32BE()) {
        const end = 4 + held.readUInt32BE()
        const reply = JSON.parse(held.subarray(5, end).toString())
        held = held.subarray(end)
        this.waiting.get(reply.re)?.(reply)
      }
    })
    this.child.stdin.on('error', () => {})
    this.ready = this.ask('hello', { version: 2, ...(abilities ? { abilities } : {}) })
  }

  /** One operation; a failure throws with the client's `code`. Never logs what it sent or got. */
  async ask(op, input) {
    const id = ++this.next
    const body = Buffer.from(JSON.stringify({ id, op, input }))
    const head = Buffer.alloc(5)
    head.writeUInt32BE(body.length + 1)
    head[4] = 1
    const answer = new Promise((done) => this.waiting.set(id, done))
    this.child.stdin.write(Buffer.concat([head, body]))
    const reply = await Promise.race([answer, this.closed.then(() => ({ error: 'closed' })), sleep(45_000).then(() => ({ error: 'timeout' }))])
    this.waiting.delete(id)
    if (!reply || reply.error) throw Object.assign(new Failed(`the native client answered ${op} with ${reply?.error ?? 'nothing'}`), { code: reply?.error })
    return reply.result
  }

  async request(op, input) {
    await this.ready
    return this.ask(op, input)
  }

  async stop() {
    this.child.stdin.end()
    await Promise.race([this.closed, sleep(5000)])
    if (this.child.exitCode === null) this.child.kill('SIGKILL')
  }
}

export const opId = () => randomBytes(16).toString('hex')
