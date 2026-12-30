import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelEditor } from '../../src/ui/groups/ChannelEditor'
import { NAME_REFUSED, type GroupSummary } from '../../src/ui/groups/contract'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
})

describe('channel names', () => {
  it('refuses 121 characters before the phone has long names, with the old rule', () => {
    const save = vi.fn()
    render(<ChannelEditor group={atlas()} save={save} busy={false} />)
    fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'n'.repeat(121) } })
    fireEvent.click(screen.getByText('Create channel'))
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Use 1 to 120 characters without control characters.')
  })

  it('takes 5,000 characters once it has them, and still refuses a control character', () => {
    const save = vi.fn()
    render(<ChannelEditor group={atlas()} save={save} busy={false} longNames />)
    const field = screen.getByLabelText('Channel name')
    fireEvent.change(field, { target: { value: 'n'.repeat(4999) + '\u0007' } })
    fireEvent.click(screen.getByText('Create channel'))
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Use a name without control characters.')
    fireEvent.change(field, { target: { value: 'n'.repeat(5000) } })
    fireEvent.click(screen.getByText('Create channel'))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'n'.repeat(5000) }))
  })
})

function roles(longNames: boolean) {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session, calls } = sample
  const directory = {
    session: { ...session, longNames }, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  } as Directory
  render(<RolesAndBots directory={directory} group={group} />)
  const sent = () => calls.filter(call => call.method === 'groups.roles.save').map(call => call.input as Record<string, unknown>)
  return { ...sample, sent }
}
const save = () => screen.getByRole('button', { name: 'Save' })

describe('role names', () => {
  it('refuses 65 characters before the phone has long names, and says why', async () => {
    roles(false)
    fireEvent.click(await screen.findByRole('button', { name: 'Add role' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'r'.repeat(65) } })
    expect(save()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Use 1 to 64 characters without control characters.')
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'r'.repeat(64) } })
    expect(save()).toBeEnabled()
  })

  it('saves a role of 1,000 characters once it has them, and still refuses a control character', async () => {
    const { sent } = roles(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Add role' }))
    const field = screen.getByRole('textbox', { name: 'Name' })
    fireEvent.change(field, { target: { value: 'r'.repeat(999) + '\u0007' } })
    expect(save()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Use a name without control characters.')
    fireEvent.change(field, { target: { value: 'r'.repeat(1000) } })
    fireEvent.click(save())
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]).toMatchObject({ name: 'r'.repeat(1000) })
  })

  it('shows a refused name in plain words and keeps what was typed', async () => {
    const { change, sent } = roles(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Add role' }))
    const name = 'é'.repeat(2500)
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: name } })
    change.fail = 'invalid_name'
    fireEvent.click(save())
    expect(await screen.findByText(NAME_REFUSED)).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(name)
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeEnabled()
    expect(sent()).toHaveLength(1)
  })
})
