// TEST ONLY (ci/voice-opening-live). `node table2.mjs <out dir>`: the streaming review's numbers from every session.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { turnsOf2 } from './analyze2.mjs'

const dir = process.argv[2]
const med = (a) => { const s = a.filter((v) => typeof v === 'number').sort((x, y) => x - y); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2) }
const range = (a) => { const s = a.filter((v) => typeof v === 'number'); return s.length ? `${Math.min(...s)}–${Math.max(...s)}` : '-' }
for (const file of readdirSync(dir).filter((f) => f.endsWith('-events.json')).sort()) {
  const events = JSON.parse(readFileSync(join(dir, file), 'utf8'))
  const rows = turnsOf2(events)
  const notes = (() => { try { return JSON.parse(readFileSync(join(dir, file.replace('-events.json', '-turns.json')), 'utf8')).notes } catch { return [] } })()
  console.log(`\n== ${file}  turns ${rows.length}  notes ${JSON.stringify(notes)}`)
  if (file.includes('-onset-')) {
    rows.forEach((r, i) => { r.cold = i === 0 })
    for (const name of ['comma', 'runon', 'greeting', 'slowpara']) {
      const mine = rows.filter((r) => r.case === name)
      if (!mine.length) continue
      const warm = mine.filter((r) => !r.cold)
      console.log(` ${name.padEnd(9)} n=${mine.length} onset ${JSON.stringify(mine.map((r) => r.onsetMs))} warm med ${med(warm.map((r) => r.onsetMs))} (${range(warm.map((r) => r.onsetMs))})${mine.some((r) => r.cold) ? ` cold ${mine.find((r) => r.cold).onsetMs}` : ''} heard med ${med(mine.map((r) => r.heardMs))} | eq ${mine.every((r) => r.spokenEqualsReply)} rep ${mine.some((r) => r.repeats)} | clicks ${mine.reduce((s, r) => s + r.clicks, 0)} late ${mine.reduce((s, r) => s + r.lateStarts, 0)} stalls ${mine.reduce((s, r) => s + r.stalls, 0)} | regions ${mine.map((r) => r.regions).join(',')} gaps ${JSON.stringify(mine.map((r) => r.gapsMs))} | soundBeforeTextDone ${mine.map((r) => r.soundBeforeTextDone).join(',')}`)
    }
    const focus = rows.flatMap((r) => r.focusEvents)
    console.log(` focus element events: ${focus.length} (waiting ${focus.filter((e) => e === 'waiting').length}, stalled ${focus.filter((e) => e === 'stalled').length}, pause ${focus.filter((e) => e === 'pause').length})`)
  } else {
    for (const r of rows) console.log(' ', JSON.stringify({ case: r.case, player: r.player, onset: r.onsetMs, eq: r.spokenEqualsReply, rep: r.repeats, clicks: r.clicks, late: r.lateStarts, stalls: r.stalls, regions: r.regions, gaps: r.gapsMs, failed: r.failed, taps: r.taps, tapAfterSound: r.tapAfterSoundMs, soundAfterTap: r.soundAfterTap, offAfterTap: r.soundOffAfterTapMs, resumes: r.resumes, focus: r.focusEvents.filter((e) => e !== 'waiting' && e !== 'playing') }))
    const vis = events.filter((e) => e.ev === 'visibility' || e.ev === 'context-state' || (e.focus && e.ev === 'pause')).map((e) => `${Math.round(e.t)}:${e.ev}${e.state ? `=${e.state}` : ''}`)
    console.log('  visibility/context/focus-pause:', vis.join(' '))
  }
}
