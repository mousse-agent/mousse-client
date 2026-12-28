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

const card = {
  ...place, approvalId: 'a1', botId: 'notes', botName: 'Notes', messageId: 'm1', askerId: 'kim', askerName: 'Kim', question: 'When?', state: 'open', text: 'Thursday', digest: 'd1', expires: 5, canToday: true,
  files: [{ name: 'plan.pdf', bytes: 12, hiddenDetails: true }], changed: ['readers'],
  audience: { version: 1, everyone: false, laterReadEarlier: false, readers: [{ memberId: 'kim', name: 'Kim', why: 'started' }, { memberId: 'jo', name: 'Jo', why: 'bot_owner', botId: 'notes' }], bots: [{ botId: 'notes', name: 'Notes' }] },
}
const agreement = { groupId: 'club', botId: 'notes', expectedVersion: 3, agreementId: 'g1', kind: 'joined_role', memberId: 'sam', roleId: 'design', abilityIds: ['free'] }
const waiting = (cards: object[], agreements: object[] = []) => checkedAnswer('groups.approvals.list', {}, { cards, agreements })

it('gives a card and an agreement whole, and nothing beside what the contract names', () => {
  expect(waiting([card], [agreement])).toEqual({ cards: [card], agreements: [agreement] })
  expect(waiting([{ ...card, source: 'x', files: [{ ...card.files[0], path: 'y' }] }], [{ ...agreement, note: 'z' }])).toEqual({ cards: [card], agreements: [agreement] })
})

it.each(['context', 'answer', 'operations', 'selection', 'pending', 'consent', 'stays'])('shows no card at all when the owner’s record comes with it: %s', key => {
  expect(() => waiting([card, { ...card, approvalId: 'a2', [key]: {} }])).toThrow(expect.objectContaining({ code: 'cannot_check' }))
})

it('takes a decision or an end only for the card it was made for, and a new card for a changed answer', () => {
  const change = { approvalId: 'a1', opId: 'o1' }, other = { ...card, approvalId: 'a2', digest: 'd2', text: 'Friday' }
  expect(checkedAnswer('groups.approvals.decide', { ...change, digest: 'd1', decision: 'once' }, { ...card, state: 'sending' })).toMatchObject({ approvalId: 'a1', state: 'sending' })
  expect(() => checkedAnswer('groups.approvals.decide', { ...change, digest: 'd1', decision: 'once' }, other)).toThrow()
  expect(() => checkedAnswer('groups.approvals.end', change, other)).toThrow()
  expect(checkedAnswer('groups.approvals.revise', { ...change, digest: 'd1', text: 'Friday' }, other)).toMatchObject({ approvalId: 'a2', text: 'Friday' })
})
