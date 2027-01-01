// What a thread's Changes page knows of its folder: the files that are not committed, which of them the next commit
// takes, and the branch's pull request. The choice of files is kept by the computer, so it is the same there and on
// every phone. A tick shows at once and is asked for behind it, one at a time: the computer names the files anew after
// each choice, and refuses one made on a name that is no longer so.
import type { GitFolder, ThreadGitApi, Uncommitted, UncommittedFile } from '../../connection/threadGit'
import { panelMessage } from '../../connection/threadPanels'
import { isUnreachable } from '../../connection/types'
import type { GitPullRequestInfo, GitPullRequestLookup } from '../../github/types'

export interface WorkingView {
  readonly folder?: GitFolder
  /** With the ticks the computer has not answered yet. */
  readonly files?: Uncommitted
  /** Undefined until it was looked up once. */
  readonly pullRequest?: GitPullRequestLookup
  /** Why there is nothing to show. */
  readonly error?: string
  /** A tick is on its way: what a commit would take is not settled. */
  readonly ticking: boolean
}

interface Wish { include: boolean }

const NOTHING: Uncommitted = { files: [], truncated: false, selection: { mode: 'all' } }

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code
const shownAs = (file: UncommittedFile, wish: Wish | undefined): UncommittedFile =>
  wish && file.included !== (wish.include ? 'yes' : 'no') ? { ...file, included: wish.include ? 'yes' : 'no' } : file

export class WorkingFiles {
  private current: WorkingView = { ticking: false }
  private readonly listeners = new Set<() => void>()
  /** As the computer last said, under the ticks. */
  private read?: Uncommitted
  private readonly wishes = new Map<string, Wish>()
  private everything?: Wish
  /** Counts what makes a read that is under way old. */
  private round = 0
  private reading?: Promise<void>
  private again = false
  private settling = false
  private lookups = 0

  constructor(
    private readonly git: ThreadGitApi,
    private readonly threadId: string,
    /** A tick the computer did not take, in words. */
    private readonly failed: (message: string) => void,
  ) {}

  view = (): WorkingView => this.current

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private show(change: Partial<WorkingView> = {}): void {
    const { read } = this
    const files = read && { ...read, files: read.files.map((file) => shownAs(file, this.wishes.get(file.path) ?? this.everything)) }
    this.current = { ...this.current, ...change, ...(files ? { files } : {}), ticking: this.settling }
    for (const listener of [...this.listeners]) listener()
  }

  /** Reads it all again; asked for while it reads, once more after that. `force`: GitHub is asked anew too. */
  async refresh(force = false): Promise<void> {
    const look = this.lookUp(force)
    if (this.reading) this.again = true
    await (this.reading ??= this.readAll().finally(() => { this.reading = undefined }))
    await look
  }

  /** Whether the agent still works there, which nothing tells: it can be another thread's. Then it all is read again. */
  async watchAgent(): Promise<void> {
    const folder = await this.git.folder(this.threadId).catch(() => undefined)
    if (folder && !folder.agentWorking) await this.refresh()
  }

  private async readAll(): Promise<void> {
    do {
      this.again = false
      const round = this.round
      try {
        const files = this.git.uncommitted(this.threadId)
        files.catch(() => undefined)
        const folder = await this.git.folder(this.threadId)
        // A folder without Git has nothing to commit, and can't be asked for it.
        const read = folder.isRepo ? await files : NOTHING
        // A tick meanwhile reads the files itself, after it.
        if (round === this.round) this.read = read
        const moved = this.current.folder && this.current.folder.branch !== folder.branch
        this.show({ folder, error: undefined, ...(moved ? { pullRequest: undefined } : {}) })
        if (moved) void this.lookUp(false)
      } catch (error) {
        // What shows stays; the page says it when the computer is out of reach.
        if (!this.current.files) this.show({ error: panelMessage(error, 'Couldn’t read what changed here.') })
      }
    } while (this.again)
  }

  /** Looks for the branch's pull request; `force`: GitHub is asked anew, not only the computer. */
  async lookUp(force: boolean): Promise<void> {
    const mine = ++this.lookups
    const pullRequest = await this.git.pullRequest(this.threadId, force).catch((error: unknown): GitPullRequestLookup => ({
      state: 'unavailable', reason: 'error', message: panelMessage(error, 'Couldn’t look for a pull request.'),
    }))
    // What was known is worth more than a failed look.
    if (mine === this.lookups && !(pullRequest.state === 'unavailable' && this.current.pullRequest?.state === 'found')) this.show({ pullRequest })
  }

  /** The pull request a run just opened. */
  found(pullRequest: GitPullRequestInfo): void {
    this.lookups += 1
    this.show({ pullRequest: { state: 'found', pullRequest } })
  }

  /** Puts a file (or all of them) in the next commit, or leaves it out. */
  tick(path: string | 'all', include: boolean): void {
    this.round += 1
    if (path === 'all') {
      this.wishes.clear()
      this.everything = { include }
    } else this.wishes.set(path, { include })
    if (this.settling) this.show()
    else void this.settle()
  }

  private async settle(): Promise<void> {
    this.settling = true
    this.show()
    try {
      for (;;) {
        const { everything } = this
        const [path, wish] = this.wishes.entries().next().value ?? []
        if (everything) {
          await this.git.include(this.threadId, 'all', everything.include)
          this.read = await this.git.uncommitted(this.threadId)
          if (this.everything === everything) this.everything = undefined
        } else if (path !== undefined && wish) {
          await this.include(path, wish.include)
          if (this.wishes.get(path) === wish) this.wishes.delete(path)
        } else break
        this.show()
      }
    } catch (error) {
      this.wishes.clear()
      this.everything = undefined
      this.failed(panelMessage(error, 'The computer didn’t take that choice.'))
      // What it has now is not known: read below, or once the link is back.
      if (!isUnreachable(error)) void this.refresh()
    } finally {
      this.settling = false
      this.round += 1
      this.show()
    }
  }

  /** One file, by the name it has now. A file that moved on meanwhile is read and asked for once more. */
  private async include(path: string, include: boolean): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      const file = this.read?.files.find((entry) => entry.path === path)
      // Gone from the list, or as wished already.
      if (!file || file.included === (include ? 'yes' : 'no')) return
      try {
        await this.git.include(this.threadId, file, include)
      } catch (error) {
        if (tries || codeOf(error) !== 'stale') throw error
        this.read = await this.git.uncommitted(this.threadId)
        continue
      }
      this.read = await this.git.uncommitted(this.threadId)
      return
    }
  }
}
