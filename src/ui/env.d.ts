/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set to "1" to run the UI against src/ui/dev/fakeConnection.ts. */
  readonly VITE_FAKE_CONNECTION?: string
  /** Set to "1" to let a development build show "What's new" (src/ui/lib/changelog.ts). */
  readonly VITE_WHATS_NEW_IN_DEV?: string
  /** Set to "1" to build with Groups, which are hidden otherwise (src/ui/groups/preview.ts). */
  readonly VITE_MOUSSE_GROUPS_PREVIEW?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** The app's version, injected by vite.config.ts: package.json's, or MOUSSE_VERSION_NAME for a test build. */
declare const __APP_VERSION__: string

/** Every version's changes from CHANGELOG.md, newest first, injected by vite.config.ts (scripts/changelog.mjs). */
declare const __MOUSSE_CHANGELOG__: import('./lib/changelog').ChangelogRelease[] | null | undefined
