// What the parts of a page do with it: write, ask the thread's agent, open a file, change something.
import { createContext, useContext } from 'react'
import type { GitHubApi, GitHubPage } from '../../connection/github'
import type { ActivityThread } from '../../github/activityLogic'
import type { AskSubject } from '../../github/ask'
import type { PullRequestComment, PullRequestReview } from '../../github/types'
import type { Writing } from './Compose'
import type { PageActions } from './usePage'

export type Remark = PullRequestComment | PullRequestReview

export interface Viewer {
  page: GitHubPage
  actions: PageActions
  api: GitHubApi
  threadId: string
  isBot(login: string): boolean
  write(writing: Writing): void
  /** Puts what is asked into the thread's message box; the person sends it. */
  ask(subject: AskSubject): Promise<void>
  openFile(path: string, line?: number): void
  /** What can be done with a comment or review, in a sheet. */
  menu(remark: Remark, thread?: ActivityThread): void
}

export const ViewerContext = createContext<Viewer | null>(null)

export function useViewer(): Viewer {
  const viewer = useContext(ViewerContext)
  if (!viewer) throw new Error('A part of a GitHub page needs the page around it.')
  return viewer
}

/** Said by a change that was refused already; the page went back to what it was. */
export const ignore = (): undefined => undefined
