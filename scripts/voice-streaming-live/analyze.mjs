// TEST ONLY (ci/voice-streaming-live). `node analyze.mjs <results.json>`: one compact block per step.
import { readFileSync } from 'node:fs'

const results = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const pick = (events, names) => events.filter((event) => names.includes(event.ev))
const med = (values) => { const s = values.filter((v) => typeof v === 'number').sort((a, b) => a - b); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const r = (value) => (typeof value === 'number' ? Math.round(value) : value)
console.log('uid', results.uid, 'crashes', results.crashes?.length ?? 0)
for (const step of results.steps) {
  console.log(`\n== ${step.name}${step.error ? ` FAILED: ${step.error}` : ''}`)
  const events = step.events ?? []
  if (step.name.startsWith('1-')) {
    console.log(' value', JSON.stringify(step.value))
    for (const event of pick(events, ['load-timer-context', 'load-timer-context-500ms', 'context-made', 'context-after-300ms', 'context-state', 'first-sound-rendered'])) console.log(' ', JSON.stringify(event))
    for (const sample of step.samples) console.log('  sample', JSON.stringify(sample.page?.audio?.last ?? sample.page), 'players', JSON.stringify(sample.outside.players))
  }
  if (step.name.startsWith('4-')) {
    if (Array.isArray(step.value)) console.log(' element playing ms', step.value.map((one) => r(one.playingMs)).join(', '), 'median', r(med(step.value.map((one) => one.playingMs))))
    else if (step.value) for (const kind of ['warm', 'cold']) {
      const runs = step.value[kind]
      console.log(` ${kind}: heard ms ${runs.map((one) => r(one.heardMs)).join(', ')} (median ${r(med(runs.map((one) => one.heardMs)))}); rendered-seen ms median ${r(med(runs.map((one) => one.renderedSeenMs)))}; outputLatency ${r(runs[0].outputLatencyMs)} baseLatency ${r(runs[0].baseLatencyMs)}${kind === 'cold' ? `; context ready ms ${runs.map((one) => r(one.contextReadyMs)).join(', ')}` : ''}`)
    }
    for (const event of pick(events, ['context-made']).slice(0, 1)) console.log(' ', JSON.stringify(event))
  }
  if (step.name.startsWith('5-') || (step.name.startsWith('2-web') || step.name === '3-call-web')) {
    const parts = pick(events, ['part'])
    const late = parts.filter((part) => part.late)
    const arrivals = parts.map((part, i) => (i ? part.t - parts[i - 1].t : 0)).slice(1)
    console.log(` parts ${parts.length}, late ${late.length}${late.length ? ` (at ${late.map((p) => p.index).join(',')})` : ''}; arrival gaps ms median ${r(med(arrivals))} max ${r(Math.max(0, ...arrivals))}; hidden at arrival ${parts.filter((p) => p.visible === 'hidden').length}`)
    console.log(` gaps ${pick(events, ['gap']).length} ${JSON.stringify(pick(events, ['gap']).slice(0, 6).map((g) => ({ at: +g.at.toFixed(3), ms: +g.ms.toFixed(1) })))}; clicks ${pick(events, ['click']).length}; maxD2 ${step.reportsTail?.at(-1)?.maxD2}`)
    for (const event of pick(events, ['context-state', 'visibility', 'service-leave', 'service-action'])) console.log(' ', JSON.stringify(event))
  }
  if (step.name.startsWith('2-element') || step.name === '3-call-element') {
    for (const event of events.filter((event) => event.ev.startsWith('element-') || ['visibility', 'service-leave'].includes(event.ev))) console.log(' ', JSON.stringify(event))
  }
  if (step.name.startsWith('2-') || step.name.startsWith('3-')) {
    console.log(` service ${step.service ?? ''} notification ${step.notification ?? ''} awayAt ${step.awayAt ?? ''} backAt ${step.backAt ?? ''} ring ${step.ring ?? ''} accept ${step.accept ?? ''} hangup ${step.hangup ?? ''}`)
    for (const sample of step.samples) {
      const page = sample.page
      const audio = page?.audio ? `ctx ${page.audio.state} t=${page.audio.currentTime?.toFixed(2)} sound=${page.audio.last?.sound}` : ''
      const element = page?.element ? `el t=${page.element.currentTime?.toFixed(2)} paused=${page.element.paused}` : ''
      console.log(`  ${sample.phase ?? ''} @${sample.outside.at} page:${page?.unanswered ? 'UNANSWERED' : page?.visible} ${audio} ${element} | players ${sample.outside.players.map((p) => p.match(/state:\S+/)?.[0]).join(',') || 'none'} | focus ${sample.outside.focus.slice(0, 2).join(' / ')} | ${sample.outside.call}`)
    }
  }
}
