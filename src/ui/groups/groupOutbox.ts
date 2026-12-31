// Messages on their way into channels. One shows in the chat as soon as it is written, and the box is free for the next.
// Those of a channel go one at a time, in the order they were written, so words after a picture wait for it: the same as
// the desktop's outbox. What is here outlives the app (`unsentStore.ts`).
import { onBack, type NetworkSignals } from '../../connection/networkSignals'
import { holdUpload } from '../../connection/uploadKeepAlive'
import { endUpload, reportUpload } from '../../connection/uploadProgress'
import type { Message, Request, Send } from './contract'
import { keepSent } from './groupFiles'
import { arrived, bytesOf, letGoOfFiles, stopFiles, subscribeUploads, type Upload } from './groupUploads'
import { codeOf, isSilence, needsUpdate, noLongerRead } from './problems'

/** A message written here that its channel does not show yet. Tried again or given up, it is an object of its own. */
export type Unsent = {
  readonly input: Send
  readonly from: Writer
  readonly files?: readonly Upload[]
  readonly state: 'sending' | 'failed'
  /** Its place among all that was written: tried again by hand, it is the newest. */
  readonly order: number
  /** When it was written, or tried again by hand. */
  readonly since: number
  /** A later one arrived first, at this sequence: this one stays above it. */
  readonly before?: string
  /** It went out, so its Group's client knows it. */
  out?: true
  /** It went out without a clear answer, so it may have arrived. */
  maybe?: true
  /** A page of its channel had it. */
  found?: true
}
/** Who wrote it, as a member of the Group, and what the Group and channel were called: once they are gone nothing else says so. */
export type Writer = { memberId: string; group: string; channel: string }
/** `copy`: the server's, when a page says it arrived instead of a receipt. */
export type Delivered = Pick<Unsent, 'input' | 'files' | 'since'> & { messageId: string; sequence: string; copy?: Message }

/** A server that can't take a message is asked again quietly for this long, before the message says it was not sent. */
export const GIVE_UP_MS = 30_000
/** With no answer at all for this long, a message says that it waits for a connection. It is never given up for that. */
export const SILENT_MS = 5_000
/** A piece of a file may take this long. */
const SILENT_FILE_MS = 20_000
const RETRY_MS = [1000, 2000, 4000, 8000]
/** For what waits for an update, which can take days. The Group's live updates end the pause as they start (`wake`). */
const BEHIND_LONGEST_MS = 5 * 60_000
/** What may pass by itself. */
export const PASSING = new Set(['unknown', 'offline', 'disconnected', 'timeout', 'busy', 'rate_limited', 'unavailable', 'uncertain', 'storage_unavailable', 'pass_required', 'pass_expired', 'pass_invalid'])
/** No answer, or one that says nothing: the message may have arrived. */
const UNCLEAR = new Set(['unknown', 'disconnected', 'timeout', 'unavailable', 'uncertain'])
/** The server let go of a file since: a day passed, or another message took it. */
const FILE_GONE = new Set(['gone', 'invalid_request'])
/** How many messages the Group's client looks for on a page. */
const ASKED_AT_MOST = 64
const NONE: readonly Unsent[] = []
const hidden = () => document.visibilityState === 'hidden'

/** The pauses between attempts. Anything that may make the next one work ends them early (`wake`). */
export function pauses() {
  const ends = new Set<() => void>()
  return {
    wake() { for (const end of [...ends]) end() },
    /** Whether it ended before its time. With none it lasts until something ends it. */
    pause: (ms?: number) => new Promise<boolean>(resolve => {
      const end = (woken: boolean) => {
        clearTimeout(timer)
        ends.delete(woke)
        resolve(woken)
      }
      const woke = () => end(true)
      const timer = ms === undefined ? undefined : setTimeout(() => end(false), ms)
      ends.add(woke)
    }),
  }
}

export function createGroupOutbox(port: {
  /** How a channel's server is asked, and whether it may be written to now. */
  link(slot: string): { request: Request; ready: boolean } | undefined
  /** Not refused, as far as is known. */
  allowed(slot: string): boolean
  /** Told of every change. `delivered`: that one arrived. */
  changed(slot: string, delivered?: Delivered): void
  /** To be kept as it stands now, for after the app was closed. */
  save(one: Unsent): void
  /** Not here any more. */
  drop(id: string): void
  /** One was given up. Its channel may not be on screen. */
  failed(slot: string, maybe: boolean): void
  /** The server refused this device. */
  refused(slot: string): void
  /** It did so for a message a page of the channel had: whether the channel may be read is for a read of it to say. */
  doubted(slot: string): void
  signals: NetworkSignals
}, giveUpMs = GIVE_UP_MS) {
  const lists = new Map<string, readonly Unsent[]>()
  /** The message whose turn it is in each channel. */
  const turns = new Map<string, Unsent>()
  /** When each channel last took something, a piece of a file too. */
  const took = new Map<string, number>()
  /** The channels where nothing answers for now. */
  const silent = new Set<string>()
  const { pause, wake } = pauses()
  let orders = 0
  /** When the app or the network last came back: what stopped meanwhile has all its time again. */
  let back = 0
  /** Whose messages these are. */
  let person = 0

  /** After every other, also those written before the app was closed. */
  const next = () => (orders = Math.max(orders + 1, Date.now()))
  const list = (slot: string) => lists.get(slot) ?? NONE
  const find = (slot: string, id: string) => list(slot).find(one => one.input.clientMessageId === id)
  function put(slot: string, next: readonly Unsent[], delivered?: Delivered) {
    const before = list(slot)
    if (next.length) lists.set(slot, next)
    else lists.delete(slot)
    for (const one of next) if (!before.includes(one)) port.save(one)
    for (const { input: { clientMessageId: id } } of before) if (!find(slot, id)) port.drop(id)
    run(slot)
    port.changed(slot, delivered)
  }
  /** Gives the turn to the next message once the one that has it is no longer on its way. */
  function run(slot: string) {
    if (list(slot).includes(turns.get(slot)!)) return
    const next = list(slot).find(one => one.state === 'sending')
    if (!next) {
      silent.delete(slot)
      return void turns.delete(slot)
    }
    turns.set(slot, next)
    void send(slot, next)
  }
  function setSilent(slot: string, now: boolean) {
    if (silent.has(slot) === now) return
    if (now) silent.add(slot)
    else silent.delete(slot)
    port.changed(slot)
  }
  let listens = false
  function listen() {
    if (listens) return
    listens = true
    onBack(port.signals, () => {
      back = Date.now()
      wake()
    })
  }
  function fail(slot: string, one: Unsent) {
    put(slot, list(slot).map(other => (other === one ? { ...one, state: 'failed' as const } : other)))
    port.failed(slot, !!one.maybe)
  }
  function deliver(slot: string, one: Unsent, { messageId, sequence, committed }: Pick<Message, 'messageId' | 'sequence' | 'committed'>, copy?: Message) {
    const { input, files, since } = one, at = list(slot).indexOf(one)
    // Its pictures stay as the message's own.
    if (files) keepSent({ ...input, messageId }, files)
    letGoOfFiles(files)
    took.set(slot, Date.now())
    silent.delete(slot)
    put(slot, list(slot).flatMap((other, index) => (other === one ? [] : [index < at && other.state === 'failed' && !other.before ? { ...other, before: sequence } : other])),
      { input, files, since: committed ?? since, messageId, sequence, copy })
  }

  /** The turn of a message: its files first, then the message itself, tried again for as long as that may help. */
  async function send(slot: string, one: Unsent) {
    const { input, files } = one, { clientMessageId: id, groupId, channelId } = input, whose = person
    // Let go of, or found on a page, meanwhile: how the attempt ends changes nothing here.
    const stands = () => list(slot).includes(one)
    // From when it is asked, or would be, until it says something.
    let quiet: ReturnType<typeof setTimeout> | undefined
    const listenFor = () => { quiet ??= setTimeout(() => { if (stands()) setSilent(slot, true) }, files ? SILENT_FILE_MS : SILENT_MS) }
    const heard = () => { clearTimeout(quiet); quiet = undefined; setSilent(slot, false) }
    // Files go on while another app is on screen, as those for a computer do.
    let hold: (() => void) | undefined
    let anew = false, sent = files ? bytesOf(files).sent : 0, seen = sent
    const report = () => {
      const now = bytesOf(files!)
      if (now.sent > seen) { heard(); listenFor() }
      seen = now.sent
      if (hold) reportUpload(id, now.sent, now.all)
    }
    const stayAwake = () => { hold ??= holdUpload(id); report() }
    const rest = () => { if (hold) endUpload(id); hold = void hold?.() }
    const watch = files && subscribeUploads(report)
    // Since when what holds it up now does: a server that can't take it, or, while `unheard`, no answer.
    let since = one.since, unheard = false, late = false
    try {
      for (let tries = 0; ; tries++) {
        let out = false
        // Nobody can say yet whether it may go, as after the app was closed or left: it waits for that.
        const ready = !!port.link(slot)?.ready
        listenFor()
        try {
          if (!ready || !port.allowed(slot)) throw { code: 'offline' }
          if (files && !late) stayAwake()
          const ids = files && await arrived(files, anew)
          if (!stands()) return
          const { request } = port.link(slot) ?? {}
          if (!request) throw { code: 'offline' }
          one.out = out = true
          const receipt = await request('groups.send', ids ? { ...input, files: ids } : input)
          if (!stands()) return
          if (receipt.clientMessageId !== id || receipt.groupId !== groupId || receipt.channelId !== channelId
            || typeof receipt.messageId !== 'string' || !receipt.messageId
            || typeof receipt.sequence !== 'string' || !/^\d+$/.test(receipt.sequence)) throw new Error()
          return deliver(slot, one, receipt)
        } catch (reason) {
          const code = codeOf(reason)
          if (!stands()) {
            if (one.found && whose === person && noLongerRead(code)) port.doubted(slot)
            return
          }
          // The file goes up again, once.
          if (files && out && !anew && FILE_GONE.has(code)) {
            anew = true
            sent = 0
            continue
          }
          if (out && UNCLEAR.has(code)) one.maybe = true
          if (files && bytesOf(files).sent > sent) {
            sent = bytesOf(files).sent
            took.set(slot, Date.now())
            tries = 0
          }
          if (noLongerRead(code)) port.refused(slot)
          if (needsUpdate(code) && port.allowed(slot)) {
            heard()
            rest()
            await pause(Math.min(RETRY_MS.at(-1)! * 2 ** tries, BEHIND_LONGEST_MS))
            if (!stands()) return
            since = Date.now()
            continue
          }
          if (!PASSING.has(code) || !port.allowed(slot)) return fail(slot, one)
          if (isSilence(code) !== unheard) {
            unheard = !unheard
            since = Date.now()
          }
          if (!unheard) heard()
        }
        late = Date.now() - Math.max(since, took.get(slot) ?? 0, back) >= giveUpMs
        // No answer says nothing of the message: it waits for one, however long that takes.
        if (late && !unheard && !hidden()) return fail(slot, one)
        // Nothing can be asked, or nobody looks: it waits for that. The phone need not stay awake for it.
        const waits = !ready || (late && hidden())
        if (waits || late) rest()
        if (await pause(waits ? undefined : RETRY_MS[Math.min(tries, RETRY_MS.length - 1)])) {
          tries = -1
          late = false
        }
        if (!stands()) return
      }
    } finally {
      clearTimeout(quiet)
      watch?.()
      rest()
    }
  }

  return {
    /** The messages of a channel (`groupId/channelId`) that it does not have yet, in the order they were written. */
    list,
    slots: () => [...lists.keys()],
    /** Shows a message at once and sends it when its turn comes. */
    add(slot: string, input: Send, from: Writer, files?: readonly Upload[]) {
      listen()
      const since = Date.now()
      put(slot, [...list(slot), { input: { ...input, createdAt: since }, from, files, state: 'sending', order: next(), since }])
    },
    /** What the phone kept, from before the app was closed, goes on in its place. */
    restore(kept: readonly Unsent[]) {
      if (kept.length) listen()
      for (const one of kept) {
        const slot = `${one.input.groupId}/${one.input.channelId}`
        orders = Math.max(orders, one.order)
        lists.set(slot, [...list(slot), one].sort((a, b) => a.order - b.order))
        run(slot)
        port.changed(slot)
      }
    },
    /** One that was not sent is tried again: it goes to the end, as the newest, and never arrives twice. */
    retry(slot: string, id: string) {
      const one = find(slot, id)
      if (one?.state === 'failed') put(slot, [...list(slot).filter(other => other !== one), { ...one, state: 'sending', order: next(), since: Date.now(), before: undefined }])
    },
    /** The person lets go of one that was not sent, or waits for a connection. */
    remove(slot: string, id: string) {
      const one = find(slot, id)
      if (!one || (one.state !== 'failed' && !silent.has(slot))) return
      letGoOfFiles(one.files)
      put(slot, list(slot).filter(other => other !== one))
      wake()
    },
    /** Whether nothing answers for this channel for now. */
    silent: (slot: string) => silent.has(slot),
    /** Ends one whose files still go up. */
    stop(slot: string, id: string) {
      const one = find(slot, id)
      if (one?.state !== 'sending' || !one.files?.some(file => file.step.at !== 'done')) return
      fail(slot, one)
      stopFiles(one.files)
    },
    /** The channel is refused: nothing more goes there by itself. One already out may still arrive. */
    refuse(slot: string) {
      const now = turns.get(slot)
      const next = list(slot).map(one => (one === now || one.state === 'failed' ? one : { ...one, state: 'failed' as const }))
      if (next.some((one, index) => one !== list(slot)[index])) put(slot, next)
      stopFiles(now?.files)
      wake()
    },
    /** These don't go by themselves any more: their writer decides. */
    hold(slot: string, which: (one: Unsent) => boolean) {
      for (const one of list(slot)) if (one.state === 'sending' && which(one)) fail(slot, one)
    },
    /** The channel is gone for good. Only the words stay, for their writer to copy or remove. */
    keepWords(slot: string) {
      const next = list(slot).flatMap((one): Unsent[] => {
        if (one.state === 'failed' && !one.files) return [one]
        letGoOfFiles(one.files)
        return one.input.text ? [{ ...one, files: undefined, state: 'failed', ...(one.out ? { maybe: true } : {}) }] : []
      })
      if (next.length !== list(slot).length || next.some((one, index) => one !== list(slot)[index])) put(slot, next)
    },
    /** Lets go of everything written in these channels. */
    forget(gone: (slot: string) => boolean = () => true) {
      for (const [slot, all] of [...lists]) if (gone(slot)) {
        for (const one of all) letGoOfFiles(one.files)
        put(slot, NONE)
      }
      wake()
    },
    /** Another person, or no one, from now on. */
    signOut() {
      person++
      this.forget()
      took.clear()
    },
    /** A channel can be written to again: what waits to be tried again goes now. */
    wake,
    /** Those that may be on a page of the channel, for its Group's client to look for. */
    unsure: (slot: string) => list(slot).filter(one => one.out).map(one => one.input.clientMessageId).slice(-ASKED_AT_MOST),
    /** Its Group's client found one on a page the server gave. That is final, as a receipt is. */
    arrived(slot: string, id: string, message: Message) {
      const one = find(slot, id)
      if (!one) return
      one.found = true
      deliver(slot, one, message, message)
    },
  }
}
