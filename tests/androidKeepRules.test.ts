import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The preview build is shrunk by R8. Capacitor reads @CapacitorPlugin (with its permissions), @PluginMethod and
// @PermissionCallback at run time; without these rules asking for the microphone crashed only in that build.
const rules = readFileSync(resolve(__dirname, '../android/app/proguard-rules.pro'), 'utf8')

describe('Android keep rules', () => {
  it('keep Capacitor’s annotations and the methods it finds by name', () => {
    expect(rules).toMatch(/^-keepattributes [^\n]*\*Annotation\*/m)
    expect(rules).toMatch(/^-keep @interface com\.getcapacitor\.\*\*/m)
    expect(rules).toContain('@com.getcapacitor.annotation.PermissionCallback <methods>;')
    expect(rules).toContain('@com.getcapacitor.PluginMethod <methods>;')
    expect(rules).toMatch(/^-keep @com\.getcapacitor\.annotation\.CapacitorPlugin class \* \{ \*; \}/m)
  })
})
