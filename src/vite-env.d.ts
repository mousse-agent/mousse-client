interface ImportMetaEnv {
  /** `1` runs the app against the demo data in src/ui/dev instead of the engine (src/main.tsx). */
  readonly VITE_FAKE_CONNECTION?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
