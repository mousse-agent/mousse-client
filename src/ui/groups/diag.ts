/**
 * Diagnostics for i502 on a diag branch only; never merged. Codes, revisions, counts and booleans only: no names,
 * message text, IDs, keys or tokens. A Group is told apart by the order it was first seen in (g1, g2, ...).
 */
const seen = new Map<string, number>()
export function gid(groupId?: string): string {
  if (!groupId) return '-'
  let n = seen.get(groupId)
  if (n === undefined) seen.set(groupId, n = seen.size + 1)
  return `g${n}`
}
const shown = (value: unknown) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === undefined || value === null ? String(value) : '?'
export function diag(...parts: unknown[]) {
  try { console.info(`[groups-diag] ${parts.map(shown).join(' ')}`) } catch { /* nothing */ }
}
/** The error code only, never a message. */
export const codeIn = (reason: unknown) => (reason && typeof reason === 'object' && typeof (reason as { code?: unknown }).code === 'string' ? (reason as { code: string }).code : 'no-code')
