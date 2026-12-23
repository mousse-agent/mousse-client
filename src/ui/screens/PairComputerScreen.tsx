import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import type { PairingPhase, PairingUpdateEvent } from '../../net/engine/contract'
import type { EngineMousseConnection } from '../../connection/engineConnection'
import { pairLinks, usePendingPairLink } from '../links/pairLinks'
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

/** What went wrong and what to do, for the engine's pairing error codes. Never the code itself. */
const FAILURE_REASONS: Record<string, string> = {
  invalid_invitation: 'This link is not valid or has expired. Make a new one on the computer.',
  scan_in_app: 'This link needs its computer checked first. Open it again, or scan the QR code with this app.',
  own_device: 'This link was made on this phone. Make one on the computer instead.',
  invalid_address: 'That address is not valid. Check the host and port.',
  invalid_code: 'That code is not valid. Type it again as the computer shows it.',
  no_route: 'Could not find the computer. Check that both devices are on the same Wi-Fi, then try again.',
  unreachable: 'Could not reach the computer. Check that it is on and Mousse is open, then try again.',
  not_found: 'No computer has that name here. Type its IP address instead.',
  not_mousse: 'That address answered, but it is not a Mousse computer. Check the address.',
  forbidden_address: 'This phone does not pair with that address. Use the computer’s local or Tailscale address.',
  relay_not_public: 'The computer’s relay has a home network address, so this phone can’t use it. Pair on the same Wi-Fi instead, or give the relay a public address.',
  needs_update: 'Update Mousse on this phone or the computer, then try again.',
  attempts_exhausted: 'Too many wrong codes. Make a new link on the computer.',
  wrong_code: 'That code did not work. Check it on the computer and try again.',
  declined: 'The computer did not allow this phone. Ask on the computer, then try again.',
  not_authorized: 'The computer turned this phone away. Make a new link on it and try again.',
  disconnected: 'The connection dropped during pairing. Try again.',
  storage: 'This phone could not save the pairing. Try again.',
  busy: 'The computer is pairing another device. Wait a moment, then try again.',
}

/** At or below this height (CSS px) the pairing screen is compact. */
const COMPACT_HEIGHT = 360

/** The one pairing form on screen at a time, which the footer's buttons submit. */
const FORM_ID = 'm-pair-form'

const UNKNOWN_FAILURE = 'Pairing did not finish. Try again, or make a new link on the computer.'

/** One plain sentence for a pairing failure: what happened and what to do. */
export function pairingFailureText(errorCode?: string): string {
  return (errorCode && FAILURE_REASONS[errorCode]) || UNKNOWN_FAILURE
}

/** A short device id (16 hex digits) in groups of four, as the computer shows it. */
export function groupedDeviceId(id: string): string {
  return id.replace(/(.{4})(?=.)/g, '$1 ')
}

/** The computer's name a desktop pairing link carries (`?n=`). Nothing checks it, so it is shown as the link's. */
function linkName(raw: string): string | undefined {
  const match = /^[^#]*[?&]n=([^&#]*)/.exec(raw)
  if (!match?.[1]) return undefined
  try {
    return decodeURIComponent(match[1].replace(/\+/g, ' ')).trim() || undefined
  } catch {
    return undefined
  }
}

/** An in-person link that came from outside the in-app scanner, waiting for its computer's id to be compared. */
interface Confirming {
  raw: string
  hostDevice: string
  name?: string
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
  const [confirming, setConfirming] = useState<Confirming>()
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
      setProgress({ phase: 'failed', errorCode: causeCode(cause) })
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
      setError(pairingFailureText(causeCode(cause)))
      return
    }
    setBusy(false)
    if (parsed.kind === 'invalid') {
      setError(parsed.error && FAILURE_REASONS[parsed.error] ? FAILURE_REASONS[parsed.error] : 'That is not a Mousse pairing link. Copy it again from the computer.')
      return
    }
    // An in-person code that did not come from the in-app scanner may have been swapped on its way: it pairs once the
    // person has compared its computer's id with that computer's screen (as the desktop asks for a pasted one).
    if (!scanned && parsed.hostDevice) {
      setConfirming({ raw: trimmed, hostDevice: parsed.hostDevice, name: linkName(trimmed) })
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

  function onConfirm() {
    if (!confirming) return
    const { raw, hostDevice } = confirming
    setConfirming(undefined)
    void begin(() => connection.startPairing(raw, undefined, false, hostDevice))
  }

  async function onScan() {
    setBusy(true)
    setError(undefined)
    try {
      await useRaw(await scanQr(), true)
    } catch (cause) {
      setError('No QR code was read. Try again, or paste the link.')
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
    setConfirming(undefined)
    setNeedsCode(false)
    setCode('')
    setIpCode('')
    setAttemptsRemaining(undefined)
    setError(undefined)
  }

  const ipReady = minor !== undefined && minor >= PAIR_WITH_IP_MINOR
  const inFlight = progress && (progress.phase === 'connecting' || progress.phase === 'awaiting_approval')

  // A pairing link opened from outside the app (a browser, a chat, the system camera) pairs as a pasted one does.
  const openedLink = usePendingPairLink()
  useEffect(() => {
    if (!openedLink || inFlight || busy) return
    const raw = pairLinks.take()
    if (!raw) return
    reset()
    setMode('link')
    setLink(raw)
    void useRaw(raw)
  }, [openedLink, inFlight, busy])

  // The screen is a scroll area over a footer that holds the form's buttons (Pair, Continue), so the two cannot
  // overlap however small the visible area gets (pairing.css). The field being typed in is brought fully into sight
  // in that area when it gets focus (Android's own scroll only keeps the caret in sight) and whenever the area changes
  // size (the keyboard opens, the phone turns, the keyboard changes height).
  const scrollRef = useRef<HTMLDivElement>(null)
  // A screen this short (the keyboard up on a phone turned sideways) is compact: a tighter footer, its buttons in one
  // row (pairing.css). Read from the screen's own height, which follows the visible area on Android and iOS alike.
  const screenRef = useRef<HTMLElement>(null)
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const screen = screenRef.current
    if (!screen || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setCompact(screen.getBoundingClientRect().height <= COMPACT_HEIGHT))
    observer.observe(screen)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const area = scrollRef.current
    if (!area) return
    const reveal = () => {
      const field = document.activeElement
      if (field instanceof HTMLElement && field.closest('form') && area.contains(field)) field.scrollIntoView?.({ block: 'nearest' })
    }
    let frame = 0
    const onFocus = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(reveal)
    }
    area.addEventListener('focusin', onFocus)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(reveal)
    observer?.observe(area)
    return () => {
      cancelAnimationFrame(frame)
      area.removeEventListener('focusin', onFocus)
      observer?.disconnect()
    }
  }, [])

  const groups = !busy && !link && !host && !port && !ipCode ? groupsEntry : null
  // The buttons of the form on screen, kept below the scroll area. They submit it through `form`.
  const footer = progress || confirming ? null : needsCode ? (
    <>
      <Button type="submit" form={FORM_ID} variant="primary" block disabled={!SIX_DIGITS.test(code)}>Pair</Button>
      <Button block variant="ghost" onClick={reset}>Back</Button>
    </>
  ) : mode === 'link' ? (
    <>
      <Button type="submit" form={FORM_ID} variant="primary" block busy={busy} disabled={!link.trim()}>Continue</Button>
      {groups && <div className="m-pair__aside">{groups}</div>}
    </>
  ) : mode === 'ip' && ipReady ? (
    <>
      <Button type="submit" form={FORM_ID} variant="primary" block busy={busy} disabled={!host.trim() || !ipCodeComplete(ipCode)}>Pair</Button>
      {groups && <div className="m-pair__aside">{groups}</div>}
    </>
  ) : null

  return (
    <main ref={screenRef} className="m-screen m-pair" data-compact={compact || undefined}>
      {/* Opened from Settings: Back returns there, as on every other pushed screen. */}
      {onClose && <IconButton label="Back" className="m-pair__back" onClick={onClose}><ChevronLeft size={22} /></IconButton>}
      <div ref={scrollRef} className="m-pair__scroll">
        <div className="m-pair__panel">
          <div className="m-pair__brand">
            <MousseLogo size={30} />
            <h1>Pair a computer</h1>
            <p>On the other computer, open Settings, Devices, Add a device.</p>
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
              {progress.phase === 'failed' && <Notice>{pairingFailureText(progress.errorCode)}</Notice>}
              {inFlight && <Button block onClick={() => void onCancel()}>Cancel</Button>}
              {(progress.phase === 'failed' || progress.phase === 'cancelled') && <Button block variant="primary" onClick={reset}>Try again</Button>}
              {progress.phase === 'paired' && onClose && <Button block variant="primary" onClick={onClose}>Done</Button>}
            </section>
          ) : confirming ? (
            <section className="m-pair__confirm" aria-labelledby="m-pair-confirm-title">
              <p id="m-pair-confirm-title" className="m-pair__status">Is this the right computer?</p>
              <p className="m-pair__confirm-text">
                {confirming.name ? <>The link names {confirming.name}. </> : null}
                On that computer, Add a device shows its ID. Check that all 16 characters match.
              </p>
              <p className="m-pair__device-id" aria-label="Computer id">{groupedDeviceId(confirming.hostDevice)}</p>
              <Button block variant="primary" onClick={onConfirm}>The IDs match, pair</Button>
              <Button block variant="ghost" onClick={reset}>Back</Button>
              <p className="m-pair__confirm-text">If they differ, the link was changed on its way. Go back and scan the QR code instead.</p>
            </section>
          ) : needsCode ? (
            <form id={FORM_ID} className="m-form" onSubmit={onSubmitCode} noValidate>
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
            </form>
          ) : (
            <>
              <div className="m-pair__modes" role="group" aria-label="How to pair">
                {canScan && <Button block variant="primary" icon={<QrCode size={18} />} onClick={() => void onScan()}>Scan QR code</Button>}
                <Button block icon={<Link2 size={18} />} aria-pressed={mode === 'link'} onClick={() => { setError(undefined); setMode('link') }}>Paste link</Button>
                <Button block icon={<Monitor size={18} />} aria-pressed={mode === 'ip'} onClick={() => { setError(undefined); setMode('ip') }}>Pair with IP</Button>
              </div>

              {mode === 'link' && (
                <form id={FORM_ID} className="m-form" onSubmit={onSubmitLink} noValidate>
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
                </form>
              )}

              {mode === 'ip' && (
                ipReady ? (
                  <form id={FORM_ID} className="m-form" onSubmit={onSubmitIp} noValidate>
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
                  </form>
                ) : (
                  <Notice tone="info">{minor === undefined ? 'Checking networking…' : 'Update networking to pair with an IP address.'}</Notice>
                )
              )}

              {mode === 'choose' && error && <Notice>{error}</Notice>}
              {!footer && groups}
            </>
          )}

        </div>
      </div>
      {footer && <div className="m-pair__footer">{footer}</div>}
    </main>
  )
}
