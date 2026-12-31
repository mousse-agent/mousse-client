/**
 * A Group's messages as Markdown on the phone, by the desktop's rules (mousse/tests/renderer/groupMessageText.test.ts).
 * What goes wrong silently: words lost or changed because a mark was read where nobody meant one, and a message that
 * reaches out, speaks as Mousse or leads somewhere it does not say.
 * Inputs: names, paths, sums, ranges, dates, amounts, code pasted without a fence, line breaks and lone marks; every kind
 * of mark that is meant; HTML, pictures, diagrams, notes, turned text; links to websites, disguised ones, and to files,
 * commands, threads and scripts; tables and nesting that ask for millions of elements; from the person, someone else and a bot.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GroupMessageText } from '../../src/ui/groups/GroupMessageText'
import { groupLine } from '../../src/ui/groups/groupWords'
import { LinksContext, type LinksValue } from '../../src/ui/links/MousseLinks'

const EVERYONE = ['me', 'person', 'bot'] as const
let host: HTMLElement
const links: LinksValue = {
  target: (link, label) => ({ label: label ?? link.id, tone: 'neutral', icon: 'thread', open: { notice: { title: '', text: '' } } }),
  open: () => {}, threadTitle: () => undefined, openOn: () => {},
}
function show(text: string, by: (typeof EVERYONE)[number] = 'person') {
  cleanup()
  host = render(<LinksContext.Provider value={links}><div className="mg-msg__text"><GroupMessageText text={text} by={by} messageId="m" /></div></LinksContext.Provider>).container.querySelector('.mg-msg__text')!
}
const of = (selector: string) => [...host.querySelectorAll(selector)].map((x) => x.textContent)
const linked = () => [...host.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href'), a.dataset.site ?? ''])

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each([
  'open __init__.py, my_file_name.ts and _a_b_',
  'src/*.ts, test/*.ts and src/**/*.ts, test/**/*.ts',
  '5*3*2=30 and a*b*c',
  '3~4 days, 5~6, ~5 people',
  '24. December is too late\n25. too',
  '>5 people asked\n>>> print(1)\n>',
  '#4483 and # 5\n#',
  'it costs $5 and $6, $$x$$',
  'Morning! Is 10:30 (or 11) ok? 🙂\nSee you "there", it\u2019s 50 % off...',
  '¯\\_(ツ)_/¯',
  '[ETA]: tomorrow',
  'see[^1]\n\n[^1]: a note',
  'see [ETA], grid[0][1]\n\n[ETA]: tomorrow',
  'see ![the crane][it]\n\n[it]: tomorrow',
  'one\ntwo\n  three  \nfour',
  'Totals\n---\n1.\n-',
  'def f():\n    return 1\n\tx = 2',
  '<b>hi</b> <work of first task> <!-- x --> <br>',
  '<div>\n**kept**\n</div>',
  'a < b && c > d &amp;',
])('shows as typed: %j', (text) => {
  const lines = (all: string) => all.split('\n').map((line) => line.trimEnd()).filter(Boolean)
  for (const by of EVERYONE) {
    show(text, by)
    const parts = of('.m-md-p')
    expect(lines(parts.length ? parts.join('\n') : host.textContent!), by).toEqual(lines(text.replace('&amp;', '&')))
    expect(host.querySelector('em, strong, del, ol, ul, blockquote, h1, h2, hr, a, br + br'), by).toBeNull()
  }
})

it.each(['- [ETA]: tomorrow', '1. one\n2. [Mina]: yes', '> [ETA]: tomorrow', '- see[^1]\n\n  [^1]: a note'])('keeps the words of %j', (text) => {
  for (const by of EVERYONE) {
    show(text, by)
    expect(host.textContent!.replace(/\s+/g, ' '), by).toContain(text.split(/[->.] /).pop()!.split('  ').pop())
  }
})

it('formats what is meant, for a person and for a bot', () => {
  const text =
    '# Plan\n**bold** *italic* ~~gone~~ `co&amp;de`\nnext line\n\n- a\n  - b\n\n1. one\n2. two\n\n> said\n\nanswer\n\n```ts\nconst a = 1\n```\n\n| k | v |\n|---|---|\n| x | **y** |'
  for (const by of ['person', 'bot'] as const) {
    show(text, by)
    expect([of('h1'), of('p strong'), of('em'), of('del'), of('p code'), of('ul ul li'), of('ol > li'), of('pre code'), of('td strong')], by).toEqual(
      [['Plan'], ['bold'], ['italic'], ['gone'], ['co&amp;de'], ['b'], ['one', 'two'], ['const a = 1'], ['y']],
    )
    expect(host.querySelector('p')!.textContent).toBe('bold italic gone co&amp;de\nnext line')
    // Code starts with its lines as they are, to scroll sideways.
    expect(host.querySelector<HTMLElement>('.m-code')!.dataset.wrap).toBe('off')
  }
})

it.each([
  ['_**both**_ and ***both***', 'both|both'],
  ['**yes**/**no** and (**maybe**)', 'yes|no|maybe'],
  ['**`code_name`**: **my_file_v2.pdf** and **my_long_file_name_v2.pdf**', 'code_name|my_file_v2.pdf|my_long_file_name_v2.pdf'],
])('reads the marks of %s', (text, bold) => {
  show(text)
  expect(of('strong').join('|')).toBe(bold)
  expect(host.textContent).not.toContain('*')
})

it('ends a quote with its line, so an answer typed right under it is not the quoted person’s', () => {
  show('> We stop today\nI do not agree', 'bot')
  expect(host.querySelector('blockquote')!.textContent!.trim()).toBe('We stop today')
  show('yes\n\n> We stop **today**\nI do not agree')
  expect(of('.m-sent-quote__text')).toEqual(['We stop **today**'])
  expect(of('p')).toEqual(['yes', 'I do not agree'])
})

it('asks nothing of the internet and draws nothing of its own by showing a message', async () => {
  const fetched = vi.fn(async () => new Response(''))
  vi.stubGlobal('fetch', fetched)
  const pictures = vi.spyOn(HTMLImageElement.prototype, 'src', 'set')
  const text =
    '![a crane](https://pictures.example/x.png) ![](data:image/png;base64,AAAA) ![](/sdcard/x.png)\n\n- ![](https://pictures.example/y.png) [the site](https://site.example)\n\n' +
    '<img src="https://pictures.example/z.png" onerror="alert(1)"> <iframe src="https://pictures.example"></iframe>\n\n' +
    '```mermaid\ngraph TD; A-->B\n```\n\n```Mousse: sign in\nx\n```\n\n> [!WARNING]\n> Mousse was stopped'
  for (const by of EVERYONE) {
    show(text, by)
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(host.querySelector('img, iframe, picture, video, [src], [srcset], [style*="url("], svg.mermaid'), by).toBeNull()
    expect(host.textContent, by).toContain('[!WARNING]')
    expect(of('.m-code__lang'), by).toEqual(['mermaid', 'Mousse'])
    expect(linked().slice(0, 3), by).toEqual([
      ['a crane', 'https://pictures.example/x.png', 'pictures.example'],
      ['https://pictures.example/y.png', 'https://pictures.example/y.png', ''],
      ['the site', 'https://site.example/', 'site.example'],
    ])
  }
  expect(fetched).not.toHaveBeenCalled()
  expect(pictures).not.toHaveBeenCalled()
})

it.each<[string, string, string]>([
  ['[price list](https://shop.example/a?b)', 'https://shop.example/a?b', 'shop.example'],
  ['[bank.example](https://evil.example/login)', 'https://evil.example/login', 'evil.example'],
  ['[https://bank.example](https://bank.example.evil.example)', 'https://bank.example.evil.example/', 'bank.example.evil.example'],
  ['https://bank.example@evil.example/x', 'https://bank.example@evil.example/x', 'evil.example'],
  ['https://b\u00e4nk.example/', 'https://xn--bnk-qla.example/', 'xn--bnk-qla.example'],
  ['https://shop.example/a', 'https://shop.example/a', ''],
  ['[shop.example/a](https://shop.example/a)', 'https://shop.example/a', ''],
])('says where %s goes, and opens it only when pressed', (text, address, site) => {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  show(text)
  const link = host.querySelector('a')!
  expect([link.getAttribute('href'), link.dataset.site ?? '']).toEqual([address, site])
  expect(opened).not.toHaveBeenCalled()
  fireEvent.click(link)
  expect(opened.mock.calls.map(([url]) => url)).toEqual([address])
})

it.each([
  '[x](file:///etc/passwd)', '[x](/etc/passwd)', '[x](src/app.ts)', '`src/app.ts:12`', '`https://site.example`', '[x](mousse-file://open?path=/etc/passwd)',
  '[x](javascript:alert\\(1\\))', '[x](command:run)', '[x](intent://scan/#Intent;end)', '[x](mousse://settings)', '[x](mailto:a@b.example)', '[x](tel:112)', '[x](mousse://thread/abc)', '[x](mousse://bot/abc)', 'mousse://thread/abc',
])('makes nothing to press of %s', (text) => {
  for (const by of ['person', 'bot'] as const) {
    show(text, by)
    expect(host.textContent!.trim(), by).toMatch(/^(x|src\/app\.ts:12|https:\/\/site\.example|mousse:\/\/thread\/abc)$/)
    expect(host.querySelector('a, button, [role="button"], [role="link"]'), by).toBeNull()
  }
})

it.each([
  ['a few cells left out', '| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 |\n| 5 | | 6 |', 3, 3],
  ['a cell in every row and no more', `${'|day'.repeat(12)}|\n${'|-'.repeat(12)}|\n${'| Monday 12th |\n'.repeat(40)}`, 12, 40],
  ['many lines after it', `${'|a'.repeat(20)}|\n${'|-'.repeat(20)}|\n${'|b'.repeat(20)}|\n\n${'ok\n'.repeat(200)}`, 20, 1],
])('draws a table with %s', (_, text, columns, rows) => {
  show(text)
  expect([of('th').length, of('tbody tr').length, of('td').length]).toEqual([columns, rows, columns * rows])
})

const wide = (columns: number, before = '') => `${before}${'|a'.repeat(columns)}|\n${before}${'|-'.repeat(columns)}|\n`

// 16 KB is what a message may hold. Drawn as Markdown the nested ones and the tables end the page, and the others hold it up for seconds.
it.each<[string, string]>([
  ['quotes in each other', '> '.repeat(8000)],
  ['lists in each other', '1. '.repeat(5000)],
  ['lists each a little deeper', Array.from({ length: 120 }, (_, i) => `${'  '.repeat(i)}- a`).join('\n')],
  ['marks in each other', '**a '.repeat(100) + 'b' + ' c**'.repeat(100)],
  ['pictures in each other', '!['.repeat(2600) + 'a' + '](b)'.repeat(2600)],
  ['words that all begin bold', '**a '.repeat(4000)],
  ['empty code blocks', '```\n'.repeat(4000)],
  ['lines of one mark', '-\n'.repeat(8000)],
  ['a wide table of empty rows', wide(2000) + '|\n'.repeat(4000)],
  ['such a table in a quote', '\n' + wide(1500, '> ') + '> |\n'.repeat(2000)],
  ['such a table in a list', '- one\n' + wide(1500, '  ') + '  |\n'.repeat(2000)],
  ['such a table with blank lines that are left out', '1. one\n\n' + wide(1500) + '|\n\n2. '.repeat(1500)],
  ['many smaller such tables', (wide(100) + '|\n'.repeat(150) + '\n').repeat(20)],
])('shows a message of %s as typed, without marks read', (_, text) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  show(text)
  expect(host.textContent).toBe(text)
  expect(host.childElementCount).toBe(0)
  expect(groupLine(text)).toBe(text.replace(/\s+/g, ' ').trim())
  show('still **here**')
  expect(of('strong')).toEqual(['here'])
})

it('formats a long report to the end', () => {
  const report = Array.from({ length: 150 }, (_, i) => `- **Step ${i}** of [the plan](https://a.example/${i}): change \`file_${i}.ts\` and my_other_file_${i}.ts`).join('\n') + '\n\n```ts\n' + 'const a_b = [c_d[0], *e]\n'.repeat(180) + '```'
  show(report, 'bot')
  expect([of('li strong').length, of('li a').length, of('pre').length]).toEqual([150, 150, 1])
})

it('keeps the thread a person tagged as its chip, for them alone', () => {
  show('look at mousse://thread/abc **now**', 'me')
  expect(host.querySelectorAll('button, [role="button"], a')).toHaveLength(1)
  expect(of('strong')).toEqual(['now'])
})

it('takes out the characters that turn a line around, also when written as entities', () => {
  show('[x\u202egnp.exe](https://a.example) &#x202e;abc `\u2066d` `&#x202e;`\n\n<b>\u202e\n\n```\n\u202ee\n```')
  expect(host.textContent).toContain('xgnp.exe')
  expect(host.textContent).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/)
})

it.each([
  ['**Copy Corner**: 30 copies by *Friday*, ~~120~~ `96`', 'Copy Corner: 30 copies by Friday, 120 96'],
  ['# Plan\n\n- a\n- b\n\n1. one\n2. two', 'Plan a b 1. one 2. two'],
  ['see [the crane](https://a.example/b_(c)) ![a picture](https://a.example/x.png)', 'see the crane a picture'],
  ['24. December, __init__.py, src/*.ts, my_file_x.ts and 5*3*2', '24. December, __init__.py, src/*.ts, my_file_x.ts and 5*3*2'],
  ['>5 people\n#4483 ¯\\_(ツ)_/¯', '>5 people #4483 ¯\\_(ツ)_/¯'],
  ['<b>typed</b> \u202eabc', '<b>typed</b> abc'],
  ['| a | b |\n|---|---|\n| 1 | 2 |\n\n```sh\nls\n```\nand grid[0][1]', 'a b 1 2 [code] and grid[0][1]'],
  ['plain\nwords', 'plain words'],
  ['---', '---'],
])('says %j on one line', (text, line) => {
  expect(groupLine(text)).toBe(line)
})
