import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { transformWithEsbuild } from 'vite'
import { expect, it } from 'vitest'
import config from '../vite.config'

it('answers a program that asks about the terminal, as the app is built', async () => {
  const source = createRequire(import.meta.url).resolve('@xterm/xterm').replace(/\.js$/, '.mjs')
  const { code } = await transformWithEsbuild(await readFile(source, 'utf8'), 'xterm.js', { format: 'cjs', minify: true, target: config.build!.target as string[], sourcemap: false })
  const built = { exports: {} as typeof import('@xterm/xterm') }
  new Function('module', 'exports', code)(built, built.exports)
  const terminal = new built.exports.Terminal()
  const answers: string[] = []
  terminal.onData((data) => answers.push(data))
  // vim asks this as it opens.
  await new Promise<void>((done) => terminal.write('\u001b[?12$p', done))
  expect(answers).toEqual([expect.stringMatching(/^\u001b\[\?12;\d\$y$/)])
})
