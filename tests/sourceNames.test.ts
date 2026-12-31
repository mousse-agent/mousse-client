import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

// A Mac takes no notice of upper and lower case, and an import leaves out the ending. So there `./Name` opens `name.ts`
// instead of `Name.tsx`, and only the iPhone app fails to build.
it('no two source files of a folder have the same name but for upper and lower case', () => {
  const seen = new Map<string, string>(), clashes: string[] = []
  for (const top of ['src', 'tests']) for (const file of readdirSync(resolve(__dirname, '..', top), { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file)) continue
    const path = `${top}/${file}`, name = path.replace(/(\.d)?\.tsx?$/, '').toLowerCase(), other = seen.get(name)
    if (other) clashes.push(`${other} and ${path}`)
    seen.set(name, path)
  }
  expect(seen.size).toBeGreaterThan(500)
  expect(clashes).toEqual([])
})
