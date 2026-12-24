// Taking control of a thread agent's browser from the phone, as the desktop's view does (mousse
// `watchedBrowserStore.ts`): a hold of the browser (`browser.view.hold`) for this Browser screen's view (`viewId`), and
// the input channel of that hold (`BrowserInputSender`, `browser.view.send`).
//
// - Take control asks once, never with `force`. Another view's hold is told (`elsewhere`), and only the person's own
//   Take over sends `force`.
// - Held: renewed every `HOLD_BEAT_MS`. The phone gives it back after `IDLE_GIVE_BACK_MS` without input (the computer
//   does not), except while the agent asks for a person, and except a hold taken with the take-over switch (`keep`, the
//   desktop's `kept`): that one stays until the person hands it back. Hand back, the app going to the background, and
//   the screen closing give it back at once.
// - Why it ended is told apart: handed back, idle, taken by someone else, the lease expired, the tab or browser closed.
// - A dropped link or view stream (`disconnected`) bumps the generation at once: timers stop, inputs waiting are
//   dropped, and answers of the old generation are ignored. Once it is back (`reconnected`), a person who still wanted
//   control takes a fresh hold (numbered anew, never from the old `lastSeq`) if nobody else has it; otherwise the page
//   is view only. Input waits for a fresh picture (`setInputReady`).
import { NetError } from '../net/errors'
import { BrowserInputSender, NOT_CONFIRMED_TEXT, type BrowserAck, type BrowserFocus, type BrowserInput, type BrowserSent, type InputHealth } from './browserInput'

/** A refusal made here while the page is held but can't take the input yet (`send`): it is updating, not someone else's. */
export const NOT_READY = 'not-ready'

/** How often a hold is renewed (the desktop's `WATCHED_BROWSER_HOLD_BEAT_MS`). */
export const HOLD_BEAT_MS = 5_000
/** The phone gives the browser back after this long without input (the desktop's `WATCHED_BROWSER_IDLE_GIVE_BACK_MS`). */
export const IDLE_GIVE_BACK_MS = 15_000
/** The pause before a hand-back that got no answer is sent again, and how long until the computer ends a hold by itself. */
export const RELEASE_AGAIN_MS = 1_000
export const HOLD_LEASE_MS = 120_000

export type HoldRequest = { op: 'take'; force?: boolean; platform: 'other' } | { op: 'renew'; holdId: string } | { op: 'release'; holdId: string }

/** The computer's hold of this view (`WatchedBrowserHold`). */
export interface BrowserHold {
  id: string
  lastSeq: number
}

/** Why control ended, as the person is told. */
export type ControlEnd = 'released' | 'idle' | 'taken' | 'expired' | 'closed' | 'tab-closed' | 'background'

export type ControlPhase = 'view' | 'taking' | 'held' | 'elsewhere' | 'unsupported'

export interface ControlState {
  phase: ControlPhase
  /** Why the last control ended; cleared when it is taken again. */
  ended?: ControlEnd
  /** A short calm line on a failed take (no rows, a view-only device, the computer didn't answer). */
  note?: string
  health: InputHealth
  /** Input goes to the page now: held, and a fresh picture is on screen. */
  usable: boolean
  /**
   * Text and keys go to the page now: held, and a fresh picture was on screen since this hold began. Unlike `usable`
   * it holds through the moment each new picture takes to show, so typing (which a new picture follows) isn't cut.
   */
  typable: boolean
  /**
   * A tap or press went to the page and its answer (which says where the keyboard is now) hasn't come: focus may have
   * moved to another field, so no text goes until it does.
   */
  focusPending?: boolean
  /** Counts changes of the followed tab during this hold: focus generations compare only within one epoch. */
  tabEpoch?: number
  /** The latest focus report an answer to this hold's input carried; dropped with the hold or the link. */
  focus?: BrowserFocus
  /**
   * Taken (or being taken) with the take-over switch: no idle time runs out on it, and it goes back only when the person
   * hands it back, the app goes to the background, the screen closes, or the computer ends it.
   */
  kept?: true
}

export interface ControlTransport {
  hold(request: HoldRequest): Promise<{ hold?: BrowserHold; focus?: BrowserFocus }>
  send(holdId: string, inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }>
}

export interface ControlOptions {
  transport: ControlTransport
  listener(state: ControlState): void
  setTimer?(fn: () => void, ms: number): { clear(): void }
  now?(): number
}

/** What each end of control says, plainly. */
export const CONTROL_END_TEXT: Record<ControlEnd, string> = {
  released: 'You handed it back.',
  idle: 'It went back to the agent after 15 s without input.',
  taken: 'Someone else took it.',
  expired: 'Your control ran out. Take control again to go on.',
  closed: 'The browser closed.',
  'tab-closed': 'The tab closed.',
  background: 'Handed back while Mousse was in the background.',
}

export const RECONNECT_PASSIVE_TEXT = 'Back online. Take control again to use the page.'
export const RESUME_UNKNOWN_TEXT = 'Couldn’t tell whether the agent went on. Check the page before trying again.'
export const CONTROL_UPDATE_TEXT = 'Update Mousse on this computer to use the page from the phone.'
export const CONTROL_VIEW_ONLY_TEXT = 'This computer lets this phone view the page only.'

const isHeldElsewhere = (error: unknown): boolean =>
  error instanceof NetError && (error.code === 'held_elsewhere' || error.reason === 'held_elsewhere')
const isForbidden = (error: unknown): boolean => error instanceof NetError && (error.code === 'forbidden' || error.reason === 'work_off')
const isOutdated = (error: unknown): boolean =>
  error instanceof NetError && ['not_supported', 'unknown_method', 'upgrade_required', 'unsupported_version', 'incompatible_peer'].includes(error.code)

const defaultTimer = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms)
  return { clear: () => clearTimeout(timer) }
}

export class BrowserControl {
  private state: ControlState = { phase: 'view', health: 'ok', usable: false, typable: false }
  private hold?: BrowserHold
  private sender?: BrowserInputSender
  /** Bumped on every disconnect, take and end: an answer of an older generation changes nothing. */
  private generation = 0
  private beat?: { clear(): void }
  private idle?: { clear(): void }
  private asks = false
  private inputReady = false
  /** A tab operation is on its way: no input of any kind goes until it answers (the tab it lands on is not known). */
  private switching = false
  private passiveReconnect = false
  /** The link dropped and is not back yet (`disconnected`, until `reconnected`). */
  private dropping = false
  /** A Resume is on its way: another waits for it to settle. */
  private resuming = false
  /** The hold this view had when the link dropped, until the link is back. */
  private dropped?: string
  /** The hold being given back, until the computer answered, and the try on its way: a take waits for that. */
  private leaving?: string
  private releasing?: Promise<void>
  /** Presses sent and not answered yet: while any wait, where the keyboard is isn't known. */
  private pressesOut = 0
  /**
   * A press was sent and never answered (it timed out): it may have moved focus anywhere, so where the keyboard is stays
   * unknown until a fresh report comes, from the view stream (`heardFocus`) or a later answer.
   */
  private focusUnknown = false
  /** Bumped on every change of the followed tab: an answer's focus is of the epoch its input was sent in. */
  private tabEpoch = 0
  /** The tab epoch each input was sent in, by its number, until its answer comes. */
  private readonly sentEpoch = new Map<number, number>()
  /** A fresh picture was on screen since this hold began (or since the link came back). */
  private readyOnce = false
  /** The person wants control: kept through a dropped link, so it is taken again once back. */
  private wanted = false
  /** The hold wanted or held was taken with the take-over switch: no idle give-back (the desktop's `kept`). */
  private kept = false
  private disposed = false
  private readonly setTimer: (fn: () => void, ms: number) => { clear(): void }

  constructor(private readonly options: ControlOptions) {
    this.setTimer = options.setTimer ?? defaultTimer
  }

  get current(): ControlState {
    return this.state
  }

  /** The id of the hold this view has now, if any. */
  get holdId(): string | undefined {
    return this.hold?.id
  }

  /**
   * The person's Take control: one take, never forced. `keep`: taken with the take-over switch, so it stays until they
   * hand it back, with no idle give-back.
   */
  take(options: { keep?: boolean } = {}): Promise<void> {
    return this.ask(false, options.keep === true)
  }

  /** The person's own Take over of another view's hold: the only `force`. `keep` as for `take`. */
  takeOver(options: { keep?: boolean } = {}): Promise<void> {
    return this.ask(true, options.keep === true)
  }

  /**
   * A tab operation gave this view a hold (the new tab it opened is the person's): held as if Take control was answered.
   * A hold this view already has is kept as it is; another one replaces it without a release (the computer moved it).
   * One that replaces a hold taken with the switch stays without idle give-back; a hold given to a view that had none
   * goes back after the idle time, as on the desktop.
   */
  adoptHold(hold: BrowserHold): void {
    if (this.disposed || this.hold?.id === hold.id) return
    this.wanted = true
    const generation = ++this.generation
    this.stopTimers()
    this.sender?.close()
    this.sender = undefined
    this.hold = undefined
    this.pressesOut = 0
    this.publish({ ended: undefined, note: undefined })
    this.adopt(hold, generation)
  }

  /**
   * A tab operation starts (`true`) or ends: while it is on its way nothing is aimed or typed, and once it starts the
   * focus known before is dropped, so typing waits for a report from the tab the view lands on, held or not after it.
   */
  setSwitching(switching: boolean): void {
    if (this.switching === switching) return
    this.switching = switching
    if (switching) this.focusInvalidated()
    else this.publish({})
  }

  /** A computer with shared pages (`tabOperations`): a reconnect never takes control again by itself. */
  setPassiveReconnect(passive: boolean): void {
    this.passiveReconnect = passive
  }

  /**
   * The browser closed (its last tab): control ends at once, its waiting input is dropped, and the hold is given back
   * (the computer ended it too; a release it no longer knows changes nothing). Never taken again by itself.
   */
  closed(): void {
    if (!this.hold && this.state.phase !== 'taking') return
    this.wanted = false
    this.end('closed', true)
  }

  /**
   * The person's deliberate Resume of the agent's ask `requestId` on the page this hold shows. Input already taken is
   * answered first; then `call` names this hold. On success the ask is over and this same hold is given back (never a
   * newer one). Nothing is retried, queued or replayed: a refusal or an unknown outcome leaves control as it is and says
   * why. Answers `true` once the agent may go on.
   */
  async resume(requestId: string, call: (holdId: string) => Promise<unknown>): Promise<boolean> {
    const hold = this.hold
    if (!hold || this.state.phase !== 'held' || this.resuming) return false
    const generation = this.generation
    this.resuming = true
    this.publish({ note: undefined })
    try {
      await this.sender?.drained()
      if (generation !== this.generation || this.hold?.id !== hold.id) return false
      try {
        await call(hold.id)
      } catch (error) {
        if (generation !== this.generation) return false
        const code = error instanceof NetError ? error.code : undefined
        if (code === 'hold_ended') { this.wanted = false; this.end('expired', false); return false }
        if (isForbidden(error)) { this.publish({ note: CONTROL_VIEW_ONLY_TEXT }); return false }
        if (code === 'stale_ask') { this.publish({ note: 'The agent no longer asks on this page.' }); return false }
        // Sent, and no answer: whether the agent goes on is not known; nothing is sent again.
        this.publish({ note: RESUME_UNKNOWN_TEXT })
        return false
      }
      // The agent goes on: the hold it was resumed with is given back, never another one taken since.
      if (generation === this.generation && this.hold?.id === hold.id) {
        this.wanted = false
        this.end('released', true)
      }
      return true
    } finally {
      this.resuming = false
    }
  }

  /** The person's Hand back. */
  release(): void {
    this.wanted = false
    this.end('released', true)
  }

  /** The app went to the background: given back at once. */
  background(): void {
    if (this.hold || this.state.phase === 'taking') {
      this.wanted = false
      this.end('background', true)
    }
  }

  /** The Browser screen closed: given back, and nothing more is done. */
  dispose(): void {
    if (this.disposed) return
    this.wanted = false
    if (this.hold || this.state.phase === 'taking') this.end(undefined, true)
    this.disposed = true
  }

  /** The agent asks for a person (`asks`): the idle give-back waits while it does. */
  setAsks(asks: boolean): void {
    if (this.asks === asks) return
    this.asks = asks
    this.armIdle()
  }

  /** A fresh picture with its number and page size is on screen (P1's input-ready): input may go. */
  setInputReady(ready: boolean): void {
    if (this.inputReady === ready) return
    this.inputReady = ready
    if (ready && this.hold) this.readyOnce = true
    this.publish({})
  }

  /** What the watch says of the hold: who holds it, and why this view's hold ended (`holdEnded`). */
  /**
   * A focus report from the view stream. Only one heard during this hold counts: a report from before it began is never
   * used, so after a hold boundary typing waits for a new one.
   */
  heardFocus(focus: BrowserFocus | undefined): void {
    if (!this.hold || !focus) return
    this.storeFocus(focus)
  }

  /**
   * The followed tab changed: where the keyboard is there isn't known, and its generations may not compare with this
   * tab's. Focus is unknown (no text, the password field) until a report for the new tab comes, whatever its generation.
   */
  focusInvalidated(): void {
    // Inputs still out keep their epoch: their answers are of the tab they were sent on.
    this.tabEpoch += 1
    if (!this.hold) return this.publish({})
    this.focusUnknown = true
    this.publish({ focus: undefined })
  }

  /**
   * Keeps a report unless it is older than the one kept: an answer to input sent before a focus change can arrive after
   * the stream reported that change, and must not put the field before back.
   */
  private storeFocus(focus: BrowserFocus): void {
    const known = this.state.focus
    if (known && focus.generation < known.generation) return
    this.focusUnknown = false
    this.publish({ focus })
  }

  heard(update: { holder?: string; holdEnded?: string }): void {
    if (!this.hold) {
      if (this.state.phase === 'elsewhere' && update.holder && update.holder !== 'another-view') this.publish({ phase: 'view' })
      return
    }
    const ended = update.holdEnded
    if (ended === 'taken' || ended === 'expired' || ended === 'closed' || ended === 'tab-closed') {
      this.wanted = false
      this.end(ended, false)
    } else if (update.holder === 'another-view') {
      this.wanted = false
      this.end('taken', false)
    }
  }

  /** The link or the view stream dropped: the generation goes on at once; what waits is dropped. */
  disconnected(): void {
    this.dropping = true
    // The hold this view had: the computer may still keep it for this view after the link is back.
    if (this.hold) this.dropped = this.hold.id
    this.generation += 1
    this.stopTimers()
    this.sender?.close('Not sent: reconnecting')
    this.sender = undefined
    this.hold = undefined
    this.inputReady = false
    this.readyOnce = false
    this.pressesOut = 0
    this.focusUnknown = false
    if (this.state.phase === 'held' || this.state.phase === 'taking') this.publish({ phase: 'view', health: 'ok', focus: undefined })
    else if (this.state.focus) this.publish({ focus: undefined })
  }

  /** Back after a drop: a person who still wants control takes a fresh hold, unless someone else has it. */
  reconnected(holder?: string): void {
    // Only after a drop: a holder heard while a take is on its way (or at any other time) is no reconnect.
    if (!this.dropping) return
    this.dropping = false
    if (!this.wanted || this.hold || this.disposed) return
    // Shared pages: a reconnect watches only. Control is taken again by the person, never by itself.
    if (this.passiveReconnect) {
      this.wanted = false
      this.kept = false
      // The computer may still hold the page for this view: given back, so the agent is not kept waiting on nobody.
      const dropped = this.dropped
      this.dropped = undefined
      // A Take right after waits for it: the computer may hand back the same hold id, which this must not let go of.
      if (dropped) this.giveBack(dropped)
      this.publish({ phase: 'view', note: RECONNECT_PASSIVE_TEXT })
      return
    }
    this.dropped = undefined
    if (holder === 'another-view') {
      this.wanted = false
      this.kept = false
      this.publish({ phase: 'elsewhere' })
      return
    }
    // Taken again as it was taken before: a hold taken with the switch stays kept.
    void this.ask(false, this.kept)
  }

  /**
   * The person's input on picture `pictureId` (P4/P5 send through here), refused here unless it may go now: an answer to
   * the page's dialog aims at no point of a picture, so it needs only the hold; text and keys need a fresh picture seen
   * this hold (`typable`); a point on the page needs the picture on screen now (`usable`).
   */
  send(input: BrowserInput, pictureId?: number, focus?: number): { seq: number; done: Promise<BrowserAck> } {
    // A dialog answer, and letting go of a held button, aim at no point of a picture: they need only the hold (the
    // computer lets go of a held button without a spot), so a press never stays down when the picture blips. Text and
    // keys aim at no point either: a fresh picture seen this hold is enough. A point on the page needs the one on screen.
    const holdOnly = input.kind === 'dialog' || (input.kind === 'pointer' && input.type === 'up')
    const textual = input.kind === 'type' || input.kind === 'compose' || input.kind === 'paste' || input.kind === 'keys' || input.kind === 'key'
    // Navigation (`navigate`, `back`, `forward`, `reload`) aims at no point either: it needs only the hold too.
    const navigation = input.kind === 'navigate' || input.kind === 'back' || input.kind === 'forward' || input.kind === 'reload'
    // While a tab operation is on its way only letting go of a held button goes: everything else may land on another tab.
    const releaseOnly = input.kind === 'pointer' && input.type === 'up'
    const allowed = this.switching && !releaseOnly ? false : holdOnly || navigation ? this.state.phase === 'held' : textual ? this.state.typable : this.state.usable
    if (!this.sender || !allowed) {
      // Held, but the page can't take this yet (no fresh picture this hold, or a tab change on its way): it says so, and
      // never tells the person to take control they already have.
      if (this.sender && this.state.phase === 'held') return { seq: 0, done: Promise.resolve({ seq: 0, status: 'refused', reason: NOT_READY, text: 'The page is updating' }) }
      return { seq: 0, done: Promise.resolve({ seq: 0, status: 'refused', reason: 'not-held', text: 'Take control to use the page' }) }
    }
    const sent = this.sender.push(input, pictureId, focus)
    if (sent.seq > 0) this.sentEpoch.set(sent.seq, this.tabEpoch)
    this.armIdle()
    // A press may move focus to another field (a password one): typing waits for its answer, which says where it went.
    const press = input.kind === 'click' || (input.kind === 'pointer' && input.type === 'down')
    if (press) {
      const generation = this.generation
      this.pressesOut += 1
      this.publish({ focusPending: true })
      void sent.done.then((ack) => {
        if (generation !== this.generation) return
        // Sent, then given up on: it may have landed, so where focus went is unknown until a fresh report. One refused
        // or never sent changed nothing, and its answer (or none) leaves the last report as it was.
        if (ack.status === 'refused' && ack.reason === 'dropped' && ack.text === NOT_CONFIRMED_TEXT) this.focusUnknown = true
        this.pressesOut = Math.max(0, this.pressesOut - 1)
        this.publish({})
      })
    }
    return sent
  }

  private async ask(force: boolean, keep: boolean): Promise<void> {
    if (this.disposed || this.hold || this.state.phase === 'taking') return
    this.wanted = true
    this.kept = keep
    const generation = ++this.generation
    this.publish({ phase: 'taking', ended: undefined, note: undefined })
    let hold: BrowserHold | undefined
    let focus: BrowserFocus | undefined
    try {
      if (this.releasing) await this.releasing
      this.leaving = undefined
      if (generation !== this.generation) return
      const answer = await this.options.transport.hold({ op: 'take', platform: 'other', ...(force ? { force: true } : {}) })
      hold = answer.hold
      focus = answer.focus
    } catch (error) {
      if (generation !== this.generation) return
      this.wanted = false
      this.kept = false
      if (isHeldElsewhere(error)) return this.publish({ phase: 'elsewhere' })
      if (isOutdated(error)) return this.publish({ phase: 'unsupported', note: CONTROL_UPDATE_TEXT })
      if (isForbidden(error)) return this.publish({ phase: 'unsupported', note: CONTROL_VIEW_ONLY_TEXT })
      return this.publish({ phase: 'view', note: 'Couldn’t take control. Try again.' })
    }
    if (generation !== this.generation) {
      // Answered after the screen moved on: given back, so the agent is not left waiting on nobody.
      if (hold) this.giveBack(hold.id)
      return
    }
    if (!hold) {
      this.wanted = false
      this.kept = false
      return this.publish({ phase: 'view', note: 'Couldn’t take control. Try again.' })
    }
    this.adopt(hold, generation)
    // The take's own answer is the first report of this hold.
    this.heardFocus(focus)
  }

  private adopt(hold: BrowserHold, generation: number): void {
    this.hold = hold
    // A picture already on screen counts for a fresh hold; after a drop, `inputReady` was reset and waits for a new one.
    this.readyOnce = this.inputReady
    this.sender = new BrowserInputSender({
      lastSeq: hold.lastSeq,
      send: (inputs) => this.options.transport.send(hold.id, inputs),
      health: (health) => {
        if (generation === this.generation) this.publish({ health })
      },
      // Every answer says where the keyboard is now: the newest report is kept.
      answered: (ack) => {
        const focus = ack.focus
        const epoch = this.sentEpoch.get(ack.seq)
        this.sentEpoch.delete(ack.seq)
        if (!focus || generation !== this.generation) return
        // Sent on a tab followed before: its report is of that tab, never compared with this one's.
        if (epoch !== undefined && epoch !== this.tabEpoch) return
        // A report: it says where the keyboard is now, unless a newer one came first.
        this.storeFocus(focus)
      },
      ...(this.options.setTimer ? { setTimer: this.options.setTimer } : {}),
      ...(this.options.now ? { now: this.options.now } : {}),
    })
    // A new hold knows no focus yet: only a report heard from now on lets text go into a field.
    this.focusUnknown = false
    // Its numbers start over: none of the hold before's inputs can be told apart from its own.
    this.sentEpoch.clear()
    this.publish({ phase: 'held', health: 'ok', focus: undefined })
    this.renewLater(generation)
    this.armIdle()
  }

  private renewLater(generation: number): void {
    this.beat?.clear()
    this.beat = this.setTimer(() => {
      const hold = this.hold
      if (!hold || generation !== this.generation) return
      this.options.transport.hold({ op: 'renew', holdId: hold.id }).then(() => {
        if (generation === this.generation) this.renewLater(generation)
      }, (error: unknown) => {
        if (generation !== this.generation) return
        // A hold the computer no longer has ended there; a renewal that did not arrive is tried at the next beat.
        if (error instanceof NetError && !error.retryable) {
          this.wanted = false
          this.end('expired', false)
        } else this.renewLater(generation)
      })
    }, HOLD_BEAT_MS)
  }

  /**
   * The person's last input was now: the browser goes back `IDLE_GIVE_BACK_MS` from now, unless the agent asks for them
   * or the hold was taken with the take-over switch (`kept`).
   */
  private armIdle(): void {
    this.idle?.clear()
    this.idle = undefined
    if (!this.hold || this.asks || this.kept) return
    const generation = this.generation
    this.idle = this.setTimer(() => {
      if (generation !== this.generation || !this.hold) return
      this.wanted = false
      this.end('idle', true)
    }, IDLE_GIVE_BACK_MS)
  }

  /** Control ends: the sender closes, timers stop, and (`tell`) the computer is told the hold is given back. */
  private end(reason: ControlEnd | undefined, tell: boolean): void {
    const hold = this.hold
    this.kept = false
    this.readyOnce = false
    this.pressesOut = 0
    this.focusUnknown = false
    this.generation += 1
    this.stopTimers()
    this.sender?.close()
    this.sender = undefined
    this.hold = undefined
    if (tell && hold) this.giveBack(hold.id)
    this.publish({ phase: 'view', health: 'ok', focus: undefined, ...(reason ? { ended: reason } : {}) })
  }

  /**
   * Gives a hold back, and again while no answer comes: lost on its way, it would keep the agent waiting until the hold
   * ran out there. A refusal is an answer (the computer has no such hold); a take ends it.
   */
  private giveBack(holdId: string, until = (this.options.now ?? Date.now)() + HOLD_LEASE_MS): void {
    this.leaving = holdId
    this.releasing = this.options.transport.hold({ op: 'release', holdId }).then(() => undefined, (error: unknown) => {
      if (error instanceof NetError && !error.retryable) return
      this.setTimer(() => {
        if (this.leaving === holdId && this.hold?.id !== holdId && (this.options.now ?? Date.now)() < until) this.giveBack(holdId, until)
      }, RELEASE_AGAIN_MS)
    })
  }

  private stopTimers(): void {
    this.beat?.clear()
    this.idle?.clear()
    this.beat = undefined
    this.idle = undefined
  }

  private publish(patch: Partial<ControlState>): void {
    if (this.disposed) return
    const next = { ...this.state, ...patch }
    for (const key of Object.keys(patch) as Array<keyof ControlState>) if (patch[key] === undefined) delete next[key]
    next.usable = next.phase === 'held' && this.inputReady && !this.switching
    next.tabEpoch = this.tabEpoch
    next.typable = next.phase === 'held' && this.readyOnce && !this.switching
    if (this.pressesOut || this.focusUnknown) next.focusPending = true
    else delete next.focusPending
    if (this.kept && (next.phase === 'held' || next.phase === 'taking')) next.kept = true
    else delete next.kept
    this.state = next as ControlState
    this.options.listener(this.state)
  }
}
