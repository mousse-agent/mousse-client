// The keys a phone keyboard lacks, as the bytes a terminal sends for them.

/** Held for the next key only: tapped before it, not together with it. */
export type Modifier = 'ctrl' | 'alt'

/** The number xterm's key sequences carry for a modifier. */
const MODIFIER_CODE: Record<Modifier, number> = { ctrl: 5, alt: 3 }

/** Keys sent as `CSI letter`, or `SS3 letter` once a program asks for application cursor keys. */
const LETTER_KEYS: Record<string, string> = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' }
/** F1 to F4 are always `SS3 letter`. */
const FIRST_FUNCTION_KEYS: Record<string, string> = { f1: 'P', f2: 'Q', f3: 'R', f4: 'S' }
/** Keys sent as `CSI number ~`. */
const NUMBER_KEYS: Record<string, number> = { delete: 3, pageup: 5, pagedown: 6, f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24 }
const PLAIN_KEYS: Record<string, string> = { escape: '\x1b', tab: '\t', backtab: '\x1b[Z', enter: '\r', backspace: '\x7f' }

/** What Ctrl makes of one typed character; the character itself where Ctrl means nothing for it. */
function controlCharacter(char: string): string {
  if (char === ' ' || char === '2') return '\x00'
  if (char === '-' || char === '/') return '\x1f'
  if (char === '?') return '\x7f'
  const code = char.toUpperCase().charCodeAt(0)
  return code >= 0x40 && code <= 0x5f ? String.fromCharCode(code & 0x1f) : char
}

/** Typed text with `modifier` on its first character. */
export function typedBytes(text: string, modifier?: Modifier): string {
  if (!modifier || !text) return text
  if (modifier === 'alt') return `\x1b${text}`
  const [first, ...rest] = [...text]
  return controlCharacter(first!) + rest.join('')
}

/** A named key's bytes. `application`: the program asked for application cursor keys (`terminal.modes`). */
export function keyBytes(name: string, { modifier, application = false }: { modifier?: Modifier; application?: boolean } = {}): string {
  const letter = LETTER_KEYS[name]
  const first = FIRST_FUNCTION_KEYS[name]
  const number = NUMBER_KEYS[name]
  const code = modifier && MODIFIER_CODE[modifier]
  if (letter) return code ? `\x1b[1;${code}${letter}` : application ? `\x1bO${letter}` : `\x1b[${letter}`
  if (first) return code ? `\x1b[1;${code}${first}` : `\x1bO${first}`
  if (number) return code ? `\x1b[${number};${code}~` : `\x1b[${number}~`
  const plain = PLAIN_KEYS[name] ?? ''
  return modifier === 'alt' ? `\x1b${plain}` : plain
}
