import type { Access } from '../src/net/accessByPerson'

/** What the owner's own phone may do: everything. */
export const FULL: { access: Access } = { access: { level: 'full', isMe: true } }
/** What the phone of somebody who may only read may do. */
export const READ: { access: Access } = { access: { level: 'read', isMe: false } }
