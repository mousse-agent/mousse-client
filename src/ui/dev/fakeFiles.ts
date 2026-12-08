// A thread's files for the fake connection: the dev preview and UI tests browse a small project without a desktop.
import { NetError } from '../../net/errors'
import type { ThreadFiles, WorkspaceEntry, WorkspacePreview } from '../../connection/workspaceFiles'

/** A 1x1 transparent PNG. */
const PIXEL = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

/** Paths to their content: a string is a text file, bytes a picture, null a folder. */
const TREE: Record<string, string | Uint8Array | null> = {
  'README.md': '# Redesign\n\nThe phone app, in the desktop app\'s design language.\n',
  'package.json': '{\n  "name": "redesign",\n  "private": true\n}\n',
  src: null,
  'src/main.ts': "import { start } from './app'\n\nstart()\n",
  'src/app.ts': 'export function start(): void {\n  console.log(\'started\')\n}\n',
  'src/empty': null,
  'assets': null,
  'assets/logo.png': PIXEL,
  'assets/data.bin': 'ab\0cd',
}

export class FakeFiles implements ThreadFiles {
  /** Every call, for tests. */
  readonly calls: Array<{ method: 'list' | 'preview'; threadId: string; path: string }> = []

  constructor(private readonly latencyMs = 0, private readonly offered = true) {}

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  async supported(): Promise<boolean> {
    await this.wait()
    return this.offered
  }

  async list(threadId: string, path: string): Promise<WorkspaceEntry[]> {
    this.calls.push({ method: 'list', threadId, path })
    await this.wait()
    if (path && TREE[path] !== null) throw new NetError('not_found', 'This folder is gone.')
    const prefix = path ? `${path}/` : ''
    const entries = Object.keys(TREE)
      .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
      .map((key) => ({ name: key.slice(prefix.length), path: key, directory: TREE[key] === null }))
    return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
  }

  async preview(threadId: string, path: string): Promise<WorkspacePreview> {
    this.calls.push({ method: 'preview', threadId, path })
    await this.wait()
    const content = TREE[path]
    if (content === undefined || content === null) throw new NetError('not_found', 'This file is gone.')
    if (content instanceof Uint8Array) return { kind: 'image', mimeType: 'image/png', bytes: content }
    if (content.includes('\0')) throw new NetError('binary_file', 'This file has no text preview.')
    return { kind: 'text', content }
  }
}
