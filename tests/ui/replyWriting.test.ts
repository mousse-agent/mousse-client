// How a reply's text is written out: even steps of whole words, all of it on screen within about 0.7 s of coming.
import { describe, expect, it } from 'vitest'
import { BURST, ReplyWriter } from '../../src/ui/timeline/replyWriting'

const WORDS = 'The garden notes are in one file and the harvest list is in another so I will read both of them before I write the plan for the week. '
const prose = (length: number) => WORDS.repeat(Math.ceil(length / WORDS.length)).slice(0, length)

interface Came { at: number; text: string; arriving?: boolean; stands?: boolean }

/** Plays a reply that comes as `came` says, each step drawn `drawing` ms after it was asked for, from `start`'s clock. */
function play(writer: ReplyWriter, came: Came[], { from = 0, until, drawing = 20, asleep }: { from?: number; until: number; drawing?: number; asleep?: { from: number; to: number } }) {
  const shows: Array<{ at: number; text: string; stood: boolean }> = []
  const waiting = [...came]
  let text = ''
  let next: number | undefined
  for (let now = from; now <= until; now += 1) {
    while (waiting[0] && waiting[0].at <= now) {
      const { arriving = true, stands = false, ...entry } = waiting.shift()!
      text = entry.text
      const before = writer.shown
      writer.take(text, arriving, stands, now)
      if (writer.shown !== before) shows.push({ at: now, text: text.slice(0, writer.shown), stood: writer.stood })
      next = Math.min(next ?? Infinity, now + writer.pause)
    }
    if (next === undefined || now < next || (asleep && now >= asleep.from && now < asleep.to)) continue
    const before = writer.shown
    const wait = writer.step(now)
    // As ReplyText.tsx does: once the last step is drawn, and not sooner than the writer's pause.
    next = wait === undefined ? undefined : now + (writer.shown > before ? Math.max(drawing, writer.pause) : wait)
    if (writer.shown !== before) shows.push({ at: now + drawing, text: text.slice(0, writer.shown), stood: writer.stood })
  }
  return shows
}
/** A reply that comes in pieces of `size` characters every `every` ms. */
const pieces = (text: string, size: number, every: number, from = 0): Came[] =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, index) => ({ at: from + index * every, text: text.slice(0, (index + 1) * size) }))
/** The longest any character of `came` took to show. */
function longest(came: readonly Came[], shows: ReadonlyArray<{ at: number; text: string }>, at0: number): number {
  let worst = 0
  for (const { at, text } of came) {
    if (at < at0) continue
    const shown = shows.find((show) => show.text.length >= text.trimEnd().length)
    worst = Math.max(worst, (shown?.at ?? Infinity) - at)
  }
  return worst
}

describe('a reply written out', () => {
  it('goes by whole words at an even speed, though it comes in pieces, and shows all of it within 0.7 s', () => {
    const text = prose(1200)
    const came = pieces(text, 90, 400)
    const shows = play(new ReplyWriter(came[0]!.text, 0), came, { until: 12_000 })
    expect(longest(came, shows, 0)).toBeLessThanOrEqual(700)
    // While more keeps coming, no step takes more than a few words, and each ends with a whole one.
    const during = shows.filter(({ at }) => at > 400 && at < 4_500)
    const steps = during.slice(1).map((show, index) => show.text.length - during[index]!.text.length)
    expect(Math.max(...steps)).toBeLessThan(30)
    expect(steps.length).toBeGreaterThan(60)
    expect(during.filter(({ text: shown }) => /\S$/.test(shown) && /\S/.test(text[shown.length] ?? ' ')).length).toBeLessThan(3)
    expect(shows.at(-1)!.text).toBe(text)
  })

  it('keeps up with one that comes in fast, steadily and with a slow screen', () => {
    for (const [size, every, drawing] of [[10, 16, 20], [30, 50, 120], [200, 400, 60], [4, 120, 20]] as const) {
      const came = pieces(prose(size * 60), size, every)
      const shows = play(new ReplyWriter(came[0]!.text, 0), came, { until: 60 * every + 2_000, drawing })
      expect(longest(came, shows, 0), `${size} characters every ${every} ms`).toBeLessThanOrEqual(600 + drawing + 60)
      for (const [index, show] of shows.entries()) if (index) expect(show.text.startsWith(shows[index - 1]!.text)).toBe(true)
    }
  })

  it('takes fewer steps, of a few words each, the faster it goes', () => {
    const stepsOf = (size: number, every: number) => {
      const came = pieces(prose((size * 3_000) / every), size, every)
      return play(new ReplyWriter(came[0]!.text, 0), came, { until: 3_000 }).filter(({ at }) => at > 1_000).length / 2
    }
    // Words that come one by one show one by one.
    expect(stepsOf(6, 50)).toBeGreaterThan(15)
    expect(stepsOf(6, 16)).toBeGreaterThan(14)
    expect(stepsOf(6, 16)).toBeLessThanOrEqual(20)
  })

  it('starts with its first word at once', () => {
    expect(new ReplyWriter('Here is the plan', 0).shown).toBe('Here '.length)
    expect(new ReplyWriter('\n\nHere is', 0).shown).toBe('\n\nHere '.length)
    // Nothing whole yet: what there is, as the line that stood there has gone.
    expect(new ReplyWriter('Her', 0).shown).toBe(3)
  })

  it('waits for the rest of a word, a bullet, a table row and a line of code, never for long', () => {
    const shownOf = (text: string, until = 490) => play(new ReplyWriter('Here. ', 0), [{ at: 10, text: `Here. ${text}` }], { until }).at(-1)?.text.slice(6) ?? ''
    expect(shownOf('\n\nSome wor')).toBe('\n\nSome ')
    expect(shownOf('\n\n- ')).toBe('\n\n')
    expect(shownOf('\n\n- [ ] ')).toBe('\n\n')
    expect(shownOf('\n\n| a | b')).toBe('\n\n')
    expect(shownOf('\n\n| a | b |\n')).toBe('\n\n| a | b |\n')
    expect(shownOf('\n\n```ts\nconst')).toBe('\n\n')
    expect(shownOf('\n\n```ts\nconst a = 1\nconst')).toBe('\n\n```ts\nconst a = 1\n')
    expect(shownOf('\n\n```\na b\n```\nAnd the next one')).toBe('\n\n```\na b\n```\nAnd the next ')
    // A model that stops in the middle of one.
    for (const half of ['\n\nSome wor', '\n\n| a | b', '\n\n```ts\nconst']) expect(shownOf(half, 700)).toBe(half)
  })

  it.each([
    ['address', 'See https://example.com/', 'abcdef'],
    ['line of code', '```js\nconst list = [', '10,20,'],
    ['table row', 'So:\n\n| Name ', 'abc | '],
  ])('goes on through a long %s that is still coming, never more than 0.7 s behind', (_name, start, piece) => {
    const came = [{ at: 0, text: start }, ...Array.from({ length: 60 }, (_, index) => ({ at: 50 * (index + 1), text: start + piece.repeat(index + 1) }))]
    const shows = play(new ReplyWriter(start, 0), came, { until: 3_050 })
    for (const { at, text } of came) {
      if (at > 2_350) break
      expect(shows.find((show) => show.text.length >= text.length)?.at ?? Infinity, text).toBeLessThan(at + 700)
    }
  })

  it('goes character by character where words have no spaces', () => {
    const came = pieces('花园笔记在一个文件里，收获清单在另一个文件里。'.repeat(6), 12, 300)
    const shows = play(new ReplyWriter(came[0]!.text, 0), came, { until: 6_000 })
    const steps = shows.slice(1).map((show, index) => show.text.length - shows[index]!.text.length)
    expect(Math.max(...steps)).toBeLessThan(12)
    expect(longest(came, shows, 0)).toBeLessThanOrEqual(700)
  })

  it('shows a very large burst by finished lines, and goes back to words once it slows down', () => {
    const line = `${prose(200).trim()}\n\n`
    const burst = `Start. ${line.repeat(12)}Half a li`
    const after = `${burst}ne. ${prose(300)}`
    const shows = play(new ReplyWriter('Start. ', 0), [{ at: 100, text: burst }, ...pieces(prose(300), 20, 60, 1_500).map(({ at, text }) => ({ at, text: `${burst}ne. ${text}` }))], { until: 5_000 })
    // At once, all but the line still being written.
    expect(shows[0]!.at).toBeLessThan(200)
    expect(shows[0]!.text.length).toBeGreaterThan(BURST)
    expect(shows[0]!.text.endsWith('\n\n')).toBe(true)
    expect(shows.find(({ text }) => text.length >= burst.length)!.at).toBeLessThanOrEqual(800)
    const words = shows.filter(({ at }) => at > 1_900)
    expect(Math.max(...words.slice(1).map((show, index) => show.text.length - words[index]!.text.length))).toBeLessThan(40)
    expect(shows.at(-1)!.text).toBe(after)
  })

  it('keeps no more of what came than it still needs, however fast and long the reply', () => {
    const line = `${prose(805).trim()}.\n`
    for (const [size, every] of [[line.length, 410], [line.length, 100], [60, 16]] as const) {
      const came = pieces(line.repeat(size === 60 ? 20 : 120), size, every)
      const writer = new ReplyWriter(came[0]!.text, 0)
      let most = 0
      const noted = came.map((entry) => ({ ...entry, get arriving() { most = Math.max(most, writer['came'].length); return true } }))
      const shows = play(writer, noted, { until: came.at(-1)!.at + 2_000 })
      expect(shows.at(-1)!.text).toBe(came.at(-1)!.text)
      // What came within the time all of it is due, at most.
      expect(most, `${size} characters every ${every} ms`).toBeLessThan(700 / every + 3)
    }
  })

  it('writes out what is left within the limit once the reply ended', () => {
    const text = prose(300)
    const shows = play(new ReplyWriter('The ', 0), [{ at: 10, text, arriving: false }], { until: 3_000 })
    expect(shows.at(-1)!).toMatchObject({ text, stood: false })
    expect(shows.at(-1)!.at).toBeLessThanOrEqual(700)
    expect(shows.length).toBeGreaterThan(8)
  })

  it('shows at once what was there before, what came while nobody looked, and a text that changed', () => {
    const text = prose(300)
    // A reply that was there already: all of it, half a word too.
    expect(new ReplyWriter(text, 0, text.length)).toMatchObject({ shown: 300, stood: true })
    // Stopped or failed.
    expect(play(new ReplyWriter('The ', 0), [{ at: 10, text, stands: true }], { until: 50 })).toEqual([{ at: 10, text, stood: true }])
    // It changed where it shows, and it lost its end.
    for (const other of [`But ${text}`, 'Th']) {
      expect(play(new ReplyWriter('The garden ', 0), [{ at: 10, text: other }], { until: 50 })[0]).toEqual({ at: 10, text: other, stood: true })
    }
    // Only what does not show yet changed: nothing that shows moves.
    const changed = play(new ReplyWriter('The garden ', 0), [{ at: 10, text: 'The garden and the house are old. ' }, { at: 60, text: 'The garden or the house is new. ' }], { until: 2_000 })
    expect(changed.every(({ stood }) => !stood)).toBe(true)
    expect(changed.at(-1)!.text).toBe('The garden or the house is new. ')
    // The app was away: the step that comes late shows it all.
    const shows = play(new ReplyWriter('The ', 0), [{ at: 10, text }], { until: 5_000, asleep: { from: 120, to: 3_000 } })
    expect(shows.at(-1)).toEqual({ at: 3_020, text, stood: true })
  })
})
