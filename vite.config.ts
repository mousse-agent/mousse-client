import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { buildChangelog } from './scripts/changelog.mjs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }
// A release build names its version in MOUSSE_VERSION_NAME too (release.yml); it matches package.json, except for a
// test build that is not published.
const version = process.env.MOUSSE_VERSION_NAME || pkg.version
// The changelog this build bundles, for "What's new" and Settings, offline. Release builds set
// MOUSSE_CHANGELOG_STRICT=1, so a checkout without the git history and tags fails instead of guessing. Tests bring
// their own.
const changelog = process.env.VITEST
  ? undefined
  : buildChangelog({ root: fileURLToPath(new URL('.', import.meta.url)), version, strict: process.env.MOUSSE_CHANGELOG_STRICT === '1' })

// The pinned native dependencies have their own test runners. The app's
// Node scripts run separately through node --test.
const TEST_EXCLUDE = [...configDefaults.exclude, 'scripts/**', 'native/spaces-sources/**']

// .test.ts files that use window, document or localStorage; every .test.tsx renders React.
const DOM_TESTS = [
  'tests/**/*.test.tsx',
  'tests/connectionManager.test.ts',
  'tests/hostedAuth.test.ts',
  'tests/relayClient.test.ts',
  'tests/sse.test.ts',
  'tests/v2Transport.test.ts',
  'tests/ui/appearance.test.ts',
  'tests/ui/appletDocument.test.ts',
  'tests/ui/editingFocus.test.ts',
  'tests/ui/faceGuard.test.ts',
  'tests/ui/outputAwake.test.ts',
  'tests/ui/overscroll.test.ts',
  'tests/ui/readAloudPlayer.test.ts',
  'tests/ui/saveBotFile.test.ts',
  'tests/ui/voiceMode.test.ts'
]

export default defineConfig({
  plugins: [react()],
  // The web views the app runs in. For the older browsers of the default, the minifier rewrites `||=`, and breaks xterm.
  build: { target: ['chrome87', 'safari14'] },
  define: { __APP_VERSION__: JSON.stringify(version), __MOUSSE_CHANGELOG__: JSON.stringify(changelog ?? null) },
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    exclude: TEST_EXCLUDE,
    // Pure-logic tests run in node; only tests that touch the DOM pay for jsdom.
    projects: [
      { extends: true, test: { name: 'node', exclude: [...TEST_EXCLUDE, ...DOM_TESTS] } },
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', include: DOM_TESTS } }
    ]
  }
})
