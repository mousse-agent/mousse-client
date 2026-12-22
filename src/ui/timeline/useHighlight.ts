import { useEffect, useState } from 'react'
import type { Token } from 'marked'
import { BoundedCache } from '../lib/boundedCache'
import type { WorkerRequest, WorkerResponse } from './markdownWorker'

/** Code longer than this (characters or lines) stays plain: highlighting it costs more than it helps on a phone. */
export const HIGHLIGHT_MAX_CHARS = 20_000
export const HIGHLIGHT_MAX_LINES = 500

export function tooLongToHighlight(code: string): boolean {
  if (code.length > HIGHLIGHT_MAX_CHARS) return true
  let lines = 1
  for (let at = code.indexOf('\n'); at >= 0; at = code.indexOf('\n', at + 1)) if (++lines > HIGHLIGHT_MAX_LINES) return true
  return false
}

// ---- The Markdown worker: lexing and highlighting off the UI thread, where workers exist. ----

type Pending = (response: WorkerResponse) => void
let worker: Worker | null | undefined
let nextId = 1
const pending = new Map<number, Pending>()

function markdownWorker(): Worker | null {
  if (worker !== undefined) return worker
  if (typeof Worker === 'undefined') return (worker = null)
  try {
    worker = new Worker(new URL('./markdownWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const done = pending.get(event.data.id)
      pending.delete(event.data.id)
      done?.(event.data)
    }
    worker.onerror = () => {
      // A worker that fails to start: everything after runs in place.
      worker?.terminate()
      worker = null
      for (const [id, done] of pending) done({ id, error: true })
      pending.clear()
    }
  } catch {
    worker = null
  }
  return worker
}

function ask(request: WorkerRequest extends infer R ? (R extends WorkerRequest ? Omit<R, 'id'> : never) : never): Promise<WorkerResponse> | undefined {
  const target = markdownWorker()
  if (!target) return undefined
  const id = nextId++
  return new Promise((resolve) => {
    pending.set(id, resolve)
    target.postMessage({ ...request, id } as WorkerRequest)
  })
}

/** Lexes Markdown in the worker; undefined when there is no worker, so the caller lexes in place. */
export function lexInWorker(text: string): Promise<Token[] | undefined> | undefined {
  return ask({ kind: 'lex', text })?.then((response) => response.tokens)
}

type Highlighter = typeof import('./highlight')
let loaded: Highlighter | undefined
let loading: Promise<Highlighter> | undefined

function load(): Promise<Highlighter> {
  loading ??= import('./highlight').then((module) => (loaded = module))
  return loading
}

/** Highlighted code kept across views (count and about 4 MB of text); a block shown again is not highlighted again. */
const highlighted = new BoundedCache<string, string | undefined>(200, 2_000_000, (key, html) => key.length + (html?.length ?? 0))

function highlight(module: Highlighter, code: string, language: string): string | undefined {
  const key = `${language}\n${code}`
  const cached = highlighted.get(key)
  if (cached !== undefined) return cached
  const html = module.highlightCode(code, language)
  if (html !== undefined) highlighted.set(key, html)
  return html
}

/** Highlights in the worker when there is one, else loads the highlighter here. */
function highlightLater(code: string, language: string): Promise<string | undefined> {
  const viaWorker = ask({ kind: 'highlight', code, language })
  if (!viaWorker) return load().then((module) => highlight(module, code, language))
  return viaWorker.then((response) => {
    if (response.error) return load().then((module) => highlight(module, code, language))
    if (response.html !== undefined) highlighted.set(`${language}\n${code}`, response.html)
    return response.html
  })
}

/**
 * Highlighted HTML for the code once it is ready; undefined means plain text. `defer` (a block still being
 * written) keeps it plain, as do blocks over HIGHLIGHT_MAX_CHARS or HIGHLIGHT_MAX_LINES.
 */
export function useHighlight(code: string, language: string | undefined, defer = false): string | undefined {
  const skip = !language || defer || tooLongToHighlight(code)
  const cachedNow = () => (skip || !language ? undefined : highlighted.get(`${language}\n${code}`) ?? (loaded && highlight(loaded, code, language)))
  const [html, setHtml] = useState(cachedNow)
  useEffect(() => {
    if (skip || !language) {
      setHtml(undefined)
      return
    }
    const ready = cachedNow()
    if (ready !== undefined) {
      setHtml(ready)
      return
    }
    let live = true
    void highlightLater(code, language).then((value) => {
      if (live) setHtml(value)
    }, () => undefined)
    return () => {
      live = false
    }
    // cachedNow reads only code, language and skip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, language, skip])
  return html
}

/** Highlighted HTML cut into its lines, each whole on its own: a span that goes on over a line break opens again. */
export function htmlLines(html: string): string[] {
  const open: string[] = []
  return html.split('\n').map((line) => {
    const start = open.join('')
    for (const [tag] of line.matchAll(/<[^>]+>/g)) {
      if (tag === '</span>') open.pop()
      else open.push(tag)
    }
    return start + line + '</span>'.repeat(open.length)
  })
}

/** The file extension as a language hint for diffs; the highlighter ignores ones it does not know. */
export function languageForPath(path: string): string | undefined {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : undefined
}
