import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { visibleBlock, visibleBand, preselectVisible } from '../../src/ui/lib/preselect'

// jsdom lays nothing out: each sentence gets a line of its own, 30 px apart, from `rowTop`.
const box = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

function layout(html: string, rowTop: number, lines: Record<string, number>, bars: { top?: number; composer?: number } = {}) {
  document.body.innerHTML = `${bars.top !== undefined ? '<div class="m-topbar"></div>' : ''}<div id="row">${html}</div>${bars.composer !== undefined ? '<div class="m-thread__composer"></div>' : ''}`
  const row = document.getElementById('row')!
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.id === 'row') return box(rowTop, 2000)
    if (this.classList.contains('m-topbar')) return box(0, bars.top ?? 0)
    if (this.classList.contains('m-thread__composer')) return box(bars.composer ?? 0, 100)
    return box(0, 0)
  })
  Range.prototype.getBoundingClientRect = function getBoundingClientRect(this: Range) {
    const text = this.toString()
    const at = lines[text]
    return at === undefined ? box(0, 0) : box(at, 20)
  }
  return row
}

beforeEach(() => { Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 }) })
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; window.getSelection()?.removeAllRanges() })

describe('Select text preselection', () => {
  it('picks the visible sentence nearest the middle, clear of the title bar and the composer', () => {
    const row = layout('<p>First one. Second one. Third one. Fourth one.</p>', -100, {
      'First one.': 20, 'Second one.': 300, 'Third one.': 420, 'Fourth one.': 690,
    }, { top: 60, composer: 700 })
    expect(visibleBand(row)).toEqual({ top: 60, bottom: 700 })
    // First is under the title bar; the middle of 60–700 is 380: Third (430) is nearer than Second (310).
    expect(visibleBlock(row)?.toString()).toBe('Third one.')
    expect(preselectVisible(row)).toBe(true)
    expect(window.getSelection()?.toString()).toBe('Third one.')
  })

  it('never picks words off screen or under the composer', () => {
    const row = layout('<p>Gone above. Under the composer.</p>', 0, { 'Gone above.': -40, 'Under the composer.': 710 }, { composer: 700 })
    // No sentence fits: words are tried, and none of them show either.
    expect(visibleBlock(row)).toBeNull()
    expect(preselectVisible(row)).toBe(false)
  })

  it('picks a line in a code block, and a word when a sentence does not fit', () => {
    const code = layout('<pre><code>npm run build\nnpm test</code></pre>', 0, { 'npm run build': 380, 'npm test': 400 })
    expect(visibleBlock(code)?.toString()).toBe('npm run build')
    const long = layout('<p>A sentence too long to fit</p>', 0, { 'A sentence too long to fit': -10, too: 390 })
    expect(visibleBlock(long)?.toString()).toBe('too')
  })

  it('leaves out the message toolbar and buttons', () => {
    const row = layout('<p>Ok.</p><div class="m-tl-toolbar"><time>Dec 7</time><button>Copy</button></div>', 0, { 'Ok.': 400, 'Dec 7': 400, Copy: 400 })
    expect(visibleBlock(row)?.toString()).toBe('Ok.')
  })
})

describe('Select all', () => {
  it('selects all of the message’s words, without its toolbar', async () => {
    const { selectAllOf } = await import('../../src/ui/lib/preselect')
    document.body.innerHTML = '<div id="m"><p> Hello there. </p><p>Second part.</p><div class="m-tl-toolbar"><button>Copy</button></div></div>'
    expect(selectAllOf(document.getElementById('m')!)).toBe(true)
    expect(window.getSelection()?.toString().replace(/\s+/g, ' ')).toBe('Hello there. Second part.')
  })
})

describe('a sentence across bold and plain text', () => {
  it('is picked whole, not just its bold word', () => {
    const row = layout('<ul><li><strong>Where</strong> it shows up. Next one.</li></ul>', 0, { 'Where it shows up.': 390, 'Next one.': 600, Where: 390 })
    expect(visibleBlock(row)?.toString()).toBe('Where it shows up.')
  })
})

describe('Select text in a Group message', () => {
  it('starts in the message\'s words, never on the sender\'s name, a screen reader\'s prefix or a bot chip', () => {
    const row = layout('<strong data-not-words>Jo Park</strong><span data-not-words>Jo Park: </span><div>Have a look.</div><span data-not-words><span>Notes</span></span>', 0, {
      'Jo Park': 380, 'Jo Park: ': 380, 'Have a look.': 420, 'Notes': 400,
    })
    expect(visibleBlock(row)?.toString()).toBe('Have a look.')
  })
})
