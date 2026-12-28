import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { GROUP_CONSENT_METHODS } from '../src/ui/groups/groupPermissions'

// The phone's own prompt sits in native code, under the page. A call that is in one list only would go without it, or
// be asked for where the page does not wait. CI builds the native code but runs no tests of it, so this is checked here.
const methods = (path: string, from: string, to: string) => {
  const code = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const start = code.indexOf(from)
  expect(start).toBeGreaterThan(-1)
  return [...code.slice(start, code.indexOf(to, start)).matchAll(/"(groups\.[a-z.]+)"/g)].map(match => match[1]).sort()
}

it('asks for the person before the same calls on Android, on iOS and in the page', () => {
  const page = [...GROUP_CONSENT_METHODS].sort()
  expect(page.length).toBeGreaterThan(0)
  expect(methods('android/app/src/main/java/com/ryspa/mousse/client/MousseConsent.kt', 'METHODS = setOf(', '\n    )')).toEqual(page)
  expect(methods('ios/App/App/MousseGroupsPlugin.swift', 'methods: Set<String> = [', '\n    ]')).toEqual(page)
})

it('puts the prompt before both ways to the client on both phones', () => {
  for (const [path, call] of [
    ['android/app/src/main/java/com/ryspa/mousse/client/MousseNetPlugin.kt', 'fun hostedRequest'], ['android/app/src/main/java/com/ryspa/mousse/client/MousseGroupsPlugin.kt', 'fun request(call'],
    ['ios/App/App/MousseNetPlugin.swift', 'private func run('], ['ios/App/App/MousseGroupsPlugin.swift', '@objc func request('],
  ] as const) {
    const code = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
    const start = code.indexOf(call)
    expect(start, path).toBeGreaterThan(-1)
    const body = code.slice(start, start + 1600)
    expect(body, path).toMatch(/MousseConsent\.needs/)
    expect(body, path).toMatch(/MousseConsent\.ask/)
    expect(body, path).toMatch(/reject\("not_confirmed"/)
  }
})
