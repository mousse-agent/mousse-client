// Lines of code on a page: a few around a comment, a suggested change, or a file's whole diff. One number a line, as a
// phone has no room for the old and the new one: the new number, and the old one where the line is gone.
import type { ReactNode } from 'react'
import type { CodeLine } from '../../github/activityLogic'
import { htmlLines, languageForPath, useHighlight } from '../timeline/useHighlight'

const SIGNS = { same: '', added: '+', removed: '−' } as const

export function CodeRow({ line, html, digits, picked, onPick }: { line: CodeLine; html?: string; digits: number; picked?: boolean; onPick?(): void }) {
  const number = line.newLine ?? line.oldLine
  const words = html === undefined ? <code>{line.text || ' '}</code> : <code dangerouslySetInnerHTML={{ __html: html || ' ' }} />
  const inside: ReactNode = <><span className="m-gh-row__no" style={{ width: `${digits + 1}ch` }}>{number}</span><span className="m-gh-row__sign" aria-hidden="true">{SIGNS[line.kind]}</span>{words}</>
  return onPick
    ? <div className="m-gh-row" data-kind={line.kind} data-picked={picked || undefined} role="button" tabIndex={0} aria-pressed={picked === true} aria-label={`Line ${number}${line.kind === 'removed' ? ', removed' : line.kind === 'added' ? ', added' : ''}`} onClick={() => { if (!globalThis.getSelection?.()?.toString()) onPick() }} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPick() } }}>{inside}</div>
    : <div className="m-gh-row" data-kind={line.kind}>{inside}</div>
}

/** How many characters the longest number of `lines` has. */
export const digitsOf = (lines: readonly CodeLine[]): number => String(lines.reduce((most, { newLine, oldLine }) => Math.max(most, newLine ?? 0, oldLine ?? 0), 0)).length

export function CodeLines({ lines, path }: { lines: readonly CodeLine[]; path: string }) {
  const html = useHighlight(lines.map(({ text }) => text).join('\n'), languageForPath(path))
  const drawn = html === undefined ? undefined : htmlLines(html)
  const digits = digitsOf(lines)
  if (!lines.length) return null
  return <div className="m-gh-lines">{lines.map((line, index) => <CodeRow key={index} line={line} digits={digits} html={drawn?.[index]} />)}</div>
}
