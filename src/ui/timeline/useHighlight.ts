import { useEffect, useState } from 'react'
import { BoundedCache } from '../lib/boundedCache'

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

/** Highlighted HTML for the code once the highlighter has loaded; undefined means plain text. */
export function useHighlight(code: string, language: string | undefined): string | undefined {
  const [html, setHtml] = useState(() => (language ? (loaded && highlight(loaded, code, language)) : undefined))
  useEffect(() => {
    if (!language) {
      setHtml(undefined)
      return
    }
    if (loaded) {
      setHtml(highlight(loaded, code, language))
      return
    }
    let live = true
    void load().then((module) => {
      if (live) setHtml(highlight(module, code, language))
    }, () => undefined)
    return () => {
      live = false
    }
  }, [code, language])
  return html
}

/** The file extension as a language hint for diffs; the highlighter ignores ones it does not know. */
export function languageForPath(path: string): string | undefined {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : undefined
}
