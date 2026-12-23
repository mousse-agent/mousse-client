// A thought's headline, as the desktop reads it (mousse tests/agentElementsGrouping.test.ts `thoughtHeadline`).
import { describe, expect, it } from 'vitest'
import { thoughtHeadline } from '../../src/ui/timeline/format'

describe('thoughtHeadline', () => {
  it.each([
    // The latest title heads every paragraph after it.
    ['a bold title', '**Checking the auth flow**\n\nThe token is read twice.', 'Checking the auth flow'],
    ['a title with a colon', '__Plan:__\nRead the file first.', 'Plan'],
    ['a markdown heading', '## Plan of attack\nStart with the store.', 'Plan of attack'],
    ['a title heads its whole section, not just the paragraph under it', '**Finding why the test is slow**\n\nThe file runs twice. I should time it.\n\nThen I can compare it with one file.', 'Finding why the test is slow'],
    ['the latest title, not the first', '**One**\n\nbody\n\n__Two__\n\nmore body\n\neven more body', 'Two'],
    ['a title written mid-paragraph heads what follows', 'Some notes first.\n**Next step**\nRead the file.', 'Next step'],
    ['untitled text after untitled text: the first sentence of the newest paragraph', 'Old idea.\n\nFirst look at the store. Then the list.', 'First look at the store.'],
    ['untitled text before a title is headed by the title once it arrives', 'Old idea.\n\n## Fix', 'Fix'],
    ['a bold phrase inside a sentence is no title', 'This is **very** slow. Next.', 'This is very slow.'],
    // Code in a fence is not a title.
    ['a heading inside a fence', 'Run the script.\n\n```sh\n# install deps\nnpm ci\n```\n\nThen check the log. Done.', 'Then check the log.'],
    ['bold inside a fence', 'Look at it.\n\n~~~md\n**Not a title**\n~~~\n\nThe file is fine. Next.', 'The file is fine.'],
    ['a real title above a fence, prose after it: the title wins', '**Checking the setup**\n\n```py\n# Load the config\nload()\n```\n\nIt reads the file twice.', 'Checking the setup'],
    ['a fence still being written', '**Checking the setup**\n\n```sh\n# not a title', 'Checking the setup'],
    ['a fence nested in a list item', '**Checking the setup**\n\n- Install it:\n\n    ```sh\n    # install deps\n    npm ci\n    ```\n\nThen run it.', 'Checking the setup'],
    ['an indented fence', '**Checking the setup**\n\n        ```\n        **not a title**\n        ```', 'Checking the setup'],
    ['a nested fence still being written', '**Checking the setup**\n\n- Install it:\n    ```sh\n    # install deps', 'Checking the setup'],
    // With no title, a code block is not the newest paragraph: the prose before it is.
    ['no title, ending in a closed code block', 'Checking the script.\n\n```sh\n# install deps\nnpm ci\n```', 'Checking the script.'],
    ['no title, ending in a code block still being written', 'Checking the script.\n\n```sh\n# install deps\nnpm', 'Checking the script.'],
    ['no title, a code block straight after the prose', 'Run this first:\n```sh\nnpm ci\n```', 'Run this first:'],
    // A fence opened on a list item's or a quote's own line.
    ['a fence opened on a list-marker line, prose after it', 'Install the deps.\n\n- ```sh\n  # install deps\n  npm ci\n  ```\n\nThen run the tests. Done.', 'Then run the tests.'],
    ['a fence opened on a numbered item, prose after it', 'Install the deps.\n\n1. ~~~\n   **not a title**\n   ~~~\n\nThen run the tests.', 'Then run the tests.'],
    ['a fence opened in a quote, prose after it', 'Install the deps.\n\n> ```sh\n> # install deps\n> ```\n\nThen run the tests.', 'Then run the tests.'],
    ['a thought that is only code', '```sh\n# install deps\nnpm ci\n```', ''],
    ['a thought that is only code, opened on a list-marker line', '* ```sh\n  # install deps\n  ```', ''],
    ['a sentence still being written is shown as far as it goes', 'Looking at the sto', 'Looking at the sto'],
    ['a question ends a sentence', 'Why does it remount? The key changes.', 'Why does it remount?'],
    ['a closing quote stays with its sentence', 'He said "stop." Then left.', 'He said "stop."'],
    // Not a sentence end.
    ['abbreviations', 'Check the caches, e.g. the disk one. Then stop.', 'Check the caches, e.g. the disk one.'],
    ['etc. and vs.', 'Compare a vs. b etc. in the list. Next.', 'Compare a vs. b etc. in the list.'],
    ['dotted names', 'Read package.json and src/main.ts first. Then build.', 'Read package.json and src/main.ts first.'],
    ['a path ending in a dot word', 'Open ~/.mousse/config now. Then edit.', 'Open ~/.mousse/config now.'],
    ['version numbers', 'Node 24.2.0 is fine. Next.', 'Node 24.2.0 is fine.'],
    ['initials', 'Ask J. Smith first. Then go.', 'Ask J. Smith first.'],
    ['an ellipsis mid-sentence', 'Working... checking files. Next.', 'Working... checking files.'],
    ['an ellipsis before a capital', 'Hmm... Let me check. Next.', 'Hmm... Let me check.'],
    // A number before a dot and a space does end a sentence ("1. Check" as a list item is a marker, stripped above).
    ['a number at the end of a sentence', 'Version 1. Next step.', 'Version 1.'],
    ['a numbered list item', '1. Check the file. Then go.', 'Check the file.'],
    ['inside inline code', 'Run `a. b` then go. Next.', 'Run a. b then go.'],
    // Plain text out.
    ['inline markdown is dropped', 'A **bold** move with `code`. More.', 'A bold move with code.'],
    ['links keep their text', 'See [the docs](https://example.com) now. Then go.', 'See the docs now.'],
    ['quote and list markers', '> quoted thought. More.', 'quoted thought.'],
    ['lines of a paragraph join', 'Looking at the\nstore now. Then go.', 'Looking at the store now.'],
    // Edges.
    ['empty', '', ''],
    ['whitespace', '   \n\n  ', ''],
    ['missing', undefined, ''],
  ] as const)('%s', (_name, content, expected) => {
    expect(thoughtHeadline(content)).toBe(expected)
  })

  // [case, the thought so far, the live line, the line once it is finished]
  it.each([
    ['a paragraph of a stray word or two keeps the one before it', 'Check the file.\n\ne.', 'Check the file.', 'e.'],
    ['a new paragraph just begun', 'Check the file.\n\nI', 'Check the file.', 'I'],
    ['the start of a bold title still being written', 'Check the file.\n\n**', 'Check the file.', ''],
    ['empty bold markers still being written', 'Check the file.\n\n** **', 'Check the file.', ''],
    ['empty underscore markers still being written', 'Check the file.\n\n__ __', 'Check the file.', ''],
    ['a heading marker still being written', 'Check the file.\n\n# ', 'Check the file.', '#'],
    ['a deep heading marker still being written', 'Check the file.\n\n#### ', 'Check the file.', '####'],
    ['a quote marker still being written', 'Check the file.\n\n> ', 'Check the file.', ''],
    ['a list item with bold markers still being written', 'Check the file.\n\n- **', 'Check the file.', ''],
    ['a paragraph with four characters is its own line', 'Check the file.\n\nNext', 'Next', 'Next'],
    ['a stub with nothing before it is all there is', 'I', 'I', 'I'],
    ['stubs back to back go back to the last full paragraph', 'Check the file.\n\nI\n\ne.', 'Check the file.', 'e.'],
  ] as const)('a thought being written: %s', (_name, content, live, finished) => {
    expect(thoughtHeadline(content, { live: true })).toBe(live)
    expect(thoughtHeadline(content)).toBe(finished)
  })

  it('cuts a long sentence at 200 code points, never inside an emoji', () => {
    const long = '😀'.repeat(300)
    const headline = thoughtHeadline(long)
    expect(headline.endsWith('…')).toBe(true)
    expect(Array.from(headline)).toHaveLength(200)
    expect(Array.from(headline).slice(0, -1).every((ch) => ch === '😀')).toBe(true)
  })

  it('stays the same while its paragraph grows, and changes when a new one starts', () => {
    const chunks = ['Looking at', ' the store. It holds', ' the text and', ' the parts.', '\n\nNow the list', '. It remounts.']
    let text = ''
    const seen: string[] = []
    for (const chunk of chunks) {
      text += chunk
      seen.push(thoughtHeadline(text))
    }
    expect(seen).toEqual([
      'Looking at',
      'Looking at the store.',
      'Looking at the store.',
      'Looking at the store.',
      'Now the list',
      'Now the list.',
    ])
  })
})

describe('thoughtHeadline on long runs', () => {
  // A long word before a dot, or a long run of spaces on a line, is read once, not once per character.
  it('reads a long word before a dot in linear time', () => {
    const text = `Inspect ${'a'.repeat(40_000)}-token. Next.`
    const started = performance.now()
    expect(thoughtHeadline(text).endsWith('…')).toBe(true)
    expect(performance.now() - started).toBeLessThan(250)
  })

  it('reads a long line of spaces in linear time', () => {
    const text = `Check it.\n\n${' '.repeat(40_000)}x`
    const started = performance.now()
    expect(thoughtHeadline(text)).toBe('x')
    expect(performance.now() - started).toBeLessThan(250)
  })

  it('still knows an abbreviation of letters outside the basic plane', () => {
    expect(thoughtHeadline('Ask 𝒜. Smith first. Then go.')).toBe('Ask 𝒜. Smith first.')
  })
})
