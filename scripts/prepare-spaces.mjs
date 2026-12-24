// Cargo cannot fetch the SHA-256 repository. Keep its two workspaces adjacent.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pins = [
  ['mousse-spaces', 'sha256', 'e1d37b387b009b249af8a807b55aa049a0e2cf933b15f30b5cc631b51ff920d9'],
  ['mousse-net', 'sha1', '8230f2da447d8bef8a006c600f2223288b6ecf57'],
]

export function checkout(dir, url, format, revision) {
  const length = { sha256: 64, sha1: 40 }[format]
  if (!length || revision.length !== length || !/^[0-9a-f]+$/.test(revision)) {
    throw new Error('Expected a full Git object ID')
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  const fresh = !existsSync(dir)
  if (fresh) mkdirSync(dir)
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected a source directory: ' + dir)
  if (fresh) git('init', '--quiet', '--object-format=' + format)
  if (!lstatSync(join(dir, '.git')).isDirectory() || git('rev-parse', '--show-object-format') !== format) {
    throw new Error('Wrong Git repository format: ' + dir)
  }
  if (fresh) {
    git('-c', 'credential.helper=', 'fetch', '--quiet', '--no-tags', '--depth=1', url, revision)
    if (git('rev-parse', 'FETCH_HEAD') !== revision) throw new Error('Unexpected fetch result: ' + dir)
    git('checkout', '--quiet', '--detach', revision)
  }
  if (git('rev-parse', 'HEAD') !== revision ||
      git('status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching')) {
    throw new Error('Unexpected revision or files. Move this checkout aside and retry: ' + dir)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('../native/spaces-sources', import.meta.url))
  if (!existsSync(root)) mkdirSync(root)
  if (!lstatSync(root).isDirectory()) throw new Error('Expected a source directory: ' + root)
  for (const [name, format, revision] of pins) {
    checkout(join(root, name), 'https://github.com/mousse-agent/' + name, format, revision)
    console.log('Verified', name, revision)
  }
}
