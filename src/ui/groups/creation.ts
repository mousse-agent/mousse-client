export type GroupDestination = 'hosted' | { serverHandle: string }
export type GroupCreateRequest = {
  opId: string
  target: GroupDestination
  name: string
  displayName: string
  projectId?: string
  agentIds?: string[]
}

export type ServerCandidate = {
  candidateId: string
  host: string
  fingerprint: string
  trust: 'verified' | 'unverified' | 'mismatch'
  capabilities: string[]
}

export type CreationResult =
  | { state: 'created'; groupId: string; channelId?: string }
  | { state: 'pending' | 'retry' }
  | { state: 'failed'; errorCode?: string }

type Operation = { operationId: string }
type Prepared = { state: 'ready' } | { state: 'sign_in' } | { state: 'failed'; errorCode?: string }
type Method<I, O> = (input: I) => Promise<O>

export interface GroupCreationAdapter {
  displayName: string
  protectInput(value: string): string
  'groups.prepare': Method<{ draftId: string; target: 'hosted' }, Prepared>
  'groups.connect': Method<{ intent: 'create'; locator: 'server_link'; codeHandle: string }, ServerCandidate>
  'groups.confirm': Method<Operation & (
    | { decision: 'connect'; candidateId: string }
    | { decision: 'sign_in'; codeHandle?: string }
    | { decision: 'add_agents' }
  ), Prepared & { serverHandle?: string }>
  'groups.cancel': Method<Operation, { state: 'cancelled' }>
  'groups.create': Method<GroupCreateRequest, CreationResult>
  'groups.status': Method<Operation, CreationResult>
}

export type CreationMethod = Extract<keyof GroupCreationAdapter, `groups.${string}`>
export type CreationOptions = {
  projects?: { id: string; name: string }[]
  agents?: { id: string; name: string; available: boolean }[]
}

// Only IDs from the phone's own profile belong here. A paired computer is not a source of choices.
export type CreationSession = CreationOptions & {
  port: GroupCreationAdapter
  clearInput?(): void
  pending?: { request: GroupCreateRequest; host?: string }
}

export function trusted(candidate: ServerCandidate) {
  return candidate.trust === 'verified' && !!candidate.candidateId?.trim()
    && typeof candidate.host === 'string' && /^[a-z0-9.-]+(:[0-9]+)?$/i.test(candidate.host) && !!candidate.fingerprint?.trim()
    && Array.isArray(candidate.capabilities) && candidate.capabilities.includes('create')
}
