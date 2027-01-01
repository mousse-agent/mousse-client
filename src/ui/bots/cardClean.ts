// What a bot's HTML card may be made of, and the app's own font for its page. Loaded with the first card shown.
import DOMPurify, { type Config } from 'dompurify'
import geist from '../theme/fonts/geist/Geist-Variable.woff2?inline'

/** The app's own font as a `data:` address: a card's page can't read the app's files. */
export const cardFont: string = geist

/** What a card is made of, as on the desktop (BotHtmlCard.tsx). A name not here is left out, and its words stay. */
const STILL: Config = {
  ALLOWED_TAGS: [
    'style', 'div', 'span', 'p', 'br', 'wbr', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'address', 'label', 'figure', 'figcaption', 'blockquote', 'pre', 'center',
    'code', 'kbd', 'samp', 'var', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup', 'q', 'cite', 'abbr', 'time', 'bdi', 'bdo', 'ruby', 'rt', 'rp',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'img', 'progress', 'meter',
    'svg', 'g', 'defs', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'title', 'desc', 'lineargradient', 'radialgradient', 'stop', 'clippath',
  ],
  FORBID_ATTR: ['href', 'xlink:href', 'srcset', 'background', 'loading'],
  // An address is a picture handed over (`blob:`) or one written into the source. Every other attribute's value is held
  // to this too, so what doesn't begin as an address does (`0 0 40 20`, `url(#fade)`) stays.
  ALLOWED_URI_REGEXP: /^(?:blob:|data:image\/|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  FORCE_BODY: true,
}

export const cleanCard = (html: string): string => DOMPurify.sanitize(html, STILL) as string
