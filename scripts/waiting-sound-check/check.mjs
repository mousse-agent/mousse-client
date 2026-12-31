// TEST ONLY (ci/waiting-sound-check): the waiting sound cases (cases.mjs) on the emulator, in the DEMO build of the tree
// under test with waitingProbe.ts (probe.mjs). Every Voice chat tap is adb's on the real screen (by its accessible
// name); the page is read over the WebView's debug socket. Each case is filmed.
//
// node check.mjs <out> <apk> <tag> <sound|mainSound>
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Phone, sleep } from './phone.mjs'
import { CASES, runCase } from './cases.mjs'

const [outArg, apk, tag, expectKey] = process.argv.slice(2)
if (!expectKey) throw new Error('usage: check.mjs <out> <apk> <tag> <sound|mainSound>')
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const phone = new Phone({ out, apk })
let page
const reopen = async () => { page?.close(); page = await phone.page() }

const film = {
  start(name) {
    this.name = name
    this.child = spawn('adb', ['shell', 'screenrecord', '--bit-rate', '4000000', '--time-limit', '60', '/sdcard/case.mp4'], { stdio: 'ignore' })
    this.ended = new Promise((done) => this.child.on('exit', done))
  },
  async stop() {
    await phone.shell('pkill -INT screenrecord').catch(() => {})
    await Promise.race([this.ended, sleep(10_000)])
    await sleep(800)
    const file = join(out, `${tag}-${this.name}.mp4`)
    await phone.run(['pull', '/sdcard/case.mp4', file], { timeout: 60_000 }).catch(() => {})
    await phone.shell('rm -f /sdcard/case.mp4').catch(() => {})
    return existsSync(file) ? `${tag}-${this.name}.mp4` : null
  },
}

const results = []
let failed
try {
  await phone.freshInstall()
  await phone.run(['logcat', '-c'])
  // As a person who allowed the microphone and notifications (voice chat's notification) when Android asked.
  await phone.shell('pm grant com.ryspa.mousse.client android.permission.RECORD_AUDIO').catch(() => {})
  await phone.shell('pm grant com.ryspa.mousse.client android.permission.POST_NOTIFICATIONS').catch(() => {})
  await phone.start()
  await reopen()
  for (const one of CASES) {
    film.start(one.id)
    try {
      const result = await runCase(one, {
        page: () => page, reopen, expectKey,
        // The first voice chat asks once how it goes on in other apps (Android only): answered as a person would.
        tapVoiceChat: async () => {
          await phone.tap('Voice chat')
          const sheet = await phone.look('the "Voice chat in other apps" sheet, if any', 5000, () => phone.find('Notification only')).catch(() => null)
          if (sheet) { await phone.picture(`${tag}-${one.id}-other-apps`, 'The first voice chat asks how it goes on in other apps'); await phone.shell(`input tap ${sheet.x} ${sheet.y}`) }
          const allow = await phone.look('Android asking for notifications, if it does', 4000, () => phone.find('Allow')).catch(() => null)
          if (allow) await phone.shell(`input tap ${allow.x} ${allow.y}`)
        },
        shot: (name, about) => phone.picture(`${tag}-${name}`, about),
      })
      results.push(result)
    } catch (error) {
      console.log(`ERROR ${one.id}: ${error.message}`)
      results.push({ id: one.id, about: one.about, error: String(error.message ?? error).slice(0, 800), pass: false })
      await phone.picture(`${tag}-${one.id}-failed`, `On screen when ${one.id} failed`).catch(() => {})
    }
    results.at(-1).film = await film.stop()
  }
} catch (error) {
  failed = error
  console.log(`ERROR the run: ${error.message}`)
} finally {
  const crashes = await phone.crashes().catch(() => [])
  writeFileSync(join(out, `${tag}.json`), JSON.stringify({ tag, expectKey, results, crashes, pictures: phone.pictures }, null, 2))
  writeFileSync(join(out, `${tag}.md`), [`### ${tag}`, '', '| | Case | Expected | Waiting sounds (audible, peak) | Phases |', '| --- | --- | --- | --- | --- |',
    ...results.map((r) => `| ${r.pass ? 'PASS' : '**FAIL**'} | ${r.id}: ${r.about} | ${r.error ? '-' : r.expected ? 'sound' : 'no sound'} | ${r.error ? r.error.slice(0, 200) : `${r.waitingSounds} (${r.audible}, ${r.sounds.map((s) => s.peak.toFixed(3)).join(',') || '-'})`} | ${(r.timeline ?? []).map((t) => `${t.label}@${t.ms}`).join(' → ')} |`),
    ...(crashes.length ? ['', '**The app crashed:**', '```', ...crashes.slice(0, 10), '```'] : [])].join('\n') + '\n')
}
page?.close()
// The debug socket and adb children would keep node running after the report is written.
process.exit(failed || results.some((r) => !r.pass) ? 1 : 0)
