/**
 * How a file starts, in a few plain lines, as the computer that has it says on its first page (`bots.chat.file`, the
 * desktop's `src/shared/fileStart.ts`): what the small card of a file shows of it. A file with nothing to read has none.
 */
export interface FileStart {
  /** Its own first heading, when it opens with one. */
  title?: string
  /** Its first lines. A tab parts the cells of a table's row; nothing else has one. */
  text: string
  /** Code, or data written like it: shown in the code font. */
  code?: true
}

/** What a computer says of how a file starts, or undefined when it is not that. */
export function asFileStart(value: unknown): FileStart | undefined {
  const start = value as Partial<Record<keyof FileStart, unknown>> | null | undefined
  if (!start || typeof start !== 'object' || typeof start.text !== 'string') return undefined
  const title = typeof start.title === 'string' ? start.title.slice(0, 240) : ''
  const text = start.text.slice(0, 2410)
  return title || text ? { ...(title ? { title } : {}), text, ...(start.code === true ? { code: true } : {}) } : undefined
}
