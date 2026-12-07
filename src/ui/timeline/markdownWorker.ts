// The Markdown worker: lexing a long reply and highlighting its code off the UI thread. Lexing and
// highlighting are the costly parts of drawing a message while it streams. Where workers do not exist
// (jsdom, older WebViews) useHighlight.ts runs the same functions in place.
import type { Token } from 'marked'
import { lexMarkdown } from './markdownLexer'
import { highlightCode } from './highlight'

export type WorkerRequest =
  | { id: number; kind: 'lex'; text: string }
  | { id: number; kind: 'highlight'; code: string; language: string }
export type WorkerResponse = { id: number; tokens?: Token[]; html?: string; error?: boolean }

interface WorkerScope { onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null; postMessage(message: WorkerResponse): void }
declare const WorkerGlobalScope: unknown

// Inside a worker: answer lex and highlight requests.
if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined') {
  const scope = self as unknown as WorkerScope
  scope.onmessage = (event) => {
    const request = event.data
    if (request.kind === 'lex') {
      try {
        scope.postMessage({ id: request.id, tokens: lexMarkdown(request.text) })
      } catch {
        scope.postMessage({ id: request.id, error: true })
      }
      return
    }
    try {
      scope.postMessage({ id: request.id, html: highlightCode(request.code, request.language) })
    } catch {
      scope.postMessage({ id: request.id, error: true })
    }
  }
}
