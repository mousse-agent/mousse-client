import { describe, expect, it } from 'vitest'
import {
  buildReportDraft,
  cleanReportText,
  cleanStack,
  cutText,
  diagnosticsSection,
  prepareReport,
  isSignature,
  prefilledIssueUrl,
  reportSignature,
  REPORT_BODY_MAX,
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

  it('takes out the app’s private folders on Android and iOS', () => {
    const paths = [
      'file:///data/user/0/com.ryspa.mousse.client/files/voice/clip.m4a',
      '/data/user/10/com.ryspa.mousse.client/cache/x.png',
      '/data/data/com.ryspa.mousse.client/databases/app.db',
      'https://localhost/_capacitor_file_/data/user/0/com.ryspa.mousse.client/cache/photo.jpg',
      'capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/0A1B/Library/x.png',
      '/var/mobile/Containers/Data/Application/0A1B2C3D/Documents/notes.txt',
      '/private/var/mobile/Containers/Data/Application/0A1B2C3D/tmp/upload.bin',
    ]
    for (const path of paths) {
      const out = cleanReportText(`Couldn’t open ${path}: denied`)
      expect(out).toBe('Couldn’t open [file]: denied')
      expect(cleanReportText(out)).toBe(out)
    }
    // A web address with such a path in it is not the phone's folder.
    expect(cleanReportText('see https://example.com/data/data/x')).toBe('see https://example.com/data/data/x')
  })

  it('takes out paths before names, so a project called data, var, mobile, localhost or home can’t break them', () => {
    const projects: CleanContext = {
      names: ['data', 'var', 'mobile', 'localhost', 'home', 'Users', 'storage', 'user'].map((text) => ({ text, as: '[project]' })),
    }
    const paths = [
      'file:///data/user/0/com.ryspa.mousse.client/files/clip.m4a',
      '/data/data/com.ryspa.mousse.client/databases/app.db',
      'https://localhost/_capacitor_file_/data/user/0/com.ryspa.mousse.client/cache/photo.jpg',
      '/private/var/mobile/Containers/Data/Application/0A1B2C3D/tmp/upload.bin',
      '/storage/emulated/0/Download/photo.jpg',
      'content://media/external/images/1234',
    ]
    for (const path of paths) {
      const out = cleanReportText(`Couldn’t open ${path} now`, projects)
      expect(out).toBe('Couldn’t open [file] now')
      expect(cleanReportText(out, projects)).toBe(out)
    }
    const home = cleanReportText('Couldn’t open /home/alex/notes and /Users/alex/notes', projects)
    expect(home).toBe('Couldn’t open ~/notes and ~/notes')
    // A project's full path still goes once its home folder is shortened.
    const folder: CleanContext = { names: [{ text: '/Users/alex/code/app', as: '[folder]' }] }
    expect(cleanReportText('Build failed in /Users/alex/code/app/src', folder)).toBe('Build failed in [folder]/src')
  })

  it('cleans a name that holds a path in every form, and cleaning twice changes nothing', () => {
    const names: CleanContext = {
      names: [
        { text: 'C:\\Users\\alex\\clients\\acme\\app', as: '[folder]' },
        { text: '/Users/alex/code/billing', as: '[folder]' },
        { text: 'Fix /Users/alex/acme-api build', as: '[thread]' },
        { text: 'Crash in /storage/emulated/0/Notes', as: '[thread]' },
        // Names that are parts of paths, and a folder that is only a home folder: neither may break a path.
        ...['data', 'var', 'mobile', 'localhost', 'home'].map((text) => ({ text, as: '[project]' })),
        { text: '/home/alex', as: '[folder]' },
      ],
    }
    const cases: Array<[string, string]> = [
      ['Build failed in C:\\Users\\alex\\clients\\acme\\app\\src', 'Build failed in [folder]\\src'],
      ['Build failed in /Users/alex/code/billing/src', 'Build failed in [folder]/src'],
      ['Thread “Fix /Users/alex/acme-api build” stopped', 'Thread “[thread]” stopped'],
      ['Thread Crash in /storage/emulated/0/Notes stopped', 'Thread [thread] stopped'],
      ['Couldn’t open /data/user/0/com.ryspa.mousse.client/files/a.txt now', 'Couldn’t open [file] now'],
      ['Couldn’t open /private/var/mobile/Containers/Data/x.txt now', 'Couldn’t open [file] now'],
      ['Couldn’t open https://localhost/_capacitor_file_/data/user/0/x.png now', 'Couldn’t open [file] now'],
      ['Couldn’t open /home/alex/notes now', 'Couldn’t open ~/notes now'],
      ['The data in home is mobile', 'The [project] in [project] is [project]'],
    ]
    for (const [text, cleaned] of cases) {
      const once = cleanReportText(text, names)
      expect(once).toBe(cleaned)
      expect(cleanReportText(once, names)).toBe(once)
    }
  })

  it('takes out the phone’s computer, thread and project names and the addresses it reaches them at', () => {
    const out = cleanReportText(
      'Studio Mac (node-studio) dropped at studio.tail1234.ts.net:7443 over relay.example.org while Payroll migration ran in acme-billing; [fd7a:115c::5]:7443 too',
      context,
    )
    expect(out).toBe('[computer] ([computer]) dropped at [address] over [address] while [thread] ran in [project]; [address] too')
    // At the end of a sentence the port goes too, and a longer name that starts the same stays.
    expect(cleanReportText('No answer from studio.tail1234.ts.net:7443. Then studio.tail1234.ts.network.', context))
      .toBe('No answer from [address]. Then studio.tail1234.ts.network.')
  })

  it('cleans a thread title containing both a home path and a computer address', () => {
    const text = 'Build /Users/demo/example on studio.local:7443'
    const names: CleanContext = { names: [{ text, as: '[thread]' }, { text: 'example', as: '[project]' }] }
    const withAddress = { ...names, addresses: ['studio.local:7443'] }
    for (const input of [text, cleanReportText(text), cleanReportText(text, { addresses: withAddress.addresses })]) {
      const cleaned = cleanReportText(input, withAddress)
      expect(cleaned).toBe('[thread]')
      expect(cleanReportText(cleaned, withAddress)).toBe(cleaned)
    }
    expect(cleanReportText('Call studio.local:7443', withAddress)).toBe('Call [address]')
  })

  it('recognizes private titles after early passes have removed generic identifiers and secrets', () => {
    const titles = [
      'Build /Users/demo/quartz-lab on 192.0.2.71',
      'Fix C:\\Users\\demo\\quartz-lab for person@example.test',
      'Recover /Users/demo/quartz-lab after token abcdefghijk12345',
    ]
    const known: CleanContext = {
      addresses: ['192.0.2.71'],
      names: titles.map((text) => ({ text, as: '[thread]' })),
    }
    for (const title of titles) {
      const early = cleanReportText(title)
      expect(early).not.toBe(title)
      expect(cleanReportText(early, known)).toBe('[thread]')
      expect(cleanReportText(title, known)).toBe('[thread]')
      expect(cleanReportText('[thread]', known)).toBe('[thread]')
    }
  })

  it('is final after one pass when a shortened home folder is a project’s path', () => {
    const projects: CleanContext = { names: [{ text: '~/code/app', as: '[folder]' }] }
    const once = cleanReportText('Couldn’t start the agent in /Users/alex/code/app.', projects)
    expect(once).toBe('Couldn’t start the agent in [folder].')
    expect(cleanReportText(once, projects)).toBe(once)
  })

  it('is final after one pass for a stack from iOS, Android or Firefox', () => {
    const ios = [
      'TypeError: undefined is not an object (evaluating \'x.y\')',
      'render@capacitor://localhost/assets/index-AbC123.js:12:3',
      'global code@capacitor://localhost/assets/index-AbC123.js:1:20',
      '@capacitor://localhost/assets/vendor-Xy9.js:40:7',
      'promiseReactionJob@[native code]',
    ].join('\n')
    const stack = cleanStack(ios, context)
    expect(stack).toBe([
      'TypeError: undefined is not an object (evaluating \'x.y\')',
      'render (index-AbC123.js:12:3)',
      'global code (index-AbC123.js:1:20)',
      'vendor-Xy9.js:40:7',
      'promiseReactionJob ([native code])',
    ].join('\n'))
    expect(stack).not.toContain('[email]')
    expect(cleanReportText(stack, context)).toBe(stack)
    const android = 'Error: boom\n    at render (https://localhost/assets/index-AbC123.js:12:3)\n    at https://localhost/assets/index-AbC123.js:4:5'
    expect(cleanStack(android)).toBe('Error: boom\n    at render (index-AbC123.js:12:3)\n    at index-AbC123.js:4:5')
    expect(cleanReportText(cleanStack(android))).toBe(cleanStack(android))
    // A whole draft with an iOS stack goes as shown: cleaning it again on send changes nothing.
    const draft = buildReportDraft({ kind: 'button', title: 'Something went wrong', message: 'x is undefined', stack: ios, surface: 'screen' }, context)
    expect(draft.body).toContain('render (index-AbC123.js:12:3)')
    expect(cleanReportText(draft.body, context)).toBe(draft.body)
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
    const plain = prepareReport(draft, { title: 'Request failed', body: shown }).draft
    expect(plain.body).toBe(`${shown}\n\n<!-- ${draft.signature} -->`)
    const diagnostics = { app: 'Mousse for phones 0.5.0', os: 'Android 15', connections: ['[computer]\nstatus connected'] }
    const withDiagnostics = prepareReport(draft, { title: 'Request failed', body: shown }, diagnostics)
    expect(withDiagnostics.diagnostics).toBe(diagnosticsSection(diagnostics))
    expect(withDiagnostics.draft.body).toContain(withDiagnostics.diagnostics)
    const written = buildReportDraft({ kind: 'person', title: '', message: '' })
    const person = prepareReport(written, { title: 'Voice stops', body: 'It stops.' }).draft
    expect(person.signature).toMatch(/^mousse-note-[0-9a-f]{16}$/)
    expect(person.signature).not.toBe(reportSignature({ title: 'Voice stops', message: '' }))
    expect(isSignature(person.signature)).toBe(false)
    expect(person.body).toBe(`It stops.\n\n<!-- ${person.signature} -->`)
    expect(person.signature).toBe(written.signature)
  })

  it('prefills the entire draft when it fits in a GitHub URL', () => {
    const title = 'Voice stops 🎤'
    const body = 'Voice stops after a minute. 😀'
    const url = new URL(prefilledIssueUrl({ title, body })!)
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/mousse-agent/mousse-client/issues/new')
    expect(url.searchParams.get('title')).toBe(title)
    expect(url.searchParams.get('body')).toBe(body)
    expect(prefilledIssueUrl({ title, body: '😀'.repeat(3_001) })).toBeUndefined()
  })

  it('reserves space for whole diagnostics and fits the text by whole characters', () => {
    const draft = buildReportDraft({ kind: 'button', title: 'Voice stops', message: 'Example' })
    const diagnostics = { app: 'Mousse for phones', os: 'Android', connections: ['Synthetic offline connection'], crash: 'Synthetic last crash' }
    const body = 'a' + '😀'.repeat(REPORT_BODY_MAX)
    const prepared = prepareReport(draft, { title: draft.title, body }, diagnostics)
    expect(prepared.shortened).toBe(true)
    expect(prepared.details).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(prepared.draft.body.length).toBeLessThanOrEqual(REPORT_BODY_MAX)
    expect(prepared.draft.body).toBe(`${prepared.details}\n\n${prepared.diagnostics}\n\n<!-- ${draft.signature} -->`)
    expect(prepared.diagnostics).toBe(diagnosticsSection(diagnostics))
    const omitted = prepareReport(draft, { title: draft.title, body }, { ...diagnostics, crash: body })
    expect(omitted.diagnosticsOmitted).toBe(true)
    expect(omitted.diagnostics).toBe('')
    expect(omitted.draft.body).not.toContain('### Diagnostics')
    // Half an emoji left by an earlier cut is replaced, not thrown on.
    expect(() => prefilledIssueUrl({ title: 'x\uD83D', body: 'y\uD83D' })).not.toThrow()
    // Titles and bodies are cut the same way.
    expect(cutText('ab😀', 3)).toBe('ab')
    expect(cutText('ab😀', 4)).toBe('ab😀')
    const title = buildReportDraft({ kind: 'button', title: `${'x'.repeat(199)}😀`, message: 'boom' }).title
    expect(title).toBe('x'.repeat(199))
  })
})
