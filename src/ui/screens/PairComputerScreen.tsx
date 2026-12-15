import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import type { PairingPhase, PairingUpdateEvent } from '../../net/engine/contract'
import type { EngineMousseConnection } from '../../connection/engineConnection'
import { errorMessage } from '../hooks/useAsync'
import { Button, Field, IconButton, MousseLogo, Notice, Spinner } from '../components/primitives'
import { ChevronLeft, CircleCheck, Link2, Monitor, QrCode } from '../components/icons'
import '../theme/pairing.css'

export type PairingEngine = Pick<
  EngineMousseConnection,
  'parsePairingInput' | 'startPairing' | 'pairWithIp' | 'cancelPairing' | 'onPairingUpdate' | 'engineProtocol'
>

/** The first engine minor that can pair with an IP address and a code. */
export const PAIR_WITH_IP_MINOR = 4

export async function scanPairingQr(): Promise<string> {
  const { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHint } = await import('@capacitor/barcode-scanner')
  const result = await CapacitorBarcodeScanner.scanBarcode({
    hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
    scanInstructions: 'Scan the QR code shown on the other computer.',
  })
  if (!result.ScanResult) throw new Error('No QR code was read.')
  return result.ScanResult
}

export interface PairComputerScreenProps {
  connection: PairingEngine
  groupsEntry?: ReactNode
  onPaired?(identity: string | undefined, name: string | undefined): void
  onClose?(): void
  /** Replaces the camera scanner; tests and the web build pass their own. */
  scanQr?: () => Promise<string>
  /** Whether a camera scanner exists; defaults to running natively. */
  canScan?: boolean
}

type Mode = 'choose' | 'link' | 'ip'

interface Progress {
  phase: PairingPhase
  attemptId?: string
  computerName?: string
  identity?: string
  message?: string
  errorCode?: string
}

/** Plain reasons for the engine's pairing error codes; the raw code is always shown too. */
const FAILURE_REASONS: Record<string, string> = {
  no_route: 'Could not find the computer. Check that both devices are on the same Wi-Fi.',
  unreachable: 'Could not reach the computer.',
  scan_in_app: 'This code must be scanned with the in-app scanner.',
  invalid_invitation: 'This pairing code is not valid or has expired.',
  declined: 'The computer did not allow this phone.',
  attempts_exhausted: 'Too many wrong codes. Start again on the computer.',
  needs_update: 'Update the app or the computer and try again.',
  not_mousse: 'The address answered, but it is not a Mousse computer.',
  disconnected: 'The connection dropped during pairing.',
  busy: 'The computer is busy pairing another device.',
}

export function pairingFailureText(errorCode?: string, message?: string): string {
  const parts = [errorCode ? FAILURE_REASONS[errorCode] : undefined, message, errorCode ? `code=${errorCode}` : undefined]
  const text = parts.filter(Boolean).join(' ')
  return text || 'No error detail was reported (code=unknown).'
}

function causeCode(cause: unknown): string | undefined {
  const code = (cause as { code?: unknown } | undefined)?.code
  return typeof code === 'string' && code ? code : undefined
}

const SIX_DIGITS = /^\d{6}$/

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6)
}

/** The Pair with IP code's alphabet (Crockford base32), as the engine reads it. */
const IP_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const IP_CODE_LENGTH = 12

/**
 * A typed Pair with IP code as the engine reads it: spaces and dashes dropped, letters uppercased, O read as 0 and
 * I, L as 1, other characters dropped. At most 12 characters, shown in groups of four (`K7QM-2XPA-9RTE`).
 */
export function typedIpCode(value: string): string {
  let code = ''
  for (const char of value.toUpperCase()) {
    const read = char === 'O' ? '0' : char === 'I' || char === 'L' ? '1' : char
    if (IP_CODE_ALPHABET.includes(read) && code.length < IP_CODE_LENGTH) code += read
  }
  return code.match(/.{1,4}/g)?.join('-') ?? ''
}

const ipCodeComplete = (code: string): boolean => code.replace(/-/g, '').length === IP_CODE_LENGTH

export function PairComputerScreen({ connection, onPaired, onClose, groupsEntry, scanQr = scanPairingQr, canScan = Capacitor.isNativePlatform() }: PairComputerScreenProps) {
  const [mode, setMode] = useState<Mode>(canScan ? 'choose' : 'link')
  const [link, setLink] = useState('')
  const [pendingRaw, setPendingRaw] = useState<string>()
  const [pendingScanned, setPendingScanned] = useState(false)
  const [needsCode, setNeedsCode] = useState(false)
  const [code, setCode] = useState('')
  const [attemptsRemaining, setAttemptsRemaining] = useState<number>()
  const [host, setHost] = useState('')
  const [port, setPort] = useState('')
  const [ipCode, setIpCode] = useState('')
  const [minor, setMinor] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [progress, setProgress] = useState<Progress>()
  const attemptRef = useRef<string>()
  const pairedRef = useRef(onPaired)
  pairedRef.current = onPaired

  useEffect(() => {
    let live = true
    connection.engineProtocol().then((p) => { if (live) setMinor(p.minor) }, () => { if (live) setMinor(0) })
    return () => { live = false }
  }, [connection])

  useEffect(() => connection.onPairingUpdate((event: PairingUpdateEvent) => {
    if (attemptRef.current && event.attemptId !== attemptRef.current) return
    if (event.phase === 'code_required') {
      // The code was wrong (or not sent): ask again without leaving the screen.
      setProgress(undefined)
      setNeedsCode(true)
      setCode('')
      setAttemptsRemaining(event.attemptsRemaining)
      if (event.message) setError(event.message)
      return
    }
    setProgress({ phase: event.phase, attemptId: event.attemptId, computerName: event.computerName, identity: event.identity, message: event.message, errorCode: event.errorCode })
    if (event.phase === 'paired') pairedRef.current?.(event.identity, event.computerName)
  }), [connection])

  async function begin(start: () => Promise<{ attemptId: string }>) {
    setError(undefined)
    setBusy(true)
    attemptRef.current = undefined
    setProgress({ phase: 'connecting' })
    try {
      const { attemptId } = await start()
      attemptRef.current = attemptId
      setProgress((p) => (p && p.attemptId === undefined ? { ...p, attemptId } : p))
    } catch (cause) {
      setProgress({ phase: 'failed', message: errorMessage(cause), errorCode: causeCode(cause) })
    } finally {
      setBusy(false)
    }
  }

  async function useRaw(raw: string, scanned = false) {
    const trimmed = raw.trim()
    if (!trimmed) return
    setError(undefined)
    setBusy(true)
    let parsed
    try {
      parsed = await connection.parsePairingInput(trimmed)
    } catch (cause) {
      setBusy(false)
      setError(errorMessage(cause))
      return
    }
    setBusy(false)
    if (parsed.kind === 'invalid') {
      setError(parsed.error ?? 'That is not a Mousse pairing link.')
      return
    }
    setPendingRaw(trimmed)
    setPendingScanned(scanned)
    if (parsed.requiresCode) {
      setNeedsCode(true)
      setCode('')
      return
    }
    await begin(() => connection.startPairing(trimmed, undefined, scanned))
  }

  async function onScan() {
    setBusy(true)
    setError(undefined)
    try {
      await useRaw(await scanQr(), true)
    } catch (cause) {
      setError(errorMessage(cause))
      setMode('link')
    } finally {
      setBusy(false)
    }
  }

  function onSubmitLink(event: FormEvent) {
    event.preventDefault()
    void useRaw(link)
  }

  function onSubmitCode(event: FormEvent) {
    event.preventDefault()
    // Never send the code before all six digits are in.
    if (!pendingRaw || !SIX_DIGITS.test(code)) return
    setNeedsCode(false)
    void begin(() => connection.startPairing(pendingRaw, code, pendingScanned))
  }

  function onSubmitIp(event: FormEvent) {
    event.preventDefault()
    const portNumber = port.trim() ? Number(port) : undefined
    if (!host.trim() || !ipCodeComplete(ipCode)) return
    if (portNumber !== undefined && (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535)) {
      setError('Enter a port from 1 to 65535.')
      return
    }
    void begin(() => connection.pairWithIp(host.trim(), ipCode, portNumber))
  }

  async function onCancel() {
    const id = attemptRef.current ?? progress?.attemptId
    if (id) {
      try { await connection.cancelPairing(id) } catch { /* the attempt may have just ended */ }
    }
    attemptRef.current = undefined
    setProgress({ phase: 'cancelled' })
  }

  function reset() {
    attemptRef.current = undefined
    setProgress(undefined)
    setNeedsCode(false)
    setCode('')
    setIpCode('')
    setAttemptsRemaining(undefined)
    setError(undefined)
  }

  const ipReady = minor !== undefined && minor >= PAIR_WITH_IP_MINOR
  const inFlight = progress && (progress.phase === 'connecting' || progress.phase === 'awaiting_approval')

  return (
    <main className="m-screen m-pair">
      {/* Opened from Settings: Back returns there, as on every other pushed screen. */}
      {onClose && <IconButton label="Back" className="m-pair__back" onClick={onClose}><ChevronLeft size={22} /></IconButton>}
      <div className="m-pair__panel">
        <div className="m-pair__brand">
          <MousseLogo size={30} />
          <h1>Pair a computer</h1>
          <p>On the other computer, choose Let a device in.</p>
        </div>

        {progress ? (
          <section className="m-pair__progress" aria-live="polite" data-phase={progress.phase}>
            {inFlight && <Spinner size={22} />}
            {progress.phase === 'paired' && <CircleCheck size={28} />}
            <p className="m-pair__status">
              {progress.phase === 'connecting' && 'Connecting…'}
              {progress.phase === 'awaiting_approval' && `Waiting for Allow on ${progress.computerName ?? 'the other computer'}`}
              {progress.phase === 'paired' && `Paired with ${progress.computerName ?? 'your computer'}`}
              {progress.phase === 'failed' && 'Pairing failed.'}
              {progress.phase === 'cancelled' && 'Cancelled.'}
            </p>
            {progress.phase === 'failed' && <Notice>{pairingFailureText(progress.errorCode, progress.message)}</Notice>}
            {inFlight && <Button block onClick={() => void onCancel()}>Cancel</Button>}
            {(progress.phase === 'failed' || progress.phase === 'cancelled') && <Button block variant="primary" onClick={reset}>Try again</Button>}
            {progress.phase === 'paired' && onClose && <Button block variant="primary" onClick={onClose}>Done</Button>}
          </section>
        ) : needsCode ? (
          <form className="m-form" onSubmit={onSubmitCode} noValidate>
            <Field label="Code" hint="Type the 6-digit code shown on the other computer.">
              <input
                className="m-input m-pair__code"
                aria-label="Pairing code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(digitsOnly(event.target.value))}
              />
            </Field>
            {attemptsRemaining !== undefined && (
              <Notice tone="info">That code didn’t work. {attemptsRemaining} {attemptsRemaining === 1 ? 'attempt' : 'attempts'} left.</Notice>
            )}
            {error && <Notice>{error}</Notice>}
            <Button type="submit" variant="primary" block disabled={!SIX_DIGITS.test(code)}>Pair</Button>
            <Button block variant="ghost" onClick={reset}>Back</Button>
          </form>
        ) : (
          <>
            <div className="m-pair__modes" role="group" aria-label="How to pair">
              {canScan && <Button block variant="primary" icon={<QrCode size={18} />} onClick={() => void onScan()}>Scan QR code</Button>}
              <Button block icon={<Link2 size={18} />} aria-pressed={mode === 'link'} onClick={() => { setError(undefined); setMode('link') }}>Paste link</Button>
              <Button block icon={<Monitor size={18} />} aria-pressed={mode === 'ip'} onClick={() => { setError(undefined); setMode('ip') }}>Pair with IP</Button>
            </div>

            {mode === 'link' && (
              <form className="m-form" onSubmit={onSubmitLink} noValidate>
                <Field label="Pairing link">
                  <input
                    className="m-input"
                    aria-label="Pairing link"
                    placeholder="mousse://pair…"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={link}
                    onChange={(event) => setLink(event.target.value)}
                  />
                </Field>
                {error && <Notice>{error}</Notice>}
                <Button type="submit" variant="primary" block busy={busy} disabled={!link.trim()}>Continue</Button>
              </form>
            )}

            {mode === 'ip' && (
              ipReady ? (
                <form className="m-form" onSubmit={onSubmitIp} noValidate>
                  <div className="m-pair__row">
                    <Field label="Host or IP">
                      <input className="m-input" aria-label="Host or IP" placeholder="192.168.1.20" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={host} onChange={(event) => setHost(event.target.value)} />
                    </Field>
                    <Field label="Port">
                      <input className="m-input m-pair__port" aria-label="Port" placeholder="Optional" inputMode="numeric" value={port} onChange={(event) => setPort(event.target.value.replace(/\D/g, '').slice(0, 5))} />
                    </Field>
                  </div>
                  <Field label="Code" hint="The 12-character code shown on the other computer.">
                    <input className="m-input m-pair__code" aria-label="IP pairing code" placeholder="XXXX-XXXX-XXXX" autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} maxLength={IP_CODE_LENGTH + 2} value={ipCode} onChange={(event) => setIpCode(typedIpCode(event.target.value))} />
                  </Field>
                  {error && <Notice>{error}</Notice>}
                  <Button type="submit" variant="primary" block busy={busy} disabled={!host.trim() || !ipCodeComplete(ipCode)}>Pair</Button>
                </form>
              ) : (
                <Notice tone="info">{minor === undefined ? 'Checking networking…' : 'Update networking to pair with an IP address.'}</Notice>
              )
            )}

            {mode === 'choose' && error && <Notice>{error}</Notice>}
            {!busy && !link && !host && !port && !ipCode && groupsEntry}
          </>
        )}

      </div>
    </main>
  )
}
