import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarize, summary } from './summary.mjs'

const passed = {
  run: 'a1', result: 'passed', chosen: ['pair-and-talk'], scenarios: [{ name: 'pair-and-talk', result: 'passed' }],
  steps: [{ name: 'pairs', seenBy: 'desktop record', ok: true }], consent: { confirmed: 1, cancelled: 1 },
  simulated: ['SIMULATED system confirmation (bench stand-in, not Touch ID): the desktop'], phoneConfirmation: 'NO PROMPT: no screen lock', cleanedUp: true,
}
const mixed = {
  run: 'b2', result: 'failed', problem: '1 scenario(s) failed', chosen: ['private-start', 'confirm'],
  scenarios: [{ name: 'private-start', result: 'failed', problem: 'the server held 1|2' }, { name: 'confirm', result: 'not offered yet', missing: ['no route a', 'no route b'] }],
  steps: [{ name: 'ok one', seenBy: 'x', ok: true }, { name: 'Bea sees', seenBy: "another member's own device", ok: false, problem: 'refused' }], cleanedUp: ['the emulator: did not stop'],
}

test('a run that passed says so, with its simulated parts', () => {
  const { lines, counts } = summarize(passed)
  assert.deepEqual(counts, { passed: 1, failed: 0, notOffered: 0 })
  const text = lines.join('\n')
  assert.match(text, /### Run a1: passed/)
  assert.match(text, /1 Confirm, 1 Cancel/)
  assert.match(text, /- SIMULATED system confirmation/)
  assert.match(text, /- NO PROMPT/)
})

test('failed and not offered scenarios are each named with why, and the first failed step', () => {
  const text = summarize(mixed).lines.join('\n')
  assert.match(text, /\| private-start \| failed \| the server held 1\\\|2 \|/)
  assert.match(text, /\| confirm \| not offered yet \| no route a; no route b \|/)
  assert.match(text, /First failed step: Bea sees \[another member's own device\]: refused/)
  assert.match(text, /Not everything was taken down/)
})

test('the job may pass only when every run passed; not offered yet never makes it pass', () => {
  assert.equal(summary([{ report: passed }]).allPassed, true)
  const notOffered = { ...passed, result: 'failed', scenarios: [{ name: 'confirm', result: 'not offered yet', missing: ['x'] }] }
  const both = summary([{ report: passed }, { report: notOffered }])
  assert.equal(both.allPassed, false)
  assert.deepEqual(both.totals, { passed: 1, failed: 0, notOffered: 1 })
  assert.match(both.text, /Total: passed 1, failed 0, not offered yet 1\. Not every run passed\./)
})

test('no report at all is no pass', () => {
  const none = summary([])
  assert.equal(none.allPassed, false)
  assert.match(none.text, /No report was written/)
})
