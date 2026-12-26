/**
 * Whether this build shows Groups. They stay out of sight until their first release: only a build made with
 * VITE_MOUSSE_GROUPS_PREVIEW=1 (the team's and the test bench's, README.md) has them. Off, nothing asks the phone's
 * Groups for anything (native.ts), and what is saved of them stays as it is.
 */
export const groupsPreview = (): boolean => import.meta.env.VITE_MOUSSE_GROUPS_PREVIEW === '1'
