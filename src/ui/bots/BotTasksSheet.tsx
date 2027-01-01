// A bot's checklist pill and list, adapted from mousse/src/renderer/components/bots/BotTasksButton.tsx.
import type { BotTaskItem, BotTaskStatus } from '../../connection/bots'
import { ChevronRight, Circle, CircleCheck, CircleDotDashed, CircleMinus, CircleX, RowTodo } from '../components/icons'
import { useBotChecklistHidden } from './botChecklistSetting'

const TASK_ICON: Record<BotTaskStatus, typeof Circle> = {
  pending: Circle,
  in_progress: CircleDotDashed,
  completed: CircleCheck,
  failed: CircleX,
  blocked: CircleMinus,
  skipped: CircleMinus,
  cancelled: CircleX,
}

const TASK_LABEL: Record<BotTaskStatus, string> = {
  pending: 'To do',
  in_progress: 'In progress',
  completed: 'Done',
  failed: 'Failed',
  blocked: 'Blocked',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
}

/** Statuses that still need work; done, failed, skipped and cancelled tasks are finished. */
const OPEN_STATUSES: ReadonlySet<BotTaskStatus> = new Set(['pending', 'in_progress', 'blocked'])

/** A checklist split into what is still open and what is finished, each in its order. */
export function splitBotTasks(tasks: readonly BotTaskItem[] | undefined): { open: BotTaskItem[]; finished: BotTaskItem[] } {
  const list = tasks ?? []
  return { open: list.filter((task) => OPEN_STATUSES.has(task.status)), finished: list.filter((task) => !OPEN_STATUSES.has(task.status)) }
}

/** How many of a bot's tasks are still open. */
export function openBotTaskCount(tasks: readonly BotTaskItem[] | undefined): number {
  return splitBotTasks(tasks).open.length
}

function TaskRows({ tasks }: { tasks: readonly BotTaskItem[] }) {
  return (
    <ul className="bot-tasks-list">
      {tasks.map((task) => {
        const Icon = TASK_ICON[task.status] ?? Circle
        return (
          <li key={task.id} className={`bot-tasks-item is-${task.status}`}>
            <Icon size={16} aria-hidden />
            <span className="bot-tasks-item__body">
              <span className="m-sr-only">{TASK_LABEL[task.status]}: </span>
              <span className="bot-tasks-item__text">{task.text}</span>
              {task.note && <small className="bot-tasks-item__note">{task.note}</small>}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** The checklist pill above the composer: how many tasks are still open. Hidden when none are. */
export function BotTasksButton({ botId, tasks, onOpen }: {
  botId: string
  tasks: readonly BotTaskItem[] | undefined
  onOpen(): void
}) {
  const hidden = useBotChecklistHidden(botId)
  const open = openBotTaskCount(tasks)
  if (!open || hidden) return null
  const progress = `${open} open`
  return (
    <button
      type="button"
      className="bot-tasks-pill"
      data-wide={open > 99 || undefined}
      aria-label={`Checklist, ${progress}`}
      title={`Checklist · ${progress}`}
      onClick={onOpen}
    >
      <RowTodo size={15} aria-hidden />
      <span className="bot-tasks-pill__count">{open > 99 ? '99+' : open}</span>
    </button>
  )
}

/** A bot's checklist (the bot page's Checklist tab): open tasks first, finished ones folded under "Done". */
export function BotTasksList({ tasks }: { tasks: readonly BotTaskItem[] | undefined }) {
  const { open, finished } = splitBotTasks(tasks)
  if (!open.length && !finished.length) return <div className="bot-tasks-sheet"><p className="bot-about__empty">No tasks right now.</p></div>
  return (
    <div className="bot-tasks-sheet">
      <p className="bot-tasks-progress">{open.length ? `${open.length} open` : 'Nothing open.'}</p>
      {open.length > 0 && <TaskRows tasks={open} />}
      {finished.length > 0 && (
        <details className="bot-tasks-done">
          <summary><ChevronRight size={14} className="bot-tasks-done__chevron" aria-hidden />Done <span className="bot-tasks-done__count">{finished.length}</span></summary>
          <TaskRows tasks={finished} />
        </details>
      )}
    </div>
  )
}
