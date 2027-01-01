// A card of a bot's own HTML, read as text: its words, for everywhere it isn't drawn, and the pictures from the web it
// shows. The words' cases are the desktop's (tests/bots/cardHtml.test.ts).
import { describe, expect, it } from 'vitest'
import { plainCards } from '../../src/ui/bots/botChatShape'
import { cardHtmlText, cardWebPictures, cardWithPictures } from '../../src/ui/bots/cardHtml'

const ENDLESS = [['<a '.repeat(8_000)], [`<a ${'x="'.repeat(8_000)}`], ['<!--'.repeat(6_000)], ['<style>'.repeat(3_400)], [`<img ${'alt '.repeat(6_000)}`], [' '.repeat(24_000)], ['&'.repeat(24_000)], [`<p style="${'url('.repeat(6_000)}`]]

describe('the words of an HTML card', () => {
  it.each([
    ['blocks on lines of their own, and words inside a line together', '<div><p>One <b>bold</b> word</p><p>two</p></div>', 'One bold word\ntwo'],
    ['a table by its rows', '<table><tr><th>City</th><th>Days</th></tr><tr><td>Rome</td><td>3</td></tr></table>', 'City Days\nRome 3'],
    ['a list, and line breaks', '<ul><li>a<li>b</ul>c<br>d', 'a\nb\nc\nd'],
    ['a picture by what it shows', '<p>See <img src="https://a.example/x.png" alt="The Forum">now</p><img src="x">', 'See The Forum now'],
    ['a drawing by its text', '<svg><title>Sales</title><rect width="1"/><text x="1">Mon</text><text>Tue</text></svg>', 'Sales\nMon\nTue'],
    ['no style, script or comment', '<style>p > b{color:red}</style><p>a</p><script>let x = "<p>no</p>"</script><!-- <p>no</p> --><p>b</p>', 'a\nb'],
    ['a value with > in it', '<p title="a > b">c</p>', 'c'],
    ['signs written as codes', '5 &lt; 6 &amp; 7&nbsp;&gt; 3 &#8364;&#x41; &what; &amp;lt;', '5 < 6 & 7 > 3 €A &what; &lt;'],
    ['a sign that is no tag', 'x < 5 and y > 3', 'x < 5 and y > 3'],
    ['a page left unfinished', '<p>a</p><style>p{', 'a'],
    ['nothing to read', '<svg><circle r="1"/></svg>', ''],
  ])('%s', (_what, html, words) => expect(cardHtmlText(html)).toBe(words))

  it('is what a quote, a copy and a notification say of the card', () => {
    expect(plainCards([{ type: 'html', title: 'Trip', html: '<p>Rome</p>' }, { type: 'html', html: '<svg><circle r="1"/></svg>' }])).toBe('Trip\nRome\n\nA drawing')
  })

  it.each(ENDLESS)('is quick for %#', (html) => {
    const from = performance.now()
    cardHtmlText(html)
    expect(performance.now() - from).toBeLessThan(250)
  })
})

describe('the pictures from the web an HTML card shows', () => {
  it('are the addresses written where a picture goes, each once', () => {
    expect(cardWebPictures(`
      <img src="https://a.example/1.png"><img src='https://a.example/1.png#again'><img src=https://a.example/2.png>
      <div style="background: url(https://a.example/3.png)"></div>
      <style>.hero { --hero-src: url("https://a.example/4.png?a=1&b=2"); background-image: var(--hero-src) }</style>
      <svg><image href="https://a.example/5.png?a=1&amp;b=2"/></svg>`)).toEqual([
      'https://a.example/1.png', 'https://a.example/2.png', 'https://a.example/3.png', 'https://a.example/4.png?a=1&b=2', 'https://a.example/5.png?a=1&b=2',
    ])
  })

  it('are no link, font, style sheet, script, comment or plain http address', () => {
    expect(cardWebPictures(`
      <a href="https://a.example/unsubscribe">Stop</a> https://a.example/words.png <img src="http://a.example/1.png"><img alt="https://a.example/alt.png">
      <style>@import url(https://a.example/a.css); @font-face { src: url(https://a.example/b.woff2) } @font-face{font-family:x;src:url(https://a.example/c.woff2)} @font-face{/* x */src:url(https://a.example/d.woff2)}</style>
      <script>new Image().src = "https://a.example/script.png"</script><!-- <img src="https://a.example/c.png"> --><img src="https://me:secret@a.example/d.png">`)).toEqual([])
  })

  it('take the address each is handed over by, and one with none stays as written', () => {
    const html = '<img src="https://a.example/1.png"><p style="background:url(https://a.example/2.png)">x</p><img src="https://a.example/3.png">'
    expect(cardWithPictures(html, (address) => ({ 'https://a.example/1.png': 'blob:card/0', 'https://a.example/2.png': 'blob:card/1' })[address]))
      .toBe('<img src="blob:card/0"><p style="background:url(blob:card/1)">x</p><img src="https://a.example/3.png">')
  })

  it.each(ENDLESS)('are found quickly in %#', (html) => {
    const from = performance.now()
    cardWebPictures(`${html} https://a.example/1.png`)
    expect(performance.now() - from).toBeLessThan(250)
  })
})
