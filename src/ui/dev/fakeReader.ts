// The demo's Studio Mac as it answers a phone that may only read, or nothing (`&access=read`, `&access=off`): the phone's
// own session over a stand-in for the link, answering in the reader's shapes (net/accessByPerson.ts).
import { RealComputerSession } from '../../connection/computerSession'
import { READER_APPLET_MIME, refusalOf, type AccessLevel, type ReaderLists, type ReaderThreadState } from '../../net/accessByPerson'
import type { SessionLink } from '../../net/session'

const TREE = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC'

function readerData(now: number): { lists: ReaderLists; thread: ReaderThreadState } {
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
  const row = (id: string, name: string, projectId: string | undefined, minutes: number, working = false) =>
    ({ id, name, ...(projectId ? { projectId } : {}), createdAt: at(minutes + 60), updatedAt: at(minutes), working })
  const redesign = row('t-redesign', 'Phone app redesign', 'p-client', 5, true)
  return {
    lists: {
      kind: 'reader',
      projects: [{ id: 'p-client', name: 'Phone app', order: 0 }, { id: 'p-site', name: 'Website', order: 1 }],
      threads: [redesign, row('t-landing', 'Landing page copy', 'p-site', 26 * 60), row('t-scratch', 'Scratch notes', undefined, 60 * 60)],
    },
    thread: {
      kind: 'reader',
      thread: redesign,
      messages: [
        { id: 'r1', role: 'user', content: 'The thread list is too narrow on a tablet. Here is how it looks.', timestamp: at(30), attachments: [{ id: 'image:0', name: 'tablet.png', mime: 'image/png', size: 78 }] },
        { id: 'r2', role: 'assistant', content: 'At 768px and wider the list now stays on the **left**, and the open thread fills the rest.', timestamp: at(24), attachments: [{ id: 'hf_1', name: 'widths.md', mime: 'text/markdown', size: 4_200 }, { id: `applet:widths:rev_1`, name: 'Widths by device', mime: READER_APPLET_MIME, size: 0 }] },
        { id: 'r3', role: 'user', content: 'Good. Do the settings the same way.', timestamp: at(6) },
      ],
    },
  }
}

export function fakeReaderSession(nodeId: string, level: AccessLevel, now: number): RealComputerSession {
  const access = { level, isMe: false }
  const data = readerData(now)
  const applet = { title: 'Widths by device', description: '', html: '<table><tr><td>Phone</td><td>390</td></tr><tr><td>Tablet</td><td>820</td></tr></table>', css: '', js: '' }
  const leaf: SessionLink = {
    state: 'open',
    access,
    onStateChange: () => () => undefined,
    onClose: () => () => undefined,
    close: () => undefined,
    view: (subject, handlers) => {
      const full = subject.kind === 'lists' ? data.lists : subject.threadId === 't-redesign' ? data.thread : { ...data.thread, thread: data.lists.threads.find(({ id }) => id === subject.threadId), messages: [] }
      const refused = refusalOf(access, `view:${subject.kind}`)
      setTimeout(() => (refused ? handlers.ended(refused) : handlers.batch({ at: { run: 'demo', seq: 1 }, full })), 200)
      return { close: () => undefined }
    },
    rpc: async (method, params) => {
      const refused = refusalOf(access, method)
      if (refused) throw refused
      if (method !== 'thread.handedFile') return {}
      const { fileId } = params as { fileId: string }
      return fileId.startsWith('applet:') ? { applet } : { size: 78, offset: 0, data: TREE, mimeType: 'image/png' }
    },
  }
  return new RealComputerSession({ nodeId, leaf })
}
