import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The app's network security config replaces the one rustls-platform-verifier's Android library ships, so it carries
// that library's revocation list hosts. Without them every certificate with no OCSP responder (Let's Encrypt, Google
// Trust Services) fails as "Revoked", and the engine can't reach Mousse Plus.
const config = readFileSync(resolve(__dirname, '../android/app/src/main/res/xml/network_security_config.xml'), 'utf8')
const variables = readFileSync(resolve(__dirname, '../android/variables.gradle'), 'utf8')

const cleartext = (xml: string) =>
  [...xml.matchAll(/<domain-config cleartextTrafficPermitted="true">([\s\S]*?)<\/domain-config>/g)].flatMap(([, body]) =>
    [...body.matchAll(/<domain includeSubdomains="(true|false)">([^<]+)<\/domain>/g)].map(([, sub, host]) => ({ host, sub })),
  )

describe('Android network security config', () => {
  it('carries the CRL host list of the platform verifier version the app ships', () => {
    // The list below is the 0.2.0 library's. On a bump, copy the new library's list into the config, then move this.
    expect(variables).toMatch(/rustlsPlatformVerifierVersion = '0\.2\.0'/)
    const hosts = cleartext(config).filter(({ host }) => host !== '127.0.0.1')
    expect(hosts).toHaveLength(376)
    expect(hosts.every(({ sub }) => sub === 'true')).toBe(true)
    // Mousse Plus (Let's Encrypt YR1 today) and the CRL-only CAs that mousse-net main's android_crl_hosts_blocked
    // probes; the engine logs its answer when TLS starts (android_tls.rs).
    for (const host of ['yr1.c.lencr.org', 'e7.c.lencr.org', 'e8.c.lencr.org', 'r12.c.lencr.org', 'r13.c.lencr.org', 'c.pki.goog']) {
      expect(hosts.map((h) => h.host)).toContain(host)
    }
  })

  it('allows cleartext only to loopback and those hosts', () => {
    expect(config).toContain('<base-config cleartextTrafficPermitted="false" />')
    expect(cleartext(config)).toContainEqual({ host: '127.0.0.1', sub: 'false' })
    expect(config).not.toMatch(/<base-config cleartextTrafficPermitted="true"/)
  })
})
