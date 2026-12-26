// What a file is, by its name: how the Files panel and the file viewer draw it.

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i
const CODE = /\.(c|cc|cpp|cs|css|go|h|hpp|html?|java|js|json|jsx|kt|kts|lua|mjs|cjs|php|py|rb|rs|scss|sh|sql|swift|toml|ts|tsx|vue|xml|ya?ml|zig)$/i
const MARKDOWN = /\.(md|markdown|mdx)$/i
const SVG = /\.svg$/i
/** Pictures the computer reads as bytes (`ThreadFiles.preview`); an SVG comes as its text and is drawn from that. */
const BITMAP = /\.(png|jpe?g|gif|webp|bmp|avif)$/i

export const hasPictureName = (name: string): boolean => PICTURE.test(name)
export const hasCodeName = (name: string): boolean => CODE.test(name)

/** How a file shows: rendered Markdown, a drawn SVG, a picture, or text. */
export type FileKind = 'markdown' | 'svg' | 'image' | 'text'
export function fileKindOf(path: string): FileKind {
  if (MARKDOWN.test(path)) return 'markdown'
  if (SVG.test(path)) return 'svg'
  if (BITMAP.test(path)) return 'image'
  return 'text'
}
