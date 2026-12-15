import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.ryspa.mousse.client', appName: 'Mousse', webDir: 'dist',
  server: { androidScheme: 'https' },
  // No bridge logging in any build ('production' would log in release builds too): Plus sign-in passes secrets
  // (the browser URL's verifier, handoff codes) through plugin calls and results.
  android: { loggingBehavior: 'none' },
  plugins: { StatusBar: { overlaysWebView: true, style: 'DARK', backgroundColor: '#000000' } }
}
export default config
