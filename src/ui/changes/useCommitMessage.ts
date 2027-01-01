import { useCallback, useEffect, useRef, useState } from 'react'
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
 * person wrote their own: from their first letter on it is theirs, and nothing replaces it but the star.
 */
export function useCommitMessage(git: ThreadGitApi, threadId: string, branch: string | null, files: Uncommitted | undefined, wanted: boolean): CommitMessage {
  const [text, setShown] = useState('')
  const latest = useRef('')
  const setText = useCallback((next: string) => {
    latest.current = next
    setShown(next)
  }, [])
  const [writing, setWriting] = useState(false)
  const [canWrite, setCanWrite] = useState(true)
  const [problem, setProblem] = useState<string>()
  const theirs = useRef(false)
  const writtenFor = useRef<string>()
  const asked = useRef(0)
  const now = files && branch ? takes(branch, files) : undefined

  const write = useCallback(() => {
    if (!files || !branch) return
    const mine = ++asked.current
    writtenFor.current = takes(branch, files)
    setWriting(true)
    setProblem(undefined)
    git.suggest(threadId, branch, files.selection).then((message) => {
      if (mine !== asked.current) return
      const before = latest.current
      if (theirs.current && before.trim() && before !== message) {
        showToast({ message: 'Your message was replaced', key: 'commit-message', action: { label: 'Undo', run: () => { asked.current += 1; theirs.current = true; setWriting(false); setText(before) } } })
      }
      theirs.current = false
      setText(message)
    }, (error: unknown) => {
      if (mine !== asked.current) return
      if ((error as { code?: unknown } | null)?.code === 'git_suggest_no_model') setCanWrite(false)
      else setProblem(panelMessage(error, 'Couldn’t write a message.'))
    }).finally(() => { if (mine === asked.current) setWriting(false) })
  }, [git, threadId, branch, files, setText])

  useEffect(() => {
    if (wanted && canWrite && now !== undefined && now !== writtenFor.current && !theirs.current) write()
  }, [wanted, canWrite, now, write])
  useEffect(() => () => { asked.current += 1 }, [])

  const type = useCallback((next: string) => {
    asked.current += 1
    theirs.current = next !== ''
    setWriting(false)
    setProblem(undefined)
    setText(next.slice(0, MESSAGE_MAX))
  }, [setText])
  const clear = useCallback(() => {
    asked.current += 1
    theirs.current = false
    writtenFor.current = undefined
    setWriting(false)
    setProblem(undefined)
    setText('')
  }, [setText])
  return { text, writing, canWrite, ...(problem ? { problem } : {}), type, write, clear }
}
