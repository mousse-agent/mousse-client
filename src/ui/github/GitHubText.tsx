// The words of a description or comment, as GitHub shows them: Markdown with the HTML people use in it (folds, sized
// pictures, tables, keys), notes, videos, and #12, @name and commit ids as links. The text is anyone's: it is parsed into a
// document of its own, which runs and loads nothing, and only the elements named here are drawn from it, as React
// elements with none of the author's attributes but those read below. Pictures and videos load from GitHub's hosts alone.
import { createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Marked } from 'marked'
import { inlineMediaUrl, remarkLink, signedAddressEnded, type RemarkPage } from '../../github/panelLogic'
import { attachmentAddress, safeWebUrl, stripHtmlComments } from '../../github/text'
import { CircleAlert, ExternalLink, Info, Play } from '../components/icons'
import { ImageLightbox } from '../timeline/ImageLightbox'
import { CodeBlock, MarkdownTable, WebLink, cellWidthClass } from '../timeline/Markdown'

export interface RemarkContext {
  page: RemarkPage
  /** Address in a remark -> where GitHub serves it (`imageProxies`). */
  copies?: Record<string, string>
  /** Reads the page again: the signed address of a picture or video has ended. */
  renew(): void
}

export const RemarkPageContext = createContext<RemarkContext | null>(null)

const md = new Marked({ gfm: true, breaks: true })

/** Gone with their words; any other element that is not drawn leaves its words. */
const DROPPED = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'NOSCRIPT', 'OBJECT', 'EMBED', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'TITLE', 'SVG', 'svg', 'math', 'HEAD', 'XMP', 'NOFRAMES', 'NOEMBED'])
/** Drawn as they are, without attributes. */
const PLAIN = { STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', DEL: 'del', S: 'del', STRIKE: 'del', INS: 'ins', KBD: 'kbd', SUB: 'sub', SUP: 'sup', SAMP: 'samp', VAR: 'var', DL: 'dl', DT: 'dt', DD: 'dd' } as const
/** The parser opens every such tag left open again in each block after it, unless they are the same: without attributes they are. */
const FORMATTING_TAG = /<(b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)\b[^>]*>/gi
/** Deeper than this, only words: a browser can't lay out thousands of boxes in each other. */
const MAX_DEPTH = 60
const NOTE = /^\s*\[!(note|tip|important|warning|caution)\]\s*$/i
const NOTE_NAMES = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' } as const

const EMOJI: Record<string, string> = {
  '+1': '👍', '-1': '👎', thumbsup: '👍', thumbsdown: '👎', tada: '🎉', rocket: '🚀', warning: '⚠️', white_check_mark: '✅', heavy_check_mark: '✔️', x: '❌', bug: '🐛',
  sparkles: '✨', memo: '📝', pencil: '📝', fire: '🔥', eyes: '👀', heart: '❤️', bulb: '💡', lock: '🔒', zap: '⚡', art: '🎨', recycle: '♻️', construction: '🚧', boom: '💥',
  package: '📦', information_source: 'ℹ️', hammer: '🔨', wrench: '🔧', test_tube: '🧪', question: '❓', exclamation: '❗', rotating_light: '🚨', smile: '😄', star: '⭐', link: '🔗',
  books: '📚', book: '📖', robot: '🤖', mag: '🔍', gear: '⚙️', clap: '👏', pray: '🙏', wave: '👋', thinking: '🤔', '100': '💯', green_circle: '🟢', yellow_circle: '🟡', red_circle: '🔴', orange_circle: '🟠',
}

/** What GitHub links in plain words: `#12`, `owner/repo#12`, a commit id and `@name`; never inside a word, path or address. */
const REFERENCE = new RegExp(
  '(?<number>(?:[\\w-][\\w.-]*/[\\w.-]+)?#[1-9]\\d{0,8})(?!\\w)|(?<commit>[0-9a-f]{7,40})(?![\\w-]|\\.\\w)|(?<person>@[A-Za-z\\d](?:-?[A-Za-z\\d]){0,38})(?![\\w@/-]|\\.\\w)',
  'g',
)
const INSIDE_A_WORD = /[\w/&@.#=-]/

function words(value: string, page: RemarkPage | undefined, linked: boolean, key: string): ReactNode[] {
  const text = value.replace(/:([a-z0-9+_-]{1,30}):/g, (code, name: string) => (Object.hasOwn(EMOJI, name) ? EMOJI[name]! : code))
  if (!page || linked) return [text]
  const origin = new URL(page.url).origin
  const parts: ReactNode[] = []
  let end = 0
  for (const match of text.matchAll(REFERENCE)) {
    const { number, commit, person } = match.groups!
    if (match.index > 0 && INSIDE_A_WORD.test(text[match.index - 1]!)) continue
    // A word of the letters a to f, or a number, is no commit id.
    if (commit && !(/\d/.test(commit) && /[a-f]/.test(commit))) continue
    const [repository, digits] = number ? number.split('#') as [string, string] : ['', '']
    const href = number ? `${origin}/${repository || page.repository}/issues/${digits}` : commit ? `${origin}/${page.repository}/commit/${commit}` : `${origin}/${person!.slice(1)}`
    if (match.index > end) parts.push(text.slice(end, match.index))
    parts.push(<WebLink key={`${key}@${match.index}`} href={href}>{commit?.length === 40 ? commit.slice(0, 7) : match[0]}</WebLink>)
    end = match.index + match[0].length
  }
  if (end < text.length) parts.push(text.slice(end))
  return parts
}

const isElement = (node: Node): node is Element => node.nodeType === 1
const isText = (node: Node): node is Text => node.nodeType === 3

interface Drawing { page?: RemarkPage; dark: boolean }

function children(parent: Node, at: Drawing, key: string, linked: boolean, depth: number): ReactNode[] {
  return [...parent.childNodes].flatMap((node, index) => draw(node, at, `${key}.${index}`, linked, depth))
}

function size(element: Element, name: 'width' | 'height'): number | undefined {
  const value = /^\d{1,4}(?:px)?$/.test(element.getAttribute(name) ?? '') ? parseInt(element.getAttribute(name)!, 10) : 0
  return value > 0 ? value : undefined
}

const align = (element: Element) => {
  const value = element.getAttribute('align') ?? (element as HTMLElement).style?.textAlign
  return value === 'center' || value === 'right' ? { textAlign: value } as const : undefined
}

/** A `<picture>`'s address for the look the app has, else its image's. */
function pictureSource(image: Element, dark: boolean): string | null {
  const parent = image.parentElement
  if (parent?.tagName === 'PICTURE') {
    for (const source of parent.querySelectorAll('source')) {
      const look = /prefers-color-scheme:\s*(dark|light)/i.exec(source.getAttribute('media') ?? '')?.[1]?.toLowerCase()
      const address = source.getAttribute('srcset')?.trim().split(/[\s,]/)[0]
      if (address && look === (dark ? 'dark' : 'light')) return address
    }
  }
  return image.getAttribute('src')
}

function draw(node: Node, at: Drawing, key: string, linked: boolean, depth: number): ReactNode[] {
  if (isText(node)) return words(node.data, at.page, linked, key)
  if (!isElement(node) || DROPPED.has(node.tagName)) return []
  if (depth > MAX_DEPTH) return [node.textContent ?? '']
  const inner = (inLink = linked) => children(node, at, key, inLink, depth + 1)
  const tag = node.tagName
  if (tag in PLAIN) {
    const Tag = PLAIN[tag as keyof typeof PLAIN]
    return [<Tag key={key} className={Tag === 'strong' ? 'm-md-strong' : undefined}>{inner()}</Tag>]
  }
  switch (tag) {
    case 'P': return [<p key={key} className="m-md-p" style={align(node)}>{inner()}</p>]
    case 'DIV': case 'SECTION': case 'CENTER': return [<div key={key} className="m-gh-block" style={tag === 'CENTER' ? { textAlign: 'center' } : align(node)}>{inner()}</div>]
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
      const level = Math.min(Number(tag[1]), 4)
      // The page has its own title and sections above these.
      const Tag = `h${Math.min(level + 3, 6)}` as 'h4' | 'h5' | 'h6'
      return [<Tag key={key} className={`m-md-h m-md-h${level}`} style={align(node)}>{inner()}</Tag>]
    }
    case 'BR': return [<br key={key} />]
    case 'HR': return [<hr key={key} className="m-md-hr" />]
    case 'CODE': case 'TT': return [<code key={key} className="m-md-code">{node.textContent}</code>]
    case 'PRE': {
      const code = node.querySelector('code')
      return [<CodeBlock key={key} code={(node.textContent ?? '').replace(/\n$/, '')} language={/language-(\S+)/.exec(code?.className ?? '')?.[1]} />]
    }
    case 'UL': return [<ul key={key} className="m-md-ul">{inner()}</ul>]
    case 'OL': return [<ol key={key} className="m-md-ol" start={Number(node.getAttribute('start')) || undefined}>{inner()}</ol>]
    case 'LI': {
      const task = node.querySelector(':scope > input[type=checkbox], :scope > p:first-child > input[type=checkbox]') !== null
      return [<li key={key} className={`m-md-li${task ? ' m-md-li--task' : ''}`}>{inner()}</li>]
    }
    case 'INPUT': return node.getAttribute('type') === 'checkbox' ? [<input key={key} type="checkbox" checked={node.hasAttribute('checked')} readOnly disabled className="m-md-check" />] : []
    case 'BLOCKQUOTE': return [quote(node, at, key, linked, depth)]
    case 'DETAILS': {
      const summary = [...node.children].find((child) => child.tagName === 'SUMMARY')
      const rest = [...node.childNodes].filter((child) => child !== summary)
      return [
        <details key={key} className="m-gh-fold" open={node.hasAttribute('open')}>
          <summary>{summary ? children(summary, at, `${key}s`, linked, depth + 1) : 'Details'}</summary>
          <div className="m-gh-fold__body">{rest.flatMap((child, index) => draw(child, at, `${key}.${index}`, linked, depth + 1))}</div>
        </details>,
      ]
    }
    // The breaks between its parts are no words of it.
    case 'TABLE': return [<MarkdownTable key={key}>{[...node.children].flatMap((part, index) => (/^(THEAD|TBODY|TFOOT)$/.test(part.tagName) ? draw(part, at, `${key}.${index}`, linked, depth + 1) : []))}</MarkdownTable>]
    case 'THEAD': return [<thead key={key}>{rows(node, at, key, linked, depth)}</thead>]
    case 'TBODY': case 'TFOOT': return [<tbody key={key}>{rows(node, at, key, linked, depth)}</tbody>]
    case 'A': return link(node, at, key, linked, depth)
    case 'IMG': return [<RemarkImage key={key} src={pictureSource(node, at.dark)} alt={node.getAttribute('alt') ?? ''} width={size(node, 'width')} height={size(node, 'height')} linked={linked} />]
    case 'VIDEO': return [<RemarkVideo key={key} src={node.getAttribute('src') ?? node.querySelector('source')?.getAttribute('src') ?? null} />]
    default: return inner()
  }
}

function rows(part: Element, at: Drawing, key: string, linked: boolean, depth: number): ReactNode[] {
  return [...part.children].filter((row) => row.tagName === 'TR').map((row, index) => (
    <tr key={`${key}.${index}`}>
      {[...row.children].map((cell, place) => {
        const span = { colSpan: size2(cell, 'colspan'), rowSpan: size2(cell, 'rowspan') }
        const inside = children(cell, at, `${key}.${index}.${place}`, linked, depth + 2)
        return cell.tagName === 'TH'
          ? <th key={place} style={align(cell)} {...span}>{inside}</th>
          : <td key={place} style={align(cell)} className={cell.querySelector('img, video') ? undefined : cellWidthClass(cell.textContent?.length ?? 0)} {...span}>{inside}</td>
      })}
    </tr>
  ))
}

const size2 = (cell: Element, name: string) => {
  const value = Number(cell.getAttribute(name))
  return Number.isInteger(value) && value > 1 && value <= 50 ? value : undefined
}

function quote(node: Element, at: Drawing, key: string, linked: boolean, depth: number): ReactNode {
  const first = node.firstElementChild
  const marker = first?.tagName === 'P' && first.firstChild && isText(first.firstChild) ? NOTE.exec(first.firstChild.data) : null
  if (!marker || !first) return <blockquote key={key} className="m-md-quote">{children(node, at, key, linked, depth + 1)}</blockquote>
  const kind = marker[1]!.toLowerCase() as keyof typeof NOTE_NAMES
  // The line with the marker, and the break after it, go.
  const rest = [...first.childNodes].slice(first.childNodes[1] && isElement(first.childNodes[1]) && first.childNodes[1].tagName === 'BR' ? 2 : 1)
  const after = [...node.childNodes].filter((child) => child !== first)
  const Icon = kind === 'warning' || kind === 'caution' ? CircleAlert : Info
  return (
    <div key={key} className="m-gh-note" data-kind={kind}>
      <p className="m-gh-note__name"><Icon size={16} aria-hidden="true" />{NOTE_NAMES[kind]}</p>
      {rest.length > 0 && <p className="m-md-p">{rest.flatMap((child, index) => draw(child, at, `${key}n.${index}`, linked, depth + 1))}</p>}
      {after.flatMap((child, index) => draw(child, at, `${key}.${index}`, linked, depth + 1))}
    </div>
  )
}

/** An address written out goes by its short name when it is a page of the host: `#12`, `owner/repo#12`. */
function shortName(href: string, page: RemarkPage): string | undefined {
  const url = new URL(href)
  if (url.origin !== new URL(page.url).origin) return undefined
  const [owner, repository, kind, name, ...rest] = url.pathname.slice(1).split('/')
  if (rest.length || !name || url.search) return undefined
  const place = `${owner}/${repository}`
  const elsewhere = place.toLowerCase() === page.repository.toLowerCase() ? '' : place
  if ((kind === 'issues' || kind === 'pull' || kind === 'discussions') && /^[1-9]\d*$/.test(name)) return `${elsewhere}#${name}${/^#(issuecomment|discussion_r|r\d)/.test(url.hash) ? ' (comment)' : ''}`
  if (kind === 'commit' && /^[0-9a-f]{7,40}$/i.test(name)) return `${elsewhere ? `${elsewhere}@` : ''}${name.slice(0, 7)}`
  return undefined
}

function link(node: Element, at: Drawing, key: string, linked: boolean, depth: number): ReactNode[] {
  const target = at.page ? remarkLink(node.getAttribute('href'), at.page)?.url : safeWebUrl(node.getAttribute('href')) ?? undefined
  if (!target || linked) return children(node, at, key, linked, depth + 1)
  const bare = node.childNodes.length === 1 && isText(node.firstChild!) && safeWebUrl(node.textContent) === target
  // A file attached to a remark stands as its bare address: GitHub plays it there.
  if (bare && attachmentAddress(target)) return [<RemarkVideo key={key} src={target} />]
  const name = bare && at.page ? shortName(target, at.page) : undefined
  return [<WebLink key={key} href={target}>{name ?? children(node, at, key, true, depth + 1)}</WebLink>]
}

/** Where a picture or video loads from now; undefined for one that is only linked. */
function useMedia(src: string | null): { address: string | null; original: string | null; failed: boolean; fail(): void } {
  const context = useContext(RemarkPageContext)
  const original = src && context ? remarkLink(src, context.page)?.url ?? null : safeWebUrl(src)
  const address = inlineMediaUrl(original, context?.copies)
  const [broken, setBroken] = useState<string>()
  const ended = address !== null && signedAddressEnded(address, Date.now())
  const renew = context?.renew
  useEffect(() => { if (ended) renew?.() }, [ended, renew])
  return { address: ended ? null : address, original, failed: address === null || broken === address, fail: () => setBroken(address ?? undefined) }
}

function MediaLink({ href, name, video }: { href: string | null; name: string; video?: boolean }) {
  if (!href) return <>{name}</>
  const Icon = video ? Play : ExternalLink
  return <WebLink href={href}><span className="m-gh-media-link"><Icon size={14} aria-hidden="true" />{name}</span></WebLink>
}

function RemarkImage({ src, alt, width, height, linked }: { src: string | null; alt: string; width?: number; height?: number; linked: boolean }) {
  const media = useMedia(src)
  const [open, setOpen] = useState(false)
  if (!media.address || media.failed) return linked ? <>{alt || 'Image'}</> : <MediaLink href={media.original} name={alt || 'Image'} />
  // A height alone (a badge's) is kept; with a width the picture keeps its shape when the page is narrower.
  const image = <img className="m-gh-img" src={media.address} alt={alt} loading="lazy" decoding="async" style={{ width, height: width ? undefined : height }} onError={media.fail} />
  if (linked) return image
  return (
    <>
      <button type="button" className="m-gh-image" aria-label={alt ? `Open image: ${alt}` : 'Open image'} onClick={() => setOpen(true)}>{image}</button>
      {open && <ImageLightbox src={media.address} name={alt || 'Image'} onClose={() => setOpen(false)} />}
    </>
  )
}

function RemarkVideo({ src }: { src: string | null }) {
  const media = useMedia(src)
  if (!media.address || media.failed) return <MediaLink href={media.original} name="Open the attached file" video />
  // The fragment makes a phone draw the first frame before it is played.
  return <video className="m-gh-video" src={`${media.address}#t=0.01`} controls playsInline preload="metadata" onError={media.fail} />
}

const isDark = () => typeof document === 'undefined' || document.documentElement.dataset.theme !== 'light'

export const GitHubText = memo(function GitHubText({ text }: { text: string }) {
  const page = useContext(RemarkPageContext)?.page
  const drawn = useMemo(() => {
    const html = md.parse(stripHtmlComments(text), { async: false }).replace(FORMATTING_TAG, '<$1>')
    return children(new DOMParser().parseFromString(html, 'text/html').body, { ...(page ? { page } : {}), dark: isDark() }, 'r', false, 0)
  }, [text, page])
  return <div className="m-md m-gh-text">{drawn}</div>
})
