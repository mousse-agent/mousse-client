// TEST ONLY (ci/voice-noise-resume-live). `node reanalyze.mjs <events.json>`: the scenario rows again from a run's saved
// events (each scenario is a question, then a sound: two say-starts, in the order of SCENARIOS or VOICE_SCENARIOS).
import { readFileSync } from 'node:fs'
import { chosen, scenarioRow } from './scenarios.mjs'

const events = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const says = events.map((event, index) => (event.ev === 'say-start' ? index : -1)).filter((index) => index >= 0)
// Each scenario ends where the next one begins.
console.log(JSON.stringify(chosen().map((name, n) => scenarioRow(name, events.slice(0, says[2 * n + 2] ?? events.length), says[2 * n], says[2 * n + 1])), null, 1))
