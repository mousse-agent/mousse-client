// The desktop types the lists view's rows are made of (`liveLists.ts`), as the phone knows them: a row is checked field by
// field where it is read (`connection/lists.ts`), so only its id is relied on here.
type Row = { id: string } & Record<string, unknown>
export type Project = Row
export type Thread = Row
export type BotSummary = Row
export type BotChip = Record<string, unknown>
