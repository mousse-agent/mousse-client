// How a thread's reply is written out (the desktop's reply-writing.ts and reply-flow.ts): whole words at a speed that
// changes gently, whatever the size of the pieces they come in. What came and does not show yet drains at the slowest
// even speed at which all of it still shows within about 0.7 s of coming. So much at once that nobody reads it as it
// comes (`BURST`) shows by finished lines instead. ReplyText.tsx draws what this says to show, one step after the other.

/** The shortest time between two steps: this, and up to `FAST_STEP_MS` the faster the words go. */
const STEP_MS = 30
/** So fast that each step is a few words anyway, fewer of them look the same and cost the phone less. */
const FAST_STEP_MS = 50
/** Every character is due a step before this long after it came: with the time drawing it takes, within about 0.7 s. */
const DUE_MS = 600
/** What may not show on its own yet (half a word, half a table row) waits for its rest this long. */
const HOLD_MS = 500
/** This many characters waiting at once are a burst: about a screen of text. */
export const BURST = 800
/** The time between two steps of a burst: each is a few finished lines. */
const BURST_MS = 400
/** The slowest the words go while some wait, in characters a second. */
const SLOWEST = 45
/** How gently the speed changes: the time constant, in seconds. */
const SPEED_EASE_S = 0.12
/** A step this late: nobody saw the page meanwhile. What came then is not played back. */
const AWAY_MS = 1000

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
/** A table row shows once its line ends, so that it never shows as a paragraph first. */
const TABLE_ROW = /^ {0,3}\|/
/** A line that is only a block's start so far (a bullet, a number, a heading's #): what it becomes depends on its words. */
const BLOCK_START_ONLY = /^\s*(?:[-*+]|\d{1,9}[.)]|#{1,6}|>+|[-=_*]+)?[ \t]*(?:\[[ xX]?\]?[ \t]*)?$/
/** A word ends at the white space after it, and in a script written without spaces after each character. */
const WORD_END = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}](?!\p{M})\p{P}*/gu

/** Where a reply's writing is. Times are the caller's clock, in ms. */
export class ReplyWriter {
  /** How much of the text shows, in characters. */
  shown: number
  /** The speed the words go at, in characters a second. */
  speed = 0
  /** What the last change of `shown` added was there already, or is too late to be written out: it shows with no fade. */
  stood: boolean
  /** Where the writing is: a long word waits until it is nearly through it. */
  private at = 0
  /** What came, up to where and when, until the writing is past it. */
  private came: Array<{ to: number; at: number }>
  private last: number
  /** When the next step is to be; undefined while nothing waits. */
  private next: number | undefined
  /** In a burst: when its last lines were shown, -Infinity before the first. */
  private burst: number | undefined
  /** The line `shown` is in, and the code block that is open there. */
  private line = 0
  private fence: string | undefined

  /** `shown`: how much of the text the reader has seen; without it the reply is new, and starts with its first word. */
  constructor(private text: string, now: number, shown?: number, private arriving = true) {
    this.came = [{ to: text.length, at: now }]
    this.last = now
    this.stood = shown !== undefined
    this.shown = 0
    // Its first word shows at once, where the turn's live line stood until now.
    this.shown = shown ?? (this.stop(text.length - text.trimStart().length + 1) || text.length)
    this.at = this.shown
  }

  /** The shortest time from the last step to the next. */
  get pause(): number {
    return Math.min(FAST_STEP_MS, Math.max(STEP_MS, this.speed / 5))
  }

  /** The text as it is now. `arriving`: more may come. `stands`: all of it shows, as what was there already does. */
  take(text: string, arriving: boolean, stands: boolean, now: number): void {
    this.arriving = arriving
    if (text !== this.text) {
      // What shows is not its start any more: it changed instead of growing, and shows as it is now.
      if (!text.startsWith(this.text.slice(0, this.shown))) {
        stands = true
        this.line = 0
        this.fence = undefined
      }
      if (text.length < this.text.length) for (const part of this.came) part.to = Math.min(part.to, text.length)
      this.text = text
      if (!(this.came.at(-1)?.to === text.length)) this.came.push({ to: text.length, at: now })
    }
    if (stands) this.stand()
  }

  /** Shows all there is at once. */
  stand(): void {
    this.stood = true
    this.shown = this.at = this.text.length
    this.came = []
    this.next = this.burst = undefined
  }

  /** Shows what is due by `now`. In how many ms to look again; undefined when all of the text shows. */
  step(now: number): number | undefined {
    if (this.next !== undefined && now - this.next > AWAY_MS) this.stand()
    else {
      this.stood = false
      if (this.shown < this.text.length) this.write(now, this.next === undefined ? STEP_MS : now - this.last)
    }
    this.last = now
    const wait = this.shown < this.text.length ? this.wait(now) : undefined
    this.next = wait === undefined ? undefined : now + wait
    return wait
  }

  private write(now: number, passed: number): void {
    while (this.came[0] && this.came[0].to <= this.at) this.came.shift()
    const end = this.end(now)
    if (this.burst === undefined && end - this.shown > BURST) this.burst = -Infinity
    if (this.burst !== undefined) {
      if (now - this.burst < BURST_MS) return
      // It slowed down: words again.
      if (Number.isFinite(this.burst) && end - this.shown < BURST / 2) this.burst = undefined
      else {
        const lines = this.arriving ? this.text.lastIndexOf('\n') + 1 : end
        this.shown = this.at = lines > this.shown ? lines : end
        this.burst = now
        return
      }
    }
    // Only a part that waits for its rest.
    if (end <= this.shown) return void (this.at = this.shown)
    let speed = SLOWEST
    for (const { to, at } of this.came) speed = Math.max(speed, ((to - this.at) * 1000) / Math.max(50, at + DUE_MS - passed - now))
    this.speed += (speed - this.speed) * (1 - Math.exp(-passed / 1000 / SPEED_EASE_S))
    this.at = Math.min(end, this.at + (this.speed * passed) / 1000)
    if (this.at >= end) this.shown = end
    else if (this.at > this.shown) {
      const to = this.stop(Math.ceil(this.at))
      if (to <= this.at + 8) this.shown = Math.max(this.shown, to)
      // What has no end yet and goes on coming, as a long address or line of code: each piece waits for its rest once.
      if (to < this.at) for (const piece of this.came) if (piece.to <= this.at && now - piece.at >= HOLD_MS) this.shown = Math.max(this.shown, piece.to)
    }
  }

  /** How far the text may show now: whole words, and whatever waited for its rest long enough. */
  private end(now: number): number {
    if (!this.arriving) return this.text.length
    let end = this.stop(Infinity)
    for (const { to, at } of this.came) if (now - at >= HOLD_MS) end = Math.max(end, to)
    return end
  }

  private wait(now: number): number {
    if (this.burst !== undefined) return Math.max(STEP_MS, this.burst + BURST_MS - now)
    const held = this.came.find(({ to }) => to > this.shown)
    if (held && this.end(now) <= this.shown) return Math.max(STEP_MS, held.at + HOLD_MS - now)
    return Math.min(120, Math.max(STEP_MS, ((this.shown - this.at) * 1000) / Math.max(SLOWEST, this.speed)))
  }

  /**
   * The first place from `want` on where the text may stop, else the last one there is, so that nothing that shows
   * changes its shape later: after a whole word, and after a whole line of code or of a table. It reads on from the
   * line that shows, never the whole text again.
   */
  private stop(want: number): number {
    const { text, shown } = this
    let { line, fence } = this
    let last = shown
    while (line < text.length) {
      const newline = text.indexOf('\n', line)
      const end = newline < 0 ? text.length : newline + 1
      const words = text.slice(line, newline < 0 ? end : newline)
      const mark = FENCE.exec(words)
      if (fence !== undefined || mark || TABLE_ROW.test(words)) {
        if (newline < 0) return last
        // A code block shows with its first line of code.
        const opens = fence === undefined && mark
        if (opens) fence = mark[1]!
        else {
          if (mark && fence !== undefined && mark[1]![0] === fence[0] && mark[1]!.length >= fence.length && !mark[2]!.trim()) fence = undefined
          last = Math.max(last, end)
        }
      } else {
        WORD_END.lastIndex = Math.max(0, shown - line)
        for (let match = WORD_END.exec(words); match; match = WORD_END.exec(words)) {
          const to = match.index + match[0].length
          if (line + to <= last || (to < 40 && BLOCK_START_ONLY.test(words.slice(0, to)))) continue
          last = line + to
          if (last >= want) return last
        }
        if (newline >= 0) last = Math.max(last, end)
      }
      if (last >= want) return last
      line = end
      if (end <= shown) Object.assign(this, { line, fence })
    }
    return last
  }
}
