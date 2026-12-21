import { describe, expect, it } from 'vitest'
import config from '../capacitor.config'

// Plus sign-in and problem reports pass secrets (handoff codes, each report's revoke token) through plugin calls and
// their results. With bridge logging on, Android's logcat and Xcode's console would show them.
describe('Capacitor config', () => {
  it('turns bridge logging off for every platform, not only Android', () => {
    expect(config.loggingBehavior).toBe('none')
    expect(config.android?.loggingBehavior ?? 'none').toBe('none')
    expect(config.ios?.loggingBehavior ?? 'none').toBe('none')
  })
})
