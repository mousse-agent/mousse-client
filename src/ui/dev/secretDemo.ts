// A demo thread where an agent asks for a secret, for the fake connection: its `secret_request` waits, and the fake
// computer offers phones the calls, so the card can be seen. ?signedIn&screen=thread:node-studio:t-secret
// (add &secretShots to let the card be screenshotted in a demo build: the screen is not marked secure then).
import type { ChatItem } from '../../connection/types'
import type { SecretAnswer, SecretReply, SecretRequestSupport, SecretRequestView, SecretRequestsApi, SecretTry } from '../../connection/secretRequests'

export const SECRET_THREAD_ID = 't-secret'

const REQUEST: Omit<SecretRequestView, 'threadId'> = {
  requestId: 'sr-demo-1',
  label: 'Resend API key',
  reason: 'To send the sign-up emails from the staging server, I need a Resend key with sending access.',
  link: 'https://resend.com/api-keys',
  format: 'starts with re_',
  name: 'RESEND_API_KEY',
  savedExists: true,
}

const SECOND: Omit<SecretRequestView, 'threadId'> = {
  requestId: 'sr-demo-2',
  label: 'Staging database URL',
  reason: 'To run the sign-up migration on staging, I need the database connection string with write access.',
  format: 'postgresql://postgres.…:…@…/postgres',
  name: 'STAGING_DATABASE_URL',
  savedExists: false,
}

export function secretThreadItems(base: number): ChatItem[] {
  const t = (minutes: number) => base - minutes * 60_000
  return [
    { id: 'sq-u1', role: 'user', kind: 'message', text: 'Send the sign-up emails from staging through Resend.', createdAt: t(3), status: 'done' },
    { id: 'sq-a1', role: 'assistant', kind: 'message', text: 'I need a Resend key for that. I’ve asked for it below; it stays out of the chat.', createdAt: t(2.5), status: 'done' },
    {
      id: 'sq-c1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(2.4),
      status: 'streaming',
      toolName: 'mcp__mousse__secret_request',
      tool: { name: 'Mcp', rawName: 'secret_request', server: 'mousse', title: 'secret_request', summary: '', details: [], input: { label: REQUEST.label, name: REQUEST.name } },
    },
    {
      id: 'sq-c2',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: t(2.3),
      status: 'streaming',
      toolName: 'mcp__mousse__secret_request',
      tool: { name: 'Mcp', rawName: 'secret_request', server: 'mousse', title: 'secret_request', summary: '', details: [], input: { label: SECOND.label, name: SECOND.name } },
    },
  ]
}

/** The fake computer's secret requests: one waits in the demo thread until it is answered. */
export class FakeSecretRequests implements SecretRequestsApi {
  private open = new Map<string, SecretRequestView>([
    [REQUEST.requestId, { ...REQUEST, threadId: SECRET_THREAD_ID }],
    [SECOND.requestId, { ...SECOND, threadId: SECRET_THREAD_ID }],
  ])
  /** The answers taken, by key, without values: for tests. */
  readonly taken = new Map<string, { requestId: string; kind: string }>()

  /** Keys pasted in a composer and shared, by key, with their names (never their values): for tests. */
  readonly kept = new Map<string, { threadId: string; name: string }>()

  /** `takesKeys`: whether this computer takes a key pasted in a thread (`secrets.share`). */
  constructor(private readonly onAnswered?: (threadId: string, requestId: string) => void, private readonly takesKeys: () => boolean = () => false) {}

  async support(): Promise<SecretRequestSupport> {
    return { offered: true, useSaved: true, share: this.takesKeys() }
  }

  async list(threadId: string): Promise<SecretRequestView[]> {
    return [...this.open.values()].filter((request) => request.threadId === threadId)
  }

  async send(answer: SecretAnswer, attempt: SecretTry): Promise<SecretReply> {
    if (answer.choice.kind === 'share') {
      if (!this.takesKeys()) return { ok: false, code: 'unknown_method' }
      const earlier = this.kept.get(attempt.key)
      if (earlier) return { ok: true, name: earlier.name }
      await new Promise((resolve) => setTimeout(resolve, 300))
      const { name } = answer.choice
      this.kept.set(attempt.key, { threadId: answer.threadId, name })
      return { ok: true, name }
    }
    const earlier = this.taken.get(attempt.key)
    if (earlier) return { ok: true, name: this.open.get(answer.requestId)?.name ?? REQUEST.name }
    const request = this.open.get(answer.requestId)
    if (!request) return { ok: false, code: 'not_found', message: 'This request is no longer waiting.' }
    await new Promise((resolve) => setTimeout(resolve, 600))
    this.taken.set(attempt.key, { requestId: answer.requestId, kind: answer.choice.kind })
    this.open.delete(answer.requestId)
    this.onAnswered?.(request.threadId, request.requestId)
    return answer.choice.kind === 'decline' ? { ok: true } : { ok: true, name: request.name }
  }
}
