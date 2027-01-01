import { Fragment, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from '../components/icons'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { joinNames } from './audience'
import { plain } from './ApprovalCards'
import { labelled, type HoldersOnly, type Unnamed } from './permissionAnswers'
import type { AbilityRight, BotRights, ChannelInfo, GroupInfo, GroupRole, GroupRoles, JoinableBot, RightAgreement, RightHolder } from './contract'
import { aboutTrouble, alike, asShown, CALENDARS, changeOf, cleanAbout, formOf, holderWords, isEveryone, live, startOf, unfinished, type Form, type Whose } from './holders'
import { addWords, askedComputer, isOpen, signInOf, useOwnerAdds, useOwnerComputers, type Add, type OwnerComputer } from './ownerAdds'
import { ReceiptsSheet } from './Receipts'
import { goesOut, settled, useChange, useRead, type Features, type Read } from './permissionCalls'
import { isRefusal } from './problems'
import { GroupBotFace, Switch } from './Roster'
import type { Directory } from './useGroups'

/** As on the desktop. Choosing nobody leaves the owner out too: they are never in it unless they chose themselves. */
const PRIVATE_NOTES = 'If you choose yourself by name, your bot can answer you directly when only you and the bot are in the conversation. Sharing with anyone else needs your OK.'

/**
 * Fixed choices: Everyone, roles and people, or only the owner. Nothing here is suggested by a bot. `none`: what nobody
 * chosen is called, where that is not the owner. `already`: who has it anyway, so is not offered.
 */
function HolderSheet({ title, to, set, group, roles, whose, none, already, everyone = true, children, onClose }: {
  title: string; to: RightHolder[]; set(to: RightHolder[]): void; group: GroupInfo; roles: GroupRole[]; whose: Whose
  none?: string; already?: string; everyone?: boolean; children?: ReactNode; onClose(): void
}) {
  const same = (a: RightHolder, b: RightHolder) => JSON.stringify(a) === JSON.stringify(b)
  const chosen = to.filter(holder => holder.kind !== 'everyone')
  const toggle = (holder: RightHolder) => set(chosen.some(one => same(one, holder)) ? chosen.filter(one => !same(one, holder)) : [...chosen, holder])
  const has = (holder: RightHolder) => chosen.some(one => same(one, holder))
  const row = (holder: RightHolder, label: string, detail?: string) => (
    <Switch key={JSON.stringify(holder)} label={label} checked={has(holder)} toggle={() => toggle(holder)}>
      <span className="mg-name">{label}{detail && <small className="mg-plain">{detail}</small>}</span>
    </Switch>
  )
  /** Whoever gets it with the role, as far as it is known. */
  const holds = (role: GroupRole) => joinNames(role.memberIds.flatMap(id => group.members.find(m => m.memberId === id)?.name ?? [])) || 'Nobody yet'
  return (
    <Sheet open title={title} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="mg-sheet mg-stack">
        <div className="mg-card">
          {everyone && <Switch label="Everyone in the Group" checked={isEveryone(to)} toggle={() => set(isEveryone(to) ? [] : [{ kind: 'everyone' }])} />}
          {!isEveryone(to) && <div className="mg-row"><span className="mg-name">{chosen.length ? `Now: ${holderWords(chosen, { group, roles }, whose)}` : none ?? holderWords([], { group, roles }, whose)}</span></div>}
        </div>
        {!isEveryone(to) && roles.length > 0 && <section aria-label="Roles"><h3>Roles</h3><div className="mg-card">{roles.map(role => row({ kind: 'role', roleId: role.roleId }, `@${role.name}`, holds(role)))}</div></section>}
        {!isEveryone(to) && <section aria-label="People"><h3>People</h3><div className="mg-card">{group.members.filter(m => m.memberId !== already || has({ kind: 'person', memberId: m.memberId })).map(m => row({ kind: 'person', memberId: m.memberId }, m.name))}</div></section>}
        {children}
      </div>
    </Sheet>
  )
}

/**
 * What an ability covers, and through which tool. Choosing one gives it to nobody: that is chosen beside it. One that was
 * chosen and can't be used now stays in sight and stays off. It holds back nothing else.
 */
function Covers({ ability: { abilityId, name, scope = [], fields }, set }: { ability: AbilityRight; set(scope: NonNullable<AbilityRight['scope']>): void }) {
  const calendars = CALENDARS.has(abilityId)
  /** A yes to one exactly as it is shown now, also when it changed. */
  const allow = (id: string) => set(scope.map(one => (one.id === id ? { ...one, on: true, ...(one.tool ? { tool: { ...one.tool, changed: undefined } } : {}) } : one)))
  return (
    <>
      {scope.length > 0 && <section aria-label="What it covers"><h3>What it covers</h3><div className="mg-card">{scope.map(one => {
        const gone = calendars && !one.tool
        const from = one.tool && plain(one.tool.name + (one.tool.account ? ` (${one.tool.account})` : ''))
        const changed = one.on && one.tool?.changed
        const label = plain(one.name)
        const detail = gone ? (one.on ? 'Not available now, so it is off' : 'Not available now') : changed ? `${from}, changed since you allowed it` : from
        return (
          <Fragment key={one.id}>
            <Switch label={detail ? `${label} · ${detail}` : label} checked={one.on} disabled={gone && !one.on}
              toggle={() => (one.on ? set(scope.map(other => (other.id === one.id ? { ...other, on: false } : other))) : allow(one.id))}>
              <span className="mg-name">{label}{detail && <small className="mg-plain">{detail}</small>}</span>
            </Switch>
            {changed && <div className="mg-actions"><Button aria-label={`Allow ${label} again for ${name}`} onClick={() => allow(one.id)}>Allow again</Button></div>}
          </Fragment>
        )
      })}</div></section>}
      {calendars && <p>{scope.some(one => one.tool) ? 'Choosing a calendar gives it to nobody: who can use it is chosen above.' : 'Calendars are set up on the computer that runs the bot.'}</p>}
      {fields && <p>Gets {fields.input.join(', ')}. Gives back {fields.output.join(', ')}.</p>}
    </>
  )
}
const toolChanged = ({ scope }: AbilityRight) => !!scope?.some(one => one.tool?.changed)

/** What a bot helps with and who can use it: one line for each ability. Who may not change it only reads it. */
function RightsEditor({ rights, form, set, group, roles, disabled, whose, sees = 'holders', uncapped = false }: {
  /** `holders`: who holds each right, for whoever may change them. `own`: only what this person can use. `nothing`: that is not known. */
  sees?: 'holders' | 'own' | 'nothing'
  /** Every device of the owner takes a personal bot's longer text, as the Group's watch says now. */
  uncapped?: boolean
  whose: Whose; rights: Pick<BotRights, 'personal' | 'canEdit' | 'groupOwner'> & HoldersOnly; form: Form; set(form: Form): void; group: GroupInfo; roles: GroupRole[]; disabled: boolean
}) {
  const [open, setOpen] = useState<string>()
  const { personal, canEdit } = rights
  // What stops the sheet is said in it, not in a list on top of it.
  useEffect(() => { if (disabled) setOpen(undefined) }, [disabled])
  const unfit = aboutTrouble(form.about, personal, uncapped)
  const names = { group, roles }
  /** For the private notes, where the owner may choose themselves: that it is them is said. */
  const you = { ...group, members: group.members.map(m => (m.memberId === group.myMemberId ? { ...m, name: `${m.name} (you)` } : m)) }
  const officer = group.members.find(m => m.memberId === rights.groupOwner)
  const reads = officer && officer.memberId !== group.myMemberId ? `${officer.name}, as Group owner, will read the answers.` : ''
  const change = (id: string, next: Partial<AbilityRight>) => set({ ...form, abilities: form.abilities.map(one => (one.abilityId === id ? { ...one, ...next } : one)) })
  const words = (ability: AbilityRight) => (!ability.paused ? holderWords(ability.to, names, whose) : toolChanged(ability) ? 'Paused. Its tool changed.' : 'Paused until you save this.')
  const shown = open && form.abilities.find(one => one.abilityId === open)
  const line = (key: string, label: string, detail: string, note?: string) => {
    const content = <span className="mg-name">{label}<small className="mg-plain">{detail}</small>{note && <small className="mg-plain">{note}</small>}</span>
    return canEdit
      ? <button key={key} type="button" className="mg-row" onClick={() => setOpen(key)}>{content}<ChevronRight size={18} aria-hidden /></button>
      : <div key={key} className="mg-row">{content}</div>
  }
  return (
    <fieldset className="mg-lock" disabled={disabled}>
      {!rights.holdersOnly && <section aria-label="What it can help with">
        <h3>What can it help with?</h3>
        {canEdit ? <Field label="For the Group to read"><textarea className="m-input" rows={3} value={form.about} onChange={event => set({ ...form, about: cleanAbout(event.target.value) })} /></Field>
          : <p>{form.about || 'Nothing is written here yet.'}</p>}
        {canEdit && unfit && <p role="alert">{unfit}</p>}
        {canEdit && whose === 'mine' && <p>Its own instructions, memory and files stay with you.</p>}
        {canEdit && form.skills.length > 0 && <div className="mg-card mg-after">{form.skills.map(skill => (
          <Switch key={skill.id} label={skill.name} checked={skill.on} toggle={() => set({ ...form, skills: form.skills.map(one => (one.id === skill.id ? { ...one, on: !one.on } : one)) })} />
        ))}</div>}
      </section>}
      {sees !== 'holders' ? (
        <section aria-label="What you can use">
          <h3>What you can use</h3>
          <div className="mg-card">
            {form.abilities.length === 0 && <p>{sees === 'own' ? 'Nothing of this bot is open to you here.' : 'Can’t check what you can use right now.'}</p>}
            {form.abilities.map(ability => <div key={ability.abilityId} className="mg-row"><span className="mg-name">{ability.name}<small className="mg-plain">{ability.about}</small></span></div>)}
          </div>
        </section>
      ) : <section aria-label="Who can use it">
        <h3>Who can use it?</h3>
        <div className="mg-card">
          {form.abilities.map(ability => line(ability.abilityId, ability.name, words(ability), !isEveryone(ability.to) && ability.to.length ? reads : ''))}
        </div>
      </section>}
      {personal && whose === 'mine' && sees === 'holders' && form.privateAnswers && (
        <section aria-label="Private notes">
          <h3>Who may ask for an answer from my private notes?</h3>
          <div className="mg-card">{line('private', form.privateAnswers.length ? holderWords(form.privateAnswers, { group: you, roles }, whose) : 'Nobody', PRIVATE_NOTES)}</div>
        </section>
      )}
      {canEdit && !disabled && shown && (
        <HolderSheet title={shown.name} to={shown.to} set={to => change(shown.abilityId, { to })} group={group} roles={roles} whose={whose} already={personal && whose === 'mine' ? group.myMemberId : undefined} onClose={() => setOpen(undefined)}>
          <p>{shown.about}</p>
          {shown.paused && <Notice tone="info">{toolChanged(shown) ? 'A tool behind this has changed. It stays off until you allow it again.' : 'What this gives has changed. Nobody can use it until you save this.'}</Notice>}
          <Covers ability={shown} set={scope => change(shown.abilityId, { scope })} />
          {shown.kind === 'act' && shown.alone !== undefined && <div className="mg-card"><Switch label="Run without asking" checked={shown.alone} toggle={() => change(shown.abilityId, { alone: !shown.alone })} />
            <p>Only when nothing but the asker’s own words shaped it. Otherwise the asker sees the exact action first.</p></div>}
          {reads && <p>Where it isn’t Everyone, {reads}</p>}
        </HolderSheet>
      )}
      {canEdit && !disabled && open === 'private' && form.privateAnswers && (
        <HolderSheet title="Answers from my private notes" to={form.privateAnswers} set={privateAnswers => set({ ...form, privateAnswers })} group={you} roles={roles} whose={whose} none="Nobody" onClose={() => setOpen(undefined)}>
          <p>{PRIVATE_NOTES}</p>
        </HolderSheet>
      )}
    </fieldset>
  )
}

/** Somebody would come in through a role or an office. Until the owner says yes, they have nothing. */
export function AgreementCard({ agreement, bot, group, roles, busy, held, answer }: {
  agreement: RightAgreement; bot: string; group: Pick<GroupInfo, 'members'>; roles: readonly GroupRole[]; busy: boolean; held?: string; answer(yes: boolean): void
}) {
  const name = group.members.find(m => m.memberId === agreement.memberId)?.name ?? 'Somebody'
  const role = roles.find(one => one.roleId === agreement.roleId)?.name ?? 'a role'
  const key = (yes: boolean) => `${agreement.agreementId}:${yes}`
  return (
    <section className="mg-confirm" aria-label={`Agree to ${name}`}>
      <p>{agreement.kind === 'joined_role' ? `${name} joined ${role}. Let them use what ${role} can use with ${bot}?`
        : `${name} owns the Group now, and would read every answer ${bot} gives to some people only. Let ${bot} go on answering them?`}</p>
      <div className="mg-actions">
        <Button variant="primary" disabled={busy || (!!held && held !== key(true))} onClick={() => answer(true)}>Yes</Button>
        <Button disabled={busy || (!!held && held !== key(false))} onClick={() => answer(false)}>No</Button>
      </div>
    </section>
  )
}

/** The Group's roles as they were read, and how to read them again. */
type RolesRead = Read<GroupRoles> & { again(): Promise<void> }
/** Not to be had: that is no word that there are none. */
const unread = ({ value, failed, loading }: RolesRead) => !!failed || (!value && !loading)

export function BotSheet({ directory, features, group, roles: listing, botId, onClose }: {
  directory: Directory; features: Features; group: GroupInfo; roles: RolesRead; botId: string; onClose(): void
}) {
  const { groupId } = group
  const { request } = directory.session
  const bot = group.bots.find(one => one.botId === botId)
  const mine = bot?.ownerMemberId === group.myMemberId
  const read = useRead(directory, features.has('groups.rights.read') ? JSON.stringify([groupId, botId]) : undefined, () => request('groups.rights.read', { groupId, botId }), { keep: true, ready: settled(directory, groupId) })
  const told = read.value
  // Who holds a right is for whoever may change it: of a Group bot its Group's owner and admins, of a personal bot its
  // owner. Any other person is shown none of it, also when an answer from before says otherwise.
  const listed = directory.groups.find(one => one.groupId === groupId)
  const office = !!listed && !listed.unreachable && listed.role !== 'member'
  const barred = !!told?.canEdit && !(told.personal ? mine : office)
  const now: (BotRights & Unnamed) | undefined = told && barred ? { ...told, canEdit: false, skills: [], abilities: [], privateAnswers: undefined, agreements: [] } : told
  // What one's own bot's skills, calendars and abilities are called is known only to the computers it may be on. They
  // name what the client gave by ID, and nothing else: what it can do and who holds it are as the client said.
  const computers = useOwnerComputers().flatMap(one => (one.link ? [{ ...one, link: one.link }] : []))
  const named = useRead(directory, mine && now?.unnamed && computers.length ? JSON.stringify([groupId, computers.map(one => [one.nodeId, one.grant])]) : undefined,
    async () => (await Promise.allSettled(computers.map(one => one.link.list({ groupId, memberId: group.myMemberId }))))
      .flatMap(one => (one.status === 'fulfilled' ? [one.value.template] : [])), { keep: true, ready: settled(directory, groupId) })
  const templates = named.value ?? []
  const canSave = !!now?.canEdit && features.has('groups.rights.save')
  const roles = listing.value?.roles
  // What is being changed, and the sheet as it was when that was begun. Of a personal bot also the version of the roles
  // that were on screen then: a yes to a role is to whoever was in it.
  const [changing, setEdit] = useState<{ from: Form; form: Form; rolesVersion?: number }>()
  const rolesVersion = now?.personal ? listing.value?.version : undefined
  // From a press until what it depends on was read again.
  const [checking, setChecking] = useState(false)
  const { busy, trouble, held, lost, run, again } = useChange(request, `rights:${groupId}:${botId}`, () => goesOut(directory, groupId))
  const [receipts, setReceipts] = useState(false)
  // Whoever may no longer change it sees only what they are told now, and nothing of what they were changing. Nor does
  // it show without an answer that counts. While it only can't be asked, `now` is still there, and so is this.
  const edit = canSave ? changing : undefined
  const gone = (!now && !!read.failed && isRefusal(read.failed)) || (!!told && !told.canEdit) || (barred && directory.status === 'ready' && !listed?.unreachable)
  useEffect(() => { if (gone) setEdit(undefined) }, [gone])
  // Another sheet meanwhile is shown before saving. Any change in the Group makes a newer version, also one that leaves
  // this sheet as it was. A change with no answer may have been made: then what is new is its own.
  const overtaken = !held && !!edit && !!now && !alike(edit.from, now)
  const regrouped = !held && !!edit && !!now?.personal && !!listing.value && edit.rolesVersion !== rolesVersion
  const stale = overtaken || regrouped
  // Without the roles nothing of a personal bot can be saved, nor anybody's access taken away.
  const stuck = canSave && !!now?.personal && !held && settled(directory, groupId) && unread(listing)
  // What was sent, and what somebody else overtook, show whole. Else it is what is there now, with what was changed.
  const base = now && (!edit ? formOf(now) : stale || held === 'save' ? edit.form : asShown(live(edit.form, now), group, roles, now))
  const shown = base && now?.unnamed ? labelled(base, templates) : undefined
  const form = shown ? formOf(shown) : base
  const abilities = now?.unnamed ? labelled(now, templates).abilities : now?.abilities
  // Of a personal bot, longer text while every device of its owner takes it. Asked at each look and again at each save.
  const botText = () => !!now?.personal && directory.session.uncapped?.(groupId).botText === true
  const [, askAgain] = useReducer((n: number) => n + 1, 0)
  const uncapped = botText()
  const missing = edit && form && !held && !stale ? unfinished(form, now, uncapped) : undefined
  const unfit = !!form && !!now && !!aboutTrouble(form.about, now.personal, uncapped)
  // Paused until the owner saves it, as it is or changed.
  const paused = canSave && !!now?.abilities.some(one => one.paused && !toolChanged(one))
  const saves = canSave && (!!edit || paused)
  async function save() {
    if (!form || !now) return
    // What the owner's devices take may have changed since the sheet was drawn: asked now. Held back, the sheet says why
    // and keeps what was written.
    const lifted = botText()
    if (!held && (aboutTrouble(form.about, now.personal, lifted) || (edit && unfinished(form, now, lifted)))) return askAgain()
    const began = read.mark()
    const begun = edit ?? { from: now, form, ...(now.personal ? { rolesVersion } : {}) }
    if (!held) setEdit({ ...begun, form })
    setChecking(true)
    const answer = await run('save', 'groups.rights.save', { groupId, botId, expectedVersion: now.version, ...changeOf(form, now.personal), ...(now.personal ? { rolesVersion: begun.rolesVersion } : {}) })
    if (answer) { read.accept(began, answer); setEdit(undefined) } else await Promise.all([read.again(), ...(now.personal ? [listing.again()] : [])])
    setChecking(false)
  }
  async function agree(agreement: RightAgreement, yes: boolean) {
    const began = read.mark()
    const answer = await run(`${agreement.agreementId}:${yes}`, 'groups.rights.agree', { groupId, botId, expectedVersion: now!.version, agreementId: agreement.agreementId, yes })
    if (answer) {
      read.accept(began, answer)
      // Only the answer is new: what is being changed goes on from there.
      setEdit(before => before && { ...before, from: answer })
    } else void read.again()
  }
  const agreements = features.has('groups.rights.agree') ? now?.agreements ?? [] : []
  // Not settled, and what it was made with is not in the sheet any more: closed and opened again, or read anew since.
  const open = !!lost && !(lost === 'save' ? saves : agreements.some(one => [true, false].some(yes => lost === `${one.agreementId}:${yes}`)))
  return (
    <Sheet open title={bot?.name ?? 'Bot'} onClose={onClose} dismissible={!busy}
      footer={saves ? <div className="mg-actions"><Button variant="primary" busy={busy} disabled={held ? held !== 'save' : stale || !!missing || unfit || checking || (now?.personal && (stuck || rolesVersion === undefined))} onClick={() => void save()}>Save</Button>
        {edit && <Button disabled={busy || !!held} onClick={() => setEdit(undefined)}>{stale ? 'See the new version' : 'Undo changes'}</Button>}</div> : undefined}>
      <div className="mg-sheet mg-stack">
        {(trouble || stale) && <Notice>{overtaken ? 'Someone else changed this. Nothing was saved.' : regrouped ? 'The roles changed, so nothing was saved. Look at this again.' : trouble}</Notice>}
        {stuck && <><Notice>Could not read the roles, so nothing can be saved here now. Nobody’s access was changed.</Notice>{features.has('groups.roles.list') && <Button onClick={() => void listing.again()}>Read the roles again</Button>}</>}
        {missing && <p role="status">{missing}</p>}
        {open && <Button busy={busy} onClick={() => void again().then(() => read.again())}>Try again</Button>}
        {!now && (read.failed ? <><Notice>Could not load what this bot can do.</Notice>{!open && <Button onClick={() => void read.again()}>Try again</Button>}</> : <p role="status">Loading…</p>)}
        {now && form && (
          <>
            <p>{!now.personal ? 'A bot of this Group.' : mine ? 'Your own bot. You read every conversation here that it is in.'
              : `${group.members.find(m => m.memberId === bot?.ownerMemberId)?.name ?? 'Somebody'}’s own bot. Its owner reads every conversation here that it is in.`}</p>
            {agreements.map(one => (
              <AgreementCard key={one.agreementId} agreement={one} bot={bot?.name ?? 'the bot'} group={group} roles={roles ?? []} busy={busy} held={held} answer={yes => void agree(one, yes)} />
            ))}
            {shown?.nameless && (named.value || !named.loading) && <p role="status">{templates.length ? 'Some of these are not on your computer now, so they show by ID.'
              : 'Names show when the computer your bot is on can be reached.'}</p>}
            <RightsEditor whose={!now.personal ? 'group' : mine ? 'mine' : 'theirs'} sees={now.canEdit ? 'holders' : barred ? 'nothing' : 'own'} rights={{ ...now, canEdit: canSave }} form={form}
              set={next => setEdit(edit ? { ...edit, form: next } : { from: now, form: next, ...(now.personal ? { rolesVersion } : {}) })} group={group} roles={roles ?? []}
              disabled={busy || !!held || stale || (now.personal && canSave && rolesVersion === undefined)} uncapped={uncapped} />
            {features.has('groups.receipts.list') && <Button variant="ghost" onClick={() => setReceipts(true)}>What it did</Button>}
            {receipts && <ReceiptsSheet directory={directory} group={group} botId={botId} abilities={abilities} onClose={() => setReceipts(false)} />}
          </>
        )}
      </div>
    </Sheet>
  )
}

/** From which of this person's own computers a bot is added: the only one, or the one they pick. */
export function AddYourBot({ computers, ...props }: Omit<Parameters<typeof AddBotSheet>[0], 'computer' | 'onBack'> & { computers: readonly OwnerComputer[] }) {
  const { directory: { session, sessionVersion }, group, onClose } = props
  const [nodeId, setNodeId] = useState(() => {
    const asked = askedComputer(signInOf(session), { groupId: group.groupId, memberId: group.myMemberId })
    if (asked) return asked
    if (props.first) return props.first.nodeId
    const connected = computers.filter(one => one.link)
    return connected.length === 1 ? connected[0]!.nodeId : undefined
  })
  const computer = computers.find(one => one.nodeId === nodeId)
  // Another sign-in, computer, access to it or member begins anew: nothing filled in is taken along.
  if (computer) {
    return <AddBotSheet key={JSON.stringify([session.profileId, session.sessionId, sessionVersion, group.groupId, group.myMemberId, computer.nodeId, computer.grant])} {...props} computer={computer}
      {...(computers.length > 1 ? { onBack: () => setNodeId(undefined) } : {})} />
  }
  return (
    <Sheet open title="Add your bot" onClose={() => onClose()}>
      <div className="mg-sheet mg-stack">
        <p>{computers.length ? 'Which computer is your bot on?' : 'None of your computers can do this now.'}</p>
        {computers.length > 0 && <div className="mg-card">{computers.map(one => (
          <button key={one.nodeId} type="button" className="mg-row" disabled={!one.link} onClick={() => setNodeId(one.nodeId)}>
            <span className="mg-name">{one.name}{!one.link && <small className="mg-plain">Can’t be reached now</small>}</span><ChevronRight size={18} aria-hidden />
          </button>
        ))}</div>}
      </div>
    </Sheet>
  )
}

/**
 * Adds one of this person's own bots, through the computer it is on: which, what for, who can use it, and where. New
 * abilities start at Only me. The person confirms on that computer, and only it says that the bot was added.
 */
function AddBotSheet({ directory, computer, offered, group, roles: listing, channels, first, done, onBack, onClose }: {
  directory: Directory; computer: OwnerComputer; /** The Group gives its roles now. */ offered: boolean; group: GroupInfo; roles: RolesRead
  channels: Pick<ChannelInfo, 'channelId' | 'name' | 'isGeneral'>[]
  /** The bot it opens with, and where that one is to go. */
  first?: { nodeId: string; mousseBotId: string; channelId: string }
  /** `botId`: of the one that was asked for here. */
  done(botId?: string): void; /** To the choice of computers, where there is one. */ onBack?(): void
  /** `waits`: the bot that was asked for here, and may still be added. */
  onClose(waits?: JoinableBot): void
}) {
  const { groupId, myMemberId: memberId } = group
  const { nodeId, name: where, grant, link } = computer
  const read = useRead(directory, offered ? JSON.stringify([nodeId, grant, groupId, memberId]) : undefined, () => link!.list({ groupId, memberId }), { keep: true, ready: !!link && settled(directory, groupId) })
  const list = read.value
  const roles = list?.roles.roles ?? []
  // The bot, and the list its sheet was opened with. A yes is to that one: another is never put in its place unsaid.
  const [opened, setOpened] = useState<{ bot: JoinableBot; snapshotId: string; rolesVersion: number; /** By ID: its adds set aside by then. */ past: string[] }>()
  const [changed, setChanged] = useState<Form>()
  const [channelId, setChannelId] = useState('')
  const asks = useOwnerAdds({ signIn: signInOf(directory.session), nodeId, grant, groupId, memberId }, link)
  // Of the bot whose sheet this is. One of another bot holds up nothing here.
  const add = asks.of(opened?.bot.mousseBotId)
  const pastOf = (mousseBotId: string) => asks.past.flatMap(one => (one.mousseBotId === mousseBotId ? [one.opId] : []))
  // Its add was set aside while this was open. What was filled in goes with it: another one is chosen anew, from the list.
  const lapsed = !!opened && pastOf(opened.bot.mousseBotId).some(opId => !opened.past.includes(opId))
  const open = isOpen(add)
  // The ID that what is filled in here was sent under.
  const [sentAs, setSentAs] = useState<string>()
  const wanted = useRef(first?.nodeId === nodeId ? first : undefined)
  useLayoutEffect(() => {
    const at = wanted.current, bot = list?.bots.find(one => one.mousseBotId === at?.mousseBotId)
    if (!at || !list) return
    wanted.current = undefined
    // One that is here, or on its way, says so in the list.
    if (!bot || bot.joined || isOpen(asks.of(bot.mousseBotId))) return
    setOpened({ bot, snapshotId: list.snapshotId, rolesVersion: list.rolesVersion, past: pastOf(bot.mousseBotId) })
    setChannelId(at.channelId)
  }, [list])
  const there = opened && list?.bots.find(one => one.mousseBotId === opened.bot.mousseBotId)
  // One that was sent stays as it was sent. Else it may have gone, or be here already.
  const sent = open && add?.opId === sentAs
  const bot = open ? (sent ? opened?.bot : undefined) : there && !there.joined && !lapsed ? there : undefined
  const start = bot && list && startOf(list.template, bot.about)
  // Nobody and no role that is gone is carried along, nor one that can't be looked up.
  const form = start && (sent ? changed ?? start : asShown(live(changed ?? start, start), group, roles))
  const missing = form && !open ? unfinished(form) : undefined
  const channel = channels.find(one => one.channelId === channelId)
  const moved = !open && !!bot && !!list && !!opened && (list.snapshotId !== opened.snapshotId || list.rolesVersion !== opened.rolesVersion
    || (add?.state === 'refused' && add.code === 'stale_revision'))
  // A yes that was refused is used up as well: also then the owner looks again before another.
  const looks = moved || (!!bot && add?.state === 'refused')
  // The Group's roles as this phone reads them are those the list was made with. If not, both are read once more, and
  // again when asked to.
  const apart = !!list && !!listing.value && list.rolesVersion !== listing.value.version
  const refresh = () => Promise.all([listing.again(), read.again()])
  const latest = useRef({ refresh, reread: directory.reread, done })
  latest.current = { refresh, reread: directory.reread, done }
  const pair = apart ? `${list?.snapshotId}:${listing.value?.version}` : ''
  useEffect(() => { if (pair) void latest.current.refresh() }, [pair])
  useEffect(() => {
    if (!lapsed) return
    setOpened(undefined); setChanged(undefined); setChannelId(''); setSentAs(undefined)
    void latest.current.refresh()
  }, [lapsed])
  // One the computer still holds, from before this app was started.
  const pending = read.loading || read.failed ? undefined : list?.pending
  useEffect(() => { for (const one of pending ?? []) asks.adopt(one) }, [pending])
  // Refused, a yes is used up: another counts only for what is read after it.
  const refused = asks.adds.filter(one => one.state === 'refused').map(one => one.opId).join()
  const [readAfter, setReadAfter] = useState('')
  useEffect(() => {
    if (!refused) return
    let current = true
    latest.current.reread?.()
    void latest.current.refresh().then(() => { if (current) setReadAfter(refused) })
    return () => { current = false }
  }, [refused])
  // Added while this was closed: the list says so. While it is open, it is done.
  const opening = useRef(true)
  const added = asks.adds.filter(one => one.state === 'added').map(one => one.mousseBotId).join('\n')
  useEffect(() => {
    const first = opening.current
    opening.current = false
    if (!added) return
    for (const mousseBotId of added.split('\n')) asks.forget(mousseBotId)
    if (!first) latest.current.done(add && add.opId === sentAs ? add.botId : undefined)
  }, [added])
  const stuck = !open && !!link && settled(directory, groupId) && (unread(listing) || (apart && !read.loading && !listing.loading))
  // A yes is to what is on screen, which is what there is now.
  const ready = !!link && offered && !open && !!form && !looks && !apart && !!listing.value && !listing.failed && !missing && !aboutTrouble(form.about, true) && !!channel
    && !read.loading && !read.failed && settled(directory, groupId)
  function press() {
    if (!ready || !form || !opened) return
    setChanged(form)
    setSentAs(asks.send({ groupId, channelId, mousseBotId: opened.bot.mousseBotId, snapshotId: opened.snapshotId, ...changeOf(form, true) }))
  }
  // What a refusal said was read.
  const close = () => { asks.forget(); asks.leave(); onClose(sent ? opened?.bot : undefined) }
  const back = () => {
    if (bot && !open) { asks.forget(bot.mousseBotId); setOpened(undefined); setChanged(undefined) } else if (onBack) { asks.forget(); onBack() } else close()
  }
  /** What there is now takes the place of what the sheet was opened with, before their eyes. */
  const look = () => {
    if (!there || !list) return
    asks.forget(there.mousseBotId)
    setOpened({ bot: there, snapshotId: list.snapshotId, rolesVersion: list.rolesVersion, past: pastOf(there.mousseBotId) })
    setChanged(form)
  }
  const nameOf = (mousseBotId: string) => (list?.bots.find(one => one.mousseBotId === mousseBotId) ?? (opened?.bot.mousseBotId === mousseBotId ? opened.bot : undefined))?.name ?? 'your bot'
  // The add itself never goes again. Where it stands is asked by hand, too, while that is not known.
  const checkOf = (one: Add) => isOpen(one) && (one.state === 'unknown' || one.unanswered) && <Button disabled={!link} onClick={() => asks.check(one.mousseBotId)}>Check status</Button>
  // In the sheet of a bot only what is about it; in the list all there is to say.
  const told = (bot ? (add && !moved ? [add] : []) : asks.adds).filter(one => one.state !== 'added')
  const footer = sent ? add && checkOf(add)
    : looks ? <Button variant="primary" disabled={!link || apart || (!!refused && readAfter !== refused) || read.loading || !!read.failed} onClick={look}>Look again</Button>
      : bot && <Button variant="primary" disabled={!ready} onClick={press}>{channel ? `Add to #${channel.name}` : 'Choose a channel'}</Button>
  return (
    <Sheet open title={bot ? `Add ${bot.name}` : 'Add your bot'} onClose={close} onBack={back} footer={footer ? <div className="mg-actions">{footer}</div> : undefined}>
      <div className="mg-sheet mg-stack">
        {told.map(one => {
          const name = nameOf(one.mousseBotId)
          // This one was refused, and the bot is here all the same: added on the computer, or by another phone. "Nothing was
          // added" would then read as if it were not.
          const here = one.state === 'refused' && !!list?.bots.find(own => own.mousseBotId === one.mousseBotId)?.joined
          return (
            <section key={one.opId} className="mg-stack" aria-label={`Adding ${name}`}>
              <Notice {...(isOpen(one) || here ? { tone: 'info' as const } : {})}>{here ? `${name} is in this Group already.` : addWords(one, name, where, !link)}</Notice>
              {!sent && checkOf(one)}
            </section>
          )
        })}
        {[...new Set(asks.past.map(one => one.mousseBotId))].filter(id => (bot ? id === bot.mousseBotId : !isOpen(asks.of(id)))).map(id => (
          <p key={id}>{`What became of an earlier request for ${nameOf(id)} isn’t known.`}</p>
        ))}
        {moved && <Notice>Something changed, so nothing was added. This is how it is now: go through it again.</Notice>}
        {!link && !told.some(isOpen) && <Notice tone="info">{`${where} can’t be reached now. Nothing is sent, and what you filled in stays here.`}</Notice>}
        {stuck && <><Notice>{apart ? 'The roles changed just now, so nothing can be added yet.' : 'Could not read the roles, so nothing can be added now.'}</Notice><Button onClick={() => void refresh()}>Read the roles again</Button></>}
        {missing && !moved && <p role="status">{missing}</p>}
        {!list && link && (read.failed ? <><Notice>{`Could not load your bots from ${where}.`}</Notice><Button onClick={() => void read.again()}>Try again</Button></> : <p role="status">Loading…</p>)}
        {list && !bot && (
          <section aria-label={`Your bots on ${where}`}>
            <h3>{`Your bots on ${where}`}</h3>
            <p>It starts fresh here: none of its memory, instructions or files come along.</p>
            <div className="mg-card">
              {list.bots.length === 0 && <p>You have no bots of your own yet.</p>}
              {list.bots.map(one => {
                // Asked for, with no end to it yet: nobody knows whether it is here, whatever this list says.
                const waits = isOpen(asks.of(one.mousseBotId))
                return (
                  <button key={one.mousseBotId} type="button" className="mg-row" disabled={one.joined || waits || !link}
                    onClick={() => { asks.forget(one.mousseBotId); setOpened({ bot: one, snapshotId: list.snapshotId, rolesVersion: list.rolesVersion, past: pastOf(one.mousseBotId) }); setChanged(undefined) }}>
                    {one.look && <GroupBotFace bot={{ botId: one.mousseBotId, look: one.look }} />}<span className="mg-name">{one.name}<small className="mg-plain">{waits ? 'Not confirmed yet' : one.joined ? 'Already here' : one.about}</small></span>{!one.joined && <ChevronRight size={18} aria-hidden />}
                  </button>
                )
              })}
            </div>
          </section>
        )}
        {bot && list && form && (
          <>
            <p>{`You confirm it on ${where}.`}</p>
            <RightsEditor whose="mine" rights={{ ...list.template, personal: true, canEdit: true }} form={form} set={setChanged} group={group} roles={roles} disabled={open || looks} />
            <section aria-label="Where">
              <h3>Where?</h3>
              <div className="mg-card">{channels.map(one => <Switch key={one.channelId} label={`#${one.name}`} disabled={open || looks} checked={one.channelId === channelId} toggle={() => setChannelId(one.channelId === channelId ? '' : one.channelId)} />)}</div>
              <p>You will read every conversation in the Group that {bot.name} is in.</p>
            </section>
          </>
        )}
      </div>
    </Sheet>
  )
}
