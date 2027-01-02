// A demo thread other threads' agents write to, for the fake connection: messages that started a turn, some that joined
// a reply, and many that wait, among the person's own. For checking that they stay small:
// ?signedIn&screen=thread:node-studio:t-agents
import { withoutAnswerTags } from '../../connection/mousseNotices'
import type { ChatItem, QueuedMessage } from '../../connection/types'

export const AGENT_THREAD_ID = 't-agents'

const CHANGELOG = { threadId: 't-changelog', title: 'Changelog writer' }
const DESIGN = { threadId: 't-design', title: 'Design review' }

/** A message that carries two helpers' whole answers, as Mousse adds them between tags for the agent. */
const WITH_ANSWERS = [
  'Read what the other two say about the page’s header, then tell me which one you agree with and why.',
  ...[
    ['Layout helper', 'Keep the header at 56 px and put the version on the left.\n\n- It stays on one line on every phone.\n- The date fits under it.'],
    ['Wording helper', 'Drop the date. Nobody reads it, and the version says enough.'],
  ].map(([name, answer]) => `<mousse_notice kind="subagent_result" ref="delegation:${name}">\nThe last answer of "${name}", word for word.\n\n<quoted from="${name}">\n${answer}\n</quoted>\n</mousse_notice>`),
].join('\n\n')

export function agentThreadItems(base: number): ChatItem[] {
  const t = (minutes: number) => base - minutes * 60_000
  const user = (id: string, at: number, text: string, extra: Partial<ChatItem> = {}): ChatItem => ({ id, role: 'user', kind: 'message', text, createdAt: t(at), status: 'done', ...extra })
  const reply = (id: string, at: number, text: string): ChatItem => ({ id, role: 'assistant', kind: 'message', text, createdAt: t(at), status: 'done' })
  return [
    user('g-u1', 40, 'Build the release notes page for this version.'),
    reply('g-a1', 38, 'Done. The release notes page builds and every link on it opens.'),
    user('g-u2', 30, '**Update the changelog** section on the page with these three lines, in this order:\n\n1. Exports keep their column order when a filter is on.\n2. Search answers in under 100 ms on large projects.\n3. `Ctrl+Shift+K` clears the current selection.\n\nKeep each one on a single line and link the first to its issue. The wording is final, so please do not shorten it.', { agent: CHANGELOG, files: [{ name: 'header.png', path: '/files/header.png' }] }),
    reply('g-a2', 29, 'Added three lines to the changelog: the export fix, the faster search and the new shortcut.'),
    user('g-u4', 20, withoutAnswerTags(WITH_ANSWERS), { agent: DESIGN }),
    reply('g-a4', 19, 'I agree with the layout helper: the version on the left, and the date under it for anyone who looks for it.'),
    user('g-u3', 10, 'Which tests cover this?'),
    user('g-s1', 9.8, 'The second line now says 80 ms. Please update the page and check the anchors.', { agent: CHANGELOG, steered: true }),
    user('g-s2', 9.6, 'The header needs four more pixels above the icon on narrow windows.', { agent: DESIGN, steered: true }),
    user('g-s3', 9.4, 'The third line belongs under Shortcuts, not under Fixes.', { agent: CHANGELOG, steered: true }),
    reply('g-a3', 9, 'The export tests and the search tests cover it. Both pass.'),
  ]
}

export function agentThreadQueue(base: number): QueuedMessage[] {
  const waiting = (id: string, content: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, content, enqueuedAt: base - 60_000, intent: 'normal', state: 'pending', ...extra })
  const words = ['The export note now links to its issue.', 'Use the short name of the shortcut in the title.', 'The search figure is measured on the large sample project.', 'The old anchors are still linked from two help pages, so keep them until those pages change.', 'Leave the date out of the header.', 'The table needs a caption.', 'All three lines are final now.']
  return [
    waiting('g-q1', 'Then add a short summary at the top of the page.'),
    ...words.map((text, index) => waiting(`g-w${index}`, text, { agent: index % 2 ? DESIGN : CHANGELOG, agentWords: text })),
    waiting('g-q2', 'And send me the link when it is done.'),
  ]
}
