import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.ryspa.mousse.client', appName: 'Mousse', webDir: 'dist',
  server: { androidScheme: 'https' },
  // Plugin calls and results stay out of logcat in debug builds too: Plus sign-in passes secrets (the browser URL's
  // verifier, handoff codes) through the bridge.
  android: { loggingBehavior: 'production' },
  plugins: { StatusBar: { overlaysWebView: true, style: 'DARK', backgroundColor: '#000000' } }
}
export default config
