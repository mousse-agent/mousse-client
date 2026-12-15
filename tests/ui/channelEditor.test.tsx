import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChannelEditor } from '../../src/ui/groups/ChannelEditor'
import { atlas, design } from './atlas'

afterEach(cleanup)

it('locks the creator, keeps filtered picks and saves both selections together', () => {
  const save = vi.fn()
  render(<ChannelEditor group={atlas()} save={save} busy={false} />)
  expect(screen.getByRole('switch', { name: /^Mina / })).toBeDisabled()
  fireEvent.click(screen.getByRole('switch', { name: /^Jo / }))
  fireEvent.change(screen.getByLabelText('Search people'), { target: { value: 'Mina' } })
  expect(screen.queryByRole('switch', { name: /^Jo / })).toBeNull()
  fireEvent.click(screen.getByRole('switch', { name: /Notes · Offline/ }))
  expect(screen.getByRole('status')).toHaveTextContent('2 people · 1 bot')
  fireEvent.click(screen.getByText('Create channel'))
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Channel name')).toHaveFocus()
  fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: ' Design ' } })
  fireEvent.click(screen.getByText('Create channel'))
  expect(save).toHaveBeenCalledWith({ name: 'Design', memberIds: ['jo', 'mina'], botIds: ['notes'] })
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
