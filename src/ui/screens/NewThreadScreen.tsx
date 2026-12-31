import { LinkPreviewsContext } from '../links/LinkPreview'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type Computer, type ComposerCommand, type ComposerOptions, type ComputerSession, type ListProject, type ModelChoice, type PermissionMode, type ProjectBranches, type ThreadSummary } from '../../connection/types'
import { useComputer, useComputers, useComputerViews, useSpeech } from '../hooks/connection'
import { isLimited, mayWrite, refusalText } from '../../net/accessByPerson'
import { errorMessage } from '../hooks/useAsync'
import { describeChoice, listedChoice, nearestStricter } from '../lib/modelChoice'
import { accountOf } from '../lib/providerListings'
import { useRouter } from '../state/router'
import { Composer, type ComposerControls, type SendExtras } from '../components/Composer'
import { ModelSheet, PERMISSION_META, SelectionMark, SheetOption } from '../components/ComposerSheets'
import { AccessIcon, AccessOptions, SettingRow, choiceName } from '../components/ThreadTitleBar'
import { ThreadWelcome } from '../components/ThreadWelcome'
import { EmptyState } from '../components/EmptyState'
import { Check, ChevronLeft, Folder, GitBranch, Monitor, Zap } from '../components/icons'
import { IconButton, ListRow, Notice, StatusDot, TopBar } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { ProjectSheet } from './ProjectSheet'
import { mergedKey } from '../sidebar/model'
import { useProjectIcons } from '../sidebar/projectIcons'
import { COMPOSER_HANDOVER_EVENT, handoverOf, loadFavorites, loadLastComputer, loadLastProject, loadProjectChoice, loadProjectComputer, loadQuickChat, rememberProjectChoice, saveFavorites, saveLastComputer, saveLastProject, saveProjectComputer, saveQuickChat } from '../lib/composerPrefs'
import { defaultComputer, defaultProject, placeFor, projectGroupKey, projectGroups, quickChatComputer, sortedProjects, threadComputers, type ProjectGroup, type QuickChatReason } from '../lib/newThread'
import { pictureTiles, startFirstMessage } from '../lib/startThread'
import { sendQuietly } from '../lib/sendQuietly'
import { newThreadRefusal, THREAD_COMMANDS } from '../lib/threadCommands'
import { Outgoing } from '../timeline/OutgoingMessages'
import { StartingLine } from '../timeline/StartingLine'
import { beginNewThread, markNewThreadTrace } from '../../perf/newThread'

/** The list above the box shows none of a thread's own commands here. */
const NONE_OFFERED: readonly ComposerCommand[] = []

/**
 * A new thread, as the phone app's empty thread (ThreadWelcome.kt): a plain top bar, the outline Mousse mark and the
 * welcome line in the middle with the new thread's settings in one card under them (project, computer, worktree, then
 * model and access; the model picker sets the effort), and the thread's one-row composer at the bottom. The computer starts as the one last used;
 * sending creates the thread on it with these settings and opens it. Like the desktop, a project's new thread starts
 * with the model and checkout last picked for one there.
 *
 * The project comes first: the project list holds every computer's projects, those of the same name as one
 * choice, and picking one moves to the computer last used for it (else this one, else one online). The
 * computer list then says which computers have the project.
 *
 * Quick chat skips the choosing, as the desktop's Quick chat does: the thread starts in no project, without a worktree,
 * on a computer that is online now (the last used, else the one that adds devices, else the first online). The card
 * keeps only the computer it chose, with why, and the model and access.
 */
export function NewThreadScreen({ nodeId: askedNode, projectId: askedProject }: { nodeId?: string; projectId?: string }) {
  const router = useRouter()
  const computers = useComputers()
  const enrolled = useMemo(() => threadComputers(computers.data ?? []), [computers.data])
  const views = useComputerViews(useMemo(() => enrolled.map((entry) => ({ nodeId: entry.nodeId, connect: entry.online })), [enrolled]))
  const usable = useMemo(() => enrolled.filter((entry) => !isLimited(views.get(entry.nodeId)?.access)), [enrolled, views])
  const [nodeId, setNodeId] = useState<string | undefined>(() => askedNode ?? defaultComputer(usable, loadLastComputer())?.nodeId)
  const [picking, setPicking] = useState(false)
  const [pickingProject, setPickingProject] = useState(false)
  // The project the body should start on, for the computer it names (`group`: by name, once that computer lists its
  // projects); `pick` counts the choices, so the body drops picks made for the project before.
  const [asked, setAsked] = useState<{ nodeId?: string; projectId?: string; group?: string; pick: number }>(() => ({ nodeId: askedNode, projectId: askedProject, pick: 0 }))
  // The project the body shows now ('' for none), to carry it to another computer.
  const [current, setCurrent] = useState<{ nodeId: string; projectId: string; name?: string }>()
  // The project shown before No project was picked, for the No project chip to go back to.
  const [returnTo, setReturnTo] = useState<{ nodeId: string; projectId: string; name?: string }>()
  // Quick chat opens as the last new thread was made, unless the screen was opened for a computer or a project.
  const [quick, setQuick] = useState(() => !askedNode && askedProject === undefined && loadQuickChat())
  // The computer picked for Quick chat on this screen; none lets Quick chat choose one that is online.
  const [quickPick, setQuickPick] = useState<string>()
  const quickChoice = useMemo(() => quickChatComputer(usable, { picked: quickPick, lastUsed: loadLastComputer() }), [usable, quickPick])

  const groups = useMemo(
    () => projectGroups(usable.flatMap((entry) => {
      const projects = views.get(entry.nodeId)?.lists?.projects
      return projects ? [{ nodeId: entry.nodeId, projects }] : []
    })),
    [usable, views],
  )
  const online = useMemo(() => new Set(usable.filter((entry) => entry.online).map((entry) => entry.nodeId)), [usable])
  const nameOf = (id: string) => usable.find((entry) => entry.nodeId === id)?.name ?? 'Computer'
  // Each project's real icon, read through the computer it is listed on, as on Home's rows.
  const iconProjects = useMemo(() => groups.map((group) => ({ id: mergedKey(group.places[0]!.nodeId, group.places[0]!.projectId), name: group.name })) as ListProject[], [groups])
  const projectIcons = useProjectIcons(iconProjects, useCallback((id: string) => {
    const view = views.get(id)
    return view?.link === 'open' ? view.session : undefined
  }, [views]))
  const currentGroup = current?.projectId ? groups.find((group) => group.places.some((place) => place.nodeId === current.nodeId && place.projectId === current.projectId)) : undefined

  const choose = (next: string, projectId?: string, group?: string) => {
    setNodeId(next)
    setAsked((value) => ({ nodeId: next, ...(projectId !== undefined ? { projectId } : {}), ...(group ? { group } : {}), pick: value.pick + 1 }))
  }
  const pickGroup = (group: ProjectGroup | undefined) => {
    setPickingProject(false)
    if (!group) {
      if (current?.projectId) setReturnTo({ nodeId: current.nodeId, projectId: current.projectId, ...(current.name ? { name: current.name } : {}) })
      if (nodeId) choose(nodeId, '')
      return
    }
    const place = placeFor(group, { lastUsed: loadProjectComputer(group.key), current: nodeId, online })
    if (place) choose(place.nodeId, place.projectId)
  }
  // The No project chip: on, the thread starts in no project on this computer. Off, it goes back to a project on this
  // computer: the project shown before, else one of its name, else the computer's last used or first. The chip never
  // moves to another computer: when this one lists no project, the Project sheet opens to pick where.
  const toggleNoProject = (on: boolean) => {
    if (on) { pickGroup(undefined); return }
    const here = sortedProjects(nodeId ? views.get(nodeId)?.lists?.projects ?? [] : [])
    const name = returnTo?.name ? projectGroupKey(returnTo.name) : undefined
    const local =
      (returnTo && returnTo.nodeId === nodeId && here.some((project) => project.id === returnTo.projectId) ? returnTo.projectId : undefined)
      ?? (name ? here.find((project) => projectGroupKey(project.name) === name)?.id : undefined)
      ?? (nodeId ? defaultProject(here, undefined, loadLastProject(nodeId) || undefined) : '')
    if (nodeId && local) choose(nodeId, local)
    else setPickingProject(true)
  }
  // Quick chat on or off. Off goes back to the computer and project shown before; either way drops the worktree and
  // model picked for the other.
  const toggleQuick = (on: boolean) => {
    setQuick(on)
    setQuickPick(undefined)
    setAsked((value) => ({ ...value, pick: value.pick + 1 }))
  }
  // Another computer keeps the project when it has one of the same name.
  const pickComputer = (next: string) => {
    setPicking(false)
    if (quick) { setQuickPick(next); return }
    if (next === nodeId) return
    const place = currentGroup?.places.find((entry) => entry.nodeId === next)
    // Before that computer lists its projects, the project is kept by name and found once they arrive.
    choose(next, place ? place.projectId : current?.projectId === '' ? '' : undefined, place ? undefined : currentGroup?.key.split('\u0000')[0])
  }

  // The list, and what each computer lets this phone do, may arrive after the screen opened.
  useEffect(() => {
    if (usable.length && !usable.some((entry) => entry.nodeId === nodeId)) setNodeId(defaultComputer(usable, loadLastComputer())?.nodeId)
  }, [nodeId, usable])

  // With no computer online, Quick chat stays on the computer the screen would use, which shows it is offline.
  const computer = (quick ? quickChoice?.computer : undefined) ?? usable.find((entry) => entry.nodeId === nodeId)
  const lastUsed = loadLastComputer()
  const back = <IconButton label="Back" onClick={router.pop}><ChevronLeft size={22} /></IconButton>

  return (
    <main className="m-screen">
      <TopBar leading={back} title="New thread" />
      {computer ? (
        <NewThreadBody
          key={computer.nodeId}
          computer={computer}
          askedProject={quick ? '' : computer.nodeId === asked.nodeId ? asked.projectId : undefined}
          askedGroup={!quick && computer.nodeId === asked.nodeId ? asked.group : undefined}
          pick={asked.pick}
          onPickComputer={() => setPicking(true)}
          onPickProject={() => setPickingProject(true)}
          canPickProject={groups.length > 0}
          onNoProject={toggleNoProject}
          quick={quick ? {
            ...(quickChoice ? { reason: quickChoice.reason } : {}),
            ...(quickChoice && quickChoice.reason !== 'picked' && quickChoice.reason !== 'last' && lastUsed && usable.some((entry) => entry.nodeId === lastUsed) ? { offlineLast: nameOf(lastUsed) } : {}),
          } : undefined}
          onQuickChat={toggleQuick}
          onChosen={setCurrent}
        />
      ) : (
        <div className="m-scroll"><div className="m-content">
          {enrolled.length
            ? <EmptyState title="No computer to run it on" body="Your computers don’t let this phone start threads. Ask their owner for Full." />
            : <EmptyState title="No computers yet" body="Threads run on your computers. They show here once this phone is added to them." />}
        </div></div>
      )}
      <Sheet open={picking} title="Run on" onClose={() => setPicking(false)}>
        <div className="m-list">
          {usable.map((entry) => {
            const has = currentGroup ? currentGroup.places.some((place) => place.nodeId === entry.nodeId) : undefined
            const state = entry.online ? 'Online' : 'Offline'
            return (
              <ListRow
                key={entry.nodeId}
                leading={<span className="m-row__icon"><Monitor /><StatusDot state={entry.online ? 'online' : 'offline'} /></span>}
                title={entry.name}
                detail={has === undefined ? state : has ? `${state} · Has ${currentGroup!.name}` : `${state} · No ${currentGroup!.name} here`}
                trailing={entry.nodeId === computer?.nodeId ? <Check size={18} /> : undefined}
                // Quick chat runs only on a computer that is online now.
                disabled={quick && !entry.online}
                onClick={() => pickComputer(entry.nodeId)}
              />
            )
          })}
        </div>
      </Sheet>
      <ProjectSheet
        open={pickingProject}
        groups={groups}
        current={current?.projectId === '' ? '' : currentGroup?.key}
        noProjectDetail={computer ? `On ${computer.name}` : undefined}
        nameOf={nameOf}
        online={online}
        pathOf={usable.length === 1 ? (place) => views.get(place.nodeId)?.lists?.projects.find((project) => project.id === place.projectId)?.path : undefined}
        icons={projectIcons}
        onPick={pickGroup}
        onClose={() => setPickingProject(false)}
      />
    </main>
  )
}

/** What the card says of Quick chat's computer: why it was chosen. One picked on the screen needs no reason. */
const QUICK_REASON: Record<QuickChatReason, string | undefined> = { picked: undefined, last: 'Last used', main: 'Online now', online: 'Online now' }

function NewThreadBody({ computer, askedProject, askedGroup, pick, onPickComputer, onPickProject, canPickProject, onNoProject, quick, onQuickChat, onChosen }: {
  computer: Computer
  askedProject?: string
  /** A project to find by name (projectGroupKey) once this computer lists its projects. */
  askedGroup?: string
  /** Changes with each project choice; the body stays mounted, so an unsent message and its images stay. */
  pick: number
  onPickComputer(): void
  onPickProject(): void
  /** Another computer's projects are listed: the project can be picked while this computer's are not. */
  canPickProject: boolean
  /** The No project chip: true starts the thread in no project on this computer, false goes back to a project. */
  onNoProject(on: boolean): void
  /**
   * Quick chat is on: no project and no worktree, on this computer chosen for being online (`reason`; none while no
   * computer is online). `offlineLast` names the last used computer when it was passed over for being offline.
   */
  quick?: { reason?: QuickChatReason; offlineLast?: string }
  onQuickChat(on: boolean): void
  /** The project shown now, on this computer ('' for none). */
  onChosen(choice: { nodeId: string; projectId: string; name?: string }): void
}) {
  const router = useRouter()
  const { lists, session, link: linkState, error: linkError, store } = useComputer(computer.nodeId)
  const speech = useSpeech(session?.speech, computer.nodeId)
  const projects = useMemo(() => sortedProjects(lists?.projects ?? []), [lists?.projects])
  const [worktreePick, setWorktreePick] = useState<boolean>()
  // The branch a new worktree starts from, as picked here ('' for the folder's own branch).
  const [branchPick, setBranchPick] = useState<string>()
  const [error, setError] = useState<string>()
  const [draftLength, setDraftLength] = useState(0)

  // Until the user picks one: the project asked for, the last used, or the computer's first.
  const byName = askedGroup ? projects.find((entry) => projectGroupKey(entry.name) === askedGroup)?.id : undefined
  const chosen = lists ? defaultProject(projects, askedProject ?? byName, loadLastProject(computer.nodeId)) : askedProject ?? ''
  // What this project's last new thread started with. Picking another project drops the picks made for this one.
  const remembered = useMemo(() => loadProjectChoice(computer.nodeId, chosen), [computer.nodeId, chosen])
  const settings = useNewThreadSettings(session, chosen, remembered.model)
  const { options, choice, model, modes, access, missingMode } = settings
  const [open, setOpen] = useState<'model' | 'access' | 'worktree'>()
  // A new project choice drops the worktree and model picked for the last one.
  const firstPick = useRef(pick)
  const clearModelPick = settings.clearPick
  useEffect(() => {
    if (pick === firstPick.current) return
    setWorktreePick(undefined)
    setBranchPick(undefined)
    clearModelPick()
    // Only a new choice resets; clearPick is a fresh function each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick])
  // A pick is remembered for the project at once, as the draft is kept, so it is still there when the app comes back
  // from the background or the page reloads, before the thread is made. Each runs only for a new pick.
  const userPick = settings.userPick
  useEffect(() => {
    if (userPick) rememberProjectChoice(computer.nodeId, chosen, { model: userPick })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userPick])
  useEffect(() => {
    if (worktreePick !== undefined) rememberProjectChoice(computer.nodeId, chosen, { worktree: worktreePick, ...(branchPick !== undefined ? { baseBranch: branchPick } : {}) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worktreePick, branchPick])
  const worktree = !!chosen && (worktreePick ?? remembered.worktree ?? false)
  const branches = useProjectBranches(session, chosen)
  // A remembered branch the project no longer has starts from the folder's branch instead.
  const wanted = branchPick ?? remembered.baseBranch ?? ''
  const baseBranch = wanted && (!branches || branches.branches.includes(wanted)) && wanted !== branches?.current ? wanted : ''
  const worktreeLabel = workspaceLabel(worktree, branches?.current ?? null, baseBranch)
  const project = projects.find((entry) => entry.id === chosen)
  const projectLabel = project?.name ?? (chosen && !lists ? 'Project' : 'No project')
  // Pressed once the computer's projects are read, so a project still loading does not flash as none.
  const noProject = !!lists && chosen === ''
  const projectName = project?.name
  useEffect(() => {
    if (lists) onChosen({ nodeId: computer.nodeId, projectId: chosen, ...(projectName ? { name: projectName } : {}) })
  }, [lists, onChosen, computer.nodeId, chosen, projectName])

  // The message being started: it shows at once, with "Starting…" under it, while the computer makes the thread.
  // `handover`: the computer's handover count as it was sent; once it moved, the message was the last person's and shows
  // no more.
  const [starting, setStarting] = useState<{ text: string; images: SendExtras['images']; at: number; handover: number }>()
  useEffect(() => {
    const key = `${computer.nodeId}.new`
    const take = () => setStarting((now) => (now && handoverOf(key) !== now.handover ? undefined : now))
    window.addEventListener(COMPOSER_HANDOVER_EVENT, take)
    return () => window.removeEventListener(COMPOSER_HANDOVER_EVENT, take)
  }, [computer.nodeId])
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  // A thread's own commands have no thread to run in yet: said here, not sent to the agent as text.
  const runCommand = async (name: string, args: string): Promise<boolean> => {
    const refusal = newThreadRefusal(name, args)
    setError(refusal)
    if (refusal) return false
    router.push({ name: 'usage' })
    return true
  }
  const send = async (text: string, extras: SendExtras): Promise<boolean> => {
    if (!session) return false
    setError(undefined)
    if (access && modes.length && !modes.includes(access)) {
      setOpen('access')
      return false
    }
    const trace = beginNewThread()
    const handover = handoverOf(`${computer.nodeId}.new`)
    setStarting({ text, images: extras.images, at: Date.now(), handover })
    // One key on every attempt: a thread made while the link dropped is the same thread when it is asked again.
    const key = crypto.randomUUID()
    const input = { projectId: chosen, ...(worktree ? { worktreeEnabled: true, ...(baseBranch ? { baseBranch } : {}) } : {}), ...(model ? { model } : {}), ...(access ? { permissionMode: access } : {}), clientRequestId: key }
    let created: ThreadSummary | undefined
    let failure: unknown
    const signal = store.threadSendSignal()
    // Keeps the computer's link reconnecting while the thread is asked for, also once this screen went.
    const unkeep = store.subscribe(() => undefined)
    try {
      await sendQuietly<ComputerSession>(async (_first, current) => {
        // The phone changed hands since the message was sent, maybe while a dropped link waited: no try, also once the
        // link is back, makes a thread with the last person's settings under the next person's grant.
        if (handoverOf(`${computer.nodeId}.new`) !== handover) return { failure: new Error('The phone changed hands.') }
        try {
          created = await (current ?? session).createThread(input)
          return true
        } catch (cause) {
          failure = cause
          return { failure: cause }
        }
      }, {
        gate: () => store.whenOpen(false).catch((cause: unknown) => {
          failure = cause
          throw cause
        }),
      })
    } finally {
      unkeep()
    }
    // The phone changed hands meanwhile: the message, and a thread made for it, were the last person's. Nothing of them
    // shows, and the screen stays the next person's.
    const handedOver = handoverOf(`${computer.nodeId}.new`) !== handover
    if (!created) {
      if (shown.current && !handedOver) {
        setStarting(undefined)
        setError(errorMessage(failure))
      }
      return false
    }
    if (handedOver) return true
    trace.threadId = created.id
    markNewThreadTrace(trace, 'created')
    saveLastComputer(computer.nodeId)
    saveQuickChat(!!quick)
    // A Quick chat keeps the project a new thread on this computer starts in otherwise.
    if (!quick) saveLastProject(computer.nodeId, chosen)
    if (project) saveProjectComputer(projectGroupKey(project.name), computer.nodeId)
    rememberProjectChoice(computer.nodeId, chosen, { worktree, baseBranch, ...(settings.userPick ? { model: settings.userPick } : {}) })
    // The thread opens now, with the message at its end, and reads from the computer while the message goes.
    startFirstMessage({
      store,
      threadId: created.id,
      text,
      options: { ...(extras.mode ? { mode: extras.mode } : {}), ...(extras.images?.length ? { images: extras.images } : {}) },
      trace,
      signal,
      handover,
    })
    // Left meanwhile (Back): the message still goes, and the thread is in the list, but the screen is not taken over.
    if (shown.current) router.replace({ name: 'thread', nodeId: computer.nodeId, threadId: created.id })
    return true
  }

  const noneOnline = !!quick && !quick.reason
  const status =
    noneOnline ? 'No computer is online. Open Mousse on one to chat.'
    : linkState === 'open' ? (session && !mayWrite(session.access) ? refusalText(session.access) : undefined)
    : linkState === 'error' || linkState === 'closed' ? linkError ?? `${computer.name} is offline. Open Mousse on it to start a thread there.`
    : linkState === 'removed' ? `${computer.name} removed this phone.`
    : !computer.online ? `${computer.name} is offline. Open Mousse on it to start a thread there.`
    : undefined

  const providers = options?.providers ?? []
  const modelName = choiceName(describeChoice(providers, choice))
  const close = () => setOpen(undefined)

  return (
    <div className="m-thread m-new-thread">
      {starting ? (
        // Sent: the message shows where the thread will show it, with "Starting…" under it, until the thread opens.
        <div className="m-thread__scroll">
          <div className="m-transcript" role="log" aria-busy="true">
            <Outgoing scope={`${computer.nodeId}.new`} message={{ id: 'starting', text: starting.text, tiles: pictureTiles(starting.images), createdAt: starting.at, state: 'sending' }} />
            <StartingLine />
          </div>
        </div>
      ) : (
      <div className="m-new-thread__stage">
        <div className="m-new-thread__center">
          <ThreadWelcome key={computer.nodeId} seed={computer.nodeId} draftLength={draftLength} />
          {/* Quick choices above the project: Quick chat, and No project in one tap. Quick chat already has no project,
              and No project hides when there is no project to leave or go back to. */}
          <div className="m-new-thread__quick">
            <button type="button" className="m-chip m-chip--icon" aria-pressed={!!quick} onClick={() => onQuickChat(!quick)}>
              <Zap size={16} aria-hidden="true" />
              Quick chat
            </button>
            {!quick && (canPickProject || projects.length > 0) && (
              <button type="button" className="m-chip m-chip--icon" aria-pressed={noProject} onClick={() => onNoProject(!noProject)}>
                <span className="m-no-project-mark" aria-hidden="true" />
                No project
              </button>
            )}
          </div>
          {/* As the phone app's empty thread (ThreadWelcome.kt): the new thread's settings in one card under the mark. */}
          <div className="m-new-thread__settings" role="group" aria-label="New thread settings">
            {quick ? (
              <SettingRow
                label="Runs on"
                value={noneOnline ? 'None online' : computer.name}
                {...(quick.reason && QUICK_REASON[quick.reason] ? { detail: QUICK_REASON[quick.reason] } : {})}
                icon={<Monitor size={24} />}
                onClick={onPickComputer}
              />
            ) : (
              <>
                <SettingRow label="Project" value={projectLabel} icon={<Folder size={24} />} disabled={!lists && !canPickProject} onClick={onPickProject} />
                <SettingRow label="Computer" value={computer.name} icon={<Monitor size={24} />} onClick={onPickComputer} />
                <SettingRow
                  label="Worktree"
                  value={chosen ? worktreeLabel : 'Pick a project first'}
                  icon={<GitBranch size={24} />}
                  disabled={!chosen}
                  onClick={() => setOpen('worktree')}
                />
              </>
            )}
            {options && (
              <>
                <SettingRow label="Model" value={modelName} icon={<SelectionMark providers={providers} instanceId={choice?.instanceId} size={24} />} onClick={() => setOpen('model')} />
                <SettingRow label="Access" value={access ? PERMISSION_META[access].label : 'Default'} detail={missingMode} icon={<AccessIcon mode={access} />} warning={access === 'full'} disabled={!modes.length} onClick={() => setOpen('access')} />
              </>
            )}
          </div>
          {quick && !noneOnline && (
            <p className="m-new-thread__hint">{quick.offlineLast ? `${quick.offlineLast} (last used) is offline. ` : ''}No project, no worktree.</p>
          )}
        </div>
      </div>
      )}
      <div className="m-thread__composer">
        {status && <Notice tone="info">{status}</Notice>}
        {error && <Notice>{error}</Notice>}
        <LinkPreviewsContext.Provider value={session?.linkPreviews}>
        <Composer
          active={false}
          disabled={!mayWrite(session?.access) || noneOnline || !!starting}
          draftKey={`${computer.nodeId}.new`}
          controls={settings.controls}
          ownCommands={{ list: THREAD_COMMANDS, offered: NONE_OFFERED, run: runCommand }}
          speech={speech}
          onSend={send}
          onStop={() => undefined}
          onDraftLength={setDraftLength}
          oneRow
        />
        </LinkPreviewsContext.Provider>
      </div>
      <Sheet open={open === 'worktree'} title="Where to work" onClose={close}>
        <WorktreeOptions
          branches={branches}
          worktree={worktree}
          baseBranch={baseBranch}
          onPick={(nextWorktree, branch) => {
            close()
            setWorktreePick(nextWorktree)
            if (nextWorktree) setBranchPick(branch)
          }}
        />
      </Sheet>
      {options && (
        <>
          <ModelSheet
            open={open === 'model'}
            onClose={close}
            providers={providers}
            choice={choice}
            favorites={settings.favorites}
            onToggleFavorite={settings.toggleFavorite}
            onSelect={settings.selectModel}
            access={access}
          />
          <Sheet open={open === 'access'} title="Access" onClose={close}>
            {missingMode && <p className="m-settings__note">{missingMode}.</p>}
            <AccessOptions modes={modes} selected={access} onPick={(mode) => { close(); settings.selectAccess(mode) }} />
          </Sheet>
        </>
      )}
    </div>
  )
}

/**
 * The new thread's model and access, before the thread exists: the user's pick, else the project's remembered model
 * while the computer still offers it, else the default the computer gives for the project. The thread is made with what is shown.
 */
function useNewThreadSettings(session: ComputerSession | undefined, projectId: string, remembered: ModelChoice | undefined): {
  options?: ComposerOptions
  /** The choice shown: the pick, else the computer's default. */
  choice?: ModelChoice
  /** Skills and the skill picker for the composer; the model lives in the settings above it. */
  controls?: ComposerControls
  /** `choice` while the computer lists it: what the thread is made with. */
  model?: ModelChoice
  /** The choice the person made on this page, to remember for the project. */
  userPick?: ModelChoice
  selectModel(choice: ModelChoice): void
  /** The modes the model has. */
  modes: readonly PermissionMode[]
  /** The mode shown: the pick, else the project's default or the nearest stricter one the model has. */
  access?: PermissionMode
  /** Said while the model doesn't have the mode picked, or the default. */
  missingMode?: string
  selectAccess(mode: PermissionMode): void
  favorites: Set<string>
  toggleFavorite(key: string): void
  /** Drops the model pick, for another project: a pick for one project does not carry over. */
  clearPick(): void
} {
  const [found, setFound] = useState<{ projectId: string; options: ComposerOptions }>()
  const options = found?.options
  const [userPick, setPicked] = useState<ModelChoice>()
  const [accessPick, setAccessPick] = useState<PermissionMode>()
  const rememberedOffered = useMemo(() => remembered && options ? listedChoice(options.providers, remembered) : undefined, [remembered, options])
  const picked = userPick ?? rememberedOffered
  const [favorites, setFavorites] = useState(() => (session ? loadFavorites(session.nodeId) : new Set<string>()))

  useEffect(() => {
    if (!session) return undefined
    let cancelled = false
    setFavorites(loadFavorites(session.nodeId))
    // The models the project offers and the mode it starts in: the computer checks the pick in the new thread's project.
    session.composerOptions(projectId ? { projectId } : {}).then((value) => { if (!cancelled) setFound({ projectId, options: value }) }, () => undefined)
    return () => { cancelled = true }
  }, [session, projectId])

  const choice = picked ?? options?.defaultModel
  const model = choice && options ? listedChoice(options.providers, choice) : undefined
  const account = accountOf(options?.providers ?? [], model?.instanceId)
  const modes = account?.modes ?? []
  // Another project's default is never used: until this one's is read, the row says Default and the computer decides.
  const wanted = accessPick ?? (found?.projectId === projectId ? options?.permission?.defaultMode : undefined)
  const missing = !!account && !!wanted && !modes.includes(wanted)
  const stricter = missing && !accessPick ? nearestStricter(wanted, modes) : undefined
  // No model listed: the computer chooses that and the mode, unless one was picked.
  const access = stricter ?? (account ? wanted : accessPick)
  const controls: ComposerControls | undefined = session && options ? {
    skills: options.skills,
    // A new thread has nothing to stop, steer or start again: only the skill picker applies.
    commands: options.commands.filter((command) => command.name === 'skills'),
  } : undefined
  return {
    ...(options ? { options } : {}),
    ...(choice ? { choice } : {}),
    ...(controls ? { controls } : {}),
    ...(model ? { model } : {}),
    ...(userPick ? { userPick } : {}),
    selectModel: setPicked,
    modes,
    ...(access ? { access } : {}),
    ...(missing ? { missingMode: `${account.label} has no ${PERMISSION_META[wanted].label}` } : {}),
    selectAccess: setAccessPick,
    favorites,
    toggleFavorite: (key) => setFavorites((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      if (session) saveFavorites(session.nodeId, next)
      return next
    }),
    clearPick: () => setPicked(undefined),
  }
}

/**
 * The text on the Worktree row, as the desktop's branch button (workspaceChoiceLabel): the branch a new worktree starts
 * from (`main (new)`), or the project folder's own branch. Before the branches are read it names the choice instead.
 */
export function workspaceLabel(worktree: boolean, current: string | null, baseBranch: string): string {
  if (worktree) {
    const base = baseBranch || current
    return base ? `${base} (new)` : 'New worktree'
  }
  return current ?? 'Current checkout'
}

/** The project's branches, read when the project changes; null while unknown or when the computer has no answer. */
function useProjectBranches(session: ComputerSession | undefined, projectId: string): ProjectBranches | null {
  const [found, setFound] = useState<{ key: string; branches: ProjectBranches | null }>()
  const key = `${session?.nodeId ?? ''}\u0000${projectId}`
  useEffect(() => {
    if (!session?.projectBranches || !projectId) return undefined
    let live = true
    session.projectBranches(projectId).then((branches) => { if (live) setFound({ key, branches }) }, () => { if (live) setFound({ key, branches: null }) })
    return () => { live = false }
  }, [session, projectId, key])
  return found?.key === key ? found.branches : null
}

/**
 * Where the new thread works, as the desktop's branch picker: a new worktree from one of the project's branches
 * (`main (new)`, the folder's branch first), then, past a line, the project folder as it is. Without the branch list
 * (an older computer, or one that does not answer this phone) it offers the two choices alone.
 */
export function WorktreeOptions({ branches, worktree, baseBranch, onPick }: {
  branches: ProjectBranches | null
  worktree: boolean
  baseBranch: string
  onPick(worktree: boolean, baseBranch: string): void
}) {
  const current = branches?.current ?? null
  const names = branches ? [...(current && branches.branches.includes(current) ? [current] : []), ...branches.branches.filter((name) => name !== current)] : []
  return (
    <div className="m-options" role="menu" aria-label="Where to work">
      {names.length ? names.map((name) => (
        <SheetOption
          key={name}
          selected={worktree && (baseBranch || current) === name}
          leading={<GitBranch size={20} />}
          title={`${name} (new)`}
          detail={name === current ? 'A new worktree from the folder’s branch' : 'A new worktree from this branch'}
          onClick={() => onPick(true, name === current ? '' : name)}
        />
      )) : (
        <SheetOption selected={worktree} leading={<GitBranch size={20} />} title="New worktree" detail="On a new branch" onClick={() => onPick(true, '')} />
      )}
      <div className="m-options__separator" role="separator" />
      <SheetOption
        selected={!worktree}
        leading={<Folder size={20} />}
        title="current"
        detail={current ? `The project folder, on ${current}` : 'The project folder as it is'}
        onClick={() => onPick(false, '')}
      />
    </div>
  )
}
