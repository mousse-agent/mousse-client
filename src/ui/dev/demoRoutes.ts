import type { Route, ThreadPanelView } from '../state/router'
import { isBotPageTab } from '../bots/BotPage'

const SETTINGS_PAGES = new Set<string | undefined>(['account', 'devices', 'voice', 'models', 'about'])
const isSettingsPage = (page: string | undefined): boolean => SETTINGS_PAGES.has(page)
const PANELS = new Set(['choose', 'browser', 'terminal', 'files', 'changes', 'pullRequest', 'sideChats', 'actions'])

/**
 * Dev-only deep links for the fake connection, used for screenshots:
 *   ?signedIn&screen=thread:node-studio:t-redesign
 *   &stepsDemo  (a message sent there is worked on for some seconds: a thought, fast commands, a retry, a wait for a build)
 *   &sendMs=3000  (the computer takes that long to take a thread's message, to see it on its way)
 *   ?signedIn&screen=new:node-studio
 *   &manyProjects  (each computer has 14 projects, for a long Project sheet)
 *   ?signedIn&manyThreads  (Studio Mac has 300 more threads; "Weekly report" and "Dev server" can't be archived yet)
 *   &access=read  (Studio Mac lets this phone only read; &access=off: nothing)
 *   ?signedIn&screen=settings
 *   ?signedIn&screen=settings:voice  (a page of Settings: account, devices, voice, about; settings:voice:node-studio is one
 *     computer's voice, settings:models:node-studio:dictation or :readAloud its models)
 *   &speechSet  (the computers have listened and spoken before: models on them, a voice picked)
 *   &voiceDemo  (voice chat over a made-up microphone, with buttons for what goes wrong: voiceDemo.ts)
 *   ?signedIn&usageDemo&screen=usage  (Usage limits, over made-up accounts on several computers: fakeUsageLimits.ts)
 *   ?signedIn&botComputers  (the Bots tab over computers of each kind: fakeBotComputers.ts; &offlineAfterMs=3000 shuts the Mac)
 *   ?signedIn&screen=reports  (Settings › About › Your reports; fakePlus.ts's &reports and &revoke switches pick the answers)
 *   ?signedIn&screen=speed:node-studio  (Settings › a computer's Connection and speed, over made-up data)
 *   ?signedIn&screen=bot:node-studio:bot-inbox
 *   &reminderDemo  (its chat ends with replies that set and changed reminders; =80 puts that many more above them)
 *   &stepsDemo  (its chat ends with replies that show their steps, settings it changed and a finished command; =80 as above)
 *   &picturesDemo  (its chat ends with pictures from the web and cards of the bot's own HTML; =40 as above)
 *   &botSendMs=3000  (the computer takes that long to answer a message to a bot, to see it on its way)
 *   &botSendDownMs=75000  (for that long after the first message to a bot the computer can't be reached, to see Not sent and Retry)
 *   &offlineAfterMs=8000  (Studio Mac goes offline that long after the start: the phone says so once its quiet tries end)
 *   &lostBotAnswers  (the computer keeps each message to a bot, but the answer to its send never comes back)
 *   ?signedIn&screen=bot:node-studio:bot-release:now  (a tab of the bot's page: now, checklist, models, settings)
 *   ?signedIn&screen=pullRequest:node-studio:t-redesign  (the thread's pull request, fakeGitHub.ts; &prReady: it can merge,
 *     &prBig: hundreds of files, dozens of checks and a long talk; its bell's Tell me has a comment come 8 s later;
 *     its menu, and t-icons as a thread without one, list the project's open ones; &prOlder: a computer without both,
 *     &prFails=signedOut: it can't read GitHub, or noCli, noRepository, limit, noAnswer)
 *   &uploadMs=4000  (a message’s pictures and files take that long to go up, to see the upload’s progress)
 *   &prepareMs=3000  (the phone reads them that long before they go up, as it does a large video)
 *   &startMs=8000  (a new thread's first turn takes that long to set up on the computer, as making a worktree does)
 *   &steerReadMs=8000  (a steered message waits that long before the running reply reads it, as while a command runs)
 *   &steerWaitsFor=npm+test  (with it, a waiting steer says it waits for that command, and Send now ends the wait)
 *   &tickMs=600  (a reply writes its next words that often, 60 by default, so one can be watched for longer)
 *   &tickWords=12  (it gets that many words each time, one by default: &tickMs=900&tickWords=12 is an agent that writes in
 *     pieces, &tickMs=900&tickWords=400 one that writes pages at once)
 *   &workMs=3000  (what the redesign thread runs in the background changes that often, then ends, and more starts)
 *   &longReply=6  (a message sent is answered with a reply of that many long parts, to measure one as it grows)
 *   &latencyMs=600  (each call to the computer takes that long; 250 by default)
 *   ?signedIn&screen=terminal:node-studio:t-redesign  (any panel of the thread's page: terminal, files, choose, …)
 *   ?signedIn&screen=browser:node-studio:t-redesign&browserControl  (the thread's Browser screen, which this phone may use;
 *     &browserAsks: the agent needs a person, &browserTabs: shared pages with Show, New and Close,
 *     &browserDrop=8000: the view's stream is lost a few seconds in and comes back after that long)
 *   ?plus  (the first screen signs in with a fake Mousse Plus; see fakePlus.ts for its other switches)
 *   ?signedIn&plusLinked&screen=settings  (Settings with the Mousse Plus account card)
 */
export function demoRoutesFromQuery(search: string): Route[] | undefined {
  const screen = new URLSearchParams(search).get('screen')
  if (!screen) return undefined
  const [name, nodeId, threadId, tab] = screen.split(':')
  const root: Route = { name: 'home' }
  if (name === 'settings') return [root, { name }, ...(isSettingsPage(nodeId) ? [{ name, page: nodeId, ...(threadId ? { nodeId: threadId } : {}), ...(tab === 'dictation' || tab === 'readAloud' ? { kind: tab } : {}) } as Route] : [])]
  if (name === 'usage') return [root, { name }]
  if (name === 'reports') return [root, { name: 'settings' }, { name: 'reports' }]
  if (name === 'speed' && nodeId) return [root, { name: 'settings' }, { name: 'speed', nodeId, computerName: 'Studio Mac' }]
  if (name === 'new') return [root, { name: 'new', ...(nodeId ? { nodeId } : {}) }]
  if (name === 'thread' && nodeId && threadId) return [root, { name: 'thread', nodeId, threadId }]
  // A bot's browser opens over its chat, so Back to chat goes to the chat.
  if (name === 'bot' && nodeId && threadId && tab === 'browser') return [root, { name: 'bot', nodeId, botId: threadId }, { name: 'bot', nodeId, botId: threadId, panel: 'browser' }]
  if (name === 'bot' && nodeId && threadId) return [root, { name: 'bot', nodeId, botId: threadId, ...(isBotPageTab(tab) ? { panel: tab } : {}) }]
  if (name && PANELS.has(name) && nodeId && threadId) return [root, { name: 'thread', nodeId, threadId }, { name: 'thread', nodeId, threadId, panel: name as ThreadPanelView }]
  return undefined
}
