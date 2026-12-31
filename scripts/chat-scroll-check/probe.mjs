// TEST ONLY (ci/chat-scroll-check): puts olderProbe.ts into src/ui/dev of the tree given and hooks it into the demo's
// fake bots (src/ui/dev/fakeBots.ts) only: `node probe.mjs <tree>`. Each edit must match exactly once, or it fails.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const tree = process.argv[2]
copyFileSync(new URL('./olderProbe.ts', import.meta.url), join(tree, 'src/ui/dev/olderProbe.ts'))
const file = join(tree, 'src/ui/dev/fakeBots.ts')
let text = readFileSync(file, 'utf8')
const edit = (from, to) => {
  const at = text.split(from).length - 1
  if (at !== 1) throw new Error(`${JSON.stringify(from.slice(0, 60))} is in fakeBots.ts ${at} times`)
  text = text.replace(from, to)
}
edit("import { NetError } from '../../net/errors'\n", "import { NetError } from '../../net/errors'\nimport { olderGate, withOlder } from './olderProbe'\n")
edit('  if (replyDemoOn()) bots[0]!.messages = replyDemoBotChat(bots[0]!.messages, minutesAgo)\n  return bots\n',
  '  if (replyDemoOn()) bots[0]!.messages = replyDemoBotChat(bots[0]!.messages, minutesAgo)\n  bots[0]!.messages = withOlder(bots[0]!.messages, minutesAgo)\n  return bots\n')
edit('  async chat(botId: string, page: { beforeSeq?: number; limit?: number } = {}): Promise<BotChatPage> {\n',
  '  async chat(botId: string, page: { beforeSeq?: number; limit?: number } = {}): Promise<BotChatPage> {\n    if (page.beforeSeq !== undefined && botId === \'bot-inbox\') await olderGate(page.beforeSeq)\n')
writeFileSync(file, text)
console.log('probe in', tree)
