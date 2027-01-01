// @vitest-environment node
// How the live row of a running turn keeps what it says readable (heldStep.ts).
import { describe, expect, it } from 'vitest'
import { EMPTY_LINE, HEADLINE_MS, holdStep, STEP_MS, type HeldLine, type HeldStep } from '../../src/ui/timeline/heldStep'

const run = (detail: string): HeldStep => ({ kind: 'running-tool', label: 'Running Bash…', detail, tool: 'Bash' })
const ran = (detail: string): HeldStep => ({ kind: 'ran-tool', label: 'Ran', detail, tool: 'Bash' })
const read = (detail: string): HeldStep => ({ kind: 'running-tool', label: 'Running Read…', detail, tool: 'Read' })
const THINKS: HeldStep = { kind: 'thinking', label: 'Thinking…' }

/** What the line shows over time, each from when: `steps` are the turn's, each from a time on; looked at when it asks to. */
function shownOver(steps: Array<[at: number, step: HeldStep | null]>, until: number, hold = STEP_MS) {
  let line: HeldLine<HeldStep> = EMPTY_LINE
  const said: Array<[number, string]> = []
  let now = 0
  let next = 0
  while (now <= until) {
    while (next < steps.length && steps[next]![0] <= now) next += 1
    const held = holdStep(line, steps[next - 1]?.[1] ?? null, now, hold)
    line = held.line
    const words = line.shown ? `${line.shown.label} ${line.shown.detail ?? ''}`.trim() : ''
    if (said.at(-1)?.[1] !== words) said.push([now, words])
    const times = [steps[next]?.[0], held.again === undefined ? undefined : now + held.again].filter((time): time is number => time !== undefined)
    if (!times.length) break
    now = Math.min(...times)
  }
  return said
}

describe('a live row’s step', () => {
  it('shows the first at once, and nothing as soon as there is nothing to say', () => {
    expect(shownOver([[0, run('a')], [100, null]], 2000)).toEqual([[0, 'Running Bash… a'], [100, '']])
  })

  it('stays long enough to read, then goes to the newest, however many came meanwhile', () => {
    expect(shownOver([[0, run('a')], [100, run('b')], [200, read('c')], [300, run('d')]], 3000)).toEqual([[0, 'Running Bash… a'], [STEP_MS, 'Running Bash… d']])
  })

  it('says the end of the same call sooner', () => {
    expect(shownOver([[0, run('a')], [100, ran('a')]], 3000)).toEqual([[0, 'Running Bash… a'], [350, 'Ran a']])
  })

  it('passes over a thought that was a blink, and shows one that lasts', () => {
    expect(shownOver([[0, run('a')], [700, THINKS], [800, read('b')]], 3000)).toEqual([[0, 'Running Bash… a'], [800, 'Running Read… b']])
    expect(shownOver([[0, run('a')], [700, THINKS]], 3000)).toEqual([[0, 'Running Bash… a'], [1100, 'Thinking…']])
  })

  it('does not flicker between two calls that take turns', () => {
    const turns = Array.from({ length: 12 }, (_, index): [number, HeldStep] => [index * 200, index % 2 ? read('b') : run('a')])
    expect(shownOver(turns, 2400).length).toBeLessThanOrEqual(3)
  })

  it('shows a headline’s words as they are written, and another headline only after its time', () => {
    const head = (detail: string): HeldStep => ({ kind: 'headline', label: '', detail })
    expect(shownOver([[0, head('Reading the')], [50, head('Reading the `store`')], [200, head('Next, the tests')]], 3000, HEADLINE_MS))
      .toEqual([[0, 'Reading the'], [50, 'Reading the `store`'], [HEADLINE_MS, 'Next, the tests']])
  })
})
