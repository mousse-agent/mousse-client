// The folders of the demo computer, as its Mousse lists them: none that is hidden, and a refusal for one that is asked.
import type { FolderList } from '../../connection/folders'
import { NetError } from '../../net/errors'

const HOME = '/Users/sam'
const NAMES: Record<string, readonly string[]> = {
  [HOME]: ['code', 'Documents', 'Projects'],
  [`${HOME}/code`]: ['mousse', 'mousse-client', 'notes', 'old-mousse', 'website'],
  [`${HOME}/code/mousse`]: ['docs', 'scripts', 'src'],
  [`${HOME}/Documents`]: ['Bots'],
  [`${HOME}/Projects`]: ['mousse'],
  '/Volumes/Builds': ['nightly-logs'],
}
const known = new Set([...Object.keys(NAMES), ...Object.entries(NAMES).flatMap(([folder, names]) => names.map((name) => `${folder}/${name}`))])

export function fakeFolders(path?: string): FolderList {
  if (!path) return { path: null, parent: null, folders: [{ name: 'Home', path: HOME }, { name: 'Builds', path: '/Volumes/Builds' }] }
  const folder = path.replace(/(.)\/+$/, '$1')
  if (!folder.startsWith('/')) throw new NetError('invalid_params', 'path must be a full local folder path')
  if (folder.includes('/.')) throw new NetError('forbidden', 'That folder cannot be browsed from another computer.')
  if (!known.has(folder)) throw new NetError('not_found', 'That folder does not exist on this computer.')
  const parent = folder.slice(0, folder.lastIndexOf('/'))
  return { path: folder, parent: known.has(parent) ? parent : null, folders: (NAMES[folder] ?? []).map((name) => ({ name, path: `${folder}/${name}` })) }
}
