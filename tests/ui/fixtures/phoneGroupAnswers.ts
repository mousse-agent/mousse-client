/**
 * Answers of the computer's `groups.phone.personal.*` calls, in the form its own code makes them. DERIVED FROM THE CODE, NOT
 * RECORDED: read off the desktop app, branch `groups-combined-249a95`, in
 * - src/mms/bridge/routed/phoneGroups.ts (`run`, `TOLD`): `{ ok: false, error: { code, message } }`, `earlier_access` on
 *   `status` alone, any other refusal `not_available`;
 * - src/mms/groups/runtime/phoneAuthority.ts (`phoneOutcome`): `added` with a 32 hex `botId`, `refused` with `expired`,
 *   `not_confirmed` or `stale_revision`, otherwise `unknown`, never a code with any other state;
 * - src/mms/groups/runtime/phoneReviews.ts (`offer`): `confirm_on_computer` without `expires`.
 * Made-up IDs only.
 */
const told = (code: string, message: string) => ({ ok: false, error: { code, message } })
export const ok = (result: Record<string, unknown>) => ({ ok: true, result })

export const ADD_ERRORS = {
  limit: told('limit', 'Too many requests wait on this computer.'),
  stale_revision: told('stale_revision', 'The Group changed. Choose again.'),
  invalid_params: told('invalid_params', 'The request is not valid.'),
  id_conflict: told('id_conflict', 'Another request has this ID.'),
  // A refused choice (`requireChoice` in src/mms/groups/abilities/personal.ts), an `earlier_access` of an `add`, and every
  // refusal not in `TOLD` reach the phone as this.
  not_available: told('not_available', 'This request is unavailable.'),
} as const
export const STATUS_EARLIER = told('earlier_access', 'This request belongs to an earlier period of access.')

export const STATES = {
  confirm: ok({ state: 'confirm_on_computer' }),
  adding: ok({ state: 'adding' }),
  added: ok({ state: 'added', botId: '0123456789abcdef0123456789abcdef' }),
  expired: ok({ state: 'refused', code: 'expired' }),
  notConfirmed: ok({ state: 'refused', code: 'not_confirmed' }),
  stale: ok({ state: 'refused', code: 'stale_revision' }),
  unknown: ok({ state: 'unknown' }),
} as const
