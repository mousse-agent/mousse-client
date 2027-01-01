// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import type { ThreadGitApi } from '../../src/connection/threadGit'
import type { GitPullRequestInfo, GitPullRequestLookup } from '../../src/github/types'
import { FakeGitHub } from '../../src/ui/dev/fakeGitHub'
import { FakeThreadGit } from '../../src/ui/dev/fakeThreadGit'
import { WorkingFiles } from '../../src/ui/changes/workingFiles'

function opened(threadId = 't-relay') {
  const git = new FakeThreadGit(0, () => false, new FakeGitHub(0))
  const failed = vi.fn()
  return { git, failed, files: new WorkingFiles(git, threadId, failed) }
}
const ticks = (files: WorkingFiles) => files.view().files?.files.map(({ included }) => (included === 'yes' ? '✓' : '·')).join('')
const asked = (git: FakeThreadGit) => git.calls.filter(({ method }) => method === 'include').map(({ input }) => input)
const settled = (files: WorkingFiles) => vi.waitFor(() => expect(files.view().ticking).toBe(false))

describe('the files of a thread’s next commit', () => {
  it('shows ticks at once and asks for them one at a time, each by the name the file has then', async () => {
    const { git, files, failed } = opened()
    await files.refresh()
    expect(ticks(files)).toBe('✓✓✓✓')
    files.tick('notes.txt', false)
    files.tick('src/relay/link.ts', false)
    expect([ticks(files), files.view().ticking]).toEqual(['✓·✓·', true])
    await settled(files)
    expect(ticks(files)).toBe('✓·✓·')
    expect(asked(git)).toEqual([{ file: 'notes.txt', include: false }, { file: 'src/relay/link.ts', include: false }])
    expect(files.view().files!.selection).toEqual({ mode: 'chosen', token: 'choice-3' })
    expect(failed).not.toHaveBeenCalled()
  })

  it('takes the last word on a file, and nothing for one that is as it was', async () => {
    const { git, files } = opened()
    await files.refresh()
    files.tick('notes.txt', false)
    files.tick('notes.txt', true)
    await settled(files)
    expect(ticks(files)).toBe('✓✓✓✓')
    expect(asked(git).length).toBeLessThanOrEqual(2)
    git.calls.length = 0
    files.tick('notes.txt', true)
    await settled(files)
    expect(asked(git)).toEqual([])
  })

  it('takes all of them, and a single one after that', async () => {
    const { git, files } = opened()
    await files.refresh()
    files.tick('notes.txt', true)
    files.tick('all', false)
    files.tick('src/relay/link.ts', true)
    expect(ticks(files)).toBe('·✓··')
    await settled(files)
    expect(ticks(files)).toBe('·✓··')
    expect(asked(git).slice(-2)).toEqual([{ file: 'all', include: false }, { file: 'src/relay/link.ts', include: true }])
  })

  it('asks once more for a file that changed meanwhile, then says what went wrong and shows what is so', async () => {
    const { git, files, failed } = opened()
    await files.refresh()
    git.failures.set('include', new NetError('stale', 'This file changed.'))
    files.tick('notes.txt', false)
    await settled(files)
    expect([ticks(files), failed.mock.calls.length]).toEqual(['✓✓✓·', 0])

    git.failures.set('include', new NetError('thread_busy', 'The agent is working.'))
    files.tick('src/relay/link.ts', false)
    await settled(files)
    await vi.waitFor(() => expect(ticks(files)).toBe('✓✓✓·'))
    expect(failed).toHaveBeenCalledExactlyOnceWith('The agent is working.')
  })

  it('keeps what it shows when a later read fails, and says why when there is nothing to show', async () => {
    const { git, files } = opened()
    git.failures.set('folder', new NetError('git_failed', 'Git is stuck.'))
    await files.refresh()
    expect(files.view()).toMatchObject({ error: 'Git is stuck.' })
    await files.refresh()
    expect(files.view().error).toBeUndefined()
    git.failures.set('uncommitted', new NetError('peer_offline'))
    await files.refresh()
    expect([ticks(files), files.view().error]).toEqual(['✓✓✓✓', undefined])
  })

  it('has nothing to commit in a folder without Git, which can’t be asked for it', async () => {
    const git = { folder: async () => ({ isRepo: false }), uncommitted: async () => { throw new NetError('git_failed', 'Not a repository.') }, pullRequest: async () => { throw new Error('no') } } as unknown as ThreadGitApi
    const files = new WorkingFiles(git, 't', vi.fn())
    await files.refresh()
    expect(files.view()).toMatchObject({ files: { files: [] }, folder: { isRepo: false } })
    expect(files.view().error).toBeUndefined()
  })

  it('looks the pull request up anew on another branch, and keeps one it knows over a failed look or an older answer', async () => {
    const { git, files } = opened()
    let answer: (value: GitPullRequestLookup) => void = () => undefined
    const looks = vi.spyOn(git, 'pullRequest').mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const first = files.refresh()
    await vi.waitFor(() => expect(ticks(files)).toBe('✓✓✓✓'))
    const pull = { number: 7, state: 'open' } as GitPullRequestInfo
    files.found(pull)
    answer({ state: 'none', isDefaultBranch: false })
    await first
    expect(files.view().pullRequest).toEqual({ state: 'found', pullRequest: pull })
    looks.mockRejectedValueOnce(new NetError('peer_offline'))
    await files.lookUp(true)
    expect(files.view().pullRequest).toMatchObject({ state: 'found' })

    const folder = await git.folder('t-relay')
    vi.spyOn(git, 'folder').mockResolvedValue({ ...folder, branch: 'another' })
    looks.mockResolvedValue({ state: 'none', isDefaultBranch: true })
    await files.refresh()
    await vi.waitFor(() => expect(files.view().pullRequest).toEqual({ state: 'none', isDefaultBranch: true }))
  })

  it('reads the files again only once the agent there is done', async () => {
    const { git, files } = opened()
    const folder = await git.folder('t-relay')
    const says = vi.spyOn(git, 'folder').mockResolvedValue({ ...folder, agentWorking: true })
    await files.refresh()
    git.write('t-relay', 'late.ts', 'late\n')
    await files.watchAgent()
    expect(ticks(files)).toBe('✓✓✓✓')
    says.mockRejectedValueOnce(new NetError('peer_offline'))
    await files.watchAgent()
    expect([ticks(files), files.view().folder?.agentWorking]).toEqual(['✓✓✓✓', true])
    says.mockResolvedValue(folder)
    await files.watchAgent()
    expect([ticks(files), files.view().folder?.agentWorking]).toEqual(['✓✓✓✓✓', false])
  })
})
