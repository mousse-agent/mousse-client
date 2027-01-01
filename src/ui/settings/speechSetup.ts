// What a computer listens and speaks with, as the settings pages show and change it. One per computer, kept while the
// app is open: a page opens on the last answer and reads it again, and a download goes on when the page is left.
import { resetSpeechRouting } from '../../connection/routedSpeech'
import {
  type ComputerSpeech,
  everyLocalModel,
  type LocalModelState,
  type SpeechChoice,
  type SpeechConfig,
  type SpeechConnection,
  type SpeechKind,
  type SpeechLocalModel,
  type SpeechOptions,
  type SpeechSelection,
} from '../../connection/speech'
import { NetError } from '../../net/errors'
import { isLinkDown, isUnreachable } from '../../connection/types'
import { errorMessage } from '../hooks/useAsync'
import { showToast } from '../toast/toastStore'

export interface SpeechSetupView {
  dictation?: SpeechOptions
  readAloud?: SpeechOptions
  /** The online providers it can use; absent until it said so, and for a computer that lets no phone change them. */
  connections?: SpeechConnection[]
  /** Why the computer gave no answer, in words; a link that is down is not one (`ConnectionNotice` says that). */
  problem?: string
  /** Downloads running on the computer, by model id: the share done, 0 to 1. */
  downloads: ReadonlyMap<string, number>
}

const KINDS: SpeechKind[] = ['dictation', 'readAloud']
/** How long after losing sight of a download to look at it again. */
const LOOK_AGAIN_MS = 2_000
/** How many times in a row it is looked for before giving up. */
const LINK_TRIES = 30
/** A provider's models are read by the computer after its key is saved: when to look for them here. */
const MODELS_COME_MS = [1_500, 3_500, 7_000]
const NOT_CONNECTED = 'The computer isn’t connected. Try again in a moment.'

export const isSelected = (selection: SpeechSelection | null | undefined, choice: SpeechChoice): boolean =>
  !!selection && selection.source === choice.source && selection.modelId === choice.modelId && (choice.source === 'local' || selection.providerId === choice.providerId)

/** A link that is down or came apart: the page's own notice speaks for it. */
const isLink = (error: unknown): boolean =>
  isLinkDown(error) || (error instanceof NetError && (isUnreachable(error) || error.code === 'cancelled'))

const share = (state: LocalModelState): number =>
  state.status === 'downloading' && state.totalBytes > 0 ? Math.min(1, state.receivedBytes / state.totalBytes) : 0

/** `local` with the model or language `id` in `state`. */
const withState = (local: readonly SpeechLocalModel[], id: string, state: LocalModelState): SpeechLocalModel[] =>
  local.map((model) => ({
    ...model,
    ...(model.id === id ? { state } : {}),
    ...(model.languages ? { languages: model.languages.map((entry) => (entry.id === id ? { ...entry, state } : entry)) } : {}),
  }))

interface Following {
  /** Asked for on this phone, not only seen running: started again when it stopped with the link, and used when it is the first model. */
  mine: boolean
  /** Whether the model is there once it is over. */
  there: Promise<boolean>
  /** Asked to stop: how it ends is no news. */
  stopped?: boolean
}

export class SpeechSetup {
  private view: SpeechSetupView = { downloads: new Map() }
  private readonly listeners = new Set<() => void>()
  private readonly following = new Map<string, Following>()
  /** The newest read of each kind: an older answer that comes later changes nothing. */
  private asked: Record<SpeechKind, number> = { dictation: 0, readAloud: 0 }
  /** The language picked last of each kind: one picked before it that is downloaded later is not used. */
  private readonly language: Partial<Record<SpeechKind, string>> = {}
  private askedConnections = 0

  constructor(private readonly speech: ComputerSpeech) {}

  get = (): SpeechSetupView => this.view

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(change: Partial<SpeechSetupView>): void {
    this.view = { ...this.view, ...change }
    for (const listener of this.listeners) listener()
  }

  /** Reads both kinds and the online providers again. Never throws. */
  read = async (): Promise<void> => {
    await Promise.all([...KINDS.map((kind) => this.readKind(kind)), this.readConnections()])
  }

  private async readConnections(): Promise<void> {
    if (!this.speech.connections) return
    const mine = ++this.askedConnections
    try {
      const connections = await this.speech.connections()
      if (mine === this.askedConnections) this.set({ connections })
    } catch (error) {
      // An older computer, or one that keeps its providers to itself: the page offers no keys. A dropped link changes nothing.
      if (mine === this.askedConnections && !isLink(error)) this.set({ connections: undefined })
    }
  }

  private async readKind(kind: SpeechKind): Promise<void> {
    const mine = ++this.asked[kind]
    try {
      const options = await this.speech.options(kind)
      if (mine !== this.asked[kind]) return
      this.set({ [kind]: options, problem: undefined })
      for (const model of everyLocalModel(options.local)) if (model.state.status === 'downloading') void this.follow(kind, model, false)
    } catch (error) {
      if (mine !== this.asked[kind] || isLink(error)) return
      this.set({ problem: errorMessage(error) })
    }
  }

  private patch(kind: SpeechKind, change: Partial<SpeechOptions>): void {
    // An answer already on its way is from before this change.
    this.asked[kind]++
    const now = this.view[kind]
    if (now) this.set({ [kind]: { ...now, ...change } })
  }

  /** A change made on the computer: shown at once, and taken back when the computer does not take it. */
  private async change(kind: SpeechKind, shown: Partial<SpeechOptions>, make: () => Promise<unknown>): Promise<void> {
    const before = this.view[kind]
    this.patch(kind, shown)
    const mine = this.asked[kind]
    await make().catch((error: unknown) => {
      if (before && mine === this.asked[kind]) this.set({ [kind]: before })
      this.tell(error)
    })
    await this.readKind(kind)
  }

  private tell(problem: unknown): void {
    showToast({ key: 'speech-setup', tone: 'error', message: isLink(problem) ? NOT_CONNECTED : errorMessage(problem) })
  }

  async choose(kind: SpeechKind, choice: SpeechChoice, label: string): Promise<void> {
    const selection: SpeechSelection = { ...choice, label }
    // The voices and the language are the old model's until the computer answers.
    await this.change(kind, { selection, runsElsewhere: undefined, voice: undefined, voices: undefined, language: undefined }, async () => {
      await this.speech.choose(kind, choice)
      // A computer skipped a moment ago for having no model is asked again.
      resetSpeechRouting()
    })
  }

  async configure(change: SpeechConfig): Promise<void> {
    if (!this.speech.configure) return
    const shown = change.voice ? { voice: change.voice.voice } : change.speed !== undefined ? { speed: change.speed } : { language: change.language }
    await this.change(change.language !== undefined ? 'dictation' : 'readAloud', shown, () => this.speech.configure!(change))
  }

  /**
   * Gives the computer a provider's API key, or with `replace` another one; null disconnects the provider. Resolves with
   * why it was not saved, in words. The key is only passed on: it is not kept here, nor put in a view or a message.
   */
  async setKey(providerId: string, apiKey: string | null, replace: boolean): Promise<string | undefined> {
    if (!this.speech.setKey) return 'Update Mousse on this computer to add keys from your phone.'
    try {
      await this.speech.setKey(providerId, apiKey, replace)
    } catch (error) {
      // The answer may have been lost on its way: what the computer has now shows once it is back.
      return isLink(error) ? NOT_CONNECTED : errorMessage(error)
    }
    // A computer skipped a moment ago for having no model is asked again.
    resetSpeechRouting()
    await this.read()
    if (apiKey !== null) void this.waitForModels()
    return undefined
  }

  private async waitForModels(): Promise<void> {
    for (const ms of MODELS_COME_MS) {
      await new Promise((resolve) => setTimeout(resolve, ms))
      await this.read()
    }
  }

  /** Uses one language of a model that comes per language, downloaded first when it is not there. Another model chosen meanwhile stays chosen. */
  async useLanguage(kind: SpeechKind, model: SpeechLocalModel): Promise<void> {
    this.language[kind] = model.id
    const before = this.view[kind]?.selection?.modelId
    if (model.state.status !== 'downloaded' && !(await this.follow(kind, model, true))) return
    if (this.language[kind] === model.id && this.view[kind]?.selection?.modelId === before) await this.choose(kind, { source: 'local', modelId: model.id }, model.label)
  }

  /** Downloads a model on the computer. The first model it ever has is used at once; another waits for a tap. */
  download(kind: SpeechKind, model: SpeechLocalModel): void {
    void this.follow(kind, model, true)
  }

  private progress(modelId: string, done: number | null): void {
    const downloads = new Map(this.view.downloads)
    if (done === null) downloads.delete(modelId)
    else downloads.set(modelId, done)
    this.set({ downloads })
  }

  /** Whether the model is there in the end. One followed already is not followed twice. */
  private follow(kind: SpeechKind, model: SpeechLocalModel, mine: boolean): Promise<boolean> {
    let following = this.following.get(model.id)
    if (following) {
      following.mine ||= mine
      return following.there
    }
    following = { mine, there: Promise.resolve(false) }
    this.following.set(model.id, following)
    return (following.there = this.stay(kind, model, following))
  }

  /** Stays with one download until it is over, also through a link that drops. */
  private async stay(kind: SpeechKind, model: SpeechLocalModel, following: Following): Promise<boolean> {
    this.progress(model.id, share(model.state))
    let state: LocalModelState = { status: 'not-downloaded' }
    let failure: string | undefined
    for (let lost = 0; ; ) {
      try {
        // Asked for again while it runs, the computer only reports on it: this never starts a second one.
        state = await this.speech.download(kind, model.id, { onState: (now) => {
          if (now.status !== 'downloading') return
          lost = 0
          this.progress(model.id, share(now))
        } })
        if (state.status === 'error') failure = state.message
        break
      } catch (error) {
        if (following.stopped) break
        if (!isLink(error) || ++lost > LINK_TRIES) { failure = isLink(error) ? NOT_CONNECTED : errorMessage(error); break }
      }
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS))
      const found = await this.speech.options(kind).then((options) => everyLocalModel(options.local).find((entry) => entry.id === model.id)?.state, () => undefined)
      if (following.stopped || found?.status === 'downloaded' || (found?.status === 'not-downloaded' && !following.mine)) { state = found ?? state; break }
    }
    this.following.delete(model.id)
    const before = this.view[kind]
    if (before) this.patch(kind, { local: withState(before.local, model.id, state) })
    this.progress(model.id, null)
    if (failure && !following.stopped) this.tell(`${model.label}: ${failure}`)
    await this.readKind(kind)
    const now = this.view[kind]
    if (state.status === 'downloaded' && following.mine && now && !now.selection && !now.runsElsewhere) await this.choose(kind, { source: 'local', modelId: model.id }, model.label)
    return state.status === 'downloaded'
  }

  async cancel(kind: SpeechKind, model: SpeechLocalModel): Promise<void> {
    const following = this.following.get(model.id)
    if (following) following.stopped = true
    try {
      await this.speech.cancelDownload?.(kind, model.id)
    } catch (error) {
      if (following) following.stopped = false
      this.tell(error)
    }
  }

  /** Deletes a model's files: of one that comes per language, every language that is there. */
  async remove(kind: SpeechKind, model: SpeechLocalModel): Promise<void> {
    if (!this.speech.remove) return
    const now = this.view[kind]
    const ids = model.languages?.filter(({ state }) => state.status === 'downloaded').map(({ id }) => id) ?? [model.id]
    const used = ids.some((modelId) => isSelected(now?.selection, { source: 'local', modelId }))
    await this.change(
      kind,
      { local: ids.reduce((local, id) => withState(local, id, { status: 'not-downloaded' }), now?.local ?? []), ...(used ? { selection: null } : {}) },
      async () => { for (const id of ids) await this.speech.remove!(kind, id) },
    )
  }
}

const setups = new WeakMap<ComputerSpeech, SpeechSetup>()

/** The one setup of a computer's speech, shared by every page that shows it. */
export function speechSetupOf(speech: ComputerSpeech): SpeechSetup {
  let setup = setups.get(speech)
  if (!setup) setups.set(speech, (setup = new SpeechSetup(speech)))
  return setup
}

