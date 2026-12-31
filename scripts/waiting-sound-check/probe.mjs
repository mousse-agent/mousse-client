// TEST ONLY (ci/waiting-sound-check): puts waitingProbe.ts into src/ui/dev of the tree given and hooks it in with three
// small edits, each of which must match exactly once: `node probe.mjs <tree>`. Nothing changes unless localStorage
// `wsProbe` is set, and only the demo build (VITE_FAKE_CONNECTION=1) loads the fake connection.
//   fakeConnection.ts  the probe gets the demo's computer (its speech, and its agent's voice asks)
//   waitingSound.ts    each waiting sound voice chat starts is counted and its loudness measured
//   connection.tsx     the computer picked to run speech (Settings › Voice) is the probe's other computer
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const tree = process.argv[2]
copyFileSync(new URL('./waitingProbe.ts', import.meta.url), join(tree, 'src/ui/dev/waitingProbe.ts'))

function edit(path, edits) {
  const file = join(tree, path)
  let text = readFileSync(file, 'utf8')
  // A Windows checkout has CRLF line ends.
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  for (const [lf, lfTo] of edits) {
    const [from, to] = [lf.replaceAll('\n', eol), lfTo.replaceAll('\n', eol)]
    const at = text.split(from).length - 1
    if (at !== 1) throw new Error(`${JSON.stringify(from.slice(0, 70))} is in ${path} ${at} times`)
    text = text.replace(from, to)
  }
  writeFileSync(file, text)
}

edit('src/ui/dev/fakeConnection.ts', [
  ["import { FakeComputerSpeech } from './fakeSpeech'\n", "import { FakeComputerSpeech } from './fakeSpeech'\nimport { installWaitingProbe } from './waitingProbe'\n"],
  ['    this.speech = new FakeComputerSpeech(5, opts.speakMsPerChar)\n', '    this.speech = new FakeComputerSpeech(5, opts.speakMsPerChar)\n    installWaitingProbe(this)\n'],
])
edit('src/ui/speech/waitingSound.ts', [
  ['  source.connect(out).connect(context.destination)\n', '  source.connect(out).connect(context.destination)\n  const probeStopped = (globalThis as { __wsProbe?: { started(context: BaseAudioContext, out: AudioNode): () => void } }).__wsProbe?.started(context, out)\n'],
  ['    const now = context.currentTime\n', '    probeStopped?.()\n    const now = context.currentTime\n'],
])
edit('src/ui/hooks/connection.tsx', [
  ['(id) => computer(id).whenOpen().then(() => computer(id).speech()), (id) => computer(id).holder()) : own)',
    '(id) => { const probe = (globalThis as { __wsOther?: () => ComputerSpeech }).__wsOther; return probe ? Promise.resolve(probe()) : computer(id).whenOpen().then(() => computer(id).speech()) }, (id) => computer(id).holder()) : own)'],
])
console.log('probe in', tree)
