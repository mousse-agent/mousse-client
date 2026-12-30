// Cargo cannot fetch the SHA-256 repository. Keep its two workspaces adjacent.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pins = [
  ['mousse-spaces', 'sha256', '2036607df721101a3472a652d2f1f8c46e78cb351c321ec885abdb798000946d'],
  ['mousse-net', 'sha1', 'dc7b0ee5076c1ff6cf005f1d1706a75e6bae400d'],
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
  // DIAGNOSTIC BRANCH ONLY, never merged: time the phases of groups.rights.read in a debug build.
  const patch = fileURLToPath(new URL('./diag/spaces-rights-read-phases.patch', import.meta.url))
  const spaces = join(root, 'mousse-spaces')
  const applied = () => { try { execFileSync('git', ['apply', '--reverse', '--check', patch], { cwd: spaces, stdio: 'ignore' }); return true } catch { return false } }
  if (existsSync(join(spaces, '.git')) && applied()) execFileSync('git', ['apply', '--reverse', patch], { cwd: spaces })
  for (const [name, format, revision] of pins) {
    checkout(join(root, name), 'https://github.com/mousse-agent/' + name, format, revision)
    console.log('Verified', name, revision)
  }
  execFileSync('git', ['apply', patch], { cwd: spaces })
  console.log('Applied the diagnostic patch')
}
