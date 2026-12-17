import { describe, expect, it } from 'vitest'
import {
  buildReportDraft,
  cleanReportText,
  diagnosticsSection,
  finalDraft,
  isSignature,
  prefilledIssueUrl,
  reportSignature,
  withoutSignature,
  type CleanContext,
} from '../../src/reports/draft'

const context: CleanContext = {
  names: [
    { text: 'Studio Mac', as: '[computer]' },
    { text: 'node-studio', as: '[computer]' },
    { text: 'Payroll migration', as: '[thread]' },
    { text: 'acme-billing', as: '[project]' },
    { text: 'comp', as: '[computer]' },
  ],
  addresses: ['studio.tail1234.ts.net:7443', 'relay.example.org:443', '[fd7a:115c::5]:7443'],
}

describe('cleaning a report', () => {
  it('takes out secrets and keys', () => {
    const text = [
      'Authorization: Bearer abcdefghijklmnop1234',
      'key sk-ant-api03-abcdefghijklmnop',
      'token ghp_abcdefghijklmnopqrstuv',
      'aws AKIAABCDEFGHIJKLMNOP',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'https://api.example.com/v1?api_key=hunter2hunter2&x=1',
      'password = "correct horse battery"',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----',
    ].join('\n')
    const out = cleanReportText(text)
    for (const secret of ['abcdefghijklmnop1234', 'sk-ant-api03', 'ghp_', 'AKIAABCDEFGHIJKLMNOP', 'eyJhbGci', 'hunter2', 'correct horse', 'MIIEvQIBADANBg']) {
      expect(out).not.toContain(secret)
    }
    expect(out).toContain('[secret]')
  })

  it('takes out paths, emails, IP addresses and long ids', () => {
    const out = cleanReportText([
      'open /home/alex/code/app/src/main.ts failed',
      'C:\\Users\\Alex\\AppData\\x.log',
      '/Users/alex/Library/Logs/mousse.log',
      'file:///storage/emulated/0/Download/photo.jpg',
      'content://media/external/images/1234',
      'mail alex.morgan@example.com',
      'dial 192.168.1.20:7443 and 2001:db8:85a3::8a2e:370:7334',
      'id 3f2a9c1e5b7d4f6a8c0e2b4d6f8a0c2e4b6d8f0a',
      'at 10:42:13 it stopped',
    ].join('\n'))
    expect(out).not.toMatch(/alex/i)
    expect(out).toContain('~/code/app/src/main.ts')
    expect(out).toContain('[file]')
    expect(out).toContain('[email]')
    expect(out).toContain('[ip]')
    expect(out).not.toContain('192.168.1.20')
    expect(out).not.toContain('2001:db8')
    expect(out).toContain('[id]')
    // A time of day is not an address.
    expect(out).toContain('10:42:13')
  })

  it('takes out the phone’s computer, thread and project names and the addresses it reaches them at', () => {
    const out = cleanReportText(
      'Studio Mac (node-studio) dropped at studio.tail1234.ts.net:7443 over relay.example.org while Payroll migration ran in acme-billing; [fd7a:115c::5]:7443 too',
      context,
    )
    expect(out).toBe('[computer] ([computer]) dropped at [address] over [address] while [thread] ran in [project]; [address] too')
  })

  it('is final after one pass when a shortened home folder is a project’s path', () => {
    const projects: CleanContext = { names: [{ text: '~/code/app', as: '[folder]' }] }
    const once = cleanReportText('Couldn’t start the agent in /Users/alex/code/app.', projects)
    expect(once).toBe('Couldn’t start the agent in [folder].')
    expect(cleanReportText(once, projects)).toBe(once)
  })

  it('keeps the app’s own words even when a project has that name', () => {
    expect(cleanReportText('Couldn’t reach Mousse from mousse-client', { names: [{ text: 'mousse', as: '[project]' }, { text: 'mousse-client', as: '[project]' }] }))
      .toBe('Couldn’t reach Mousse from mousse-client')
  })

  it('changes nothing when it runs twice, even with a name like a placeholder', () => {
    const once = cleanReportText('The comp Studio Mac at 10.0.0.2 with token abcdefghijk1234 in /home/alex', context)
    expect(cleanReportText(once, context)).toBe(once)
    expect(once).toBe('The [computer] [computer] at [ip] with [secret] in ~')
    // `comp` inside `[computer]` is not a name of its own.
    expect(cleanReportText('[computer]', context)).toBe('[computer]')
  })
})

describe('a report’s draft', () => {
  it('has the error as Mousse words it, cleaned, with its code, reference and where it showed', () => {
    const draft = buildReportDraft({
      kind: 'button',
      title: 'Request failed',
      message: 'Couldn’t reach Studio Mac at 192.168.1.20 Reference: 1ecec6b5-0d1f',
      code: 'provider_error',
      surface: 'thread',
    }, context)
    expect(draft.title).toBe('Request failed')
    expect(draft.body).toContain('Couldn’t reach [computer] at [ip]')
    expect(draft.body).toContain('- Code: `provider_error`')
    expect(draft.body).toContain('- Reference: `1ecec6b5-0d1f`')
    expect(draft.body).toContain('- Shown in: thread')
    expect(draft.body).not.toContain('Studio Mac')
    expect(isSignature(draft.signature)).toBe(true)
  })

  it('cuts a stack down to the app’s own file names', () => {
    const draft = buildReportDraft({
      kind: 'button',
      title: 'Something went wrong in this chat',
      message: 'x is undefined',
      stack: 'TypeError: x is undefined\n    at render (https://localhost/assets/index-AbC123.js:12:3)\n    at /home/alex/app/node_modules/react.js:4:5',
      surface: 'screen',
    })
    expect(draft.body).toContain('index-AbC123.js:12:3')
    expect(draft.body).not.toContain('https://localhost')
    expect(draft.body).not.toContain('alex')
  })

  it('gives one problem the same signature each time, whatever the numbers and names in it', () => {
    const a = reportSignature({ code: 'provider_error', title: 'x', message: 'Timed out after 30s on “Studio”' })
    const b = reportSignature({ code: 'provider_error', title: 'x', message: 'Timed out after 45s on “Laptop”' })
    expect(a).toBe(b)
    expect(reportSignature({ code: 'other', title: 'x', message: 'Timed out after 30s' })).not.toBe(a)
  })

  it('is sent as shown, with diagnostics only when turned on and the signature as a hidden line', () => {
    const draft = buildReportDraft({ kind: 'button', title: 'Request failed', message: 'boom', surface: 'thread' })
    const shown = withoutSignature(draft)
    const plain = finalDraft(draft, { title: 'Request failed', body: shown })
    expect(plain.body).toBe(`${shown}\n\n<!-- ${draft.signature} -->`)
    const diagnostics = { app: 'Mousse for phones 0.5.0', os: 'Android 15', connections: ['[computer]\nstatus connected'] }
    const withDiagnostics = finalDraft(draft, { title: 'Request failed', body: shown }, diagnostics)
    expect(withDiagnostics.body).toContain(diagnosticsSection(diagnostics))
    // A report the person writes takes its signature from their title.
    const person = finalDraft(draft, { title: 'Voice stops', body: 'It stops.' }, undefined, true)
    expect(person.signature).toBe(reportSignature({ title: 'Voice stops', message: '' }))
  })

  it('opens GitHub’s prefilled page for the phone’s repository, cut to fit a URL', () => {
    const url = prefilledIssueUrl({ title: 'Voice stops', body: 'x'.repeat(20_000) })
    expect(url.startsWith('https://github.com/mousse-agent/mousse-client/issues/new?title=Voice%20stops&body=')).toBe(true)
    expect(url.length).toBeLessThanOrEqual(7_600)
    expect(decodeURIComponent(url)).toContain('(cut to fit)')
  })
})
