import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChannelEditor } from '../../src/ui/groups/ChannelEditor'
import { atlas, design } from './atlas'

afterEach(cleanup)

it('makes a channel of people only, and keeps filtered picks', () => {
  const save = vi.fn()
  render(<ChannelEditor group={atlas()} save={save} busy={false} />)
  expect(screen.getByRole('switch', { name: /^Mina / })).toBeDisabled()
  // The Group has bots; none can be put in the channel.
  expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull()
  expect(screen.queryByRole('switch', { name: /Notes|Build/ })).toBeNull()
  expect(screen.getByText(/^Only selected people can see this channel/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('switch', { name: /^Jo / }))
  fireEvent.change(screen.getByLabelText('Search people'), { target: { value: 'Mina' } })
  expect(screen.queryByRole('switch', { name: /^Jo / })).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent(/^2 people$/)
  fireEvent.click(screen.getByText('Create channel'))
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Channel name')).toHaveFocus()
  fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: ' Design ' } })
  fireEvent.click(screen.getByText('Create channel'))
  expect(save).toHaveBeenCalledWith({ name: 'Design', memberIds: ['jo', 'mina'], botIds: [] })
})

it('asks for confirmation with the name and scope before removing channel access', () => {
  const group = atlas()
  const save = vi.fn()
  render(<ChannelEditor group={group} channel={design(group)} save={save} busy={false} />)
  fireEvent.click(screen.getByRole('switch', { name: /^Jo / }))
  fireEvent.click(screen.getByText('Save changes'))
  expect(screen.getByText(/Remove Jo from #Design in Atlas/)).toBeInTheDocument()
  fireEvent.click(screen.getByText('Cancel'))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Save changes'))
  fireEvent.click(screen.getByText('Remove and save'))
  expect(save).toHaveBeenCalledWith({ name: 'Design', memberIds: ['mina'], botIds: ['notes'] })
})

it('offers only the bots already in the channel, and removes one only when the person says so', () => {
  const group = atlas()
  const save = vi.fn()
  render(<ChannelEditor group={group} channel={design(group)} save={save} busy={false} />)
  expect(screen.queryByRole('switch', { name: /^Build / })).toBeNull()
  fireEvent.click(screen.getByRole('switch', { name: /^Notes / }))
  // Switched off by mistake: it is still in the channel, so it can stay.
  fireEvent.click(screen.getByRole('switch', { name: /^Notes / }))
  fireEvent.click(screen.getByText('Save changes'))
  expect(save).toHaveBeenLastCalledWith({ name: 'Design', memberIds: ['jo', 'mina'], botIds: ['notes'] })
  fireEvent.click(screen.getByRole('switch', { name: /^Notes / }))
  fireEvent.click(screen.getByText('Save changes'))
  expect(screen.getByText(/Remove Notes \(bot\) from #Design in Atlas/)).toBeInTheDocument()
  fireEvent.click(screen.getByText('Remove and save'))
  expect(save).toHaveBeenLastCalledWith({ name: 'Design', memberIds: ['jo', 'mina'], botIds: [] })
})

it('keeps the access of bots it can\'t show, and of inactive ones, when something else is edited', () => {
  const group = atlas()
  group.bots[1] = { ...group.bots[1]!, inactive: true }
  const save = vi.fn()
  render(<ChannelEditor group={group} channel={{ ...design(group), botIds: ['unlisted', 'notes'] }} save={save} busy={false} />)
  fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'Studio' } })
  fireEvent.click(screen.getByText('Save changes'))
  expect(save).toHaveBeenCalledWith({ name: 'Studio', memberIds: ['jo', 'mina'], botIds: ['notes', 'unlisted'] })
})
