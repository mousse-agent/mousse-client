// The bar above a bot's message box (components/BoxBar.tsx): what the bot waits for, what could not be sent, what is
// read aloud and what it works on, one at a time. Its own component, so what is read aloud draws only this again.
import type { ListBot } from '../../connection/bots'
import type { BackgroundJob } from '../../connection/backgroundWork'
import { backgroundItem } from '../components/BackgroundWork'
import { BOX_RANK, BoxBar, BoxRow, failedItem, linkItem, type BoxBarItem } from '../components/BoxBar'
import { CircleAlert, Globe, Pause, Shield } from '../components/icons'
import { NEEDS_YOU_ACTION, type NeedsYou } from '../components/needsYou'
import { useReadAloudRow } from '../speech/readAloud'
import { useSecretRows, type ThreadSecretRequestsProps } from '../timeline/SecretRequestCard'
import { BotChainHoldNotice } from './BotChainHoldNotice'
import type { BotPinned } from './BotChat'

const PIN = {
  ask: { icon: Shield, tone: 'accent' },
  limit: { icon: Pause, tone: 'warning' },
  error: { icon: CircleAlert, tone: 'danger' },
} as const

export function BotBoxBar({ bot, pinned, onShow, waiting, onAnswerHold, secrets, error, onDismissError, needs, jobs, onOpenWork, behind, problem, onRetry, goTo }: {
  bot: Pick<ListBot, 'id' | 'name' | 'chainHold'>
  /** Its open ask and its error, while their messages are off screen; `onShow` goes to one. */
  pinned: readonly BotPinned[]
  onShow(messageId: string): void
  /** What it asked and is not answered (`waitingRows`). */
  waiting: readonly BoxBarItem[]
  /** Absent where the bot's computer takes no answer from this phone. */
  onAnswerHold?(holdId: string, answer: 'continue' | 'stop'): Promise<void>
  secrets: ThreadSecretRequestsProps
  /** What could not be done, until the person closes it. */
  error?: string
  onDismissError(): void
  needs: readonly NeedsYou[]
  jobs: readonly BackgroundJob[]
  onOpenWork?(): void
  behind: boolean
  problem?: string
  onRetry(): void
  goTo(speechKey: string): (() => void) | undefined
}) {
  const reading = useReadAloudRow(goTo)
  const secretRows = useSecretRows(secrets)
  const hold = bot.chainHold
  return (
    <BoxBar items={[
      error ? failedItem('error', error, onDismissError) : undefined,
      hold ? {
        key: 'held', rank: BOX_RANK.held,
        row: <BotChainHoldNotice botName={bot.name} hold={hold} onAnswer={onAnswerHold ? (answer) => onAnswerHold(hold.holdId, answer) : undefined} />,
      } : undefined,
      ...secretRows,
      ...waiting,
      ...pinned.map((item): BoxBarItem => {
        const { icon: Icon, tone } = PIN[item.kind], id = item.id
        return {
          key: `pinned:${item.kind}`, rank: BOX_RANK.asks,
          row: <BoxRow label="Waiting on you" tone={tone} icon={<Icon size={16} />} title={item.text} news="status" {...(id ? { onOpen: () => onShow(id), go: 'Show' } : { full: true })} />,
        }
      }),
      ...needs.map((need): BoxBarItem => ({
        key: `needs:${need.key}`, rank: BOX_RANK.asks,
        row: <BoxRow label="Waiting on you" icon={<Globe size={16} />} title={need.title} go={NEEDS_YOU_ACTION[need.kind]} openLabel={`${need.title}. ${NEEDS_YOU_ACTION[need.kind]}`} onOpen={need.open} />,
      })),
      linkItem(behind, problem, onRetry),
      reading,
      backgroundItem({ jobs, threadId: bot.id, ...(onOpenWork ? { onOpen: onOpenWork } : {}) }),
    ]} />
  )
}
