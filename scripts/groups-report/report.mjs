// Writes report.md from what parts A and B kept: `node scripts/groups-report/report.mjs <out dir>`.
// The form is the one docs/team-workflow.md asks for ("Verification report"): what was built, what was done step by
// step and what happened, the pictures, and what could not be checked. Every step says what in it was real.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = process.argv[2] ?? 'report-out'
const read = (name, fallback) => (existsSync(join(out, name)) ? JSON.parse(readFileSync(join(out, name), 'utf8')) : fallback)
const run = read('run.json', {})
const a = read('a-steps.json', { steps: [], pictures: [] })
const b = read('b-steps.json', { steps: [], pictures: [] })
const session = read('a-session.json', undefined)
const bindings = existsSync(join(out, 'a-bindings-checks.txt')) ? readFileSync(join(out, 'a-bindings-checks.txt'), 'utf8').split('\n').slice(0, 2).join('; ') : ''
const loaded = a.steps.find(one => /plusStatus/.test(one.name))?.ok

const table = (steps) => [
  '| | Step | What is real | What happened |',
  '|---|---|---|---|',
  ...steps.map(one => `| ${one.ok ? 'ok' : one.ok === null ? 'not on this head yet' : '**failed**'} | ${one.name} | ${one.coverage} | ${String(one.said).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`),
].join('\n')
const pictures = (list) => list.map(one => `- \`${one.name}.png\`: ${one.about || 'what was on screen'}`).join('\n')

const failed = [...a.steps, ...b.steps].filter(one => one.ok === false)
const pending = [...a.steps, ...b.steps].filter(one => one.ok === null)
const text = `# Verification report: Groups on Android (pull request #${run.pr})

${failed.length ? `**${failed.length} step(s) did not pass.** See the tables.` : 'Every step that applies to this head passed.'}${pending.length ? ` ${pending.length} step(s) check a change that is not on this head yet and are not counted.` : ''}

## What was tested

- **Commit:** \`${run.head}\` (head of #${run.pr}${run.prHeadNow && run.prHeadNow !== run.head ? `; the head has moved since, to \`${run.prHeadNow}\`` : ''}).
- **Build:** the debug APK (\`android-debug-apk\`) of the pull request's own CI run [${run.ciRun}](https://github.com/mousse-agent/mousse-client/actions/runs/${run.ciRun}). Nothing was built for this report. That run builds the pull request's merge commit \`${run.mergeCommit}\`, whose tree \`${run.tree}\` is the head's own: the APK is the head's code.
- **APK SHA-256:** \`${run.apkSha256}\`
- **Emulator:** ${run.emulator}, GitHub-hosted, with a screen-lock PIN set.
- **This report's run:** ${run.reportRun} (branch \`ci/groups-report\`, commit \`${run.reportCommit}\`).

## What is real, and what is made up

- **Real:** the whole app as built (its screens, its own checks of every answer, \`src/ui/groups/native.ts\`, \`privateClient.ts\`, \`permissionAnswers.ts\`), every other native plugin, Android, and the OS's screen-lock PIN prompt.
- **Real native Groups plugin:** part A asks it for its session. In part B every Groups request goes to the real plugin first: it decides whether the person must confirm, raises the PIN prompt, and only then refuses for want of a session. A refused PIN stays a refusal.
- **Made up:** the answers of the phone's Groups client and server in part B. They come from the UI tests' Atlas sample (\`tests/ui/atlasChat.ts\`, \`atlasPrivate.ts\`, \`atlasPermissions.ts\`), turned into the client's raw answers, and are injected into the WebView before the page loads. Only \`MousseGroups\` calls are answered there. A send that fails, the removal and offline are said by the made-up client, not done to a network.
- **Taps:** every step is done by real taps and key input (\`adb shell input\`), never by calling the app's code.

## Part A: the APK as it is, nothing replaced

${table(a.steps)}

${session ? `The real plugin's answer to \`MousseGroups.session()\` (IDs left out): \`${JSON.stringify(session.value ?? session)}\`. On a fresh install this answer comes from the plugin's own state (\`MousseGroupsPlugin.kt\`, \`session\`): \`prepareV1: true\` shows that the native client's Kotlin bindings are bundled, not that its library was loaded.` : ''}

${pictures(a.pictures)}

## Part B: made-up Groups answers, real taps

${b.losses?.length ? `**The emulator was lost ${b.losses.length} time(s)** (the qemu process ended; how it ended is in \`emulator.log\`): ${b.losses.map(one => `during "${one.step}"${one.repeat ? ' again, in its repeat' : ''}`).join('; ')}. Each time a new emulator was started, the app installed anew with its data cleared, and the step repeated from its beginning; the half step is not counted.` : 'The emulator ran through part B without being lost.'}

${table(b.steps)}

${pictures(b.pictures)}

## What could not be checked

- Anything between devices: delivery to another phone or computer, a real Groups server, Mousse Plus. This report proves nothing about them.
- ${loaded ? 'The native library loads and its exported functions match the bindings (the real \`MousseNet.plusStatus()\` answered, and the bindings check every function when the library loads: ' + bindings + '). No Groups call was answered by it' : 'That the native library loads: the real \`MousseNet.plusStatus()\` step did not pass'}. A Groups call needs a profile, and making one (\`prepare\`, a join link, trusting a server) is out of this report's scope.
- Real secure hardware: the emulator has none behind its screen lock or keystore, and no fingerprint was used.
- The made-up answers are the sample's: a real client may answer in ways the sample never does.

All names are made up.
`
writeFileSync(join(out, 'report.md'), text)
console.log(text)
