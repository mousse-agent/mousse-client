import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { needsConsent, PHONE_CONSENT_METHODS } from '../src/ui/groups/consent'
import { GROUP_CONSENT_METHODS } from '../src/ui/groups/groupPermissions'
import cases from './fixtures/consentCases.json'

// The phone's own prompt sits in native code, under the page. A call that is in one list only would go without it, or
// be asked for where the page does not wait. CI runs the Android unit tests but builds iOS only, so both are checked here.
// `MousseConsentTest.kt` runs the same cases.
const java = 'android/app/src/main/java/com/ryspa/mousse/client/'
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
function between(code: string, from: string, to: string) {
  const start = code.indexOf(from)
  expect(start, from).toBeGreaterThan(-1)
  const end = code.indexOf(to, start)
  expect(end, from).toBeGreaterThan(start)
  return code.slice(start, end)
}
const named = (code: string) => [...code.matchAll(/"(groups\.[A-Za-z.]+)"/g)].map(match => match[1])

/** When the person is asked: never, always, or unless this field is a plain no. */
type Rule = 'never' | 'always' | 'decision' | 'yes'

function pageRule(method: string): Rule {
  if (!needsConsent(method, {})) return 'never'
  if (!needsConsent(method, { decision: 'reject' })) return 'decision'
  return needsConsent(method, { yes: false }) ? 'always' : 'yes'
}

const phones = [
  { path: `${java}MousseConsent.kt`, list: 'METHODS = setOf(', listEnd: '\n    )', check: 'fun check(', plainNo: 'private fun isPlainNo(',
    decision: '-> input.opt("decision") == "reject"', yes: '-> input.opt("yes") == false' },
  { path: 'ios/App/App/MousseGroupsPlugin.swift', list: 'methods: Set<String> = [', listEnd: '\n    ]', check: 'static func check(', plainNo: 'private static func isPlainNo(',
    decision: ': return (input["decision"] as? String) == "reject"', yes: ': return isFalse(input["yes"])' },
]

it.each(phones)('asks for the person by the same rule as the page: $path', ({ path, list, listEnd, check, plainNo, decision, yes }) => {
  const code = read(path)
  const never = named(between(code, check, '\n    }\n'))
  const lines = between(code, plainNo, '\n    }\n').split('\n').filter(line => named(line).length)
  const rules = named(between(code, list, listEnd)).map((method): [string, Rule] => {
    if (never.includes(method)) return [method, 'never']
    const line = lines.find(one => named(one).includes(method))
    if (!line) return [method, 'always']
    if (line.endsWith(decision)) return [method, 'decision']
    if (line.endsWith(yes)) return [method, 'yes']
    throw Error(line)
  })
  expect(GROUP_CONSENT_METHODS.size).toBeGreaterThan(0)
  expect(Object.fromEntries(rules)).toEqual(Object.fromEntries([...GROUP_CONSENT_METHODS, ...PHONE_CONSENT_METHODS].map(method => [method, pageRule(method)])))
})

it('takes no number for a no on iOS', () => {
  expect(between(read(phones[1].path), 'private static func isFalse(', '\n    }\n')).toContain('CFGetTypeID(number) == CFBooleanGetTypeID()')
})

// `textOnly`: a field named twice. The page hands the phone an object, which can't hold that, so these come only as text
// (`inputJson` of a hosted request), which the phone itself reads (`MousseConsentTest.kt` runs them).
it.each(cases.filter(one => !('textOnly' in one)))('$method with $input asks: $asks', ({ method, input, asks }) => {
  let params: unknown
  try { params = JSON.parse(input) } catch { params = undefined }
  expect(needsConsent(method, params)).toBe(asks)
})

it('puts the prompt before both ways to the client on both phones, and sends what it decided on', () => {
  for (const [path, call, sends] of [
    [`${java}MousseNetPlugin.kt`, 'fun hostedRequest(', 'call.data.put("inputJson", checked.inputJson)'],
    [`${java}MousseGroupsPlugin.kt`, 'fun request(call', 'ask(call, operation, checked.inputJson)'],
    ['ios/App/App/MousseNetPlugin.swift', 'private func run(', 'options["inputJson"] = checked.inputJson'],
    ['ios/App/App/MousseGroupsPlugin.swift', '@objc func request(', 'ask(call, sessionId, method, checked.inputJson)'],
  ] as const) {
    const body = between(read(path), call, '\n    }\n')
    expect(body, path).toContain('MousseConsent.check(')
    expect(body, path).toMatch(/checked\.asks[^]*MousseConsent\.ask\b/)
    expect(body, path).toContain('reject("not_confirmed"')
    expect(body, path).toContain(sends)
  }
})
