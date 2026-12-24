// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { BrowserControl, HOLD_BEAT_MS, CONTROL_VIEW_ONLY_TEXT, IDLE_GIVE_BACK_MS, RECONNECT_PASSIVE_TEXT, RESUME_UNKNOWN_TEXT, type ControlState, type HoldRequest } from '../../src/connection/browserControl'
import { BrowserInputSender, GIVE_UP_AFTER_MS, NOT_CONFIRMED_TEXT, NOT_SENT_TEXT, MAX_UNANSWERED, MERGE_MS, UNREACHABLE_AFTER_MS, type BrowserAck, type BrowserSent } from '../../src/connection/browserInput'

const click = (x = 1) => ({ kind: 'click', x, y: 2 })
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

function setup(options: { heldElsewhere?: boolean; answer?: (inputs: BrowserSent[]) => Promise<{ acks: BrowserAck[]; lastSeq: number }> } = {}) {
  const holds: HoldRequest[] = []
  const sent: BrowserSent[][] = []
  const states: ControlState[] = []
  let count = 0
  let elsewhere = options.heldElsewhere ?? false
  const control = new BrowserControl({
    transport: {
      hold: async (request) => {
        holds.push(request)
        if (request.op === 'take') {
          if (elsewhere && !request.force) throw new NetError('held_elsewhere', 'Held in another window.')
          elsewhere = false
          return { hold: { id: `h${++count}`, lastSeq: 7 } }
        }
        return {}
      },
      send: (_holdId, inputs) => {
        sent.push(inputs)
        return options.answer ? options.answer(inputs) : Promise.resolve({ acks: inputs.map((input) => ({ seq: input.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq })
      },
    },
    listener: (state) => states.push(state),
  })
  return { control, holds, sent, states, last: () => states.at(-1)! }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('taking control of the browser', () => {
  it('takes once without force, renews every 5 s, and releases on Hand back', async () => {
    const { control, holds, last } = setup()
    await control.take()
    expect(holds).toEqual([{ op: 'take' }])
    expect(last().phase).toBe('held')
    control.setAsks(true)
    await vi.advanceTimersByTimeAsync(HOLD_BEAT_MS * 2)
    expect(holds.filter((h) => h.op === 'renew')).toEqual([{ op: 'renew', holdId: 'h1' }, { op: 'renew', holdId: 'h1' }])
    control.release()
    expect(holds.at(-1)).toEqual({ op: 'release', holdId: 'h1' })
    expect(last()).toMatchObject({ phase: 'view', ended: 'released' })
    await vi.advanceTimersByTimeAsync(HOLD_BEAT_MS * 3)
    expect(holds.filter((h) => h.op === 'renew')).toHaveLength(2)
  })

  it('says someone else holds it and never forces on its own; Take over forces', async () => {
    const { control, holds, last } = setup({ heldElsewhere: true })
    await control.take()
    expect(last().phase).toBe('elsewhere')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(holds.every((h) => h.op !== 'take' || !h.force)).toBe(true)
    await control.takeOver()
    expect(holds.at(-1)).toEqual({ op: 'take', force: true })
    expect(last().phase).toBe('held')
  })

  it('gives it back after 15 s without input, and each input resets the time', async () => {
    const { control, holds, last } = setup()
    await control.take()
    control.setInputReady(true)
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS - 1_000)
    control.send(click())
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS - 1_000)
    expect(last().phase).toBe('held')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(last()).toMatchObject({ phase: 'view', ended: 'idle' })
    expect(holds.at(-1)).toEqual({ op: 'release', holdId: 'h1' })
  })

  it('keeps it while the agent asks for a person, then times out once it stops asking', async () => {
    const { control, last } = setup()
    control.setAsks(true)
    await control.take()
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS * 3)
    expect(last().phase).toBe('held')
    control.setAsks(false)
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS)
    expect(last().ended).toBe('idle')
  })

  it('keeps a hold taken with the switch until the person hands it back, with no idle give-back', async () => {
    const { control, holds, last } = setup()
    await control.take({ keep: true })
    expect(last()).toMatchObject({ phase: 'held', kept: true })
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS * 4)
    expect(last().phase).toBe('held')
    expect(holds.filter((h) => h.op === 'release')).toHaveLength(0)
    // Input doesn't start an idle time either.
    control.setInputReady(true)
    control.send(click())
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS * 2)
    expect(last().phase).toBe('held')
    // The agent asking and then stopping doesn't start one.
    control.setAsks(true)
    control.setAsks(false)
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS * 2)
    expect(last().phase).toBe('held')
    control.release()
    expect(last()).toMatchObject({ phase: 'view', ended: 'released' })
    expect(last().kept).toBeUndefined()
    // Taken again without the switch: the idle give-back is back.
    await control.take()
    expect(last().kept).toBeUndefined()
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS)
    expect(last().ended).toBe('idle')
  })

  it('keeps a Take over made with the switch, until the app goes to the background', async () => {
    const elsewhere = setup({ heldElsewhere: true })
    await elsewhere.control.take({ keep: true })
    expect(elsewhere.last().phase).toBe('elsewhere')
    expect(elsewhere.last().kept).toBeUndefined()
    await elsewhere.control.takeOver({ keep: true })
    expect(elsewhere.last()).toMatchObject({ phase: 'held', kept: true })
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS * 2)
    expect(elsewhere.last().phase).toBe('held')
    // The app going to the background still gives it back at once.
    elsewhere.control.background()
    expect(elsewhere.last()).toMatchObject({ phase: 'view', ended: 'background' })
  })

  it('keeps a kept hold kept when a tab operation moves it; a hold given to a view without one goes back when idle', async () => {
    const kept = setup()
    await kept.control.take({ keep: true })
    kept.control.adoptHold({ id: 'tab-hold', lastSeq: 0 })
    expect(kept.last()).toMatchObject({ phase: 'held', kept: true })
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS * 2)
    expect(kept.last().phase).toBe('held')

    const given = setup()
    given.control.adoptHold({ id: 'tab-hold', lastSeq: 0 })
    expect(given.last().kept).toBeUndefined()
    await vi.advanceTimersByTimeAsync(IDLE_GIVE_BACK_MS)
    expect(given.last().ended).toBe('idle')
  })

  it('releases at once when the app goes to the background, and when the screen closes', async () => {
    const first = setup()
    await first.control.take()
    first.control.background()
    expect(first.holds.at(-1)).toEqual({ op: 'release', holdId: 'h1' })
    expect(first.last().ended).toBe('background')
    const second = setup()
    await second.control.take()
    second.control.dispose()
    expect(second.holds.at(-1)).toEqual({ op: 'release', holdId: 'h1' })
  })

  it('tells apart why control ended', async () => {
    for (const reason of ['taken', 'expired', 'tab-closed', 'closed'] as const) {
      const { control, holds, last } = setup()
      await control.take()
      control.heard({ holdEnded: reason })
      expect(last()).toMatchObject({ phase: 'view', ended: reason })
      // The computer ended it: nothing to give back.
      expect(holds.some((h) => h.op === 'release')).toBe(false)
    }
    const { control, last } = setup()
    await control.take()
    control.heard({ holder: 'another-view' })
    expect(last().ended).toBe('taken')
  })

  it('refuses input until a fresh picture is on screen', async () => {
    const { control, sent } = setup()
    await control.take()
    const refused = await control.send(click()).done
    expect(refused).toMatchObject({ status: 'refused', reason: 'not-ready' })
    control.setInputReady(true)
    const applied = control.send(click())
    await vi.advanceTimersByTimeAsync(0)
    expect(await applied.done).toMatchObject({ status: 'applied' })
    expect(sent).toHaveLength(1)
  })

  it('lets a held button go when the picture blips, but no new press', async () => {
    const { control, sent } = setup()
    await control.take()
    control.setInputReady(true)
    const down = control.send({ kind: 'pointer', type: 'down', x: 10, y: 10, button: 'left', buttons: 1 }, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(await down.done).toMatchObject({ status: 'applied' })
    // A redraw failed: no fresh picture on screen, the hold goes on.
    control.setInputReady(false)
    expect(await control.send({ kind: 'pointer', type: 'down', x: 20, y: 20, button: 'left', buttons: 1 }, 1).done).toMatchObject({ status: 'refused', reason: 'not-ready' })
    const up = control.send({ kind: 'pointer', type: 'up', x: 10, y: 10, button: 'left', buttons: 0 }, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(await up.done).toMatchObject({ status: 'applied' })
    expect(sent.flat().map((one) => (one as { input?: { type?: string } }).input?.type)).toEqual(['down', 'up'])
  })

  it('on a drop ends control and drops what waits; once back it gives the old hold back and only the person takes a fresh one', async () => {
    const pending: Array<() => void> = []
    const { control, holds, sent, last } = setup({
      answer: (inputs) => new Promise((resolve) => pending.push(() => resolve({ acks: inputs.map((i) => ({ seq: i.seq, status: 'applied' as const })), lastSeq: 99 }))),
    })
    await control.take()
    control.setInputReady(true)
    const waiting = control.send(click())
    await vi.advanceTimersByTimeAsync(0)
    expect(sent[0]).toEqual([{ seq: 8, input: click() }])
    control.disconnected()
    expect(await waiting.done).toMatchObject({ status: 'refused', reason: 'not-held' })
    expect(last().phase).toBe('view')
    // The old answer comes late: it changes nothing.
    pending[0]!()
    await flush()
    await vi.advanceTimersByTimeAsync(HOLD_BEAT_MS * 2)
    expect(holds.filter((h) => h.op === 'renew')).toHaveLength(0)
    control.reconnected()
    await flush()
    expect(holds.filter((h) => h.op !== 'renew')).toEqual([{ op: 'take' }, { op: 'release', holdId: 'h1' }])
    expect(last()).toMatchObject({ phase: 'view', note: RECONNECT_PASSIVE_TEXT })
    // Nothing more goes back when the view is heard again.
    control.reconnected()
    await control.take()
    expect(holds.filter((h) => h.op !== 'renew')).toHaveLength(3)
    expect(last().phase).toBe('held')
    // Input waits for a fresh picture after the drop.
    expect(last().usable).toBe(false)
    control.setInputReady(true)
    control.send(click(5))
    await vi.advanceTimersByTimeAsync(0)
    // The fresh hold's own numbering (its lastSeq 7), not the old sender's next number.
    expect(sent[1]).toEqual([{ seq: 8, input: click(5) }])
  })

  it('keeps typing through a new picture’s moment to show, but not after a drop until a fresh picture', async () => {
    const { control, sent } = setup()
    await control.take()
    expect((await control.send({ kind: 'type', text: 'a' }).done).reason).toBe('not-ready')
    control.setInputReady(true)
    control.setInputReady(false)
    control.send({ kind: 'type', text: 'b' })
    expect((await control.send(click()).done).reason).toBe('not-ready')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.flat().map((s) => ('input' in s ? s.input.kind : 'skip'))).toEqual(['type'])
    control.disconnected()
    control.reconnected()
    await control.take()
    expect(control.current.phase).toBe('held')
    expect((await control.send({ kind: 'type', text: 'c' }).done).reason).toBe('not-ready')
    control.setInputReady(true)
    expect(control.current.typable).toBe(true)
  })

  it('marks focus pending from a press until its answer comes', async () => {
    let answer: (() => void) | undefined
    const { control, last } = setup({
      answer: (inputs) => new Promise((resolve) => { answer = () => resolve({ acks: inputs.map((i) => ({ seq: i.seq, status: 'applied' as const, focus: { kind: 'password' as const, generation: 5 } })), lastSeq: inputs.at(-1)!.seq }) }),
    })
    await control.take()
    control.setInputReady(true)
    control.send(click())
    expect(last().focusPending).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    answer!()
    await flush()
    expect(last().focusPending).toBeUndefined()
    expect(last().focus).toEqual({ kind: 'password', generation: 5 })
  })

  it('keeps focus pending after a press that timed out, until a fresh report; a press refused recovers', async () => {
    const answers: Array<(inputs: BrowserSent[]) => { acks: BrowserAck[]; lastSeq: number } | undefined> = []
    const { control, last } = setup({
      answer: (inputs) => {
        const reply = answers.shift()?.(inputs)
        return reply ? Promise.resolve(reply) : new Promise(() => undefined)
      },
    })
    await control.take()
    control.setInputReady(true)
    // The first press is never answered: given up after 10 s, it may have moved focus anywhere.
    answers.push(() => undefined)
    control.send(click())
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS + 1_000)
    expect(last().focusPending).toBe(true)
    // A report from the stream ends it.
    control.heardFocus({ kind: 'password', generation: 4 })
    expect(last().focusPending).toBeUndefined()
    expect(last().focus).toEqual({ kind: 'password', generation: 4 })

    // A press the page refused changed nothing: it recovers as soon as it is answered.
    answers.push((inputs) => ({ acks: inputs.map((i) => ({ seq: i.seq, status: 'refused' as const, reason: 'page-changed' })), lastSeq: inputs.at(-1)!.seq }))
    control.send(click())
    expect(last().focusPending).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    await flush()
    expect(last().focusPending).toBeUndefined()
  })

  it('uses only focus reports heard during the current hold', async () => {
    const { control, last } = setup()
    // Before any hold: ignored.
    control.heardFocus({ kind: 'text', generation: 1 })
    expect(control.current.focus).toBeUndefined()
    await control.take()
    expect(last().focus).toBeUndefined()
    control.heardFocus({ kind: 'text', generation: 2 })
    expect(last().focus).toEqual({ kind: 'text', generation: 2 })
    // Handed back and taken again: the report from the hold before is gone until a new one comes.
    control.release()
    await control.take()
    expect(last().phase).toBe('held')
    expect(last().focus).toBeUndefined()
  })

  it('takes the focus the take’s own answer reports', async () => {
    const control = new BrowserControl({
      transport: { hold: async () => ({ hold: { id: 'h', lastSeq: 0 }, focus: { kind: 'text', generation: 7 } }), send: async () => ({ acks: [], lastSeq: 0 }) },
      listener: () => undefined,
    })
    await control.take()
    expect(control.current.focus).toEqual({ kind: 'text', generation: 7 })
  })

  it('gives the hold from before the drop back first: a take waits for that release, as the computer may name it the same', async () => {
    let released: () => void = () => undefined
    const holds: string[] = []
    const control = new BrowserControl({
      transport: {
        hold: (request) => {
          holds.push(request.op)
          return request.op === 'release' ? new Promise((done) => { released = () => done({}) }) : Promise.resolve({ hold: { id: 'h1', lastSeq: 0 } })
        },
        send: async () => ({ acks: [], lastSeq: 0 }),
      },
      listener: () => undefined,
    })
    await control.take()
    control.disconnected()
    control.reconnected()
    const taking = control.take()
    await flush()
    expect(holds).toEqual(['take', 'release'])
    released()
    await taking
    expect(holds).toEqual(['take', 'release', 'take'])
    expect(control.current.phase).toBe('held')
    // Nothing held at the next drop: nothing to give back.
    control.release()
    control.disconnected()
    control.reconnected()
    expect(holds).toHaveLength(4)
  })

  it('takes a view heard again while a take is on its way as no reconnect', async () => {
    const { control, holds, last } = setup()
    const taking = control.take()
    control.reconnected()
    await taking
    expect(last().phase).toBe('held')
    expect(last().note).toBeUndefined()
    expect(holds.map((h) => h.op)).toEqual(['take'])
  })

  it('ends when the browser closes, gives the hold back, and never takes it again by itself', async () => {
    const { control, holds } = setup()
    await control.take()
    control.closed()
    expect(control.current).toMatchObject({ phase: 'view', ended: 'closed' })
    control.disconnected()
    control.reconnected()
    await flush()
    expect(holds).toEqual([{ op: 'take' }, { op: 'release', holdId: 'h1' }])
  })

  it('says a view-only phone calmly', async () => {
    const viewOnly = new BrowserControl({ transport: { hold: async () => { throw new NetError('forbidden') }, send: async () => ({ acks: [], lastSeq: 0 }) }, listener: () => undefined })
    await viewOnly.take()
    expect(viewOnly.current.phase).toBe('unsupported')
  })
})

describe('a hold a tab operation gives', () => {
  beforeEach(() => vi.useRealTimers())

  it('is held as if taken, with a fresh input count and focus unknown, and a later one replaces it without a release', async () => {
    const holds: HoldRequest[] = []
    const sends: Array<{ holdId: string; seqs: number[] }> = []
    const control = new BrowserControl({
      transport: {
        hold: async (request) => { holds.push(request); return {} },
        send: async (holdId, inputs) => { sends.push({ holdId, seqs: inputs.map((input) => input.seq) }); return { acks: inputs.map((input) => ({ seq: input.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq } },
      },
      listener: () => undefined,
    })
    control.adoptHold({ id: 'h1', lastSeq: 5 })
    expect(control.current.phase).toBe('held')
    expect(control.current.focus).toBeUndefined()
    control.setInputReady(true)
    await control.send({ kind: 'reload' }).done
    expect(sends.at(-1)).toEqual({ holdId: 'h1', seqs: [6] })
    // The same hold again changes nothing.
    control.adoptHold({ id: 'h1', lastSeq: 0 })
    await control.send({ kind: 'reload' }).done
    expect(sends.at(-1)).toEqual({ holdId: 'h1', seqs: [7] })
    control.adoptHold({ id: 'h2', lastSeq: 0 })
    await control.send({ kind: 'reload' }).done
    expect(sends.at(-1)).toEqual({ holdId: 'h2', seqs: [1] })
    expect(holds).toEqual([])
    control.dispose()
  })

  it('refuses all input but letting go of a button while a tab operation is on its way, and types only after a new focus report', async () => {
    const control = new BrowserControl({
      transport: {
        hold: async () => ({}),
        send: async (_holdId, inputs) => ({ acks: inputs.map((input) => ({ seq: input.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq }),
      },
      listener: () => undefined,
    })
    control.adoptHold({ id: 'h1', lastSeq: 0 })
    control.setInputReady(true)
    control.heardFocus({ kind: 'text', generation: 2 })
    expect(control.current.typable).toBe(true)
    control.setSwitching(true)
    expect(control.current.typable).toBe(false)
    expect(control.current.usable).toBe(false)
    expect((await control.send({ kind: 'type', text: 'x' }).done).status).toBe('refused')
    expect((await control.send({ kind: 'reload' }).done).status).toBe('refused')
    expect((await control.send({ kind: 'pointer', type: 'up', x: 1, y: 1 } as never).done).status).toBe('applied')
    // Answered without a new hold: still held, but the field known before is not the one now.
    control.setSwitching(false)
    expect(control.current.phase).toBe('held')
    expect(control.current.focus).toBeUndefined()
    expect(control.current.focusPending).toBe(true)
    control.heardFocus({ kind: 'text', generation: 1 })
    expect(control.current.focusPending).toBeUndefined()
    control.dispose()
  })
})

describe('BrowserControl.resume', () => {
  beforeEach(() => vi.useRealTimers())

  function control(sendDelay?: Promise<void>) {
    const holds: HoldRequest[] = []
    const order: string[] = []
    const made = new BrowserControl({
      transport: {
        hold: async (r) => { holds.push(r); order.push(`hold:${r.op}`); return r.op === 'take' ? { hold: { id: 'h1', lastSeq: 0 } } : {} },
        send: async (_h, inputs) => { if (sendDelay) await sendDelay; order.push('send'); return { acks: inputs.map((i) => ({ seq: i.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq } },
      },
      listener: () => undefined,
    })
    return { made, holds, order }
  }

  it('answers input already taken first, then resumes with this hold, then gives back that same hold', async () => {
    let letGo: () => void = () => undefined
    const { made, holds, order } = control(new Promise<void>((done) => { letGo = done }))
    await made.take()
    made.setInputReady(true)
    made.send({ kind: 'reload' })
    const call = vi.fn(async (holdId: string) => { order.push(`resume:${holdId}`) })
    const resumed = made.resume('r1', call)
    await new Promise((done) => setTimeout(done, 30))
    expect(call).not.toHaveBeenCalled()
    letGo()
    expect(await resumed).toBe(true)
    expect(order).toEqual(['hold:take', 'send', 'resume:h1', 'hold:release'])
    expect(holds.at(-1)).toEqual({ op: 'release', holdId: 'h1' })
    expect(made.current.phase).toBe('view')
  })

  it('keeps control and says why on a refusal or an unknown outcome, and never sends it again', async () => {
    for (const [error, note, phase] of [
      [new NetError('stale_ask'), 'The agent no longer asks on this page.', 'held'],
      [new NetError('deadline_exceeded'), RESUME_UNKNOWN_TEXT, 'held'],
      [new NetError('forbidden'), CONTROL_VIEW_ONLY_TEXT, 'held'],
      [new NetError('hold_ended'), undefined, 'view'],
    ] as const) {
      const { made, holds } = control()
      await made.take()
      const call = vi.fn(async () => { throw error })
      expect(await made.resume('r1', call)).toBe(false)
      expect(call).toHaveBeenCalledTimes(1)
      expect([made.current.phase, made.current.note]).toEqual([phase, note])
      expect(holds.filter((h) => h.op === 'release')).toEqual([])
      made.dispose()
    }
  })

  it('gives back nothing when the link dropped or another hold replaced this one while the Resume was on its way', async () => {
    for (const how of ['dropped', 'replaced'] as const) {
      const { made, holds } = control()
      await made.take()
      let answer: () => void = () => undefined
      const resumed = made.resume('r1', () => new Promise<void>((done) => { answer = done }))
      await new Promise((done) => setTimeout(done, 0))
      if (how === 'dropped') made.disconnected()
      else made.adoptHold({ id: 'h2', lastSeq: 0 })
      answer()
      expect(await resumed).toBe(true)
      expect(holds.filter((h) => h.op === 'release')).toEqual([])
      // A second Resume while one is on its way is not sent.
      made.dispose()
    }
    const { made } = control()
    await made.take()
    const call = vi.fn(() => new Promise<void>(() => undefined))
    void made.resume('r1', call)
    await new Promise((done) => setTimeout(done, 0))
    expect(await made.resume('r1', call)).toBe(false)
    expect(call).toHaveBeenCalledTimes(1)
  })
})

describe('the input sender', () => {
  function sender(answer: (inputs: BrowserSent[]) => Promise<{ acks: BrowserAck[]; lastSeq: number }>, lastSeq = 0) {
    const sent: BrowserSent[][] = []
    const health: string[] = []
    const made = new BrowserInputSender({ lastSeq, send: (inputs) => { sent.push(inputs); return answer(inputs) }, health: (h) => health.push(h) })
    return { made, sent, health }
  }
  const apply = (inputs: BrowserSent[]) => Promise.resolve({ acks: inputs.map((i) => ({ seq: i.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)!.seq })
  const never = () => new Promise<never>(() => undefined)

  it('numbers inputs from the hold’s lastSeq, each with its picture', async () => {
    const { made, sent } = sender(apply, 4)
    made.push(click(1), 10)
    await vi.advanceTimersByTimeAsync(0)
    made.push(click(2), 11)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.flat()).toEqual([{ seq: 5, picture: 10, input: click(1) }, { seq: 6, picture: 11, input: click(2) }])
  })

  it('merges pointer moves within 25 ms', async () => {
    const { made, sent } = sender(apply)
    made.push({ kind: 'pointer', type: 'move', x: 1, y: 1, buttons: 0 })
    made.push({ kind: 'pointer', type: 'move', x: 2, y: 2, buttons: 0 })
    made.push({ kind: 'pointer', type: 'move', x: 3, y: 3, buttons: 0 })
    await vi.advanceTimersByTimeAsync(MERGE_MS)
    expect(sent).toEqual([[{ seq: 1, input: { kind: 'pointer', type: 'move', x: 3, y: 3, buttons: 0 } }]])
  })

  it('never changes what an input carries once sent: a move after a failed send gets its own number', async () => {
    let round = 0
    const { made, sent } = sender((inputs) => {
      round += 1
      // The first send fails on the way: it may or may not have reached the page.
      if (round === 1) return Promise.reject(new Error('link lost'))
      return apply(inputs)
    })
    const move = (x: number) => ({ kind: 'pointer' as const, type: 'move' as const, x, y: x, buttons: 0 })
    made.push(move(1))
    await vi.advanceTimersByTimeAsync(MERGE_MS)
    expect(sent).toHaveLength(1)
    // During the backoff another move comes: it is not merged into the one already tried.
    const second = made.push(move(2))
    expect(second.seq).toBe(2)
    await vi.advanceTimersByTimeAsync(5_000)
    const resent = sent.slice(1).flat()
    expect(resent.find((s) => s.seq === 1)).toEqual({ seq: 1, input: move(1) })
    expect(resent.find((s) => s.seq === 2)).toEqual({ seq: 2, input: move(2) })
  })

  it('takes at most 24 unanswered', async () => {
    const { made } = sender(never)
    for (let i = 0; i < MAX_UNANSWERED; i++) made.push(click(i))
    const over = await made.push(click(99)).done
    expect(over).toMatchObject({ status: 'refused', reason: 'busy' })
    expect(made.unanswered).toBe(MAX_UNANSWERED)
  })

  it('sends again on gap or busy, never on invalid or dropped', async () => {
    let round = 0
    const { made, sent } = sender((inputs) => {
      round += 1
      if (round === 1) return Promise.resolve({ acks: [{ seq: 1, status: 'refused', reason: 'busy' }, { seq: 2, status: 'refused', reason: 'invalid' }, { seq: 3, status: 'refused', reason: 'gap' }, { seq: 4, status: 'refused', reason: 'dropped' }], lastSeq: 0 })
      return apply(inputs)
    })
    const answers = [1, 2, 3, 4].map((x) => made.push(click(x)).done)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sent.slice(1).flat().map((s) => s.seq).sort()).toEqual([1, 3])
    expect((await Promise.all(answers)).map((a) => a.status)).toEqual(['applied', 'refused', 'applied', 'refused'])
  })

  it('says it can’t reach the page after 3 s, and drops what waits after 10 s', async () => {
    const { made, health } = sender(never)
    const done = made.push(click()).done
    await vi.advanceTimersByTimeAsync(UNREACHABLE_AFTER_MS)
    expect(made.health).toBe('unreachable')
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS - UNREACHABLE_AFTER_MS)
    expect(await done).toMatchObject({ status: 'refused', reason: 'dropped' })
    expect(health).toContain('unreachable')
  })

  it('says a sent input that timed out was not confirmed, and one never sent was not sent', async () => {
    const tried = sender(never)
    const first = tried.made.push(click(1)).done
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS + 1_000)
    expect(await first).toMatchObject({ reason: 'dropped', text: NOT_CONFIRMED_TEXT })

    // Its send never ran: the time passed before any of its timers did.
    const calls: BrowserSent[] = []
    const timers: Array<{ fn: () => void; ms: number }> = []
    const stuck = new BrowserInputSender({
      send: (inputs) => { calls.push(...inputs); return never() },
      setTimer: (fn, ms) => { timers.push({ fn, ms }); return { clear: () => undefined } },
    })
    const second = stuck.push(click(2)).done
    vi.setSystemTime(Date.now() + GIVE_UP_AFTER_MS + 1_000)
    for (const timer of timers.filter((t) => t.ms > 0)) timer.fn()
    expect(await second).toMatchObject({ reason: 'dropped', text: NOT_SENT_TEXT })
    // Only its number went, as a skip: the input itself never did.
    expect(calls.every((call) => 'skip' in call)).toBe(true)
  })

  it('stays unreachable after an input becomes a skip, until a reply takes it away', async () => {
    let answer: (() => void) | undefined
    const { made } = sender((inputs) => new Promise((resolve) => {
      answer = () => resolve({ acks: inputs.map((i) => ({ seq: i.seq, status: 'refused' as const, reason: 'skipped' })), lastSeq: inputs.at(-1)!.seq })
    }))
    made.push(click())
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS + 5_000)
    expect(made.health).toBe('unreachable')
    answer!()
    await vi.advanceTimersByTimeAsync(10)
    // The skip may go out again on its own; once a reply removes it, health is ok.
    answer?.()
    await vi.advanceTimersByTimeAsync(10)
    expect(made.unanswered).toBe(0)
    expect(made.health).toBe('ok')
  })

  it('stays unreachable when a new input comes while an older skip waits for its reply', async () => {
    const { made } = sender(never)
    made.push(click(1))
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS + 1_000)
    expect(made.health).toBe('unreachable')
    // A fresh input: the skip before it is still unanswered.
    made.push(click(2))
    await vi.advanceTimersByTimeAsync(0)
    expect(made.health).toBe('unreachable')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(made.health).toBe('unreachable')
  })

  it('sends nothing after it closes, and has no later replay', async () => {
    const { made, sent } = sender(apply)
    made.close()
    expect(await made.push(click()).done).toMatchObject({ reason: 'not-held' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sent).toHaveLength(0)
  })
})
