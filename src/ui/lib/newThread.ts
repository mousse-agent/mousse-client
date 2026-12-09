import type { Computer, ListProject, LlmProviderOption, ModelSelection } from '../../connection/types'
import { parseThinkingSuffixFromModelId } from './modelVariants'
import { listingFor, listingKey } from './providerListings'

/** Computers that can run a thread from this phone: the account's computers this phone was added to. */
export function threadComputers(computers: readonly Computer[]): Computer[] {
  return computers.filter((computer) => computer.kind === 'computer' && computer.enrolled)
}

/**
 * Where a new thread starts, like the desktop composer's computer menu: the computer last used,
 * else the one that adds devices (the authority), else the first one online, else the first one.
 */
export function defaultComputer(computers: readonly Computer[], lastUsed?: string): Computer | undefined {
  const usable = threadComputers(computers)
  return (
    usable.find((computer) => computer.nodeId === lastUsed) ??
    usable.find((computer) => computer.authority) ??
    usable.find((computer) => computer.online) ??
    usable[0]
  )
}

/** Why Quick chat runs on the computer it chose: picked on the screen, last used, the authority, or the first online. */
export type QuickChatReason = 'picked' | 'last' | 'main' | 'online'

/**
 * Where a Quick chat runs: only a computer that is online now. The one picked for it on the screen, else the last
 * used, else the one that adds devices (the authority), else the first online. None while no computer is online.
 */
export function quickChatComputer(computers: readonly Computer[], options: { picked?: string; lastUsed?: string }): { computer: Computer; reason: QuickChatReason } | undefined {
  const online = threadComputers(computers).filter((computer) => computer.online)
  const named = (nodeId: string | undefined) => (nodeId ? online.find((computer) => computer.nodeId === nodeId) : undefined)
  const picked = named(options.picked)
  if (picked) return { computer: picked, reason: 'picked' }
  const last = named(options.lastUsed)
  if (last) return { computer: last, reason: 'last' }
  const main = online.find((computer) => computer.authority)
  if (main) return { computer: main, reason: 'main' }
  return online[0] ? { computer: online[0], reason: 'online' } : undefined
}

/** The project a new thread goes to: the one asked for, else the last used, else the computer's first. '' is no project. */
export function defaultProject(projects: readonly ListProject[], wanted?: string, lastUsed?: string): string {
  if (wanted !== undefined && (wanted === '' || projects.some((project) => project.id === wanted))) return wanted
  if (lastUsed !== undefined && (lastUsed === '' || projects.some((project) => project.id === lastUsed))) return lastUsed
  return sortedProjects(projects)[0]?.id ?? ''
}

/** The computer's projects in its sidebar order. */
export function sortedProjects(projects: readonly ListProject[]): ListProject[] {
  return [...projects].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
}

/**
 * Whether the computer's model picker still offers `model`; a remembered model it no longer offers is not used. One
 * that names an account is reused only where the computer lists that account and it offers the model, in any of its
 * rows (the picker merges them); a computer that lists no accounts cannot confirm it.
 */
export function offersModel(providers: readonly LlmProviderOption[], model: ModelSelection): boolean {
  const instance = model.instanceId
  const first = instance ? undefined : listingFor(providers, model.llmProvider)
  const rows = instance
    ? providers.filter((provider) => provider.instanceId === instance)
    : first ? providers.filter((provider) => listingKey(provider) === listingKey(first)) : []
  const base = parseThinkingSuffixFromModelId(model.model).baseId
  return rows.some((row) => row.models.some((entry) => entry.id === model.model || parseThinkingSuffixFromModelId(entry.id).baseId === base))
}

/** One project as it lives on one computer. */
export interface ProjectPlace {
  nodeId: string
  projectId: string
}

/** Projects of the same name on several computers, offered as one choice. Names match case-insensitively. */
export interface ProjectGroup {
  /** The lowercased, trimmed name the group is matched by. */
  key: string
  /** The name as the first computer lists it. */
  name: string
  places: ProjectPlace[]
}

export const projectGroupKey = (name: string) => name.trim().toLowerCase()

/**
 * Every computer's projects grouped by name, in the order of the computers and then each computer's own order, so the
 * same repository on a laptop and a desktop is one choice. Distinct projects that share a name group together too;
 * the computer picker still names where the thread runs.
 */
export function projectGroups(sources: ReadonlyArray<{ nodeId: string; projects: readonly ListProject[] }>): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>()
  for (const { nodeId, projects } of sources) {
    for (const project of sortedProjects(projects)) {
      const key = projectGroupKey(project.name)
      if (!key) continue
      const group = groups.get(key) ?? { key, name: project.name.trim(), places: [] }
      if (!group.places.some((place) => place.nodeId === nodeId)) {
        group.places.push({ nodeId, projectId: project.id })
        groups.set(key, group)
      } else {
        // One computer with two projects of one name: the second stays its own choice, shown with its folder.
        groups.set(`${key}\u0000${nodeId}\u0000${project.id}`, { key: `${key}\u0000${nodeId}\u0000${project.id}`, name: project.name.trim(), places: [{ nodeId, projectId: project.id }] })
      }
    }
  }
  return [...groups.values()]
}

/**
 * Where a thread in a project group starts. Online computers come first: the one last used for that project, else
 * the one the screen is on, else the first online one. With none online: the last used, the current, then the
 * first. `online` lists the computers that can be reached now.
 */
export function placeFor(group: ProjectGroup, options: { lastUsed?: string; current?: string; online: ReadonlySet<string> }): ProjectPlace | undefined {
  const usable = (nodeId: string | undefined) => (nodeId ? group.places.find((place) => place.nodeId === nodeId && options.online.has(nodeId)) : undefined)
  return (
    usable(options.lastUsed) ??
    usable(options.current) ??
    group.places.find((place) => options.online.has(place.nodeId)) ??
    group.places.find((place) => place.nodeId === options.lastUsed) ??
    group.places.find((place) => place.nodeId === options.current) ??
    group.places[0]
  )
}
