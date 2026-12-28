// Bundles the made-up MousseGroups answers (fake/entry.ts, with the UI tests' Atlas sample) into one script for the
// WebView: `node scripts/groups-report/bundle.mjs <out file>`.
import { build } from 'esbuild'

const outfile = process.argv[2]
if (!outfile) throw new Error('usage: bundle.mjs <out file>')
await build({
  entryPoints: ['scripts/groups-report/fake/entry.ts'], bundle: true, format: 'iife', platform: 'browser', target: 'chrome100', outfile, logLevel: 'info',
})
