// A bot's running work and background commands as the background rail's jobs (components/BackgroundRail.tsx), so a bot's
// chat shows them above its composer as a thread does: small chips, no Stop on them. A chip opens the bot's page on Now,
// where each piece of work has its Stop.
import type { BackgroundJob } from '../../connection/backgroundWork'
import type { BotChip, BotWatcherItem, BotWorkItem } from '../../connection/bots'
import { workDoing } from './BotPresenceSheet'

const startedMs = (at: string): number | undefined => {
  const ms = Date.parse(at)
  return Number.isFinite(ms) ? ms : undefined
}

/**
 * Work first (running, then queued, as on the bot's page), then background commands. `chip` is the bot's live activity,
 * for its running work while no chat turn shows it.
 */
export function botWorkJobs(work: readonly BotWorkItem[], watchers: readonly BotWatcherItem[], chip?: BotChip): BackgroundJob[] {
  const ordered = [...work.filter((item) => item.status !== 'queued'), ...work.filter((item) => item.status === 'queued')]
  const jobs: BackgroundJob[] = ordered.map((item) => {
    const running = item.status === 'running'
    const since = item.status === 'queued' ? undefined : startedMs(item.startedAt)
    const doing = workDoing(item, running ? chip : undefined)
    return {
      key: `work:${item.id}`,
      // Work that runs subagents shows as a subagent; work that waits for a time or an event, as a wake-up.
      kind: item.subagents?.length ? 'subagent' : item.wait ? 'wake' : 'monitor',
      kindWord: 'Work',
      title: item.title,
      detail: doing,
      working: running,
      // Work that does not run says what it does instead ("held", "queued", "waiting on you"), never "running".
      ...(running ? {} : { stateWord: doing }),
      ...(item.status === 'paused' && item.waitsFor === 'answer' ? { asks: true } : {}),
      ...(since !== undefined ? { since } : { waitsFor: doing }),
    }
  })
  for (const item of watchers) {
    const since = startedMs(item.startedAt)
    jobs.push({
      key: `watcher:${item.id}`,
      kind: 'command',
      title: item.title,
      command: item.command,
      ...(item.lastLine ? { latest: item.lastLine } : {}),
      ...(since !== undefined ? { since } : {}),
      working: true,
    })
  }
  return jobs
}
