import { expect, it } from 'vitest'
import { checkedAnswer } from '../src/ui/groups/permissionAnswers'

const place = { groupId: 'club', channelId: 'dev' }
const request = {
  ...place, requestId: 'r1', version: 2, messageId: 'm1', botId: 'scout', askerId: 'jo', state: 'notice', notice: 'confirm_passing_on', can: ['confirm'],
  confirm: { digest: 'd1', ability: 'See when I’m free', input: [{ label: 'Second', value: '2' }, { label: 'First', value: '1' }], receivers: [{ memberId: 'kim', name: 'Kim', why: 'bot_owner', botId: 'notes' }], toBotId: 'notes', expires: 5, as: 'asker' },
}
const list = (...requests: object[]) => checkedAnswer('groups.requests.list', place, { requests })

it('gives the exact step as it was sent, its fields in their order', () => {
  expect(list(request)).toEqual({ requests: [request] })
})

it('passes on nothing that the contract does not name', () => {
  const more = { ...request, log: 'x', confirm: { ...request.confirm, slip: 'y', receivers: [{ ...request.confirm.receivers[0], stay: 'z' }] } }
  expect(list(more)).toEqual({ requests: [request] })
})

it.each([{ answerReaders: ['jo'] }, { status: { notice: 'refused' } }, { asker: { memberId: 'jo', stay: 's' } }])('shows nothing of records that were not filtered for this person: %o', raw => {
  expect(() => list(request, { ...request, requestId: 'r2', ...raw })).toThrow(expect.objectContaining({ code: 'cannot_check' }))
})
