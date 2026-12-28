// Replies with pictures among their words, for replyPicturesLayout.test.ts. Pictures arrive once `showPictures()` is called.
import { createRoot } from 'react-dom/client'
import type { ComputerBots } from '../../../src/connection/bots'
import { BotImageMessage, useBotImageRenderer } from '../../../src/ui/bots/BotImages'
import { Markdown, MarkdownImageRenderer } from '../../../src/ui/timeline/Markdown'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'
import '../../../src/ui/bots/bots.css'

const SIZES: Record<string, [number, number]> = { wide: [1200, 600], tall: [400, 3000], small: [120, 90], badge: [90, 20] }

async function draw([width, height]: [number, number]): Promise<Uint8Array> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.fillRect(0, 0, width, height)
  const blob = await new Promise<Blob>((done) => canvas.toBlob((made) => done(made!), 'image/png'))
  return new Uint8Array(await blob.arrayBuffer())
}

const arrived = new Promise<void>((resolve) => Object.assign(window, { showPictures: resolve }))
const read = async (_botId: string, path: string) => {
  await arrived
  return { mime: 'image/png', bytes: await draw(SIZES[path.replace('.png', '')]!) }
}
const bots = { file: read, filePicture: read } as unknown as ComputerBots
const pictures = Object.fromEntries(Object.entries(SIZES).map(([name, [width, height]]) => [`${name}.png`, { width, height }]))
const at = (name: string) => `![${name}](/home/me/.mousse/bots/files/pip/${name}.png)`

function Page() {
  const render = useBotImageRenderer(bots, 'pip')
  return (
    <div style={{ padding: 16 }}>
      <MarkdownImageRenderer.Provider value={render}>
        <BotImageMessage.Provider value={{ id: 'known', pictures }}>
          <Markdown text={`${at('wide')} Pull down.`} />
          <Markdown text={`Turn it ${at('small')} a little.`} />
          <Markdown text={`Two of them: ${at('tall')} ${at('wide')}\n\n- ${at('small')} In a list.`} />
          <Markdown text={`It passes ${at('badge')} today.`} />
        </BotImageMessage.Provider>
        <BotImageMessage.Provider value={{ id: 'unknown' }}>
          <Markdown text={`Not measured ${at('tall')} yet.`} />
        </BotImageMessage.Provider>
      </MarkdownImageRenderer.Provider>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
