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
    ...sample, source, unmount, create, lists: () => lists, reset: () => act(reset), changed: () => act(changed),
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
  fill('Your display name', 'Mina')
}

it('starts with no Groups and creates a hosted Group with no agents, selecting the real general ID', async () => {
  const { create, lists } = mount()
  await draft()
  expect(screen.queryByRole('switch')).toBeNull()
  click('Create Group')
  await screen.findByText('Everyone in this Group')
  expect(create).toHaveBeenCalledExactlyOnceWith({
    opId: expect.stringMatching(/^[0-9a-f]{32}$/), name: 'Studio', displayName: 'Mina', target: 'hosted',
  })
  expect(lists()).toBe(2)
  expect(screen.getByLabelText('Open #general')).toHaveAttribute('aria-current', 'true')
  const key = JSON.stringify(['groups.navigation', 'sample', 'group-0', 'mina'])
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ expanded: true, selected: 'lobby-0' })
})

it.each(['timeout','retry','pending'])('recovers %s with the same request after reopening', async mode => {
  const sample = mount(mode)
  await draft()
  expect(await screen.findByText('0 of 60 hosted Groups used')).toBeVisible()
  click('Create Group')
  await waitFor(() => expect(button('Check status')).toBeEnabled())
  click('Close')
  sample.show(false)
  sample.show(true)
  fireEvent.click(await screen.findByRole('button', { name: 'Check Group status' }))
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(sample.create.mock.calls[1][0]).toEqual(sample.create.mock.calls[0][0])
  expect(sample.groups).toHaveLength(1)
})

it('keeps the original submission until cancellation is confirmed', async () => {
  const { port, create } = mount('pending')
  if (port.kind !== 'hosted') throw new Error()
  const cancel = vi.spyOn(port, 'groups.cancel').mockResolvedValueOnce({state:'cancelling'})
  await draft()
  click('Create Group')
  await waitFor(() => expect(button('Cancel creation')).toBeEnabled())
  click('Cancel creation')
  await screen.findByText(/Cancellation requested/)
  click('Cancel creation')
  await screen.findByRole('button', {name:'New Group'})
  expect(cancel.mock.calls).toEqual([create.mock.calls[0], create.mock.calls[0]])
})

it('does not select a late receipt after the profile changed', async () => {
  const sample = mount()
  let finish!: (receipt: CreationResult) => void
  sample.create.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await draft()
  click('Create Group')
  sample.reset()
  await act(async () => finish({state:'created',groupId:'foreign'}))
  expect(screen.queryByRole('button', {name:'Check Group status'})).toBeNull()
  expect(screen.queryByText('Everyone in this Group')).toBeNull()
})
