import { useCallback, useEffect, useRef, useState } from 'react'
import type { CommitDraft } from '../../connection/commitRuns'
import { MESSAGE_MAX, type ThreadGitApi, type Uncommitted } from '../../connection/threadGit'
import { panelMessage } from '../../connection/threadPanels'
import { showToast } from '../toast/toastStore'

export interface CommitMessage {
  text: string
  /** The computer is writing one. */
  writing: boolean
  /** It can write one. */
  canWrite: boolean
  /** Why it didn't. */
  problem?: string
  type(text: string): void
  /** Writes another, in place of what is there. */
  write(): void
  /** For the next commit. */
  clear(): void
}

/** What a commit would take, so that a message is written anew once that is something else. */
const takes = (branch: string, { files }: Uncommitted): string =>
  [branch, ...files.filter((file) => file.included !== 'no').map((file) => `${file.path}\t${file.version}\t${file.included}`)].join('\n')

/**
 * The commit's message. While its sheet is open (`wanted`) the computer writes one for what the commit takes, unless the
 * person wrote their own: from their first letter on it is theirs, and nothing replaces it but the star. It is kept in
 * `drafts` while the page is left.
 */
export function useCommitMessage(git: ThreadGitApi, drafts: Map<string, CommitDraft>, threadId: string, branch: string | null, files: Uncommitted | undefined, wanted: boolean): CommitMessage {
  const [text, setShown] = useState(() => drafts.get(threadId)?.text ?? '')
  const draft = useRef<CommitDraft>(drafts.get(threadId) ?? { text: '', theirs: false })
  const keep = useCallback((change: Partial<CommitDraft>) => {
    draft.current = { ...draft.current, ...change }
    drafts.set(threadId, draft.current)
    setShown(draft.current.text)
  }, [drafts, threadId])
  const [writing, setWriting] = useState(false)
  const [canWrite, setCanWrite] = useState(true)
  const [problem, setProblem] = useState<string>()
  const asked = useRef(0)
  const now = files && branch ? takes(branch, files) : undefined

  const write = useCallback(() => {
    if (!files || !branch) return
    const mine = ++asked.current
    const what = takes(branch, files)
    draft.current = { ...draft.current, writtenFor: what }
    setWriting(true)
    setProblem(undefined)
    git.suggest(threadId, branch, files.selection).then((message) => {
      if (mine !== asked.current) return
      const before = draft.current
      if (before.theirs && before.text.trim() && before.text !== message) {
        showToast({ message: 'Your message was replaced', key: 'commit-message', action: { label: 'Undo', run: () => { asked.current += 1; setWriting(false); keep({ text: before.text, theirs: true }) } } })
      }
      keep({ text: message, theirs: false })
    }, (error: unknown) => {
      if (mine !== asked.current) return
      if ((error as { code?: unknown } | null)?.code === 'git_suggest_no_model') setCanWrite(false)
      else setProblem(panelMessage(error, 'Couldn’t write a message.'))
    }).finally(() => { if (mine === asked.current) setWriting(false) })
  }, [git, threadId, branch, files, keep])

  useEffect(() => {
    if (wanted && canWrite && now !== undefined && now !== draft.current.writtenFor && !draft.current.theirs) write()
  }, [wanted, canWrite, now, write])
  useEffect(() => () => { asked.current += 1 }, [])

  const type = useCallback((next: string) => {
    asked.current += 1
    setWriting(false)
    setProblem(undefined)
    keep({ text: next.slice(0, MESSAGE_MAX), theirs: next !== '' })
  }, [keep])
  const clear = useCallback(() => {
    asked.current += 1
    draft.current = { text: '', theirs: false }
    drafts.delete(threadId)
    setWriting(false)
    setProblem(undefined)
    setShown('')
  }, [drafts, threadId])
  return { text, writing, canWrite, ...(problem ? { problem } : {}), type, write, clear }
}
