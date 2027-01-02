import type { Token, Tokens } from 'marked'

/**
 * The tokens with each one that holds no others put through `change`, in the order they are read. Copies what it
 * changes: the tokens may be shared through the cache. The same array when nothing changed.
 */
export function mapTokens(tokens: Token[], change: (token: Token) => Token): Token[] {
  const list = (from: Token[]): Token[] => {
    let changed = false
    const out = from.map((token) => {
      const next = one(token)
      if (next !== token) changed = true
      return next
    })
    return changed ? out : from
  }
  const one = (token: Token): Token => {
    if (token.type === 'list') {
      const { items } = token as Tokens.List
      const next = items.map((item) => {
        const own = list(item.tokens)
        return own === item.tokens ? item : { ...item, tokens: own }
      })
      return next.some((item, index) => item !== items[index]) ? { ...token, items: next } as Token : token
    }
    if (token.type === 'table') {
      const table = token as Tokens.Table
      const cell = (value: Tokens.TableCell) => {
        const own = list(value.tokens)
        return own === value.tokens ? value : { ...value, tokens: own }
      }
      const header = table.header.map(cell)
      const rows = table.rows.map((row) => row.map(cell))
      const same = header.every((value, index) => value === table.header[index]) && rows.every((row, at) => row.every((value, index) => value === table.rows[at]![index]))
      return same ? token : { ...table, header, rows }
    }
    if (!('tokens' in token) || !token.tokens?.length) return change(token)
    const own = list(token.tokens)
    return own === token.tokens ? token : { ...token, tokens: own } as Token
  }
  return list(tokens)
}
