// A demo thread with one of every timeline row the desktop shows, for the fake connection,
// screenshots and visual checks: ?signedIn&screen=thread:node-studio:t-showcase
// &requestFailed turns its rate-limited request into one the provider refused (a red error, with Report).
import { pendingQuestionsOf, toChatItem } from '../../connection/timelineItems'
import type { ChatItem, PendingQuestions } from '../../connection/types'

export const SHOWCASE_THREAD_ID = 't-showcase'
/** The showcase's finished subagents, by their thread: its subagent notice names them, the background list holds them. */
export const SHOWCASE_SUBAGENTS = { reviewer: 't-sc-reviewer', porter: 't-sc-porter' } as const

const PNG_DOT =
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA8CAIAAAAWtijjAAAAZElEQVR42u3QAQ0AAAgDoKc1jIHMZwFnAjYSkK7hEQWCBAkSJEiQIEEIEiRIkCBBggQhSJAgQYIECRKEIEGCBAkSJEiQIAQJEiRIkCBBghAkSJAgQYIECUKQIEGCBAkSJEgQtwX1thks7rXe/gAAAABJRU5ErkJggg=='

export function showcaseItems(base: number): ChatItem[] {
  const t = (minutes: number) => base - minutes * 60_000
  return [
    {
      id: 's-u1',
      role: 'user',
      kind: 'message',
      text: 'The relay drops reconnects after a laptop sleeps. Find out why and fix it.',
      createdAt: t(42),
      status: 'done',
      images: [{ name: 'trace.png', mimeType: 'image/png', data: PNG_DOT }],
      files: [{ name: 'relay.log' }],
      references: [{ kind: 'file', title: 'relay.ts', path: 'src/net/relay.ts' }, { kind: 'thread', title: 'Relay reconnect backoff' }],
    },
    { id: 's-th1', role: 'assistant', kind: 'thinking', text: '**Tracing the reconnect path**\n\nThe log shows `ECONNRESET` right after resume, then no retry.', createdAt: t(41.8), status: 'done' },
    {
      id: 's-gr1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(41.6),
      status: 'done',
      toolName: 'Grep',
      tool: { name: 'Grep', title: 'Grep', summary: '', details: [], input: { pattern: 'reconnect' }, output: 'src/net/relay.ts\nsrc/net/session.ts\ntests/net/link.test.ts' },
    },
    {
      id: 's-rd1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(41.5),
      status: 'done',
      toolName: 'Read',
      tool: { name: 'Read', title: 'Read', summary: '', details: [], input: { file_path: '/home/ada/code/mousse/src/net/relay.ts' } },
    },
    {
      id: 's-bs1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(41.2),
      status: 'done',
      toolName: 'Bash',
      tool: { name: 'Bash', title: 'Run', summary: '', details: [], input: { command: 'npm test -- tests/net/link.test.ts' }, output: { stdout: ' ✓ link (12 tests)\n × reconnects after sleep\n\nTests  1 failed | 11 passed', exitCode: 1, durationMs: 2400 } },
    },
    {
      id: 's-ed1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(40),
      status: 'done',
      toolName: 'Edit',
      tool: {
        name: 'Edit',
        title: 'Edit',
        summary: '',
        details: [],
        input: {
          file_path: '/home/ada/code/mousse/src/net/relay.ts',
          old_string: 'function onClose(code: number) {\n  if (code === 1000) return\n  schedule(delay)\n}',
          new_string: 'function onClose(code: number) {\n  if (code === 1000 && !resumed) return\n  // A sleeping laptop closes sockets with 1006; retry from the first step.\n  schedule(resumed ? 0 : delay)\n}',
        },
      },
    },
    {
      id: 's-wr1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(39.5),
      status: 'done',
      toolName: 'Write',
      tool: { name: 'Write', title: 'Write', summary: '', details: [], input: { file_path: '/home/ada/code/mousse/tests/net/resume.test.ts', content: "import { it } from 'vitest'\n\nit('reconnects after resume', async () => {\n  // …\n})\n" } },
    },
    // Mousse's own tools, and a message steered into the running reply.
    { id: 's-ms1', role: 'tool', kind: 'tool', text: '', createdAt: t(39.4), status: 'done', toolName: 'mcp__mousse__web_search', tool: { name: 'Mcp', rawName: 'web_search', server: 'mousse', title: 'web_search', summary: '', details: [], input: { query: 'websocket 1006 after sleep' }, output: 'Title: CloseEvent codes\nURL: https://developer.mozilla.org/docs/Web/API/CloseEvent/code\nTitle: Reconnect after sleep\nURL: https://www.example.com/reconnect' } },
    { id: 's-ms2', role: 'tool', kind: 'tool', text: '', createdAt: t(39.3), status: 'done', toolName: 'mcp__mousse__thread_create', tool: { name: 'Mcp', rawName: 'thread_create', server: 'mousse', title: 'thread_create', summary: '', details: [], input: { kind: 'subagent', title: 'Resume test reviewer', message: 'Review the resume test.' } } },
    { id: 's-st1', role: 'user', kind: 'message', text: 'Keep the session when you reset the backoff.', createdAt: t(39.2), status: 'done', steered: true },
    { id: 's-ms4', role: 'tool', kind: 'tool', text: '', createdAt: t(39.15), status: 'done', toolName: 'mcp__mousse__secret_list', tool: { name: 'Mcp', rawName: 'secret_list', server: 'mousse', title: 'secret_list', summary: '', details: [], input: {} } },
    { id: 's-ms5', role: 'tool', kind: 'tool', text: '', createdAt: t(39.12), status: 'done', toolName: 'mcp__mousse__secret_read', tool: { name: 'Mcp', rawName: 'secret_read', server: 'mousse', title: 'secret_read', summary: '', details: [], input: { name: 'RELAY_TOKEN', shareWithThreadId: 't-relay' } } },
    { id: 's-ms3', role: 'tool', kind: 'tool', text: '', createdAt: t(39.1), status: 'done', toolName: 'mcp__mousse__task_update', tool: { name: 'Mcp', rawName: 'task_update', server: 'mousse', title: 'task_update', summary: '', details: [], input: { title: 'Fix the close handler', status: 'done' } } },
    // What three subagents sent back: one on Codex here, one on Claude Code on another computer, and one the computer no
    // longer lists, so it keeps the robot (fakeBackground.ts lists the first two).
    {
      id: 's-nr',
      role: 'user',
      kind: 'message',
      text:
        '<mousse_notice kind="subagent_result" ref="delegation:d-sc-reviewer">\nSubagent "Resume test reviewer" finished its task.\n<quoted from="subagent result">\nThe resume test covers the 1006 close. It never checks that the backoff resets.\n</quoted>\n</mousse_notice>\n' +
        '<mousse_notice kind="subagent_result" ref="delegation:d-sc-porter">\nSubagent "Close handler porter" failed.\n<quoted from="subagent result">\nThe Windows build has no close handler to port.\n</quoted>\n</mousse_notice>\n' +
        '<mousse_notice kind="subagent_result" ref="delegation:d-sc-docs">\nSubagent "Docs checker" finished its task.\n<quoted from="subagent result">\nThe reconnect docs match.\n</quoted>\n</mousse_notice>',
      createdAt: t(38.8),
      status: 'done',
      notice: {
        subagent: [
          { delegationId: 'delegation:d-sc-reviewer', childThreadId: SHOWCASE_SUBAGENTS.reviewer, title: 'Resume test reviewer', runStatus: 'completed', fullyShown: false },
          { delegationId: 'delegation:d-sc-porter', childThreadId: SHOWCASE_SUBAGENTS.porter, title: 'Close handler porter', runStatus: 'failed', fullyShown: true },
          { delegationId: 'delegation:d-sc-docs', childThreadId: 't-sc-docs', title: 'Docs checker', runStatus: 'completed', fullyShown: true },
        ],
      },
    },
    // A hold the agent kept while it waited for CI: the bar above the message box showed it while it ran.
    {
      id: 's-nw',
      role: 'user',
      kind: 'message',
      text: '<mousse_notice kind="work_wait">Wait for checks to finish</mousse_notice>',
      createdAt: t(38.6),
      status: 'done',
      notice: { subagent: [{ delegationId: 'hold-ci', childThreadId: 't-showcase', title: 'Wait for checks to finish', runStatus: 'monitor', fullyShown: true, event: 'monitor', monitor: { kind: 'keep_working', lines: [], end: { reason: 'stopped' } } }] },
    },
    {
      id: 's-a1',
      role: 'assistant',
      kind: 'message',
      text:
        'Found it. After a sleep the socket closes with **1006**, but `onClose` treated a clean close as final and never reset the backoff.\n\n' +
        '| Close code | Before | After |\n|:--|:--|:--|\n| 1000 | stop | stop unless resumed |\n| 1006 | wait 30s | retry now |\n\n' +
        '| Option | What it does | Risk | Effort |\n| --- | --- | --- | --- |\n| Jitter on the backoff | Spreads reconnects over about 20% so clients stop retrying together | Low: tests need an injectable clock | Small |\n| Status pill | Shows Reconnecting… after one second in the top bar | Could flicker on a flaky network | Medium |\n\n' +
        '```ts\nschedule(resumed ? 0 : delay) // a long line that wraps on a phone instead of scrolling sideways by default\n```\n\n' +
        '## Where it lives\n\nThe log on Windows is at C:\\Users\\ada\\.mousse\\relay.log, and the pattern /^a\\/b/ keeps its slash.\n\n' +
        '> Sleep closes sockets with 1006, never 1000.\n\n' +
        '1. Close handler\n   - resets the backoff\n   - keeps the session\n2. Tests\n\n' +
        '- [x] Reproduce with a test\n- [x] Fix the close handler\n- [ ] Ship it\n\nSee [the WebSocket close codes](https://developer.mozilla.org/docs/Web/API/CloseEvent/code).',
      createdAt: t(38),
      status: 'done',
      meta: { modelName: 'claude-opus', totalResponseTimeMs: 238_000, tokensUsed: 18_420, tokensPerSecond: 61.3 },
    },
    { id: 's-u2', role: 'user', kind: 'message', text: 'Plan the follow-up: backoff jitter and a status pill.\n\nSome context from the last incident:\n- the relay saw 4,000 reconnects in the first second after the office Wi-Fi came back\n- every client retried at exactly 500 ms, then 1 s, then 2 s\n- the status bar said Connected the whole time\n\nWhat I want:\n1. Jitter of about 20% on every step of the backoff, with the clock injectable so tests stay stable.\n2. A small Reconnecting… pill in the top bar that appears after one second and never blocks typing.\n3. A note in the docs about which close codes mean what.\n\nKeep the plan short; I will review it on my phone.', createdAt: t(30), status: 'done' },
    { id: 's-ho', role: 'system', kind: 'handoff', text: '', createdAt: t(29.9), status: 'done', handoff: { from: 'openai / gpt-5', to: 'anthropic / claude-opus' } },
    {
      id: 's-td',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(29.8),
      status: 'done',
      toolName: 'TodoWrite',
      tool: {
        name: 'TodoWrite',
        title: 'Todo',
        summary: '',
        details: [],
        input: {
          todos: [
            { content: 'Add jitter to the backoff', status: 'completed' },
            { content: 'Show a reconnecting pill', status: 'in_progress' },
            { content: 'Document the close codes', status: 'pending' },
          ],
        },
      },
    },
    {
      id: 's-tk',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(29.5),
      status: 'done',
      toolName: 'Task',
      tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: 'Survey reconnect UX in other apps', subagent_type: 'researcher', prompt: 'Look at how chat apps show reconnecting.' }, output: [{ type: 'text', text: '## Findings\n\nMost apps show a small **Reconnecting…** pill and retry silently.\n\n- Slack: a banner after 10 s\n- Discord: a pill at the top' }, { type: 'text', text: 'agentId: a1b2 (for resuming)' }] },
    },
    {
      id: 's-tk2',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(29.45),
      status: 'error',
      toolName: 'Task',
      tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: 'Measure reconnect time on Android', subagent_type: 'general-purpose' }, output: 'No Android device is attached to this computer.' },
    },
    { id: 's-tk:1', role: 'tool', kind: 'tool', text: '', createdAt: t(29.4), status: 'done', toolName: 'WebSearch', tool: { name: 'WebSearch', title: '', summary: '', details: [], input: { query: 'reconnecting indicator chat app' }, output: { results: [{ title: 'Slack connection status' }, { title: 'Discord reconnect banner' }] } } },
    { id: 's-tk:2', role: 'tool', kind: 'tool', text: '', createdAt: t(29.3), status: 'done', toolName: 'Read', tool: { name: 'Read', title: '', summary: '', details: [], input: { file_path: 'notes/ux.md' } } },
    {
      id: 's-mcp',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(29.2),
      status: 'done',
      toolName: 'Mcp',
      tool: { name: 'Mcp', rawName: 'list_issues', server: 'github', title: 'list_issues', summary: '', details: [], input: { repo: 'mousse', query: 'reconnect' }, output: [{ type: 'text', text: '[{"number":112,"title":"Relay drops after sleep"}]' }] },
    },
    { id: 's-wn', role: 'system', kind: 'warning', text: 'The context is 82% full. Older tool results may be summarized.', createdAt: t(29.1), status: 'done' },
    { id: 's-cc', role: 'system', kind: 'compaction', text: 'Summarized 41 earlier messages.', createdAt: t(29), status: 'done' },
    {
      id: 's-pl',
      role: 'assistant',
      kind: 'plan',
      text: '',
      createdAt: t(28),
      status: 'done',
      plan: {
        title: 'Backoff jitter and a reconnecting pill',
        markdown: '## Goal\nReconnects feel instant after sleep and never stampede the relay.\n\n## Steps\n1. Add ±20% jitter to `schedule()`.\n2. Show a **Reconnecting…** pill in the top bar.\n3. Cover both with tests.\n\n## Risks\n- Jitter makes tests flaky unless the clock is injected.',
      },
    },
    {
      id: 's-ap1',
      role: 'assistant',
      kind: 'message',
      text: 'Here is the backoff curve to try out.\n\nThe logo for scale:',
      createdAt: t(27.5),
      status: 'done',
      parts: [
        { type: 'text', text: 'Here is the backoff curve to try out.' },
        {
          type: 'applet',
          applet: {
            appletId: 'applet_backoff',
            revisionId: 'rev_1',
            title: 'Backoff curve',
            description: 'Drag the jitter to see each retry delay.',
            source: {
              schemaVersion: 1,
              title: 'Backoff curve',
              description: 'Drag the jitter to see each retry delay.',
              html: "<label>Jitter <input id='j' type='range' min='0' max='50' value='20'> <output id='o'></output></label><div id='b'></div><ol id='l'></ol>",
              css: 'main,body{padding:12px;font:14px system-ui;color:var(--text-primary)}input{width:100%}#b{display:flex;gap:8px;margin:8px 0}li{margin:4px 0}',
              js: "const j=document.getElementById('j'),o=document.getElementById('o'),l=document.getElementById('l');function u(){o.textContent=j.value+'%';l.innerHTML='';for(let i=0;i<5;i++){const b=500*2**i;const li=document.createElement('li');li.textContent=Math.round(b*(1-j.value/100))+'–'+Math.round(b*(1+j.value/100))+' ms';l.appendChild(li)}window.mousseApplet.resize(document.body.scrollHeight)}j.addEventListener('input',u);for(const [icon,label,next] of [['minus','Less jitter',v=>v-10],['plus','More jitter',v=>v+10],['undo','Reset',()=>20]]){const b=document.createElement('button');b.className='icon-btn';b.setAttribute('aria-label',label);b.appendChild(window.mousseApplet.icon(icon));b.addEventListener('click',()=>{j.value=next(Number(j.value));u()});document.getElementById('b').appendChild(b)}u();",
              stateVersion: 1,
            },
          },
        },
        { type: 'text', text: `The logo for scale:\n\n![Mousse logo](${typeof location === 'undefined' ? 'https://mousse.work' : location.origin}/mousse-logo.svg)` },
      ],
    },
    {
      id: 's-a2',
      role: 'assistant',
      kind: 'message',
      text: 'The relay refused the request.',
      createdAt: t(27),
      status: 'error',
      error: typeof location !== 'undefined' && new URLSearchParams(location.search).has('requestFailed')
        ? { message: 'The provider answered 529 Overloaded while starting the agent in /Users/alex/code/mousse. Reference: 1ecec6b5-0d1f', code: 'provider_overloaded' }
        : { message: '429 rate_limit_error: Number of request tokens has exceeded your per-minute rate limit. Reference: 1ecec6b5-0d1f', code: 'provider_rate_limited' },
    },
    { id: 's-u3', role: 'user', kind: 'message', text: 'Also write the docs note.', createdAt: t(20), status: 'done' },
    { id: 's-n3', role: 'assistant', kind: 'message', text: 'Checking how the docs are built first.', createdAt: t(19.8), status: 'done' },
    {
      id: 's-bs3',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(19.6),
      status: 'done',
      toolName: 'Bash',
      tool: { name: 'Bash', title: 'Bash', summary: '', details: [], input: { command: 'npm run docs:build' } },
    },
    { id: 's-end3', role: 'system', kind: 'message', text: 'Turn stopped.', createdAt: t(19), status: 'done', turnEnd: { cause: 'user' } },
  ]
}

export function showcaseQuestions(): PendingQuestions[] {
  return [
    {
      requestId: 'showcase-q1',
      questions: [
        { id: 'pill', prompt: 'Where should the reconnecting pill go?', options: [{ id: 'top', label: 'Top bar' }, { id: 'composer', label: 'Above the composer' }] },
        { id: 'tests', prompt: 'Which tests should run before merging?', allowMultiple: true, options: [{ id: 'unit', label: 'Unit' }, { id: 'link', label: 'Link' }, { id: 'e2e', label: 'End to end' }] },
      ],
    },
    { requestId: 'showcase-page', wait: false, questions: [{ id: 'step', prompt: 'Type the 6-digit code on example.com', options: [{ id: 'done', label: 'Done' }], browser: { tabId: 'tab-1' } }] },
    { requestId: 'showcase-flow', wait: false, questions: [{ id: 'step', prompt: 'Workflow “Monthly invoices” wants to open example.com in the browser (step open).', options: [{ id: 'allow', label: 'Allow' }, { id: 'refuse', label: 'Refuse' }], workflow: 'allow' }] },
    { requestId: 'showcase-q2', questions: [{ id: 'approval', prompt: 'Run a command on the computer?\nnpm run release -- --tag next', options: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }] }] },
  ]
}

/** A thread with a turn still running, for the live states: ?signedIn&screen=thread:node-studio:t-showcase-live */
export const SHOWCASE_LIVE_THREAD_ID = 't-showcase-live'

export function showcaseLiveItems(base: number): ChatItem[] {
  const t = (seconds: number) => base - seconds * 1000
  const call = (id: string, at: number, name: string, input: Record<string, unknown>, extra: Partial<ChatItem> = {}): ChatItem => ({
    id,
    role: 'tool',
    kind: 'tool',
    text: '',
    createdAt: t(at),
    status: 'done',
    toolName: name,
    tool: { name, title: name, summary: '', details: [], input },
    ...extra,
  })
  return [
    { id: 'l-u1', role: 'user', kind: 'message', text: 'Run the link tests and fix what fails.', createdAt: t(40), status: 'done' },
    { id: 'l-th1', role: 'assistant', kind: 'thinking', text: '**Finding the tests**\n\nThe link tests live under tests/net.', createdAt: t(38), status: 'done' },
    call('l-gl', 36, 'Glob', { pattern: 'tests/net/*.test.ts' }, { tool: { name: 'Glob', title: 'Glob', summary: '', details: [], input: { pattern: 'tests/net/*.test.ts' }, output: 'tests/net/link.test.ts\ntests/net/resume.test.ts' } }),
    call('l-rd', 34, 'Read', { file_path: 'tests/net/link.test.ts' }),
    { id: 'l-n1', role: 'assistant', kind: 'message', text: 'Both test files are small. Running them now.', createdAt: t(30), status: 'done' },
    call('l-tk', 25, 'Task', { description: 'Check the relay logs for 1006 closes', subagent_type: 'Explore' }, { status: 'streaming' }),
    call('l-tk2', 24, 'Task', {}, { status: 'streaming' }),
    { id: 'l-th2', role: 'assistant', kind: 'thinking', text: '**Running the suite**\n\nThe resume test needs the fake clock, so run the whole net folder.', createdAt: t(21), status: 'done' },
    call('l-bs', 20, 'Bash', { command: 'npm test -- tests/net' }, { status: 'streaming', tool: { name: 'Bash', title: 'Bash', summary: '', details: [], input: { command: 'npm test -- tests/net' }, output: { stdout: ' ✓ link (12 tests)\n ✓ resume (3 tests)\n' } } }),
  ]
}

/**
 * A turn that waits for the person to allow a long command, as Claude Code asks under Full access:
 * ?signedIn&screen=thread:node-studio:t-showcase-approval. The request and its answer are read from what the computer
 * sends, so the card and the answered row are the real ones.
 */
export const SHOWCASE_APPROVAL_THREAD_ID = 't-showcase-approval'

const APPROVAL_REASON = 'Claude Code asks even in Full access: its own safety check.'
const APPROVAL_COMMAND = [
  'B=/tmp/demo-proof; SHA=$(git rev-parse HEAD); P=https://github.com/example/app/pull/42',
  '(node $B/scene.cjs $PWD after 9482 > $B/after.log 2>&1) & (STEER=1 node $B/scene.cjs $PWD steer 9483 > $B/steer.log 2>&1) & wait',
  'rg "LINE|FAILED|LIMIT|still|marker|exited|did not" --no-filename $B/after.log $B/steer.log | cut -c1-800',
  '[ "$(rg --no-filename -c \'Fix what it found\' $B/after.log $B/steer.log | paste -sd+ | bc)" = 2 ] || { echo "PROOF FAILED, not publishing"; exit 1; }',
  'for s in after steer; do python3 $B/gif.py $B/$s & done; wait',
  'gh pr comment "$P" --body-file $B/report.md',
].join('\n')
const APPROVAL_PROMPT = `${APPROVAL_REASON}\nAllow Claude Code to run a command (Bash)?\n${JSON.stringify({ command: APPROVAL_COMMAND, description: 'Record the proof and post it', timeout: 600000 })}`

export function showcaseApprovalItems(base: number): ChatItem[] {
  const t = (seconds: number) => base - seconds * 1000
  const bash = (id: string, at: number, command: string, status: ChatItem['status']): ChatItem => ({
    id, role: 'tool', kind: 'tool', text: '', createdAt: t(at), status, toolName: 'Bash',
    tool: { name: 'Bash', title: 'Bash', summary: '', details: [], input: { command }, ...(status === 'done' ? { output: 'ok' } : {}) },
  })
  return [
    { id: 'ap-u1', role: 'user', kind: 'message', text: 'Check both changes together, then post the proof.', createdAt: t(385), status: 'done' },
    bash('ap-b1', 300, 'npm test', 'done'),
    { id: 'ap-n1', role: 'assistant', kind: 'message', text: 'All 930 tests pass with both changes together. Next is the real-app proof on this commit, plus the PR update.', createdAt: t(60), status: 'done' },
    bash('ap-b2', 20, APPROVAL_COMMAND, 'streaming'),
  ]
}

export function showcaseApprovalQuestions(): PendingQuestions[] {
  return pendingQuestionsOf([{
    requestId: 'showcase-ap1',
    questions: [{ id: 'permission', prompt: APPROVAL_PROMPT, options: [{ id: 'allow', label: 'Allow once', decision: 'allow', scope: 'once' }, { id: 'reject', label: 'Reject', decision: 'reject' }] }],
    approval: { reason: APPROVAL_REASON, answerPath: 'live' },
  }], SHOWCASE_APPROVAL_THREAD_ID) ?? []
}

/** The row the computer writes once a request is answered (`describeQuestionAnswers`), read as from a real one. */
export function answeredItem(id: string, pending: PendingQuestions, answers: Record<string, string | string[]>): ChatItem | undefined {
  const questionAnswers = pending.questions.map((question) => {
    const values = [answers[question.id] ?? []].flat()
    const labels = new Map(question.options.map((option) => [option.id, option.label]))
    const typed = values.filter((value) => !labels.has(value))
    return { prompt: question.prompt, chosen: values.flatMap((value) => labels.get(value) ?? []), ...(typed.length ? { reply: typed.join('\n') } : {}) }
  })
  const content = questionAnswers.map((answer) => `Q: ${answer.prompt}\nA: ${[...answer.chosen, answer.reply].filter(Boolean).join(', ') || '(no answer)'}`).join('\n\n')
  return toChatItem({ id, role: 'user', content, timestamp: new Date().toISOString(), questionAnswers })
}
