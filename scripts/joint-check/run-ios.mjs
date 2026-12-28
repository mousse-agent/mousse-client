#!/usr/bin/env node
// The iOS half of the joint phone + computer check. Runs on a Mac (Apple silicon) with Xcode, next to a checkout of the
// desktop repository whose Groups bench provides the computer side.
//
//   node scripts/joint-check/run-ios.mjs --check --desktop ../mousse
//   node scripts/joint-check/run-ios.mjs --desktop ../mousse --app <App.app> --xctestrun <XcuiDriver .xctestrun> --out <dir>
//       [--scenarios confirm,decline] [--slow]
//
// `--check` only looks at what a run needs, in seconds, before anything is built. What is simulated is printed first in
// every report (steps.mjs, SIMULATED).
//
// The computer side comes from the bench, through one module it doesn't have yet: `scripts/groups-bench/joint.mjs`,
// exporting `createJointWorld({ phone, out, log })`, which starts the Spaces server and the desktop app (with its
// system-confirmation stand-in in the bench's entry file), makes the Group, the person's bot and the phone's device
// enrollment, and resolves to:
//   { computer, server, place, people, admin, direct: { host, port }, provision, invite(), approvePairing({ access }), reset(), stop() }
// with `computer`, `server`, `place`, `people` and `admin` as steps.mjs, steps-private.mjs and steps-approval.mjs describe
// them, `direct` the computer's direct listener and `provision` the argument of `phone.provision`. The phone reaches both
// the computer and the Spaces server through fault proxies of its own. See README.md.
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FaultProxy } from './fault-proxy.mjs'
import { IosPhone } from './ios/phone.mjs'
import { pickRuntime } from './ios/parse.mjs'
import { lineReport, NAMED_ONLY, runScenario, SCENARIOS, StepFailed } from './steps.mjs'

const BENCH_WORLD = 'scripts/groups-bench/joint.mjs'

export function parseArgs(argv) {
  const options = { check: false, slow: false, scenarios: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`)
      return next
    }
    switch (arg) {
      case '--check': options.check = true; break
      case '--slow': options.slow = true; break
      case '--desktop': options.desktop = resolve(value()); break
      case '--app': options.app = resolve(value()); break
      case '--xctestrun': options.xctestrun = resolve(value()); break
      case '--out': options.out = resolve(value()); break
      case '--scenarios': options.scenarios = value().split(',').map((name) => name.trim()).filter(Boolean); break
      default: throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!options.desktop) throw new Error('--desktop is needed: the desktop checkout with the Groups bench')
  if (!options.check) for (const name of ['app', 'xctestrun', 'out']) if (!options[name]) throw new Error(`--${name} is needed`)
  const fresh = options.scenarios.filter((name) => NAMED_ONLY.some((one) => one.name === name))
  if (fresh.length) throw new Error(`run-ios does not offer ${fresh.join(', ')}: a fresh install needs a phone with no Groups profile, which only the desktop bench's Android run gives (groups-bench joint --only fresh-…)`)
  const unknown = options.scenarios.filter((name) => !SCENARIOS.some((one) => one.name === name))
  if (unknown.length) throw new Error(`Unknown scenarios: ${unknown.join(', ')}`)
  return options
}

/** The scenarios to run: those named, or all but the slow ones (expiry waits out ten minutes) unless `slow`. */
export const chosen = ({ scenarios, slow }) => (scenarios.length ? SCENARIOS.filter((one) => scenarios.includes(one.name)) : SCENARIOS.filter((one) => slow || !one.slow))

/**
 * What stands in the way of a run, each with who can remove it. Empty when nothing does. `tools.run` and `tools.exists`
 * are for tests.
 */
export async function prerequisites(options, { platform = process.platform, arch = process.arch, node = process.versions.node, run, exists = existsSync } = {}) {
  const problems = []
  if (platform !== 'darwin' || arch !== 'arm64') problems.push(`a Mac with Apple silicon is needed (this is ${platform} ${arch})`)
  if (Number(node.split('.')[0]) < 22) problems.push(`Node 22 or newer is needed (this is ${node})`)
  if (platform === 'darwin') {
    try { pickRuntime(await run('xcrun', ['simctl', 'list', 'runtimes', '-j'])) } catch (error) { problems.push(`no iOS simulator: ${error.message ?? error}`) }
    try { await run('xcrun', ['--find', 'xcodebuild']) } catch { problems.push('xcodebuild is not installed') }
  }
  if (!exists(join(options.desktop, 'scripts/groups-bench/phone.mjs'))) problems.push(`no Groups bench in ${options.desktop} (desktop repository, branch with scripts/groups-bench)`)
  else if (!exists(join(options.desktop, BENCH_WORLD))) problems.push(`the bench has no ${BENCH_WORLD} yet (createJointWorld): the desktop lead's, see scripts/joint-check/README.md`)
  if (!options.check) {
    if (!exists(options.app)) problems.push(`no simulator app at ${options.app}`)
    if (!exists(options.xctestrun)) problems.push(`no XCUITest driver build at ${options.xctestrun}`)
  }
  return problems
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const { execFile } = await import('node:child_process')
  const run = (command, args) => new Promise((done, fail) => execFile(command, args, { encoding: 'utf8', maxBuffer: 64 << 20 }, (error, stdout) => (error ? fail(error) : done(stdout))))
  const problems = await prerequisites(options, { run })
  for (const problem of problems) console.error('missing: ' + problem)
  if (options.check || problems.length) return problems.length ? 1 : 0

  await mkdir(options.out, { recursive: true })
  const log = (line) => console.log(line)
  const { createJointWorld } = await import(pathToFileURL(join(options.desktop, BENCH_WORLD)).href)
  const phone = new IosPhone({ run: Date.now().toString(36), home: options.out, log, xctestrun: options.xctestrun })
  let bench, link, serverLink
  try {
    bench = await createJointWorld({ phone, out: options.out, log })
    link = new FaultProxy({ target: bench.direct })
    const via = await link.listen()
    serverLink = new FaultProxy({ target: { host: '127.0.0.1', port: bench.provision.port ?? bench.provision.server.port } })
    const serverVia = await serverLink.listen()
    phone.tools.proxy = link
    const report = lineReport(log, { phone })
    await report.step('the phone starts', phone.seenBy, async () => { await phone.start(); await phone.install(options.app) })
    await report.step('the phone has its Groups profile', phone.seenBy, () => phone.provision({ ...bench.provision, port: serverVia.port }))
    await report.step('the phone opens', phone.seenBy, () => phone.openApp())
    await report.step('the phone pairs with the computer through the fault proxy, with Full access', 'the desktop app', async () => {
      const { code } = await bench.invite()
      const paired = phone.pairWithIp({ host: via.host, port: via.port, code })
      await bench.approvePairing({ access: 'full' })
      await paired
    })
    await report.step('the phone reaches the computer and the server only through the fault proxies', 'lsof', async () => {
      const around = (await phone.connections()).filter((peer) => peer.port === bench.direct.port || peer.port === serverLink.target.port)
      if (around.length) throw new StepFailed(`the phone is connected to the computer around the fault proxy: ${JSON.stringify(around)}`)
    })
    const world = { phone, computer: bench.computer, server: bench.server, links: { computer: link, server: serverLink }, place: bench.place, people: bench.people, admin: bench.admin }
    const failed = []
    for (const scenario of chosen(options)) {
      try {
        await runScenario(world, scenario, { report, reset: bench.reset, pictures: options.out })
      } catch (error) {
        failed.push(`${scenario.name}: ${error.message ?? error}`)
      }
    }
    log(failed.length ? `\n${failed.length} scenario(s) failed:\n${failed.join('\n')}` : '\nevery scenario passed')
    return failed.length ? 1 : 0
  } finally {
    const ends = [phone.stop(), link?.close(), serverLink?.close(), bench?.stop()]
    for (const ended of await Promise.allSettled(ends)) if (ended.status === 'rejected') console.error('cleanup: ' + (ended.reason?.message ?? ended.reason))
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => { process.exitCode = code }, (error) => { console.error(error.message ?? error); process.exitCode = 2 })
}
