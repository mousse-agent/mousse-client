// A line diff of a file's two sides, for the Changes panel: the computer sends both sides (`review.file`) and the phone
// compares them, as the desktop's diff view does. Myers' O(ND) algorithm, with the common start and end taken off
// first; a change too large to compare here gives undefined.

export interface DiffLine {
  kind: ' ' | '-' | '+'
  text: string
  oldNo?: number
  newNo?: number
}

export interface DiffHunk {
  oldStart: number
  newStart: number
  lines: DiffLine[]
}

/** The most lines that may differ before a comparison is given up. */
export const MAX_DIFF_EDITS = 2000

export function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** The edits that turn `a` into `b`, as ' ', '-' and '+' in order; undefined past `maxEdits`. */
function edits(a: string[], b: string[], maxEdits: number): Array<' ' | '-' | '+'> | undefined {
  const n = a.length
  const m = b.length
  const max = n + m
  if (!max) return []
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  // v as it was before each step d, kept for diagonals -d..d only.
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= Math.min(max, maxEdits); d++) {
    trace.push(v.slice(offset - d, offset + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[offset + k] = x
      if (x >= n && y >= m) { found = d; break }
    }
    if (found >= 0) break
  }
  if (found < 0) return undefined
  const out: Array<' ' | '-' | '+'> = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const before = trace[d]!
    const at = (k: number) => before[k + d]!
    const k = x - y
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) { out.push(' '); x--; y-- }
    if (x === prevX) { out.push('+'); y-- } else { out.push('-'); x-- }
  }
  while (x > 0 && y > 0) { out.push(' '); x--; y-- }
  return out.reverse()
}

/** The hunks between `before` and `after`, with `context` unchanged lines around each change. */
export function diffLines(before: string, after: string, context = 3, maxEdits = MAX_DIFF_EDITS): DiffHunk[] | undefined {
  const a = splitLines(before)
  const b = splitLines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const middle = edits(a.slice(start, endA), b.slice(start, endB), maxEdits)
  if (!middle) return undefined
  const ops: Array<' ' | '-' | '+'> = [...Array<' '>(start).fill(' '), ...middle, ...Array<' '>(a.length - endA).fill(' ')]

  const lines: DiffLine[] = []
  let oldNo = 1
  let newNo = 1
  for (const op of ops) {
    if (op === ' ') lines.push({ kind: ' ', text: a[oldNo - 1]!, oldNo: oldNo++, newNo: newNo++ })
    else if (op === '-') lines.push({ kind: '-', text: a[oldNo - 1]!, oldNo: oldNo++ })
    else lines.push({ kind: '+', text: b[newNo - 1]!, newNo: newNo++ })
  }

  const hunks: DiffHunk[] = []
  let index = 0
  while (index < lines.length) {
    while (index < lines.length && lines[index]!.kind === ' ') index++
    if (index >= lines.length) break
    const from = Math.max(0, index - context)
    // A change within twice the context of the last one joins its hunk.
    let to = index
    for (;;) {
      while (to < lines.length && lines[to]!.kind !== ' ') to++
      let gap = to
      while (gap < lines.length && lines[gap]!.kind === ' ' && gap - to < 2 * context) gap++
      if (gap < lines.length && lines[gap]!.kind !== ' ') { to = gap; continue }
      break
    }
    const end = Math.min(lines.length, to + context)
    const slice = lines.slice(from, end)
    const first = slice[0]!
    hunks.push({ oldStart: first.oldNo ?? firstNo(slice, 'oldNo'), newStart: first.newNo ?? firstNo(slice, 'newNo'), lines: slice })
    index = end
  }
  return hunks
}

function firstNo(lines: DiffLine[], key: 'oldNo' | 'newNo'): number {
  return lines.find((line) => line[key] !== undefined)?.[key] ?? 0
}
