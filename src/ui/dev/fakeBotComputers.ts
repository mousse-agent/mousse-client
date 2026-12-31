// The demo of the Bots tab with several computers (?signedIn&botComputers): a Mac, a Windows PC, a Linux PC and one
// that never said what it runs, with long names and bots in every state. &offlineAfterMs=3000 shuts the Mac.
import type { BotLook, ListBot } from '../../connection/bots'
import type { Computer } from '../../connection/types'

export function demoBotComputers(now: number): Computer[] {
  const computer = (nodeId: string, name: string, platform?: string): Computer => ({ nodeId, name, kind: 'computer', online: true, enrolled: true, lastSeenAt: now, ...(platform ? { platform } : {}) })
  return [
    computer('node-studio', 'Studio Mac mini on the shelf by the upstairs window', 'macOS arm64'),
    computer('node-office', 'Office PC', 'Windows x86_64'),
    computer('node-tower', 'workshop-tower', 'Linux x86_64'),
    computer('node-attic', 'Attic computer'),
  ]
}

/** The demo's bots of one of those computers. */
export function demoBotsOn(nodeId: string, now: number): ListBot[] {
  const bot = (id: string, name: string, look: BotLook, minutes: number, lastReply: string | undefined, extra: Partial<ListBot> = {}): ListBot => {
    const at = new Date(now - minutes * 60_000).toISOString()
    return { id, name, description: '', look, state: 'idle', stateText: '', unread: 0, createdAt: at, ...(lastReply ? { last: { text: lastReply, at, author: 'bot' as const }, lastReply } : {}), ...extra }
  }
  switch (nodeId) {
    case 'node-studio':
      return [
        bot('demo-pip', 'Pip', { colour: 'teal', accessory: 'headphones' }, 4, 'Your inbox is sorted. Two letters from the bank need an answer this week.'),
        bot('demo-archive', 'The keeper of the old photo archive', { colour: 'coral', accessory: 'scarf', kind: 'mousse' }, 52, 'All 412 photos have a date now.', { unread: 3 }),
      ]
    case 'node-office':
      return [bot('demo-juno', 'Juno', { colour: 'purple', accessory: 'beret' }, 11, 'Checking the nightly now.', { state: 'working', stateText: 'Working on Check tonight’s nightly' })]
    case 'node-tower':
      return [
        bot('demo-moss', 'Moss', { colour: 'green', accessory: 'crown' }, 23, 'I need to run one command.', { state: 'needs_you', needsOwner: true, stateText: 'Wants to run a command', unread: 1 }),
        bot('demo-fern', 'Fern', { colour: 'blue', accessory: 'beanie' }, 60 * 26, 'The backup finished without a problem, and the old copies are gone.'),
      ]
    case 'node-attic':
      return [bot('demo-otto', 'Otto', { colour: 'orange', accessory: 'none' }, 60 * 50, undefined)]
    default:
      return []
  }
}
