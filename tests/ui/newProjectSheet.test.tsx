// New project on the phone: the folders of the computer for the path in the field.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { FolderList } from '../../src/connection/folders'
import { NetError } from '../../src/net/errors'
import { NewProjectSheet, type NewProjectSheetProps } from '../../src/ui/sidebar/NewProjectSheet'
import { installMatchMedia } from './helpers'

const listOf = (path: string, parent: string | null, names: string[], separator = '/'): FolderList =>
  ({ path, parent, folders: names.map((name) => ({ name, path: `${path}${path.endsWith(separator) ? '' : separator}${name}` })) })

/** A Mac: "shortcut" is a link, which a list leaves out. */
const MAC: Record<string, FolderList | NetError> = {
  '': { path: null, parent: null, folders: [{ name: 'Home', path: '/Users/me' }, { name: 'Work', path: '/Volumes/Work' }] },
  '/Users/me': listOf('/Users/me', '/Users', ['code']),
  '/Users/me/code': listOf('/Users/me/code', '/Users/me', ['old-app', 'app', 'app-web', 'site']),
  '/Users/me/code/app': listOf('/Users/me/code/app', '/Users/me/code', ['src']),
  '/Users/me/code/shortcut': listOf('/Volumes/Work', null, []),
  '/Users/me/.ssh': new NetError('forbidden', 'That folder cannot be browsed from another computer.', { reason: 'forbidden' }),
}
const answersOf = (folders: Record<string, FolderList | NetError>) => async (path = ''): Promise<FolderList> => {
  const answer = folders[path.replace(/([^\\/:])[\\/]+$/, '$1')] ?? new NetError('not_found', 'That folder does not exist on this computer.')
  if (answer instanceof Error) throw answer
  return answer
}

beforeEach(() => { installMatchMedia(); vi.useFakeTimers() })
afterEach(() => vi.useRealTimers())

async function open(browse: (path?: string) => Promise<FolderList>, props: Partial<NewProjectSheetProps> = {}) {
  const asked = vi.fn(browse)
  const openProject = vi.fn(async (path: string) => ({ id: 'p1', name: 'app', path }))
  const onCreated = vi.fn()
  const sheet = (more: Partial<NewProjectSheetProps> = {}) =>
    <NewProjectSheet open computerName="mini" openProject={openProject} browse={asked} projectPaths={['/Users/me/code/site']} onClose={vi.fn()} onCreated={onCreated} {...props} {...more} />
  const { rerender } = render(sheet())
  await wait(0)
  return { asked, openProject, onCreated, again: async (more: Partial<NewProjectSheetProps>) => { rerender(sheet(more)); await wait(0) } }
}
const wait = (ms = 400) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const field = () => screen.getByLabelText<HTMLInputElement>('Folder on mini')
const type = (text: string) => fireEvent.change(field(), { target: { value: text } })
const tap = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await wait(0) }
const rows = () => within(screen.getByRole('list', { name: 'Folders on mini' })).queryAllByRole('button').map((row) => row.querySelector('.m-row__title')?.textContent)
const said = () => screen.getByRole('status').textContent
const add = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Add/ })

describe('New project', () => {
  it('goes into the folders that are tapped, and adds only with the button', async () => {
    const { openProject, onCreated } = await open(answersOf(MAC))
    expect(rows()).toEqual(['Home', 'Work'])
    expect(add()).toBeDisabled()
    await tap('Home')
    await tap('code')
    expect(field()).toHaveValue('/Users/me/code/')
    expect(rows()).toEqual(['..', 'old-app', 'app', 'app-web', 'site'])
    await tap('app')
    expect(rows()).toEqual(['..', 'src'])
    fireEvent.click(screen.getByRole('button', { name: /^\.\./ }))
    await wait(0)
    expect(field()).toHaveValue('/Users/me/code/')
    await tap('app')
    expect(openProject).not.toHaveBeenCalled()

    expect(add()).toHaveTextContent('Add app')
    await tap('Add app')
    expect(openProject).toHaveBeenCalledWith('/Users/me/code/app/')
    expect(onCreated).toHaveBeenCalledOnce()
  })

  it('keeps what it shows while it slides away after an add, and starts over when it next opens', async () => {
    // It slides away for good here: the slide never ends.
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: () => ({ finished: new Promise(() => undefined), cancel: () => undefined }) })
    try {
      let reopen = () => undefined as void
      const browse = answersOf(MAC)
      const Host = () => {
        const [isOpen, setOpen] = useState(true)
        reopen = () => setOpen(true)
        return <NewProjectSheet open={isOpen} computerName="mini" openProject={async (path) => ({ id: 'p1', name: 'me', path })} browse={browse} projectPaths={[]} onClose={vi.fn()} onCreated={() => setOpen(false)} />
      }
      render(<Host />)
      await wait(0)
      await tap('Home')
      await tap('Add me')
      expect(field()).toHaveValue('/Users/me/')
      expect(rows()).toEqual(['..', 'code'])
      act(reopen)
      await wait(0)
      expect(field()).toHaveValue('')
      expect(rows()).toEqual(['Home', 'Work'])
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate
    }
  })

  it('lists the folders for a typed path and reads each folder once', async () => {
    const { asked } = await open(answersOf(MAC))
    for (const text of ['/Users/me/code/', '/Users/me/code/a', '/Users/me/code/ap', '/Users/me/code/app']) { type(text); await wait(50) }
    await wait()
    // Names that start with it come first.
    expect(rows()).toEqual(['app', 'app-web', 'old-app'])
    type('/Users/me/code/app-')
    expect(rows()).toEqual(['app-web'])
    await wait()
    type('/Users/me/code/app')
    await wait()
    expect(asked.mock.calls.map(([path]) => path)).toEqual([undefined, '/Users/me/code/', '/Users/me/code/app-'])
  })

  it('takes "~" as the home folder of the computer', async () => {
    const { openProject } = await open(answersOf(MAC))
    type('~/code/')
    await wait()
    expect(rows()).toContain('app')
    type('~/code/app')
    await wait()
    await tap('Add app')
    expect(openProject).toHaveBeenCalledWith('/Users/me/code/app')
  })

  it('goes into the folders of a Windows computer', async () => {
    await open(answersOf({
      '': { path: null, parent: null, folders: [{ name: 'Home', path: 'C:\\Users\\me' }, { name: 'D:', path: 'D:\\' }] },
      'D:\\': listOf('D:\\', null, ['dev'], '\\'),
      'D:\\dev': listOf('D:\\dev', 'D:\\', ['app'], '\\'),
    }))
    await tap('D:')
    expect(field()).toHaveValue('D:\\')
    await tap('dev')
    expect(field()).toHaveValue('D:\\dev\\')
    expect(rows()).toEqual(['..', 'app'])
    expect(add()).toHaveTextContent('Add dev')
  })

  it('says that a folder is not there only when the computer says so', async () => {
    await open(answersOf(MAC))
    type('/Users/me/code/shortcut')
    await wait()
    expect(add()).toBeEnabled()
    type('/Users/me/code/nope')
    expect(add()).toBeEnabled()
    await wait()
    expect(said()).toBe('No folder /Users/me/code/nope')
    expect(add()).toBeDisabled()
    type('/Users/you/code')
    await wait()
    expect(said()).toBe('No folder /Users/you/code')
  })

  it.each([
    ['a folder the computer keeps to itself', MAC['/Users/me/.ssh'] as NetError, 'That folder can’t be browsed from this phone.'],
    ['a path of another system', new NetError('invalid_params', 'path must be a full local folder path'), 'Not a full folder path on mini.'],
    ['a folder that cannot be read', new NetError('internal'), 'That folder can’t be listed.'],
  ])('says why nothing is listed for %s, and still takes the path', async (_what, refusal, words) => {
    await open(answersOf({ ...MAC, '/Users/me/code': refusal }))
    type('/Users/me/code/')
    await wait()
    expect(said()).toBe(words)
    expect(screen.queryByRole('list', { name: 'Folders on mini' })).not.toBeInTheDocument()
    expect(add()).toBeEnabled()
  })

  it.each([
    ['its own words', new NetError('project_refused', 'That folder holds credentials or settings.'), 'That folder holds credentials or settings.'],
    ['view access', new NetError('forbidden', 'forbidden', { reason: 'work_off' }), 'mini lets this phone view threads only.'],
    ['no answer', new NetError('peer_offline'), 'mini didn’t answer.'],
    ['a bare code', new NetError('internal'), 'The folder was not added.'],
  ])('keeps the sheet open with why a folder was not added: %s', async (_what, refusal, words) => {
    const { onCreated } = await open(answersOf(MAC), { openProject: () => Promise.reject(refusal) })
    await tap('Home')
    await tap('Add me')
    expect(screen.getByRole('alert')).toHaveTextContent(words)
    expect(field()).toHaveValue('/Users/me/')
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('says when only the first folders are listed', async () => {
    await open(answersOf({ ...MAC, '/Users/me/code': { ...listOf('/Users/me/code', '/Users/me', ['a', 'b']), truncated: true } }))
    type('/Users/me/code/')
    await wait()
    expect(said()).toBe('Only the first 2 folders are listed.')
  })

  it('keeps the last list until the next one is there, and drops an answer for a folder left since', async () => {
    let answerCode = (_list: FolderList) => undefined as void
    const slow = new Promise<FolderList>((resolve) => { answerCode = resolve })
    const answers = answersOf(MAC)
    await open((path) => (path === '/Users/me/code/' ? slow : answers(path)))
    await tap('Home')
    await tap('code')
    expect(rows()).toEqual(['..', 'code'])
    expect(screen.getByRole('status', { name: 'Reading folders' })).toBeInTheDocument()
    type('/Users/me/code/app/')
    await wait()
    expect(rows()).toEqual(['..', 'src'])
    answerCode(MAC['/Users/me/code'] as FolderList)
    await wait()
    expect(rows()).toEqual(['..', 'src'])
  })

  it('says so, and adds nothing, on a phone that may only view', async () => {
    await open(answersOf({ ...MAC, '/Users/me/code': new NetError('forbidden', 'work_off', { reason: 'work_off' }) }))
    type('/Users/me/code/')
    await wait()
    expect(said()).toBe('mini lets this phone view threads only.')
    expect(add()).toBeDisabled()
  })

  it('keeps the last list when the computer does not answer, and asks again on the next tap', async () => {
    let code: FolderList | NetError = new NetError('deadline_exceeded')
    const { again } = await open((path) => answersOf({ ...MAC, '/Users/me/code': code })(path))
    await tap('Home')
    await tap('code')
    expect(said()).toBe('mini didn’t answer.')
    expect(rows()).toEqual(['..', 'code'])
    expect(add()).toBeEnabled()
    // The link was gone, as it turns out: its notice says so.
    await again({ browse: undefined, openProject: undefined })
    expect(said()).toBe('Open a folder, or type its full path.')
    expect(rows()).toEqual(['..', 'code'])
    await again({})
    expect(said()).toBe('mini didn’t answer.')
    code = listOf('/Users/me/code', '/Users/me', ['app'])
    await tap('code')
    expect(rows()).toEqual(['..', 'app'])
  })

  it('keeps the list while the computer is out of reach, and asks again once it is back', async () => {
    let names = ['app']
    const browse = (path?: string) => (path ? Promise.resolve(listOf('/Users/me/code', '/Users/me', names)) : answersOf(MAC)())
    const { again } = await open(browse)
    type('/Users/me/code/')
    await wait()
    await again({ browse: undefined, openProject: undefined, connectionNotice: 'mini is offline' })
    expect(rows()).toEqual(['..', 'app'])
    expect(screen.getByRole('button', { name: 'app' })).toBeDisabled()
    expect(add()).toBeDisabled()
    names = ['app', 'new']
    await again({ browse: (path) => browse(path) })
    await wait()
    expect(rows()).toEqual(['..', 'app', 'new'])
  })
})
