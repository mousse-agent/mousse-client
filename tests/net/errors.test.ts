import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fromEngineError } from '../../src/net/engine/client'
import { NetError } from '../../src/net/errors'

const sources = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file))
const codes = new Set(sources.flatMap((file) => [...readFileSync(join('src', file), 'utf8').matchAll(/new NetError\('([a-z_]+)'/g)].map((match) => match[1])))

describe('what a failure says', () => {
  it('never puts a code in front of a person', () => {
    expect(codes.size).toBeGreaterThan(10)
    for (const code of [...codes, 'a_code_from_a_newer_computer']) {
      for (const error of [new NetError(code), new NetError(code, code), fromEngineError({ code }), fromEngineError({ code, reason: 'setting_off' }), fromEngineError({ code, message: code })]) {
        expect(error.message).toMatch(/^[A-Z][^_]+\.$/)
        expect(error).toMatchObject({ code, unsaid: true })
      }
    }
  })

  it('keeps the computer’s own words', () => {
    expect(fromEngineError({ code: 'forbidden', message: 'Ask on the computer.' })).toMatchObject({ message: 'Ask on the computer.', unsaid: false })
  })
})
