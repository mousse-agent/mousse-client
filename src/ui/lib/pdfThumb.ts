// A PDF's first page as a small picture, and its page count, made on the phone with pdf.js. pdf.js (about 1.8 MB with
// its worker) is loaded only when the first PDF card comes near the screen, and PDFs are drawn one at a time, so a chat
// with many PDFs never parses them together. The bytes are let go once the page is drawn; the picture is kept
// (`mediaThumbs.ts`), so each PDF is drawn once.

/** How wide the first page is drawn, in pixels: twice the card's picture. */
const PAGE_WIDTH = 360

export interface PdfThumb {
  src?: string
  pages: number
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let pdfjs: Promise<PdfJs> | undefined

/** pdf.js, loaded once. The legacy build runs on older Android WebViews too. */
export function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= (async () => {
    const [lib, worker] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ])
    lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default
    return lib
  })()
  pdfjs.catch(() => { pdfjs = undefined })
  return pdfjs
}

/** Scripts in a PDF never run, and no fonts or files are fetched from anywhere. */
export const PDF_OPTIONS = { useSystemFonts: true, disableAutoFetch: true, disableStream: true, enableXfa: false }

let queue: Promise<unknown> = Promise.resolve()

/** Draws the first page of the PDF `bytes`, after any PDF being drawn now. */
export function pdfFirstPage(bytes: Uint8Array): Promise<PdfThumb> {
  const run = queue.then(() => draw(bytes))
  queue = run.catch(() => undefined)
  return run
}

async function draw(bytes: Uint8Array): Promise<PdfThumb> {
  const lib = await loadPdfJs()
  const task = lib.getDocument({ data: bytes, ...PDF_OPTIONS })
  try {
    const doc = await task.promise
    const page = await doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: PAGE_WIDTH / base.width })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(viewport.width))
    // A very tall page is cut to a card's shape.
    canvas.height = Math.max(1, Math.min(Math.round(viewport.height), Math.round(viewport.width * 1.6)))
    const context = canvas.getContext('2d')
    let src: string | undefined
    if (context) {
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvas, canvasContext: context, viewport }).promise
      const made = canvas.toDataURL('image/jpeg', 0.78)
      if (made.startsWith('data:image/jpeg')) src = made
    }
    page.cleanup()
    return { pages: doc.numPages, ...(src ? { src } : {}) }
  } finally {
    await task.destroy().catch(() => undefined)
  }
}
