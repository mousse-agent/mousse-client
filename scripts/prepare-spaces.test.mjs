import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkout } from './prepare-spaces.mjs'

for (const format of ['sha1', 'sha256']) {
  test(format + ' fetches the exact commit, reuses it offline and refuses drift', t => {
    const root = mkdtempSync(join(tmpdir(), 'phone sources-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const dest = join(root, 'client')
    const repo = join(root, 'origin')
    execFileSync('git', ['init', '-q', '--object-format=' + format, repo])
    const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
    const commit = content => {
      writeFileSync(join(repo, 'source'), content)
      git('add', 'source')
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--no-gpg-sign', '-qm', content)
      return git('rev-parse', 'HEAD')
    }
    const first = commit('first')
    const next = commit('next')
    assert.throws(() => checkout(dest, repo, format, first.slice(0, 8)), /full Git object/)
    checkout(dest, repo, format, first)
    checkout(dest, join(root, 'missing'), format, first)
    assert.throws(() => checkout(dest, repo, format, next), /Unexpected revision/)
    writeFileSync(join(dest, 'unexpected'), 'local')
    assert.throws(() => checkout(dest, repo, format, first), /Unexpected revision/)
  })
}
