// About → Can use: the short line under each permission. The computer sends a permission's full text as its note (the
// desktop shows it as a tooltip), which runs to four lines or more on a phone. The row shows a short line instead, and
// the whole note opens on a tap (PermissionDetailSheet).
import type { BotPermissionItem } from '../../connection/bots'

/**
 * Short lines for the permissions the computer names, keyed by title in lower case. Each keeps what matters most for
 * safety: what runs without asking, and how far it reaches.
 */
const SHORT = new Map<string, string>(Object.entries({
  'run commands': 'Ordinary commands run. Destructive ones ask you first.',
  'run full commands': 'Any command without asking you, destructive ones too.',
  'use the browser': 'Shares your browser, its tabs and signed-in sites.',
  'use your threads': 'Reads and runs your threads on your computers. Ones it starts get full access.',
  'use the computer': 'Sees and controls apps on this computer.',
  'search the web': 'Sees search results, not your files.',
  'read web pages': 'Sees web pages, not your files.',
  'read files': 'Only in its files folder.',
  'look through folders': 'Only in its files folder.',
  'search in files': 'Only in its files folder.',
  'edit files': 'Only in its files folder.',
  'create files': 'Only in its files folder.',
  'create and turn on automations': 'Automations it turns on run without your OK.',
  'use your mcp servers': 'Every MCP server in Mousse, without asking.',
  'use your skills': 'Every skill you have, without asking.',
  'use the automation tools': 'Drafts automations that you turn on.',
}))

/** The words the computer puts before a switched-off permission's note: the switch already says so. */
const SWITCHED_OFF = /^switched off for this bot[.:]\s*/i

/**
 * The first sentence of `text`, whatever its language; all of it when it has one. A full stop ends one before a space;
 * a CJK one ends one anywhere.
 */
export function firstSentence(text: string): string {
  const end = /[.!?](?=\s)|[。！？]/u.exec(text)
  return end ? text.slice(0, end.index + 1) : text
}

/**
 * The line under a permission in About → Can use: a short line of its own for a permission named above, else the first
 * sentence of its note. A permission that gives nothing now (a mark beside its title) says why, from its note. Empty
 * when it has no note.
 */
export function permissionSummary(item: Pick<BotPermissionItem, 'title' | 'note' | 'mark' | 'gone'>): string {
  const note = item.note.trim()
  if (!note) return ''
  const short = !item.mark && !item.gone ? SHORT.get(item.title.trim().toLowerCase()) : undefined
  if (short) return short
  const line = firstSentence(note.replace(SWITCHED_OFF, '')).trim()
  return line ? line.charAt(0).toLocaleUpperCase() + line.slice(1) : firstSentence(note)
}

/** Whether a permission has more to read than its short line: its row opens the whole note on a tap. */
export function permissionHasDetail(item: Pick<BotPermissionItem, 'note'>): boolean {
  return item.note.trim().length > 0
}
