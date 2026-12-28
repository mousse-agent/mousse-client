// The refusals of mousse-client#502 on the real app and a real mousse-spaces server, each from a clean install, each
// judged by what the app shows and by what the server and the app's own files say. One failing case does not stop the
// next; a case that cannot be done honestly with the real server and client is "not run", with the reason.
//
// node refusals.mjs <server binary> <client binary> <out> <apk> <pin>
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createKit, Failed, NAME, SHOWN, SIMULATED, sleep, WELCOME } from './kit.mjs'
import { withWrongFingerprint } from './locator.mjs'
import { opId } from './spaces.mjs'
import { gone } from './phone.mjs'
import { execFileSync } from 'node:child_process'

const [serverBinary, clientBinary, out, apk, pin] = process.argv.slice(2)
const kit = createKit({ serverBinary, clientBinary, out, apk, pin })
const { phone } = kit
const cases = []
let current

/** One fact of the case running now, with what showed it. A false one fails the case; the case goes on. */
function check(what, shownBy, ok, detail) {
  current.checks.push({ what, shownBy, ok: !!ok, ...(detail === undefined ? {} : { detail }) })
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what} [${shownBy}]${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 300)}`)
}
class NotRun extends Error {}
/** CASES=3,4b: only those cases run this time; the others are left out of this run's report. */
const ONLY = process.env.CASES ? process.env.CASES.split(',').map((one) => one.trim()) : undefined
async function runCase(id, title, act) {
  if (ONLY && !ONLY.includes(String(id))) return
  current = { id, title, checks: [], pictures: [] }
  console.log(`== ${id} ${title}`)
  const picture = async (name, about) => { await phone.picture(`b${id}-${name}`, about).catch(() => {}); current.pictures.push(`b${id}-${name}.png`) }
  try {
    try {
      await act(picture)
    } catch (error) {
      // A lost emulator (status 139 is known here): started again, and the case done once more from its beginning on a
      // clean install, never continued in the middle. The same case lost twice stops it.
      if (!gone(error)) throw error
      current.lost = String(error.message ?? error).slice(0, 200)
      console.log(`  the emulator was lost (${current.lost}); started again, case ${id} from its beginning`)
      execFileSync('bash', ['scripts/groups-fresh-live/emulator.sh', process.env.AVD, process.env.EMULATOR_LOG, pin, join(kit.out, `logcat-after-${id}.txt`)], { stdio: 'inherit', timeout: 300_000 })
      await kit.stopOwner().catch(() => {})
      current.checks = []
      current.pictures = []
      await act(picture)
      current.repeated = 'repeated from its beginning on a restarted emulator and a clean install, after the emulator was lost'
    }
    current.result = current.checks.every((one) => one.ok) ? 'passed' : 'failed'
  } catch (error) {
    if (error instanceof NotRun) { current.result = 'not run'; current.why = error.message } else if (gone(error) && current.lost) {
      current.result = 'failed'
      current.why = `the emulator was lost twice during this case; stopped (${String(error.message ?? error).slice(0, 160)})`
    } else {
      current.result = 'failed'
      current.why = String(error.message ?? error).slice(0, 400)
      await picture('stopped', `On screen when case ${id} stopped`)
    }
  }
  const crashed = await phone.crashed().catch(() => undefined)
  if (crashed) { current.result = 'failed'; current.why = `the app crashed: ${crashed}` }
  console.log(`== ${id}: ${current.result}${current.why ? ` (${current.why})` : ''}`)
  cases.push(current)
  await kit.stopOwner().catch(() => {})
}

const textOn = async (parts) => (await phone.screen()).map((node) => node.name).find((name) => parts.some((part) => name.includes(part)))
/** Waits for any of `parts` on screen, tapping `tap` (when shown) between looks. Gives the line, or undefined. */
async function waitFor(parts, ms, tap) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const found = await textOn(parts)
    if (found) return found
    if (tap) { const button = await phone.find(tap); if (button) await phone.shell(`input tap ${button.x} ${button.y}`) }
    await sleep(1500)
  }
}
const inGroup = async () => (await phone.screen()).some((node) => node.name === 'Open #general' || node.name.includes(WELCOME))
const memberNames = async () => {
  await kit.openOwner()
  const info = await kit.owner.request('groups.info', { groupId: kit.group.clientId })
  return (info.members ?? []).map((one) => one.name ?? one.displayName)
}
/** After a restart: the join sheet again, the link, through the trust if it is asked again, up to a waiting request. */
async function goOn(locator) {
  await kit.openJoinSheet()
  await kit.paste('Invite link', locator)
  await phone.tap('Continue')
  const where = await waitFor(['This phone doesn’t know this server yet', 'Join a Group on'], 45_000)
  if (where?.includes('doesn’t know')) {
    await phone.tap('Check this server')
    await phone.look('"Trust this server"', 45_000, () => phone.find('Trust this server'))
    await phone.tap('Trust this server')
    await kit.answerPin()
    await phone.look('"Join a Group on"', 45_000, () => phone.says('Join a Group on'))
  }
  return { askedToTrustAgain: !!where?.includes('doesn’t know'), code: await kit.askToJoin() }
}

let used
try {
  console.log('server', JSON.stringify(await kit.bringUp()))

  await runCase(1, 'The owner declines: the phone is not in, says so, and can ask again with a new link', async (picture) => {
    await kit.clean()
    used = await kit.invite()
    await kit.trustLink(used)
    const code = await kit.askToJoin()
    await picture('waiting', 'The request waits, with the code')
    const comparison = await kit.decide(code, false)
    check('the owner\'s native client declined the request with the code on the phone', SHOWN.client, true, { comparison })
    const said = await waitFor(['closed this request', 'no record of this request', 'did not finish', 'turned down', 'was not added'], 60_000, 'Check status')
    await picture('declined', 'What the phone says after the owner declined')
    check('the app says the request did not get in', SHOWN.app, !!said, { says: said ?? null })
    check('the app shows no Group to open', SHOWN.app, !(await inGroup()))
    check('the server has no open request with that code', SHOWN.client, !(await kit.requests()).some((one) => code.includes(one.comparison.toUpperCase())))
    check(`the Group has no member ${NAME}`, SHOWN.client, !(await memberNames()).includes(NAME))
    const close = await phone.find('Close')
    if (close) await phone.shell(`input tap ${close.x} ${close.y}`)
    const again = await goOn(await kit.invite())
    await picture('asked-again', 'A new request with a new link')
    const open = (await kit.requests()).filter((one) => again.code.includes(one.comparison.toUpperCase()))
    check('with a new link the phone asks again, and the server has that one new request', SHOWN.client, open.length === 1, { askedToTrustAgain: again.askedToTrustAgain })
    if (open.length === 1) await kit.decide(again.code, false)
  })

  await runCase(2, 'The link names another fingerprint than the server\'s: no way to trust it, nothing saved, no request', async (picture) => {
    await kit.clean()
    const before = (await kit.requests()).length
    await kit.openJoinSheet()
    await kit.paste('Invite link', withWrongFingerprint(await kit.invite()))
    await phone.tap('Continue')
    let said = await waitFor(['doesn’t know this server yet', 'isn’t the one', 'could not prove', 'Could not read', 'Nothing was sent'], 30_000)
    if (said?.includes('doesn’t know this server yet')) {
      await picture('unknown-server', 'The server is unknown to this phone')
      await phone.tap('Check this server')
      said = await waitFor(['isn’t the one', 'could not prove', 'identity changed', 'Nothing was sent', 'Could not'], 45_000)
    }
    await picture('refused', 'What the phone says about a link whose fingerprint is not the server\'s')
    check('the app refuses, saying so', SHOWN.app, !!said && !said.includes('doesn’t know this server yet'), { says: said ?? null })
    check('the app offers no "Trust this server"', SHOWN.app, !(await phone.find('Trust this server')))
    const servers = await kit.trusted()
    check('the app\'s own client trusts no server', SHOWN.files, servers.length === 0, { trusted: servers })
    check('the server has no new join request', SHOWN.client, (await kit.requests()).length === before)
  })

  await runCase('4a', 'An expired link: a plain refusal, no request', async (picture) => {
    const link = await kit.invite(8_000)
    await sleep(12_000)
    await kit.clean()
    const before = (await kit.requests()).length
    await kit.openJoinSheet()
    await kit.paste('Invite link', link)
    await phone.tap('Continue')
    const said = await waitFor(['expired', 'Ask for a new'], 30_000)
    await picture('refused', 'What the phone says about an expired link')
    check('the app says the link has expired', SHOWN.app, !!said, { says: said ?? null })
    check('the app offers neither a check nor a join', SHOWN.app, !(await phone.find('Check this server')) && !(await phone.find('Ask to join')))
    check('the app\'s own client trusts no server', SHOWN.files, (await kit.trusted()).length === 0)
    check('the server has no new join request', SHOWN.client, (await kit.requests()).length === before)
  })

  await runCase('4b', 'A link already used (case 1\'s, applied and declined): a plain refusal, no request left', async (picture) => {
    if (!used) throw new NotRun('case 1 left no used link')
    await kit.clean()
    const before = (await kit.requests()).length
    await kit.trustLink(used)
    await phone.typeInto('Your name in this Group', NAME)
    await phone.tap('Ask to join')
    const said = await waitFor(['waiting for an admin', 'closed', 'expired', 'Could not', 'did not finish', 'no record', 'not added', 'invite'], 45_000)
    await picture('answer', 'What the phone says when a used link is applied again')
    const waits = !!said?.includes('waiting for an admin')
    check('the app refuses, saying so (not a waiting request)', SHOWN.app, !!said && !waits, { says: said ?? null })
    const after = await kit.requests()
    check('the server has no new join request', SHOWN.client, after.length === before, { before, after: after.length })
    if (waits) for (const one of after) await kit.owner.request('groups.pending.decide', { groupId: kit.group.clientId, opId: opId(), expectedRevision: (await kit.owner.request('groups.info', { groupId: kit.group.clientId })).revision, requestId: one.requestId, approve: false }).catch(() => {})
  })

  await runCase('4c', 'A link whose request the owner approved, opened again on a phone from a clean install: a plain refusal, no waiting request, nothing new at the server, no second member', async (picture) => {
    await kit.clean()
    const link = await kit.invite()
    await kit.trustLink(link)
    const first = await kit.askToJoin()
    await kit.decide(first, true)
    await kit.openChannel()
    await picture('first-in', 'The first phone is in with this link')
    const membersBefore = await memberNames()
    check(`the first phone is in: the Group has ${NAME} once`, SHOWN.client, membersBefore.filter((one) => one === NAME).length === 1, { members: membersBefore })
    const requestsBefore = (await kit.requests()).length
    await kit.clean()
    await kit.openJoinSheet()
    await kit.paste('Invite link', link)
    await phone.tap('Continue')
    const seen = []
    let said = await waitFor(['doesn’t know this server yet', 'Join a Group on', 'expired', 'closed', 'Could not', 'no record', 'not added', 'Nothing was sent'], 45_000)
    seen.push(said ?? '(nothing)')
    if (said?.includes('doesn’t know this server yet')) {
      await phone.tap('Check this server')
      await phone.look('"Trust this server"', 45_000, () => phone.find('Trust this server'))
      await phone.tap('Trust this server')
      await kit.answerPin()
      said = await waitFor(['Join a Group on', 'expired', 'closed', 'Could not', 'no record', 'not added', 'Nothing was sent'], 45_000)
      seen.push(said ?? '(nothing)')
    }
    if (said?.includes('Join a Group on')) {
      await phone.typeInto('Your name in this Group', NAME)
      await phone.tap('Ask to join')
      said = await waitFor(['waiting for an admin', 'closed', 'expired', 'Could not', 'did not finish', 'no record', 'not added', 'invite'], 45_000)
      seen.push(said ?? '(nothing)')
    }
    await picture('answer', 'What the second phone says when it opens the approved link')
    check('the second phone gets a plain refusal, not a waiting request', SHOWN.app, !!said && !said.includes('waiting for an admin') && !said.includes('Join a Group on'), { onScreen: seen })
    const requestsAfter = await kit.requests()
    check('the server has no new join request', SHOWN.client, requestsAfter.length === requestsBefore, { before: requestsBefore, after: requestsAfter.length })
    const membersAfter = await memberNames()
    check('the Group has no second member', SHOWN.client, membersAfter.length === membersBefore.length, { before: membersBefore, after: membersAfter })
    for (const one of requestsAfter) await kit.owner.request('groups.pending.decide', { groupId: kit.group.clientId, opId: opId(), expectedRevision: (await kit.owner.request('groups.info', { groupId: kit.group.clientId })).revision, requestId: one.requestId, approve: false }).catch(() => {})
  })

  for (const [id, kill, about] of [['5a', 'at-prompt', 'while the OS asks for the PIN'], ['5b', 'after-pin', 'right after the PIN was given, before the app showed its answer']]) {
    await runCase(id, `The app is killed at the trust, ${about}: after the restart trusted or not, never half, and the person can go on`, async (picture) => {
      await kit.clean()
      const link = await kit.invite()
      await kit.openJoinSheet()
      await kit.paste('Invite link', link)
      await phone.tap('Continue')
      await phone.look('"This phone doesn’t know this server yet"', 30_000, () => phone.says('This phone doesn’t know this server yet'))
      await phone.tap('Check this server')
      await phone.look('"Trust this server"', 45_000, () => phone.find('Trust this server'))
      await phone.tap('Trust this server')
      await kit.answerPin({ kill })
      check('the app was ended at that moment', 'check', !(await phone.pid()))
      await phone.start()
      const servers = await kit.trusted()
      const whole = servers.every((one) => one.whole && one.origin === `https://${kit.server.address}` && one.fingerprint === kit.server.fingerprint)
      check('after the restart the app\'s own client trusts the server wholly or not at all', SHOWN.files, servers.length <= 1 && whole, { trusted: servers })
      const again = await goOn(link)
      await picture('went-on', 'After the restart the person went on to a waiting request')
      check('the person goes on to a waiting request', SHOWN.app, !!again.code.includes('WAITINGFORANADMIN'), { askedToTrustAgain: again.askedToTrustAgain, trustedBefore: servers.length })
      check('a trust that was kept is not asked again; one that was not is', SHOWN.app, again.askedToTrustAgain === (servers.length === 0))
      const open = (await kit.requests()).filter((one) => again.code.includes(one.comparison.toUpperCase()))
      check('the server has that one request', SHOWN.client, open.length === 1)
      if (open.length === 1) await kit.decide(again.code, false)
    })
  }
  await runCase('5c', 'The answer to the trust is lost on the way', async () => {
    throw new NotRun('the phone reaches the server directly at the address the link names; a relay that could lose one answer would have to stand at that address, which the server itself holds. Not simulated; 5a and 5b end the app at the same moment instead')
  })

  await runCase(6, 'Removed by the owner: the messages are no longer shown and no more can be sent', async (picture) => {
    await kit.joinedClean()
    await kit.send('Before the removal')
    await phone.look('the message shows', 30_000, async () => (await phone.screen()).some((node) => node.name === 'Before the removal'))
    await picture('before', 'In #general, before the removal')
    const removed = await kit.removeMember(NAME)
    check(`the owner removed ${NAME} with the server's own command line under the owner's key`, SHOWN.serverCli, true, { membersNow: removed.members })
    const end = Date.now() + 120_000
    let gone = false
    while (Date.now() < end && !gone) {
      const names = (await phone.screen()).map((node) => node.name)
      gone = !names.some((name) => name.includes(WELCOME) || name === 'Before the removal')
      if (!gone) await sleep(3000)
    }
    await picture('after', 'After the owner removed this person, with the app still open')
    check('with the app still open the messages are no longer shown', SHOWN.app, gone)
    check('the app offers no message box', SHOWN.app, !(await phone.screen()).some((node) => node.kind === 'EditText' && node.enabled))
    await phone.close()
    await phone.start()
    await sleep(8000)
    await kit.openChannel().catch(() => {})
    const names = (await phone.screen()).map((node) => node.name)
    await picture('after-restart', 'After a restart')
    check('after a restart the messages are still not shown, and there is no message box', SHOWN.app, !names.some((name) => name.includes(WELCOME) || name === 'Before the removal') && !(await phone.screen()).some((node) => node.kind === 'EditText' && node.enabled))
    check(`the server no longer has ${NAME} as a member`, SHOWN.client, !(await memberNames()).includes(NAME))
  })

  await runCase(3, 'The server comes back with another key after it was trusted: the app refuses and does not trust it again by itself', async (picture) => {
    await kit.joinedClean()
    const trustedBefore = await kit.trusted()
    const { first } = await kit.changeKey()
    try {
      await phone.close()
      await phone.start()
      // The owner's own native client, which pins the first key as the phone does, is asked too.
      const ownerSays = await (async () => { try { await kit.openOwner(); return 'reaches the Group' } catch (error) { return String(error.message).slice(0, 200) } finally { await kit.stopOwner() } })()
      check('the owner\'s native client, pinned to the first key, does not reach the Group either', SHOWN.client, ownerSays !== 'reaches the Group', { says: ownerSays })
      const said = await waitFor(['could not prove', 'not reachable right now', 'isn’t the one', 'identity changed', 'can’t be opened'], 90_000, 'Open Groups')
      await picture('refused', 'After the server came back with another key')
      check('the app refuses the server, saying so', SHOWN.app, !!said, { says: said ?? null })
      check('the app offers no "Trust this server"', SHOWN.app, !(await phone.find('Trust this server')))
      const trustedAfter = await kit.trusted()
      check('the app\'s own client still trusts the first key only, unchanged', SHOWN.files, JSON.stringify(trustedAfter) === JSON.stringify(trustedBefore) && trustedAfter.length === 1, { before: trustedBefore, after: trustedAfter })
    } finally {
      await kit.restoreKey(first)
    }
  })
} catch (error) {
  console.log('the refusals stopped:', error.message)
  cases.push({ id: '-', title: 'setting up', result: 'failed', why: String(error.message ?? error), checks: [], pictures: [] })
} finally {
  await kit.stopOwner().catch(() => {})
  await kit.server.stop().catch(() => {})
  writeFileSync(join(kit.out, 'refusals.json'), JSON.stringify({ simulated: SIMULATED, cases }, null, 2))
  const lines = ['## The refusals of #502 on a real server', '', '| Case | Result | Why / what it showed | Pictures |', '| --- | --- | --- | --- |',
    ...cases.map((one) => `| ${one.id}. ${one.title} | **${one.result}** | ${one.why ?? (one.checks.filter((c) => !c.ok).map((c) => c.what).join('; ') || 'every check held')}${one.repeated ? ` (${one.repeated})` : ''} | ${one.pictures.join(', ')} |`),
    '', ...cases.flatMap((one) => [`### ${one.id}. ${one.title}: ${one.result}`, ...one.checks.map((c) => `- ${c.ok ? 'ok' : '**FAIL**'} ${c.what} [${c.shownBy}]${c.detail === undefined ? '' : ` ${JSON.stringify(c.detail).slice(0, 300)}`}`), '']),
    '**Simulated:**', ...SIMULATED.map((line) => `- ${line}`)]
  writeFileSync(join(kit.out, 'refusals.md'), lines.join('\n') + '\n')
}
if (cases.some((one) => one.result === 'failed')) process.exit(1)
