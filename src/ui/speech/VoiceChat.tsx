import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ComputerSpeech } from '../../connection/speech'
import { ArrowUp, Loader2, Mic, MicOff, Stop, X } from '../components/icons'
import { ClipPlayer, readAloud } from './readAloud'
import { StreamingClipPlayer, canStream, voiceOutput } from './streamingPlayer'
import { SpeechModelSheet } from './SpeechModelSheet'
import { SpeechWave } from './SpeechWave'
import { openVoiceMic } from './voiceMic'
import { QUIET_END_MS, VoiceModeController, type VoiceConversation, type VoiceState } from './voiceMode'
import { beforeVoiceChat, offerSpeech, type BackgroundSpeech } from './backgroundVoice'
import { showToast } from '../toast/toastStore'
import './speech.css'

const OFF_STATE: VoiceState = { phase: 'off', muted: false, heard: false, partial: '', said: '', notice: null, shortNotice: null, error: null, chooser: null, preparing: null }
const noSubscribe = () => () => undefined
const offState = () => OFF_STATE

export interface VoiceChat {
  /** Voice chat can start: the computer offers speech. */
  available: boolean
  /** True while voice chat runs (or shows why it stopped): it takes the composer's place. */
  open: boolean
  state: VoiceState
  controller: VoiceModeController | null
  start(): void
}

/**
 * Tells voice chat when the link to the computer comes back (`linked` turns true again), so it gets the computer's
 * speech ready again (`VoiceModeController.linkBack`).
 */
export function useVoiceLinkBack(voice: VoiceChat, linked: boolean): void {
  const { controller } = voice
  const was = useRef(linked)
  useEffect(() => {
    if (linked && !was.current) controller?.linkBack()
    was.current = linked
  }, [controller, linked])
}

/**
 * Voice chat for one conversation (a thread or a bot chat). `conversation` is read on every render;
 * changing `conversationKey` (another thread or bot) ends voice chat, as on the desktop.
 */
export function useVoiceChat(speech: ComputerSpeech | undefined, conversation: VoiceConversation, conversationKey: string): VoiceChat {
  // One sound output for all of voice chat's turns, where the phone has Web Audio: the voice starts as the first piece
  // of audio arrives, on an output already open.
  const output = useMemo(() => (canStream() ? voiceOutput() : null), [])
  const controller = useMemo(
    () => speech
      ? new VoiceModeController({
          speech,
          openMic: (events, signal) => openVoiceMic(speech, events, signal),
          createPlayer: (events) => (output?.usable() ? new StreamingClipPlayer(events, output) : new ClipPlayer(events)),
        })
      : null,
    [speech, output],
  )
  const state = useSyncExternalStore(controller?.subscribe ?? noSubscribe, controller?.get ?? offState)
  const open = state.phase !== 'off' && state.phase !== 'ended' && state.phase !== 'error'
  useEffect(() => {
    if (!output) return
    if (open) output.warm()
    else output.close()
  }, [output, open])
  useEffect(() => () => output?.close(), [output])

  useEffect(() => { controller?.update(conversation) })
  const { onVoiceAsk } = conversation
  useEffect(() => controller ? onVoiceAsk?.((ask) => {
    controller.takeAsk(ask).catch((cause: unknown) => console.warn('[voice] What the agent asked was not done:', cause))
  }) : undefined, [controller, onVoiceAsk])
  useEffect(() => () => controller?.exit(), [controller, conversationKey])
  // Read aloud and voice chat never speak together: read aloud is off for the whole session.
  const voiceOn = state.phase !== 'off' && state.phase !== 'ended'
  useEffect(() => {
    if (!voiceOn) return undefined
    readAloud.setBlocked(true)
    return () => readAloud.setBlocked(false)
  }, [voiceOn])
  // It goes on off screen where the phone can keep it going; elsewhere leaving the app lets the microphone go.
  useEffect(() => {
    if (!controller) return undefined
    return offerSpeech({
      subscribe: controller.subscribe,
      get: () => backgroundSpeech(controller.get()),
      act: (action) => {
        if (action === 'end') controller.exit()
        else if ((action === 'mute' || action === 'unmute') && controller.get().muted !== (action === 'mute')) controller.toggleMute()
      },
      leave: controller.exit,
    })
  }, [controller])
  /** The conversation on screen, so a start that waited for an answer never begins in another one. */
  const here = useRef({})
  useEffect(() => () => { here.current = {} }, [controller, conversationKey])

  return {
    available: !!controller,
    open: state.phase !== 'off',
    state,
    controller,
    start: () => {
      if (!controller) return
      readAloud.stop()
      const settled = beforeVoiceChat()
      if (!settled) {
        void controller.start()
        return
      }
      const from = here.current
      void settled.then(() => { if (here.current === from) void controller.start() })
    },
  }
}

const PHASE_TEXT: Record<VoiceState['phase'], string> = {
  off: '',
  starting: 'Starting…',
  listening: 'Listening',
  transcribing: 'Transcribing…',
  thinking: 'Thinking…',
  speaking: 'Speaking',
  ended: 'Voice chat ended',
  error: 'Voice chat stopped',
}

/** Why voice chat ended by itself, for when the person comes back to it. */
const ENDED_MESSAGE = `Voice chat ended after ${QUIET_END_MS / 60_000} minutes of quiet.`

function statusText(state: VoiceState): string {
  if (state.muted && state.phase === 'listening') return 'Muted'
  return PHASE_TEXT[state.phase]
}

/** Voice chat for the notification and the pill, once it holds the microphone (the phone keeps nothing going before that). */
function backgroundSpeech(state: VoiceState): BackgroundSpeech | null {
  if (state.phase === 'off' || state.phase === 'starting' || state.phase === 'ended' || state.phase === 'error') return null
  return {
    kind: 'voiceChat',
    status: state.phase,
    label: statusText(state),
    muted: state.muted,
    heard: state.heard,
    ...(state.shortNotice ? { note: state.shortNotice } : {}),
  }
}

/** The line under the status: what was heard, what was said, or a hint. */
function caption(state: VoiceState): string {
  if (state.phase === 'starting') return state.preparing ?? ''
  if (state.phase === 'transcribing') return state.partial
  if (state.phase === 'listening') return state.muted ? 'Unmute to talk' : state.heard ? state.partial || 'Pause to send' : 'Say something'
  if (state.phase === 'thinking' || state.phase === 'speaking') return state.said
  return ''
}

/**
 * The voice bar in the composer's place (the desktop's ComposerVoiceBar): status and wave, Mute,
 * End and Send now. A tap on the status while the reply speaks stops the voice, never the reply;
 * Stop reply stops the reply itself.
 */
export function VoiceChatBar({ voice, speech }: { voice: VoiceChat; speech?: ComputerSpeech }) {
  const { state, controller } = voice
  const end = useRef<HTMLButtonElement>(null)
  // A passing note ("No reply came back") is a toast, over the bar.
  useEffect(() => { if (state.notice) showToast({ key: 'voice-chat', message: state.notice }) }, [state.notice])
  // The Voice chat button that started it is gone: focus moves into the bar (End opens no keyboard).
  useEffect(() => { end.current?.focus({ preventScroll: true }) }, [])
  if (!controller) return null
  const status = statusText(state)
  const line = caption(state)
  const working = state.phase === 'thinking' || state.phase === 'speaking'
  const wave = state.phase === 'listening' && !state.muted ? controller.levels : null
  const statusBody = (
    <>
      <span className="m-voice__indicator" aria-hidden>
        {state.phase === 'starting' || state.phase === 'transcribing' || state.phase === 'thinking'
          ? <Loader2 size={16} className="m-speech-spin" />
          : <SpeechWave levels={wave} />}
      </span>
      <span className="m-voice__text">
        <span className="m-voice__label">{status}</span>
        {line && (line === state.partial
          ? <span className="m-voice__caption m-voice__caption--heard"><bdi>{line}</bdi></span>
          : <span className="m-voice__caption">{line}</span>)}
      </span>
    </>
  )

  const voiceState = state.muted && state.phase === 'listening' ? 'muted' : state.phase
  const stopped = state.phase === 'error' || state.phase === 'ended'

  // The composer's one row (m-composer--inline): the raised field holds the status, Stop reply, Mute and End as 48px
  // cells, and Send now is the 48px circle beside it, where send sits in the composer.
  return (
    <div className="m-voice m-composer m-composer--inline" data-voice-state={voiceState} data-heard={state.heard || undefined}>
      {/* One live region for every phase, so a screen reader hears Speaking as it does Listening. */}
      <span className="m-voice__live" role="status" aria-live="polite">{state.phase === 'error' ? '' : state.phase === 'ended' ? ENDED_MESSAGE : `Voice chat: ${status}`}</span>
      <div className="m-composer__field m-voice__field">
        {stopped ? (
          // Ending by itself is no fault: it reads as a plain note, and the live region above says it.
          <div className={state.phase === 'error' ? 'm-voice__error' : 'm-voice__error m-voice__error--quiet'} role={state.phase === 'error' ? 'alert' : undefined}>
            <p>{state.phase === 'error' ? state.error : ENDED_MESSAGE}</p>
            <div className="m-voice__error-actions">
              <button type="button" onClick={() => void controller.start()}>{state.phase === 'error' ? 'Retry' : 'Start again'}</button>
              <button type="button" onClick={controller.exit}>Close</button>
            </div>
          </div>
        ) : (
          <div className="m-composer__row m-voice__bar">
            {state.phase === 'speaking' ? (
              <button type="button" className="m-voice__status" aria-label="Speaking. Tap to stop the voice" title="Stop the voice" onClick={controller.interrupt}>
                {statusBody}
              </button>
            ) : (
              <div className="m-voice__status">
                {statusBody}
              </div>
            )}
            {working && (
              <button type="button" className="m-composer__icon m-voice__stop" aria-label="Stop reply" title="Stop reply" onClick={controller.stopReply}>
                <Stop size={20} />
              </button>
            )}
            <button
              type="button"
              className="m-composer__icon m-voice__mute"
              aria-label="Mute"
              aria-pressed={state.muted}
              title={state.muted ? 'Unmute' : 'Mute'}
              disabled={state.phase === 'starting'}
              onClick={controller.toggleMute}
            >
              {state.muted ? <MicOff size={20} /> : <Mic size={20} />}
            </button>
            <button ref={end} type="button" className="m-composer__icon m-voice__end" aria-label="End voice chat" title="End voice chat" onClick={controller.exit}>
              <X size={20} />
            </button>
          </div>
        )}
      </div>
      {!stopped && (
        <button
          type="button"
          className="m-composer__action m-voice__send"
          aria-label="Send now"
          title="Send now"
          data-ready={state.heard && state.phase === 'listening' ? '' : undefined}
          disabled={!(state.phase === 'listening' && state.heard)}
          onClick={controller.sendNow}
        >
          <ArrowUp size={20} />
        </button>
      )}
      {speech && state.chooser && (
        <SpeechModelSheet
          open
          kind={state.chooser}
          speech={speech}
          continues
          onClose={controller.closeChooser}
          onChosen={controller.chosen}
        />
      )}
    </div>
  )
}
