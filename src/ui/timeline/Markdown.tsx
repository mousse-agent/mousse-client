// Markdown for replies, thoughts and plans, styled like the desktop's `an-md-*` rules
// (agent-elements/markdown.tsx). marked only tokenizes; every token renders as a React element,
// so raw HTML in a reply shows as text and never runs.
import { createContext, Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Token, Tokens, TokensList } from 'marked'
import { copyText, openLink, safeHref } from './actions'
import { lexInWorker, useHighlight } from './useHighlight'
import { Check, Copy, TextWrap } from './icons'
import { ReplyMarkdownImage, WebImage } from './ReplyImages'
import { isThreadPictureSource } from './replyImageSources'
import { linkLabel, parseMousseLink } from '../lib/mousseLinks'
import { lexMarkdown, lexRaw } from './markdownLexer'
import { mapTokens } from './mapTokens'
import { fadeWords, type FadingCode, type FadingText, type WordFades } from './wordFades'

export { keepLiteralBackslashes } from './markdownLexer'
import { MousseLinkChip } from '../links/MousseLinks'
import { useLinkHold } from '../links/LinkMenu'
import { BoundedCache } from '../lib/boundedCache'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

/** marked keeps entities as written; show them as the characters they name. */
export function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match
    }
    return ENTITIES[name.toLowerCase()] ?? match
  })
}

/**
 * A reply's code block (agent-ui.css): no frame, a light tint, the language in small mono at the top left, Wrap and
 * Copy at the top right. Long lines wrap; Wrap switches a block to one line per line with a horizontal scroll.
 */
/**
 * A short cell (a name, a status, a number) stays on one line; a cell of long text keeps a readable width. Neither
 * shrinks to a few letters a line when the table is wider than the reply: past that the table scrolls sideways
 * (the desktop's markdown.tsx `cellWidthClass`).
 */
const SHORT_CELL_CHARS = 24
const LONG_CELL_CHARS = 40

export function cellWidthClass(length: number): string | undefined {
  if (length > LONG_CELL_CHARS) return 'm-md-td-long'
  return length <= SHORT_CELL_CHARS ? 'm-md-td-short' : undefined
}

/** A table that scrolls sideways when it is wider than the reply; the edge with more to see fades out. */
export function MarkdownTable({ children }: { children: ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = wrap.current
    if (!box) return undefined
    const mark = () => {
      const hidden = box.scrollWidth - box.clientWidth
      box.toggleAttribute('data-more-left', hidden > 1 && box.scrollLeft > 1)
      box.toggleAttribute('data-more-right', hidden > 1 && box.scrollLeft < hidden - 1)
    }
    mark()
    box.addEventListener('scroll', mark, { passive: true })
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(mark)
    sizes?.observe(box)
    if (box.firstElementChild) sizes?.observe(box.firstElementChild)
    return () => {
      box.removeEventListener('scroll', mark)
      sizes?.disconnect()
    }
  }, [])
  return (
    <div ref={wrap} className="m-md-table-wrap">
      <table className="m-md-table">{children}</table>
    </div>
  )
}

/** Whether a view's code blocks start with their long lines wrapped, as a reply's do, or scrolling sideways. */
export const CodeWrapsContext = createContext(true)

export function CodeBlock({ code, language, streaming = false }: { code: string; language?: string; streaming?: boolean }) {
  const [copied, setCopied] = useState(false)
  const [wrap, setWrap] = useState(useContext(CodeWrapsContext))
  const html = useHighlight(code, language, streaming)
  return (
    <div className="m-code" data-wrap={wrap ? undefined : 'off'}>
      <div className="m-code__header">
        <span className="m-code__lang">{language || 'text'}</span>
        <button type="button" className="m-code__copy" aria-label={wrap ? "Don't wrap lines" : 'Wrap lines'} aria-pressed={wrap} onClick={() => setWrap((value) => !value)}>
          <TextWrap size={14} />
        </button>
        <button
          type="button"
          className="m-code__copy"
          aria-label={copied ? 'Copied' : 'Copy code'}
          onClick={() => {
            void copyText(code).then((ok) => {
              if (!ok) return
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            })
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      {html !== undefined ? (
        <pre className="m-code__body hljs"><code dangerouslySetInnerHTML={{ __html: html }} /></pre>
      ) : (
        <pre className="m-code__body"><code>{code}</code></pre>
      )}
    </div>
  )
}

/**
 * How a view draws the images in its Markdown, instead of loading them: the bot chat shows `data:` pictures and
 * leaves web images as links (bots/BotImages.tsx). Without one, an image opens large on a tap.
 */
export const MarkdownImageRenderer = createContext<((image: { src: string; alt?: string }) => ReactNode) | undefined>(undefined)

/**
 * How a view opens a link that is not a web address (a Markdown file's `docs/setup.md` in the Files panel): an action,
 * or undefined to leave the link as the transcript does.
 */
export const MarkdownLinkOpener = createContext<((href: string) => (() => void) | undefined) | undefined>(undefined)

/**
 * How a view opens a web link in the app instead of the phone's browser (a GitHub pull request link in a thread opens
 * its Pull request panel): true when it opened it, false to leave it to the browser.
 */
export const MarkdownWebLinkOpener = createContext<((href: string) => boolean) | undefined>(undefined)

/** How a view draws words that may name somebody (`names`, set by the view that read them: a Group's `@name`). */
export const MarkdownNames = createContext<((words: string) => ReactNode) | undefined>(undefined)

function NamesToken({ words }: { words: string }) {
  const draw = useContext(MarkdownNames)
  return <>{draw ? draw(words) : words}</>
}

function ImageToken({ href, alt, title }: { href: string; alt: string; title?: string }) {
  const render = useContext(MarkdownImageRenderer)
  // A renderer that answers nothing leaves the image to the transcript's own drawing.
  const drawn = render?.({ src: href, alt })
  if (drawn !== undefined) return <>{drawn}</>
  // A picture file on the thread's computer, read from there (ReplyImages.tsx), or a `data:` picture.
  if (isThreadPictureSource(href)) return <ReplyMarkdownImage src={href} alt={alt} title={title} />
  const src = safeHref(href)
  return src && !src.startsWith('mailto:') ? <WebImage key={src} src={src} alt={alt} title={title} /> : <>{alt}</>
}

/** A link that is not a web address: opened by the view's `MarkdownLinkOpener` where it has one, else plain words. */
function LocalLink({ href, title, children }: { href: string; title?: string; children: ReactNode }) {
  const opener = useContext(MarkdownLinkOpener)
  const open = opener?.(href)
  if (!open) return <span>{children}</span>
  return (
    <a
      className="m-md-link"
      href={href}
      title={title}
      onClick={(event) => {
        event.preventDefault()
        open()
      }}
    >
      {children}
    </a>
  )
}

/**
 * A web link: opened by the view's `MarkdownWebLinkOpener` where it takes it, else in the phone's browser. A long press
 * opens its menu (Copy link, Open, Share: links/LinkMenu.tsx). `site`: where it goes, shown after its words.
 */
export function WebLink({ href, title, site, children }: { href: string; title?: string; site?: string; children: ReactNode }) {
  const opener = useContext(MarkdownWebLinkOpener)
  const open = () => {
    if (!opener?.(href)) void openLink(href)
  }
  const hold = useLinkHold(href, open)
  return (
    <a
      className="m-md-link"
      href={href}
      title={title}
      data-site={site}
      {...hold}
      onClick={(event) => {
        event.preventDefault()
        open()
      }}
    >
      {children}
    </a>
  )
}

interface BareLinkToken { type: 'mousseBareLink'; raw: string; text: string }

/** The visible text of inline tokens: entities decoded, Markdown syntax dropped. */
function plainText(tokens: Token[] | undefined): string {
  return (tokens ?? []).map((token) => {
    if ('tokens' in token && token.tokens?.length) return plainText(token.tokens)
    if (token.type === 'br') return ' '
    return 'text' in token && typeof token.text === 'string' ? decode(token.text) : ''
  }).join('')
}

/** `inLink`: inside a link's own words, where a nested chip would be a button inside a link. */
function inline(tokens: Token[] | undefined, key = '', inLink = false): ReactNode[] {
  return (tokens ?? []).map((token, index, all) => (token.type === 'br' && all[index - 1]?.type === 'image'
    // A picture on a line of its own ends that line: a break after it would leave an empty one (replyImages.css).
    ? <br key={`${key}${index}`} className="m-md-after-picture" />
    : inlineToken(token, `${key}${index}`, inLink)))
}

function inlineToken(token: Token, key: string, inLink = false): ReactNode {
  switch (token.type) {
    case 'text': {
      const text = token as Tokens.Text | FadingText
      if (text.tokens?.length) return <span key={key}>{inline(text.tokens, key, inLink)}</span>
      if (!('steps' in text)) return decode(text.text)
      return <Fragment key={key}>{text.stands}{text.steps.map((step) => <span key={step.from} className="m-word" data-new={step.fresh || undefined}>{step.text}</span>)}</Fragment>
    }
    case 'escape': {
      const { text, names } = token as Tokens.Escape & { names?: boolean }
      return names ? <NamesToken key={key} words={text} /> : text
    }
    case 'strong':
      return <strong key={key} className="m-md-strong">{inline((token as Tokens.Strong).tokens, key, inLink)}</strong>
    case 'em':
      return <em key={key}>{inline((token as Tokens.Em).tokens, key, inLink)}</em>
    case 'del':
      return <del key={key}>{inline((token as Tokens.Del).tokens, key, inLink)}</del>
    case 'codespan': {
      const code = token as Tokens.Codespan | FadingCode
      return <code key={key} className={'fresh' in code ? 'm-md-code m-word' : 'm-md-code'} data-new={('fresh' in code && code.fresh) || undefined}>{code.text}</code>
    }
    case 'br':
      return <br key={key} />
    case 'mousseBareLink': {
      const text = (token as unknown as BareLinkToken).text
      const link = inLink ? undefined : parseMousseLink(text)
      return link ? <MousseLinkChip key={key} link={link} fallback={text} /> : text
    }
    case 'link': {
      const link = token as Tokens.Link & { site?: string }
      if (inLink) return <span key={key}>{inline(link.tokens, key, true)}</span>
      if (link.href.toLowerCase().startsWith('mousse-file://')) {
        let path = link.text
        try {
          path = new URL(link.href).searchParams.get('path') ?? link.text
        } catch {
          // Keep the link text.
        }
        return <code key={key} className="m-md-code m-md-file" title={path}>{inline(link.tokens, key)}</code>
      }
      const mousse = parseMousseLink(link.href)
      if (mousse) {
        return <MousseLinkChip key={key} link={mousse} label={linkLabel(plainText(link.tokens), mousse)} fallback={<span>{inline(link.tokens, key, true)}</span>} />
      }
      const href = safeHref(link.href)
      if (!href) return <LocalLink key={key} href={link.href} title={link.title ?? undefined}>{inline(link.tokens, key, true)}</LocalLink>
      return <WebLink key={key} href={href} title={link.title ?? undefined} site={link.site}>{inline(link.tokens, key, true)}</WebLink>
    }
    case 'image': {
      const image = token as Tokens.Image
      return <ImageToken key={key} href={image.href} alt={image.text} title={image.title ?? undefined} />
    }
    case 'html': {
      const text = (token as Tokens.HTML).text
      return /^<br\s*\/?>$/i.test(text.trim()) ? <br key={key} /> : text
    }
    default:
      return 'text' in token && typeof token.text === 'string' ? decode(token.text) : null
  }
}

function block(token: Token, key: string, live = false): ReactNode {
  switch (token.type) {
    case 'space':
      return null
    case 'heading': {
      const heading = token as Tokens.Heading
      const level = Math.min(Math.max(heading.depth, 1), 4)
      const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4'
      return <Tag key={key} className={`m-md-h m-md-h${level}`}>{inline(heading.tokens, key)}</Tag>
    }
    case 'paragraph':
      return <p key={key} className="m-md-p">{inline((token as Tokens.Paragraph).tokens, key)}</p>
    case 'text': {
      const text = token as Tokens.Text
      return <p key={key} className="m-md-p">{text.tokens ? inline(text.tokens, key) : decode(text.text)}</p>
    }
    case 'code': {
      const code = token as Tokens.Code
      return <CodeBlock key={key} code={code.text} language={code.lang || undefined} streaming={live} />
    }
    case 'blockquote':
      return <blockquote key={key} className="m-md-quote">{blocks((token as Tokens.Blockquote).tokens, key)}</blockquote>
    case 'hr':
      return <hr key={key} className="m-md-hr" />
    case 'list': {
      const list = token as Tokens.List
      const items = list.items.map((item, index) => (
        <li key={`${key}-${index}`} className={`m-md-li${item.task ? ' m-md-li--task' : ''}`}>
          {item.task && <input type="checkbox" checked={!!item.checked} readOnly disabled className="m-md-check" />}
          {item.loose ? blocks(item.tokens, `${key}-${index}`) : item.tokens.map((child, childIndex) => listChild(child, `${key}-${index}-${childIndex}`))}
        </li>
      ))
      return list.ordered ? (
        <ol key={key} className="m-md-ol" start={typeof list.start === 'number' && list.start !== 1 ? list.start : undefined}>{items}</ol>
      ) : (
        <ul key={key} className="m-md-ul">{items}</ul>
      )
    }
    case 'table': {
      const table = token as Tokens.Table
      const align = (index: number) => table.align[index] ?? undefined
      return (
        <MarkdownTable key={key}>
          <thead>
            <tr>{table.header.map((cell, index) => <th key={index} style={{ textAlign: align(index) }}>{inline(cell.tokens, `${key}h${index}`)}</th>)}</tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{row.map((cell, index) => <td key={index} className={cellWidthClass(plainText(cell.tokens).length)} style={{ textAlign: align(index) }}>{inline(cell.tokens, `${key}r${rowIndex}c${index}`)}</td>)}</tr>
            ))}
          </tbody>
        </MarkdownTable>
      )
    }
    case 'html':
      return <p key={key} className="m-md-p m-md-raw">{(token as Tokens.HTML).text}</p>
    default:
      return 'text' in token && typeof token.text === 'string' ? <p key={key} className="m-md-p">{decode(token.text)}</p> : null
  }
}

/** Tight list items hold `text` tokens with inline children; render them without paragraph spacing. */
function listChild(token: Token, key: string): ReactNode {
  if (token.type === 'text') {
    const text = token as Tokens.Text
    return <span key={key}>{text.tokens ? inline(text.tokens, key) : decode(text.text)}</span>
  }
  return block(token, key)
}

/** `live`: the text is still being written, so its last block is too (its code is not highlighted yet). */
function blocks(tokens: Token[], key = 'b', live = false): ReactNode[] {
  return tokens.map((token, index) => block(token, `${key}.${index}`, live && index === lastContent(tokens)))
}

/** One top-level block, drawn again only when its own token changes (`keepWritten`), not with every word of the reply. */
const Block = memo(function Block({ token, name, live }: { token: Token; name: string; live: boolean }) {
  return <>{block(token, name, live)}</>
})

/** The blocks of a whole text, each drawn on its own. */
function textBlocks(tokens: Token[], live: boolean): ReactNode[] {
  const last = live ? lastContent(tokens) : -1
  return tokens.map((token, index) => <Block key={`b.${index}`} token={token} name={`b.${index}`} live={index === last} />)
}

/** The link addresses a text defines (`[1]: https://…`): one can change how the words before it read. */
const definitions = (tokens: Token[]): string => JSON.stringify((tokens as Partial<TokensList>).links ?? {})

/**
 * `next` with the tokens of `last` for the blocks both begin with, so a reply that grows keeps what it has written: only
 * from the first block that differs on are there new ones. What a block holds follows from its own text, the text before
 * it and the links defined anywhere.
 */
export function keepWritten(last: Token[] | undefined, next: Token[]): Token[] {
  if (!last?.length || last === next || definitions(last) !== definitions(next)) return next
  let same = 0
  while (same < last.length && same < next.length && last[same]!.type === next[same]!.type && last[same]!.raw === next[same]!.raw) same += 1
  // With its links, as marked gives them: the next text is compared by them too.
  return same ? Object.assign([...last.slice(0, same), ...next.slice(same)], { links: (next as Partial<TokensList>).links }) : next
}

/**
 * The tokens the worker read. Only these are kept from one text to the next: their words are copies, while those lexed
 * here are parts of the whole text, and each kept block would hold on to all the reply had been when it was written.
 */
const readByWorker = new WeakSet<Token[]>()

function lastContent(tokens: Token[]): number {
  let index = tokens.length - 1
  while (index > 0 && tokens[index].type === 'space') index--
  return index
}

export interface MarkdownProps {
  text: string
  className?: string
  /** Show every HTML tag as the text typed, `<br>` included (a person's own words); a reply's `<br>` breaks the line. */
  literalHtml?: boolean
  /** The live reply: blocks that appear in it fade in (timeline.css). */
  streaming?: boolean
  /** The live reply written out word by word (ReplyText.tsx): the words that join a block fade in too. */
  words?: boolean
  /** What this text adds was there before the reader: it shows with no fade. */
  still?: boolean
  /** Told which text is on screen, once it is, before it is painted. */
  onDrawn?(text: string): void
  /**
   * Draw a settled text over LONG_TEXT in part, with a button for the rest. Only where nothing
   * searches the drawn text (a bot chat's Find in chat does), so a match is never hidden.
   */
  shorten?: boolean
}

/**
 * Parsed texts kept across views, so reopening a thread or scrolling a reply back into view does not
 * parse it again. Bounded by count and by text length (about 4 MB of UTF-16 text); a streaming reply
 * changes every frame and is not kept.
 */
export const markdownTokens = new BoundedCache<string, Token[]>(300, 2_000_000, (text) => text.length)

export function parseMarkdown(text: string, keep = true): Token[] {
  const cached = markdownTokens.get(text)
  if (cached) return cached
  const tokens = lexMarkdown(text)
  if (keep) markdownTokens.set(text, tokens)
  return tokens
}

/**
 * A settled text longer than this (characters) is drawn up to a paragraph break, with a button for the rest: only one
 * so large that drawing it would hold the phone up, never a reply someone would read.
 */
export const LONG_TEXT = 40_000

/**
 * The first part of a long text: the whole top-level blocks (paragraphs, lists, quotes, code) that
 * fit in `limit`, as Markdown parses them, so no block (a code block inside a quote included) is cut
 * and a Copy button always copies all of its code. A reply that is mostly one long block is drawn in
 * full rather than as a stub (undefined). Only the first `limit` characters are parsed.
 */
export function shortenedText(input: string, limit = LONG_TEXT): string | undefined {
  if (input.length <= limit) return undefined
  // marked reads every line end as a newline; the same text is measured, so block lengths line up.
  const text = input.replace(/\r\n?/g, '\n')
  // The last block of the head may run on past it, so only the blocks before it are complete.
  const tokens = lexRaw(text.slice(0, limit))
  const whole = tokens.slice(0, -1).reduce((length, token) => length + token.raw.length, 0)
  return whole > limit / 4 ? text.slice(0, whole).trimEnd() : undefined
}

/**
 * Tokens for `source`, and the text they are of: the last one read while the worker reads this one. Cached texts and the
 * first draw lex in place; after that, where a worker exists, a changed text (a streaming reply's next tokens) lexes in
 * the worker while the last tokens stay drawn.
 */
function useTokens(source: string, keep: boolean): { tokens: Token[]; of?: string } {
  const [shown, setShown] = useState<{ source: string; tokens: Token[] } | undefined>(undefined)
  const cached = markdownTokens.get(source)
  const needsWork = !cached && shown !== undefined && shown.source !== source && typeof Worker !== 'undefined'
  // What the worker read for this text: a reply being written is not in the cache, and would be lexed again here.
  const read = shown?.source === source ? shown.tokens : undefined
  // Lex in place when the worker cannot help: a cached text, the first draw, or no workers at all.
  const direct = useMemo(() => (needsWork ? undefined : cached ?? read ?? parseMarkdown(source, keep)), [needsWork, cached, read, source, keep])
  useEffect(() => {
    if (direct) {
      // A reply that ends with the text already read for it is settled now.
      if (keep) markdownTokens.set(source, direct)
      if (shown?.source !== source) setShown({ source, tokens: direct })
      return
    }
    const request = lexInWorker(source)
    let live = true
    const done = (tokens: Token[] | undefined) => {
      if (!live) return
      if (tokens) readByWorker.add(tokens)
      const result = tokens ?? parseMarkdown(source, keep)
      if (tokens && keep) markdownTokens.set(source, tokens)
      setShown({ source, tokens: result })
    }
    if (request) void request.then(done, () => done(undefined))
    else done(undefined)
    return () => {
      live = false
    }
    // shown is read only to skip a needless update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direct, source, keep])
  return direct ? { tokens: direct, of: source } : { tokens: shown?.tokens ?? [], of: shown?.source }
}

/**
 * The tokens with each inline HTML tag as plain text, drawn exactly as typed. Block HTML already shows as text.
 * Copies what it changes: the tokens may be shared through the cache.
 */
export function withLiteralHtml(tokens: Token[]): Token[] {
  return mapTokens(tokens, (token) => (token.type === 'html' && !(token as Tokens.HTML).block ? { type: 'escape', raw: token.raw, text: token.raw } as Tokens.Escape : token))
}

/** The reader is selecting words somewhere. Read without the words themselves, which would lay the page out. */
const selecting = (): boolean => window.getSelection?.()?.isCollapsed === false

/** The tokens of a reply being written, with the words that fade in marked; once it is written, as they were drawn last. */
function useWordFades(tokens: Token[], on: boolean, still: boolean): Token[] {
  const last = useRef<WordFades>()
  const fades = useMemo(() => {
    if (!on) return last.current?.source === tokens ? last.current : undefined
    return fadeWords(tokens, lastContent(tokens), last.current, { still, hold: selecting(), now: performance.now(), words: decode })
    // `still` is that of the text drawn: it changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokens, on])
  useEffect(() => { last.current = fades }, [fades])
  return fades?.tokens ?? tokens
}

/** Markdown a view has read itself (a Group's messages, groups/groupWords.ts). */
export function MarkdownBlocks({ tokens, className }: { tokens: Token[]; className: string }) {
  return <div className={`m-md ${className}`}>{blocks(tokens)}</div>
}

export const Markdown = memo(function Markdown({ text, className = '', streaming, words = false, still = false, shorten, literalHtml, onDrawn }: MarkdownProps) {
  const [full, setFull] = useState(false)
  const short = useMemo(() => (!shorten || streaming || full ? undefined : shortenedText(text)), [shorten, streaming, full, text])
  const source = short ?? text
  const { tokens: lexed, of } = useTokens(source, !streaming)
  const written = useRef<Token[]>()
  const kept = useMemo(() => (readByWorker.has(lexed) ? keepWritten(written.current, lexed) : lexed), [lexed])
  useEffect(() => { written.current = kept }, [kept])
  const literal = useMemo(() => (literalHtml ? withLiteralHtml(kept) : kept), [literalHtml, kept])
  const tokens = useWordFades(literal, words, still)
  const drawn = useMemo(() => textBlocks(tokens, !!streaming), [tokens, streaming])
  useLayoutEffect(() => { if (of !== undefined) onDrawn?.(of) }, [of, onDrawn])
  return (
    <div className={`m-md ${className}`.trim()} data-streaming={(streaming && !still) || undefined}>
      {drawn}
      {short !== undefined && (
        <button type="button" className="m-md-more" onClick={() => setFull(true)}>
          Show full message ({Math.ceil((text.length - short.length) / 1000)}k more characters)
        </button>
      )}
    </div>
  )
})
