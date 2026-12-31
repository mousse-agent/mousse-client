// TEST ONLY (ci/voice-regression-live). `node regress-table.mjs <run>-turns.json...`: a Markdown table of every turn, and
// medians by build and condition.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const median = (values) => {
  const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b)
  if (!sorted.length) return '–'
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}
const all = []
for (const file of process.argv.slice(2)) {
  const run = basename(file).replace(/-turns\.json$/, '')
  for (const row of JSON.parse(readFileSync(file, 'utf8')).rows) all.push({ run, build: run.replace(/-p\d+$/, ''), ...row })
}
const condition = (row) => `${row.label === 'warm' ? 'warm' : row.label} · ${row.reply} · ${row.noise ?? 'quiet'}`
console.log('### Medians, ms (each cell: text → first sound / end of question → first sound; n)\n')
const builds = [...new Set(all.map((row) => row.build))]
const conditions = [...new Set(all.map(condition))]
console.log(`| condition | ${builds.join(' | ')} |`)
console.log(`|---|${builds.map(() => '---').join('|')}|`)
for (const name of conditions) {
  const cells = builds.map((build) => {
    const mine = all.filter((row) => row.build === build && condition(row) === name)
    if (!mine.length) return '–'
    const held = mine.filter((row) => row.holds.length).length
    return `${median(mine.map((row) => row.textToSoundMs))} / ${median(mine.map((row) => row.speechEndToSoundMs))} (n ${mine.length}${held ? `, held ${held}` : ''})`
  })
  console.log(`| ${name} | ${cells.join(' | ')} |`)
}
console.log('\n### Every turn\n')
console.log('| run | condition | end→sent | think | text→sound | end→sound | paused after start | holds (at ms after text, why, ms, release) | decides | sent after the question | first reply sounded ms | sent → its answer sounds | reply over the person speaking / over detector-confirmed speech ms | resumed (clip: paused at → played on from, ms in clip; paused for) | person stopped → sound ms | longtasks (max ms) | cue | spoken = reply |')
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
for (const row of all) {
  const holds = row.holds.map((hold) => `${hold.at} ${hold.why}${hold.phase ? `/${hold.phase}` : ''} ${hold.ms ?? 'never'}${hold.release ? ` ${hold.release}` : ''}`).join('; ') || '–'
  console.log(`| ${row.run} | ${condition(row)} | ${row.speechEndToSentMs} | ${row.thinkMs} | ${row.textToSoundMs} | ${row.speechEndToSoundMs} | ${row.pausedAfterStartMs} | ${holds} | ${row.decides.join(',') || '–'} | ${(row.sentAfter ?? []).map((text) => JSON.stringify(text)).join(', ') || '–'} | ${row.firstReplySoundedMs ?? '–'} | ${row.sentToAnswerSoundMs ?? '–'} | ${row.overSpeechMs ?? '–'} / ${row.overConfirmedMs ?? '–'} | ${(row.resumes ?? []).map((r) => `#${r.clip}: ${r.pausedAtMs} → ${r.resumedAtMs}; ${r.pausedForMs}`).join(', ') || '–'} | ${row.soundAfterSpeechEndMs ?? '–'} | ${row.longtasks} (${row.longtaskMaxMs}) | ${row.cuePlayed ? 'yes' : ''} | ${row.spokenEqualsReply ? 'yes' : 'NO'} |`)
}
