import { useEffect, useMemo, useRef, useState } from 'react'
import type { Computer, ComposerOptions, ComputerSession, ModelSelection } from '../../connection/types'
import { useComputer, useComputers, useComputerViews } from '../hooks/connection'
import { errorMessage } from '../hooks/useAsync'
import { useRouter } from '../state/router'
import { Composer, type ComposerControls, type SendExtras } from '../components/Composer'
import { shownPermission } from '../components/ComposerSheets'
import { ThreadWelcome } from '../components/ThreadWelcome'
import { EmptyState } from '../components/EmptyState'
import { Check, ChevronDown, ChevronLeft, Folder, GitBranch, Monitor } from '../components/icons'
import { IconButton, ListRow, Notice, StatusDot, TopBar } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { loadFavorites, loadLastComputer, loadLastProject, loadProjectChoice, loadProjectComputer, rememberProjectChoice, saveFavorites, saveLastComputer, saveLastProject, saveProjectComputer } from '../lib/composerPrefs'
import { defaultComputer, defaultProject, offersModel, placeFor, projectGroupKey, projectGroups, sortedProjects, threadComputers, type ProjectGroup } from '../lib/newThread'

/**
 * A new thread, like the desktop's start page: the outline logo and "What should we build?" over the
 * composer, which carries the workspace strip (project, computer, worktree) as a tab on its top edge.
 * The computer starts as the one last used; sending creates the thread on it and opens it. Like the
 * desktop, a project's new thread starts with the model and checkout last picked for one there.
 *
 * The project comes first: the project list holds every computer's projects, those of the same name as one
 * choice, and picking one moves to the computer last used for it (else this one, else one online). The
 * computer list then says which computers have the project.
 */
export function NewThreadScreen({ nodeId: askedNode, projectId: askedProject }: { nodeId?: string; projectId?: string }) {
  const router = useRouter()
  const computers = useComputers()
  const usable = useMemo(() => threadComputers(computers.data ?? []), [computers.data])
  const [nodeId, setNodeId] = useState<string | undefined>(() => askedNode ?? defaultComputer(computers.data ?? [], loadLastComputer())?.nodeId)
  const [picking, setPicking] = useState(false)
  const [pickingProject, setPickingProject] = useState(false)
  // The project the body should start on, for the computer it names (`group`: by name, once that computer lists its
  // projects); `pick` counts the choices, so the body drops picks made for the project before.
  const [asked, setAsked] = useState<{ nodeId?: string; projectId?: string; group?: string; pick: number }>(() => ({ nodeId: askedNode, projectId: askedProject, pick: 0 }))
  // The project the body shows now ('' for none), to carry it to another computer.
  const [current, setCurrent] = useState<{ nodeId: string; projectId: string; name?: string }>()

  const entries = useMemo(() => usable.map((entry) => ({ nodeId: entry.nodeId, connect: entry.online })), [usable])
  const views = useComputerViews(entries)
  const groups = useMemo(
    () => projectGroups(usable.flatMap((entry) => {
      const projects = views.get(entry.nodeId)?.lists?.projects
      return projects ? [{ nodeId: entry.nodeId, projects }] : []
    })),
    [usable, views],
  )
  const online = useMemo(() => new Set(usable.filter((entry) => entry.online).map((entry) => entry.nodeId)), [usable])
  const nameOf = (id: string) => usable.find((entry) => entry.nodeId === id)?.name ?? 'Computer'
  const currentGroup = current?.projectId ? groups.find((group) => group.places.some((place) => place.nodeId === current.nodeId && place.projectId === current.projectId)) : undefined

  const choose = (next: string, projectId?: string, group?: string) => {
    setNodeId(next)
    setAsked((value) => ({ nodeId: next, ...(projectId !== undefined ? { projectId } : {}), ...(group ? { group } : {}), pick: value.pick + 1 }))
  }
  const pickGroup = (group: ProjectGroup | undefined) => {
    setPickingProject(false)
    if (!group) { if (nodeId) choose(nodeId, ''); return }
    const place = placeFor(group, { lastUsed: loadProjectComputer(group.key), current: nodeId, online })
    if (place) choose(place.nodeId, place.projectId)
  }
  // Another computer keeps the project when it has one of the same name.
  const pickComputer = (next: string) => {
    setPicking(false)
    if (next === nodeId) return
    const place = currentGroup?.places.find((entry) => entry.nodeId === next)
    // Before that computer lists its projects, the project is kept by name and found once they arrive.
    choose(next, place ? place.projectId : current?.projectId === '' ? '' : undefined, place ? undefined : currentGroup?.key.split('\u0000')[0])
  }

  // The list may arrive after the screen opened.
  useEffect(() => {
    if (!nodeId && usable.length) setNodeId(defaultComputer(usable, loadLastComputer())?.nodeId)
  }, [nodeId, usable])

  const computer = usable.find((entry) => entry.nodeId === nodeId)
  const back = <IconButton label="Back" onClick={router.pop}><ChevronLeft size={22} /></IconButton>

  return (
    <main className="m-screen">
      <TopBar leading={back} title="New thread" />
      {computer ? (
        <NewThreadBody
          key={computer.nodeId}
          computer={computer}
          askedProject={computer.nodeId === asked.nodeId ? asked.projectId : undefined}
          askedGroup={computer.nodeId === asked.nodeId ? asked.group : undefined}
          pick={asked.pick}
          onPickComputer={() => setPicking(true)}
          onPickProject={() => setPickingProject(true)}
          canPickProject={groups.length > 0}
          onChosen={setCurrent}
        />
      ) : (
        <div className="m-scroll"><div className="m-content">
          <EmptyState title="No computers yet" body="Threads run on your computers. They show here once this phone is added to them." />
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
                trailing={entry.nodeId === nodeId ? <Check size={18} /> : undefined}
                onClick={() => pickComputer(entry.nodeId)}
              />
            )
          })}
        </div>
      </Sheet>
      <Sheet open={pickingProject} title="Project" onClose={() => setPickingProject(false)}>
        <div className="m-list">
          <ListRow
            leading={<Folder />}
            title="No project"
            detail={computer ? `On ${computer.name}` : undefined}
            trailing={current?.projectId === '' ? <Check size={18} /> : undefined}
            onClick={() => pickGroup(undefined)}
          />
          {groups.map((group) => {
            const chosen = !!currentGroup && currentGroup.key === group.key
            // Where it can start now: an offline computer is named so.
            const where = group.places.map((place) => `${nameOf(place.nodeId)}${online.has(place.nodeId) ? '' : ' (offline)'}`).join(', ')
            const path = group.places.length === 1 && usable.length === 1
              ? views.get(group.places[0]!.nodeId)?.lists?.projects.find((project) => project.id === group.places[0]!.projectId)?.path
              : undefined
            return (
              <ListRow
                key={group.key}
                leading={<Folder />}
                title={group.name}
                detail={path ?? where}
                trailing={chosen ? <Check size={18} /> : undefined}
                onClick={() => pickGroup(group)}
              />
            )
          })}
          {!groups.length && <p className="m-sb-empty">Projects show here once your computers list them.</p>}
        </div>
      </Sheet>
    </main>
  )
}

function NewThreadBody({ computer, askedProject, askedGroup, pick, onPickComputer, onPickProject, canPickProject, onChosen }: {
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
  /** The project shown now, on this computer ('' for none). */
  onChosen(choice: { nodeId: string; projectId: string; name?: string }): void
}) {
  const router = useRouter()
  const { lists, session, link, error: linkError } = useComputer(computer.nodeId)
  const projects = useMemo(() => sortedProjects(lists?.projects ?? []), [lists?.projects])
  const [worktreePick, setWorktreePick] = useState<boolean>()
  const [error, setError] = useState<string>()
  const [draftLength, setDraftLength] = useState(0)

  // Until the user picks one: the project asked for, the last used, or the computer's first.
  const byName = askedGroup ? projects.find((entry) => projectGroupKey(entry.name) === askedGroup)?.id : undefined
  const chosen = lists ? defaultProject(projects, askedProject ?? byName, loadLastProject(computer.nodeId)) : askedProject ?? ''
  // What this project's last new thread started with. Picking another project drops the picks made for this one.
  const remembered = useMemo(() => loadProjectChoice(computer.nodeId, chosen), [computer.nodeId, chosen])
  const composer = useNewThreadControls(session, computer.name, remembered.model)
  // A new project choice drops the worktree and model picked for the last one.
  const firstPick = useRef(pick)
  const clearModelPick = composer.clearPick
  useEffect(() => {
    if (pick === firstPick.current) return
    setWorktreePick(undefined)
    clearModelPick()
    // Only a new choice resets; clearPick is a fresh function each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick])
  // A pick is remembered for the project at once, as the draft is kept, so it is still there when the app comes back
  // from the background or the page reloads, before the thread is made. Each runs only for a new pick.
  const userPick = composer.userPick
  useEffect(() => {
    if (userPick) rememberProjectChoice(computer.nodeId, chosen, { model: userPick })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userPick])
  useEffect(() => {
    if (worktreePick !== undefined) rememberProjectChoice(computer.nodeId, chosen, { worktree: worktreePick })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worktreePick])
  const worktree = !!chosen && (worktreePick ?? remembered.worktree ?? false)
  const project = projects.find((entry) => entry.id === chosen)
  const projectLabel = project?.name ?? (chosen && !lists ? 'Project' : 'No project')
  const projectName = project?.name
  useEffect(() => {
    if (lists) onChosen({ nodeId: computer.nodeId, projectId: chosen, ...(projectName ? { name: projectName } : {}) })
  }, [lists, onChosen, computer.nodeId, chosen, projectName])

  const send = async (text: string, extras: SendExtras): Promise<boolean> => {
    if (!session) return false
    setError(undefined)
    try {
      const created = await session.createThread({ projectId: chosen, ...(worktree ? { worktreeEnabled: true } : {}) })
      saveLastComputer(computer.nodeId)
      saveLastProject(computer.nodeId, chosen)
      if (project) saveProjectComputer(projectGroupKey(project.name), computer.nodeId)
      rememberProjectChoice(computer.nodeId, chosen, { worktree, ...(composer.userPick ? { model: composer.userPick } : {}) })
      if (composer.picked) await session.setThreadModel(created.id, composer.picked)
      await session.send(created.id, text, extras)
      router.replace({ name: 'thread', nodeId: computer.nodeId, threadId: created.id })
      return true
    } catch (cause) {
      setError(errorMessage(cause))
      return false
    }
  }

  const status =
    link === 'open' ? undefined
    : link === 'error' || link === 'closed' ? linkError ?? `${computer.name} is offline. Open Mousse on it to start a thread there.`
    : link === 'removed' ? `${computer.name} removed this phone.`
    : !computer.online ? `${computer.name} is offline. Open Mousse on it to start a thread there.`
    : undefined

  return (
    <div className="m-thread m-new-thread">
      <div className="m-new-thread__stage">
        <div className="m-new-thread__center">
          <ThreadWelcome key={computer.nodeId} seed={computer.nodeId} draftLength={draftLength} />
          {(status || error) && (
            <div className="m-new-thread__notices">
              {status && <Notice tone="info">{status}</Notice>}
              {error && <Notice>{error}</Notice>}
            </div>
          )}
          <div className="m-new-thread__composer">
            <div className="m-workspace" role="group" aria-label="New thread workspace">
              <button type="button" className="m-workspace__item m-workspace__item--project" aria-label={`Project: ${projectLabel}`} aria-haspopup="dialog" disabled={!lists && !canPickProject} onClick={onPickProject}>
                <Folder size={15} />
                <span>{projectLabel}</span>
                <ChevronDown size={12} />
              </button>
              <button type="button" className="m-workspace__item" aria-label={`Computer: ${computer.name}`} aria-haspopup="dialog" onClick={onPickComputer}>
                <Monitor size={15} />
                <span>{computer.name}</span>
                <ChevronDown size={12} />
              </button>
              <button
                type="button"
                className="m-workspace__worktree"
                aria-label="Start in a worktree"
                aria-pressed={worktree}
                title={chosen ? `Worktree: ${worktree ? 'On' : 'Off'}` : 'Select a project to start in a worktree'}
                disabled={!chosen}
                onClick={() => setWorktreePick(!worktree)}
              >
                <GitBranch size={16} />
              </button>
            </div>
            <Composer
              active={false}
              disabled={!session}
              draftKey={`${computer.nodeId}.new`}
              controls={composer.controls}
              speech={session?.speech}
              onSend={send}
              onStop={() => undefined}
              onDraftLength={setDraftLength}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The new thread's model, before the thread exists: the user's pick, else the project's remembered model
 * while the computer still offers it, else the computer's default. A pick or remembered model is set on
 * the thread when it is created (the desktop keeps a new chat's pick the same way).
 */
function useNewThreadControls(session: ComputerSession | undefined, computerName: string, remembered: ModelSelection | undefined): {
  controls?: ComposerControls
  /** The model to set on the new thread; none means the computer's default. */
  picked?: ModelSelection
  /** The model the user picked on this page, to remember for the project. */
  userPick?: ModelSelection
  /** Drops the pick, for another project: a pick for one project does not carry over. */
  clearPick(): void
} {
  const [options, setOptions] = useState<ComposerOptions>()
  const [userPick, setPicked] = useState<ModelSelection>()
  const rememberedOffered = remembered && options && offersModel(options.providers, remembered) ? remembered : undefined
  const picked = userPick ?? rememberedOffered
  const [favorites, setFavorites] = useState(() => (session ? loadFavorites(session.nodeId) : new Set<string>()))

  useEffect(() => {
    if (!session) return undefined
    let cancelled = false
    setFavorites(loadFavorites(session.nodeId))
    session.composerOptions().then((value) => { if (!cancelled) setOptions(value) }, () => undefined)
    return () => { cancelled = true }
  }, [session])

  const selection = picked ?? options?.defaultModel
  const providerId = options && selection
    ? options.providers.find((provider) => selection.instanceId && provider.instanceId === selection.instanceId)?.id ?? selection.llmProvider
    : selection?.llmProvider
  const controls: ComposerControls | undefined = session && options ? {
    model: {
      providers: options.providers,
      providerId,
      modelId: selection?.model,
      onSelectModel: (nextProvider, modelId) => {
        const provider = options.providers.find((entry) => entry.id === nextProvider)
        setPicked({ ...(provider?.instanceId ? { instanceId: provider.instanceId } : {}), llmProvider: nextProvider, model: modelId })
      },
      permission: shownPermission(options.permission, undefined, computerName),
      favorites,
      onToggleFavorite: (key) => setFavorites((current) => {
        const next = new Set(current)
        if (!next.delete(key)) next.add(key)
        saveFavorites(session.nodeId, next)
        return next
      }),
    },
    skills: options.skills,
    // A new thread has nothing to stop, steer or start again: only the skill picker applies.
    commands: options.commands.filter((command) => command.name === 'skills'),
  } : undefined
  return { controls, ...(picked ? { picked } : {}), ...(userPick ? { userPick } : {}), clearPick: () => setPicked(undefined) }
}
