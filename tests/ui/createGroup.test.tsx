import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GroupsSource, Session } from '../../src/ui/groups/contract'
import type { CreationResult } from '../../src/ui/groups/creation'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { groupCreationPreview } from './groupCreationPreview'

afterEach(() => { cleanup(); localStorage.clear() })

function mount(mode = 'zero') {
  const sample = groupCreationPreview(mode)
  const { session, port } = sample
  const create = vi.spyOn(port, 'groups.create')
  const status = vi.spyOn(port, 'groups.status')
  const confirm = vi.spyOn(port, 'groups.confirm')
  const request = session.request
  let lists = 0
  session.request = (method, input) => {
    if (method === 'groups.list' && ++lists > 5) throw new Error('Unbounded list reads')
    return request(method, input)
  }
  let reset!: () => void
  let changed!: () => void
  let availability!: (writable: boolean) => void
  const source: GroupsSource = {
    session: async () => session,
    listen: async (notify, switched, update) => {
      reset = switched
      changed = () => notify({ groupId: 'group-0', state: 'changed', revision: '1', unread: 0 })
      availability = writable => update({ sessionId: session.sessionId, writable })
      return () => {}
    },
  }
  function Chats({ visible }: { visible: boolean }) {
    const directory = useGroups(visible, source)
    return directory && <GroupsTree directory={directory} />
  }
  const { rerender, unmount } = render(<Chats visible />)
  return {
    ...sample, source, unmount, create, status, confirm, lists: () => lists, reset: () => act(reset), changed: () => act(changed),
    availability: (writable: boolean) => act(() => availability(writable)),
    show: (visible: boolean) => rerender(<Chats visible={visible} />),
  }
}

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
async function draft() {
  await waitFor(() => expect(button('New Group')).toBeEnabled())
  click('New Group')
  fill('Group name', '  Studio  ')
}

it('starts with no Groups and creates a hosted Group with no agents, selecting the real general ID', async () => {
  const { create, confirm, lists } = mount()
  await draft()
  expect(screen.queryByRole('switch')).toBeNull()
  click('Create Group')
  await screen.findByText('Everyone in this Group')
  expect(create).toHaveBeenCalledExactlyOnceWith({
    opId: expect.stringMatching(/^[0-9a-f]{32}$/), name: 'Studio', displayName: 'Mina', target: 'hosted',
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(lists()).toBe(2)
  expect(screen.getByLabelText('Open #general')).toHaveAttribute('aria-current', 'true')
  const key = JSON.stringify(['groups.navigation', 'sample', 'group-0', 'mina'])
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ expanded: true, selected: 'lobby-0' })
})

it.each(['Add agents', 'Not now'])('separates local choices from consent: %s', async decision => {
  const { create, confirm, groups } = mount('agents')
  await draft()
  const notes = screen.getByRole('switch', { name: 'Notes' })
  expect(notes).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByRole('switch', { name: 'Build' })).toBeDisabled()
  fireEvent.click(notes)
  fill('Project', 'local')
  click('Create Group')
  await screen.findByText('Add agents to your Group?')
  const [{ opId, projectId, agentIds }] = create.mock.calls[0]
  expect(projectId).toBe('local')
  expect(agentIds).toEqual(['notes'])
  expect(groups[0].bots).toEqual([])
  expect(confirm).not.toHaveBeenCalled()
  click(decision)
  await screen.findByText('Everyone in this Group')
  if (decision === 'Add agents') {
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ operationId: opId, decision: 'add_agents' })
    expect(groups[0].bots.map(b => b.botId)).toEqual(['notes'])
  } else expect(confirm).not.toHaveBeenCalled()
})

it('clears a pasted link on Back, reviews the trusted host and only sends handles', async () => {
  const { port, create, confirm } = mount()
  const connect = vi.spyOn(port, 'groups.connect')
  await draft()
  click('selfhost your spaces')
  const field = screen.getByLabelText('Server link')
  expect(field).toHaveAttribute('type', 'password')
  fill('Server link', 'discard')
  click('Back')
  expect(field).toHaveValue('')
  expect(screen.getByLabelText('Group name')).toHaveValue('  Studio  ')
  click('selfhost your spaces')
  fill('Server link', 'sample-value')
  click('Review server')
  await screen.findByText('team.example')
  expect(connect).toHaveBeenCalledExactlyOnceWith({ intent: 'create', locator: 'server_link', codeHandle: 'protected' })
  expect(confirm).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  click('Connect')
  fireEvent.click(await screen.findByRole('button', { name: 'Create on team.example' }))
  await screen.findByText('Everyone in this Group')
  expect(confirm).toHaveBeenCalledExactlyOnceWith({ operationId: expect.any(String), candidateId: 'candidate', decision: 'connect' })
  expect(create.mock.calls[0][0].target).toEqual({ serverHandle: 'reviewed' })
  expect(document.body.textContent).not.toContain('sample-value')
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!
    expect(key + localStorage.getItem(key)).not.toContain('sample-value')
  }
})

it.each([
  ['[2001:db8:0:0:0:0:0:1]:8443', '[2001:db8::1]:8443'],
  ['[FD00:0:0:0:0:0:0:5]:443', '[fd00::5]:443'],
  ['a'.repeat(62) + '.example:8443', 'a'.repeat(62) + '.example:8443'],
])('keeps the verified destination visible for %s', async (host, displayed) => {
  const { port, confirm, create } = mount()
  const read = port['groups.connect']
  port['groups.connect'] = async input => ({ ...await read(input), host })
  await draft()
  click('selfhost your spaces')
  fill('Server link', 'example')
  click('Review server')
  await screen.findByText(displayed)
  expect(confirm).not.toHaveBeenCalled()
  click('Connect')
  const label = displayed.length > 64 ? 'Create on this server' : 'Create on ' + displayed
  const submit = await screen.findByRole('button', { name: label })
  expect(submit).toHaveTextContent(label)
  if (displayed.length > 64) expect(submit).toHaveAccessibleDescription(displayed)
  expect(screen.getByText(displayed)).toBeVisible()
  expect(screen.getByText(/Operators can read them/)).toBeVisible()
  expect(create).not.toHaveBeenCalled()
})

it('rejects untrusted servers without offering confirmation or sending a create', async () => {
  const { confirm, create } = mount('untrusted')
  await draft()
  click('selfhost your spaces')
  fill('Server link', 'sample')
  click('Review server')
  await screen.findByText(/Use a verified server link/)
  expect(screen.queryByText('Connect')).toBeNull()
  expect(screen.getByLabelText('Server link')).toHaveValue('')
  expect(confirm).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it.each(['Continue in browser', 'Use code'])('keeps the hosted draft through sign-in: %s', async decision => {
  const { confirm, create } = mount('signin')
  await draft()
  click('Create Group')
  await screen.findByLabelText('Paste code')
  expect(screen.getByText('If you approve the link in your browser, this phone will get full access to every computer on your account.')).toBeVisible()
  if (decision === 'Use code') fill('Paste code', 'sample')
  expect(confirm).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  click(decision)
  await screen.findByText('Everyone in this Group')
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    decision: 'sign_in', operationId: create.mock.calls[0][0].opId,
    ...(decision === 'Use code' && { codeHandle: 'protected' }),
  })
})

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function browserReturn(hold: 'identity' | 'list') {
  const sample = mount('agents')
  const { session, source, confirm, port } = sample
  const prepare = vi.spyOn(port, 'groups.prepare').mockResolvedValueOnce({ state: 'sign_in' })
  const cancel = vi.spyOn(port, 'groups.cancel')
  const approval = gate()
  const read = gate()
  const next: Session = { ...session, creation: { ...session.creation! } }
  const held = vi.fn(() => read.wait)
  let fail = false
  confirm.mockImplementationOnce(async () => {
    await approval.wait
    return { state: 'ready' as const }
  })
  await draft()
  fill('Project', 'local')
  click('Create Group')
  await screen.findByLabelText('Paste code')
  click('Continue in browser')
  const identity = vi.spyOn(source, 'session').mockImplementationOnce(async () => {
    if (hold === 'identity') {
      await held()
      if (fail) throw new Error()
    }
    return next
  })
  next.request = async (method, input) => {
    if (method === 'groups.list' && hold === 'list' && !held.mock.calls.length) {
      await held()
      if (fail) throw new Error()
    }
    return session.request(method, input)
  }
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  try {
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  } finally {
    visible.mockRestore()
  }
  expect(held).toHaveBeenCalledOnce()
  expect(identity).toHaveBeenCalledOnce()
  expect(confirm).toHaveBeenCalledOnce()
  return {
    ...sample, next, cancel, opId: prepare.mock.calls[0][0].draftId,
    approve: () => act(async () => approval.release()),
    resume: () => act(async () => read.release()),
    fail: () => { fail = true },
  }
}

it.each(['identity', 'list', 'reads first'] as const)('resumes one approved draft on browser return: %s', async order => {
  const flow = await browserReturn(order === 'list' ? 'list' : 'identity')
  if (order === 'reads first') await flow.resume()
  else await flow.approve()
  expect(flow.create).not.toHaveBeenCalled()
  expect(button('Continue in browser')).toBeDisabled()
  expect(screen.queryByText(/Sign-in unavailable/)).toBeNull()
  if (order === 'reads first') await flow.approve()
  else await flow.resume()
  await screen.findByText('Everyone in this Group')
  expect(flow.confirm).toHaveBeenCalledExactlyOnceWith({ operationId: flow.opId, decision: 'sign_in' })
  expect(flow.create).toHaveBeenCalledExactlyOnceWith({
    opId: flow.opId, target: 'hosted', name: 'Studio', displayName: 'Mina', projectId: 'local',
  })
  expect(flow.lists()).toBe(3)
  expect(flow.cancel).not.toHaveBeenCalled()
})

it.each([
  ['identity', 'Back'], ['identity', 'Close'], ['list', 'Back'], ['list', 'Close'],
] as const)('cancels the original preparation once during a held %s read on %s', async (hold, action) => {
  const flow = await browserReturn(hold)
  flow.cancel.mockRejectedValueOnce(new Error('Unavailable'))
  click(action)
  expect(flow.cancel).toHaveBeenCalledExactlyOnceWith({ operationId: flow.opId })
  if (action === 'Back') {
    expect(screen.getByLabelText('Group name')).toHaveValue('  Studio  ')
    click('Close')
  }
  await flow.approve()
  await flow.resume()
  flow.unmount()
  expect(flow.confirm).toHaveBeenCalledExactlyOnceWith({ operationId: flow.opId, decision: 'sign_in' })
  expect(flow.cancel).toHaveBeenCalledOnce()
  expect(flow.create).not.toHaveBeenCalled()
  expect(flow.status).not.toHaveBeenCalled()
})

it('never redirects cancellation or a late approval to a replacement session', async () => {
  const flow = await browserReturn('identity')
  const replacement = groupCreationPreview()
  const cancel = vi.spyOn(replacement.port, 'groups.cancel')
  const create = vi.spyOn(replacement.port, 'groups.create')
  replacement.session.sessionId = 'replacement'
  click('Back')
  vi.mocked(flow.source.session).mockResolvedValueOnce(replacement.session)
  flow.reset()
  await waitFor(() => expect(button('New Group')).toBeEnabled())
  await flow.resume()
  await flow.approve()
  expect(flow.cancel).toHaveBeenCalledExactlyOnceWith({ operationId: flow.opId })
  expect(cancel).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(flow.create).not.toHaveBeenCalled()
})

it.each([
  'Back', 'Close', 'unmount', 'reset', 'profile', 'session', 'capability', 'choices',
  'offline', 'reconnect', 'failed identity', 'failed list', 'timeout',
])(
  'retires the approved draft after %s during browser return', async stop => {
    const holdIdentity = ['profile', 'session', 'capability', 'choices', 'offline', 'failed identity'].includes(stop)
    const flow = await browserReturn(holdIdentity ? 'identity' : 'list')
    if (stop === 'timeout') vi.useFakeTimers({ shouldClearNativeTimers: true })
    try {
      await flow.approve()
      expect(flow.create).not.toHaveBeenCalled()
      if (stop === 'Back' || stop === 'Close') {
        click(stop)
        expect(flow.cancel).toHaveBeenCalledExactlyOnceWith({ operationId: flow.opId })
      }
      if (stop === 'unmount') flow.unmount()
      if (stop === 'reset') flow.reset()
      if (stop === 'profile') flow.next.profileId = 'other'
      if (stop === 'session') flow.next.sessionId = 'other'
      if (stop === 'capability') flow.next.creation = undefined
      if (stop === 'choices') flow.next.creation!.projects = [{ id: 'new', name: 'Other' }]
      if (stop === 'offline') flow.next.writable = false
      if (stop === 'reconnect') {
        flow.availability(false)
        flow.availability(true)
      }
      if (stop === 'failed identity' || stop === 'failed list') flow.fail()
      if (stop === 'timeout') await act(async () => { await vi.advanceTimersByTimeAsync(10_001) })
      await flow.resume()
      if (stop === 'failed list') flow.changed()
      if (stop === 'offline') flow.availability(true)
      if (stop === 'failed list' || stop === 'offline') await waitFor(() => expect(button('New Group')).toBeEnabled())
      expect(flow.confirm).toHaveBeenCalledOnce()
      expect(flow.create).not.toHaveBeenCalled()
      expect(flow.lists()).toBeLessThanOrEqual(3)
    } finally {
      if (stop === 'timeout') vi.useRealTimers()
    }
  },
)

it.each(['timeout', 'retry'])('checks a lost reply after closing and reopening Chats: %s', async mode => {
  const { create, status, show, changed, availability } = mount(mode)
  await draft()
  click('Create Group')
  await screen.findByText(/Check the status of your Group/)
  const original = create.mock.calls[0][0]
  expect(Object.isFrozen(original)).toBe(true)
  click('Close')
  show(false)
  show(true)
  await waitFor(() => expect(button('Check Group status')).toBeEnabled())
  click('Check Group status')
  changed()
  await waitFor(() => expect(button('Check status')).toBeEnabled())
  availability(false)
  expect(button('Check status')).toBeDisabled()
  click('Check status')
  expect(status).not.toHaveBeenCalled()
  availability(true)
  await waitFor(() => expect(button('Check status')).toBeEnabled())
  expect(create).toHaveBeenCalledTimes(1)
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(status).toHaveBeenCalledExactlyOnceWith({ operationId: original.opId })
  expect(create).toHaveBeenCalledTimes(mode === 'retry' ? 2 : 1)
  if (mode === 'retry') expect(create.mock.calls[1][0]).toBe(original)
})

it('leaves a pending receipt for manual checks and bounds each verification', async () => {
  const { status, create, channels, lists } = mount('pending')
  status.mockResolvedValueOnce({ state: 'pending' })
  await draft()
  click('Create Group')
  await waitFor(() => expect(button('Check status')).toBeEnabled())
  click('Check status')
  await waitFor(() => expect(button('Check status')).toBeEnabled())
  expect(lists()).toBe(1)
  channels[0].memberIds = []
  click('Check status')
  await screen.findByText(/not available yet/)
  expect(lists()).toBe(2)
  expect(status).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenCalledOnce()
  expect(screen.queryByText('Everyone in this Group')).toBeNull()
})

it('does not act on a retry result that arrives after reconnection', async () => {
  const { status, create, availability } = mount('retry')
  let finish!: (result: CreationResult) => void
  status.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await draft()
  click('Create Group')
  await screen.findByText(/Check the status of your Group/)
  click('Check status')
  expect(button('Check status')).toBeDisabled()
  availability(false)
  availability(true)
  await waitFor(() => expect(button('Check status')).toBeEnabled())
  await act(async () => finish({ state: 'retry' }))
  expect(create).toHaveBeenCalledOnce()
  expect(status).toHaveBeenCalledOnce()
})

it('ignores fresh verification if the person navigates to Group info instead', async () => {
  const { session, lists } = mount()
  const send = session.request
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  session.request = async (method, input) => {
    if (method === 'groups.channels.info') await barrier
    return send(method, input)
  }
  await draft()
  click('Create Group')
  await screen.findByLabelText('Group info for Studio')
  click('Close')
  fireEvent.click(screen.getByLabelText('Group info for Studio'))
  await screen.findByRole('button', { name: 'Manage Group' })
  await act(async () => release())
  expect(screen.queryByText('Everyone in this Group')).toBeNull()
  expect(button('Manage Group')).toBeInTheDocument()
  expect(lists()).toBe(2)
})

it.each(['close', 'reset', 'profile'])('ignores a late receipt after %s', async action => {
  const { create, session, reset, show, lists, port } = mount()
  const cancel = vi.spyOn(port, 'groups.cancel')
  let finish!: (result: CreationResult) => void
  create.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await draft()
  click('Create Group')
  await waitFor(() => expect(create).toHaveBeenCalledOnce())
  if (action === 'close') click('Close')
  else if (action === 'reset') reset()
  else {
    show(false)
    session.profileId = 'other'
    show(true)
  }
  const label = action === 'close' ? 'Check Group status' : 'New Group'
  await waitFor(() => expect(button(label)).toBeEnabled())
  const before = lists()
  await act(async () => finish({ state: 'created', groupId: 'late' }))
  expect(lists()).toBe(before)
  expect(cancel).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button(label)).toBeEnabled()
})
