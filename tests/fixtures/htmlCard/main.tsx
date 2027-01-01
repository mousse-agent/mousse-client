// A bot's message with a card of its own HTML, for botHtmlCardLayout.test.ts: the page's `?html` is the card's source.
// `asked()` gives the web addresses its pictures were asked for by; each is a made-up 400 by 100 picture.
import { createRoot } from 'react-dom/client'
import type { ComputerBots } from '../../../src/connection/bots'
import { BotCards } from '../../../src/ui/bots/BotCards'
import '../../../src/ui/theme/fonts.css'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'
import '../../../src/ui/bots/bots.css'

const asked: string[] = []
const bots = {
  webPicture: async (_botId: string, _messageId: string, src: string) => {
    asked.push(src)
    const canvas = new OffscreenCanvas(400, 100)
    canvas.getContext('2d')!.fillRect(0, 0, 400, 100)
    return { mime: 'image/png', bytes: new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()) }
  },
} as unknown as ComputerBots
Object.assign(window, { asked: () => asked })

document.documentElement.dataset.theme = 'blacksphere-plus'
const html = new URLSearchParams(location.search).get('html')!
createRoot(document.getElementById('root')!).render(
  <div className="bot-chat" style={{ padding: 16 }}>
    <BotCards cards={[{ type: 'html', title: 'Trip', html }]} bots={bots} botId="pip" messageId="m1" />
    <p id="after">After it.</p>
  </div>,
)
