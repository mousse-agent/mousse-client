// What a person wrote on a pull request or issue and did not send yet, kept on this phone until it is: comments, replies
// and edits by the place they were written at, the comments on lines that wait for a review, and which files were viewed.
import { useSyncExternalStore } from 'react'
import type { RemarkSend, ReviewLineComment } from '../../github/remarks'

/** `send` names the attempt: words tried again under the same key arrive once, also when the first answer was lost. */
export interface Draft { text: string; send?: RemarkSend }

/** A comment on lines of the commit `head`, waiting for the review it goes out with. */
export interface LineDraft extends ReviewLineComment { id: string; head: string }

/** The review last tried and not known to have arrived. `of` is all it says: the same one goes under the same key. */
export interface ReviewAttempt { of: string; send: RemarkSend }

const PREFIX = 'mousse.github.'
/** Pages with something kept; the ones used longest ago go first. */
const MAX_PAGES = 60

interface Kept { drafts: Record<string, Draft>; lines: LineDraft[]; viewed: Record<string, string>; review?: ReviewAttempt }
const NOTHING: Kept = { drafts: {}, lines: [], viewed: {} }

const pages = new Map<string, Kept>()
const listeners = new Set<() => void>()

function read(page: string): Kept {
  const held = pages.get(page)
  if (held) return held
  let kept = NOTHING
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(PREFIX + page) ?? 'null') as Partial<Kept> | null
    if (saved && typeof saved === 'object') kept = { drafts: saved.drafts ?? {}, lines: Array.isArray(saved.lines) ? saved.lines : [], viewed: saved.viewed ?? {}, ...(saved.review ? { review: saved.review } : {}) }
  } catch {
    // Storage that can't be read starts empty.
  }
  pages.set(page, kept)
  return kept
}

function write(page: string, change: Partial<Kept>): void {
  const next = { ...read(page), ...change }
  pages.set(page, next)
  try {
    const store = globalThis.localStorage
    const empty = !Object.keys(next.drafts).length && !next.lines.length && !Object.keys(next.viewed).length && !next.review
    // Set again, a key is the newest of the index.
    const index = (JSON.parse(store.getItem(`${PREFIX}pages`) ?? '[]') as string[]).filter((other) => other !== page)
    if (empty) store.removeItem(PREFIX + page)
    else {
      store.setItem(PREFIX + page, JSON.stringify(next))
      index.push(page)
    }
    while (index.length > MAX_PAGES) store.removeItem(PREFIX + index.shift()!)
    store.setItem(`${PREFIX}pages`, JSON.stringify(index))
  } catch {
    // Storage full or unavailable: it is kept until the app closes.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useKept = (page: string): Kept => useSyncExternalStore(subscribe, () => read(page))

export const draftOf = (page: string, place: string): Draft | undefined => read(page).drafts[place]

/** Other words are another send; the same ones keep their key. */
export function saveDraft(page: string, place: string, draft: Draft | undefined): void {
  const { [place]: before, ...others } = read(page).drafts
  if (!draft?.text.trim()) {
    if (before) write(page, { drafts: others })
    return
  }
  const send = draft.send ?? (before?.text === draft.text ? before.send : undefined)
  write(page, { drafts: { ...others, [place]: { text: draft.text, ...(send ? { send } : {}) } } })
}

/** These words arrived; others written there meanwhile stay. */
export function dropSent(page: string, place: string, text: string): void {
  if (draftOf(page, place)?.text === text) saveDraft(page, place, undefined)
}

export const reviewAttempt = (page: string): ReviewAttempt | undefined => read(page).review

export const saveReviewAttempt = (page: string, review: ReviewAttempt | undefined): void => write(page, { review })

export function addLineDraft(page: string, draft: Omit<LineDraft, 'id'>): void {
  write(page, { lines: [...read(page).lines, { ...draft, id: crypto.randomUUID() }] })
}

export function dropLineDrafts(page: string, ids: readonly string[]): void {
  write(page, { lines: read(page).lines.filter(({ id }) => !ids.includes(id)) })
}

/** `version` is the file's as it was viewed: one that changes again is not viewed any more. */
export function setViewed(page: string, path: string, version: string | undefined): void {
  const { [path]: _before, ...others } = read(page).viewed
  write(page, { viewed: version === undefined ? others : { ...others, [path]: version } })
}

/** The phone changed hands on that computer: what the last person kept on its pages is not the next one's. */
export function dropKept(nodeId: string): void {
  for (const page of [...pages.keys()]) if (page.startsWith(`${nodeId}/`)) pages.delete(page)
  try {
    const store = globalThis.localStorage
    // By what is stored: a full storage may have kept a page and not its place in the index.
    for (const key of Array.from({ length: store.length }, (_, at) => store.key(at)!)) if (key.startsWith(`${PREFIX}${nodeId}/`)) store.removeItem(key)
  } catch {
    // Nothing is kept where storage can't be used.
  }
  for (const listener of listeners) listener()
}
