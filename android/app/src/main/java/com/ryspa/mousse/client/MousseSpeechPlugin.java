package com.ryspa.mousse.client;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/**
 * Dictation with Android's speech recognizer. One recognition at a time; its start() call settles
 * exactly once with the final text, a cancellation or an error code, after any "partial" events.
 * With onDevice set it uses the on-device recognizer (Android 12+) and never an online service.
 * On Android 13+ it asks for a segmented session, which listens through pauses until stop(); a
 * recognizer without that ends at a pause as before, and the app starts the next one with
 * restart set. After the app pauses, those restarts are refused until a fresh start.
 */
@CapacitorPlugin(
    name = "MousseSpeech",
    permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") }
)
public class MousseSpeechPlugin extends Plugin {

    /** How long stop() waits for the final result before settling with the words heard so far. */
    private static final long STOP_GRACE_MS = 3000;
    /** "level" events go out at most this often, for the composer's recording wave. */
    private static final long LEVEL_EVERY_MS = 50;
    /** onRmsChanged's quiet room and loud voice, in dB; levels between them map to 0..1. */
    private static final float QUIET_DB = -2f;
    private static final float LOUD_DB = 10f;
    /**
     * Silence a segmented session listens through before it ends; Google's on-device recognizer
     * allows at most 10 seconds. The app then starts the next one, up to its own silence limit.
     */
    private static final int SESSION_SILENCE_MS = 10_000;
    /**
     * A recognizer started right after the last one was released never opens the microphone (seen
     * with Google's on-device recognizer): the next one waits this long after a release.
     */
    private static final long RELEASE_GAP_MS = 400;

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private PluginCall active;
    /** Words of the segments a segmented session already finished. */
    private String said = "";
    /** Words of the segment being heard now. */
    private String heard = "";
    private Runnable stopTimeout;
    /** When the last recognizer was released (uptime ms), for RELEASE_GAP_MS. */
    private long releasedAt = -RELEASE_GAP_MS;
    /** The start waiting out RELEASE_GAP_MS. A settle (stop, cancel, the app pausing) removes it. */
    private Runnable pendingBegin;
    /** Between handleOnPause and handleOnResume: no start opens the microphone. */
    private boolean paused;
    /** The app paused since the last fresh start: that dictation's restarts are refused. */
    private boolean interrupted;
    /** True while Android's permission prompt is up: it pauses the activity, which is not a reason to stop. */
    private boolean asking;

    @PluginMethod
    public void available(PluginCall call) {
        boolean onDevice = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
        JSObject result = new JSObject();
        result.put("onDevice", onDevice);
        result.put("online", SpeechRecognizer.isRecognitionAvailable(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        main.post(() -> {
            if (active != null) {
                call.reject("Already listening", "busy");
                return;
            }
            // The next piece of a dictation the app paused in must not reopen the microphone: it
            // ends as cancelled, as the piece the pause cut off did.
            boolean restart = Boolean.TRUE.equals(call.getBoolean("restart", false));
            if (paused || (restart && interrupted)) {
                JSObject result = new JSObject();
                result.put("text", "");
                result.put("cancelled", true);
                call.resolve(result);
                return;
            }
            if (!restart) interrupted = false;
            // The call is the attempt: cancel, the app pausing or a settle clears it, and a
            // permission answer that arrives after that never opens the microphone.
            active = call;
            if (getPermissionState("microphone") != PermissionState.GRANTED) {
                asking = true;
                requestPermissionForAlias("microphone", call, "microphoneAnswered");
                return;
            }
            begin(call);
        });
    }

    @PermissionCallback
    private void microphoneAnswered(PluginCall call) {
        main.post(() -> {
            asking = false;
            // Capacitor hands back null when it lost the saved call; a settled attempt is also null.
            if (call == null || active == null || active.getCallbackId() == null || !active.getCallbackId().equals(call.getCallbackId())) {
                if (call == null && active != null) finish(null, "failed");
                return;
            }
            if (getPermissionState("microphone") != PermissionState.GRANTED) {
                finish(null, "denied");
                return;
            }
            begin(active);
        });
    }

    private void begin(PluginCall call) {
        if (call == null || active != call || recognizer != null) return;
        long wait = releasedAt + RELEASE_GAP_MS - SystemClock.uptimeMillis();
        if (wait > 0) {
            if (pendingBegin == null) {
                pendingBegin = () -> {
                    pendingBegin = null;
                    begin(call);
                };
                main.postDelayed(pendingBegin, wait);
            }
            return;
        }
        boolean onDevice = Boolean.TRUE.equals(call.getBoolean("onDevice", false));
        try {
            if (onDevice) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
                    finish(null, "unavailable");
                    return;
                }
                recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            } else {
                if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                    finish(null, "unavailable");
                    return;
                }
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            }
        } catch (RuntimeException error) {
            finish(null, "unavailable");
            return;
        }
        said = "";
        heard = "";
        recognizer.setRecognitionListener(new Listener(recognizer));
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        String language = call.getString("language");
        if (language != null) intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        if (onDevice) intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        // A pause ends a plain recognition. A segmented session hands over each stretch of speech as
        // a segment and listens on, until stop() or this much silence.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, SESSION_SILENCE_MS);
        }
        recognizer.startListening(intent);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            if (recognizer != null) {
                recognizer.stopListening();
                if (stopTimeout == null) {
                    stopTimeout = () -> finish(words(), null);
                    main.postDelayed(stopTimeout, STOP_GRACE_MS);
                }
            } else if (active != null) {
                // Done before the recognizer opened (waiting out RELEASE_GAP_MS, or the permission
                // prompt): this piece heard nothing, and the delayed start never runs.
                finish("", null);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        main.post(() -> {
            if (recognizer != null) recognizer.cancel();
            settle(null, null, true);
            call.resolve();
        });
    }

    @Override
    protected void handleOnPause() {
        main.post(() -> {
            if (asking) return;
            paused = true;
            interrupted = true;
            if (recognizer != null) recognizer.cancel();
            settle(null, null, true);
        });
    }

    @Override
    protected void handleOnResume() {
        main.post(() -> paused = false);
    }

    @Override
    protected void handleOnDestroy() {
        asking = false;
        handleOnPause();
    }

    private void finish(String text, String error) {
        settle(text, error, false, null);
    }

    private void settle(String text, String error, boolean cancelled) {
        settle(text, error, cancelled, null);
    }

    /** Settles the start() call once and releases the recognizer. An error carries errorData along. */
    private void settle(String text, String error, boolean cancelled, JSObject errorData) {
        if (stopTimeout != null) {
            main.removeCallbacks(stopTimeout);
            stopTimeout = null;
        }
        if (pendingBegin != null) {
            main.removeCallbacks(pendingBegin);
            pendingBegin = null;
        }
        if (recognizer != null) {
            recognizer.destroy();
            recognizer = null;
            releasedAt = SystemClock.uptimeMillis();
        }
        PluginCall call = active;
        active = null;
        asking = false;
        if (call == null) return;
        if (error != null) {
            if (errorData != null) call.reject(error, error, errorData);
            else call.reject(error, error);
            return;
        }
        JSObject result = new JSObject();
        result.put("text", cancelled ? "" : (text == null ? "" : text));
        result.put("cancelled", cancelled);
        call.resolve(result);
    }

    /** Everything heard in this recognition: the finished segments, then the one being heard. */
    private String words() {
        return join(said, heard);
    }

    /** Two stretches of speech, one after the other, with a space between them. */
    static String join(String before, String after) {
        if (before == null || before.trim().isEmpty()) return after == null ? "" : after;
        if (after == null || after.trim().isEmpty()) return before;
        return before.replaceAll("\\s+$", "") + " " + after.replaceAll("^\\s+", "");
    }

    private static String first(Bundle bundle) {
        if (bundle == null) return null;
        ArrayList<String> matches = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return matches == null || matches.isEmpty() ? null : matches.get(0);
    }

    private static String code(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "denied";
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "no_speech";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE:
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED:
            case SpeechRecognizer.ERROR_AUDIO:
                return "unavailable";
            default:
                return "failed";
        }
    }

    private class Listener implements RecognitionListener {
        /** Callbacks from a recognizer that was already released belong to an older attempt. */
        private final SpeechRecognizer owner;

        Listener(SpeechRecognizer owner) {
            this.owner = owner;
        }

        // The microphone is open (after any permission prompt): the app starts its timer now.
        @Override
        public void onReadyForSpeech(Bundle params) {
            if (recognizer == owner) notifyListeners("listening", new JSObject());
        }
        @Override public void onBeginningOfSpeech() {}
        private long levelAt;

        // The microphone's loudness, for the recording wave.
        @Override
        public void onRmsChanged(float rmsdB) {
            long now = SystemClock.uptimeMillis();
            if (recognizer != owner || now - levelAt < LEVEL_EVERY_MS) return;
            levelAt = now;
            JSObject event = new JSObject();
            event.put("level", Math.max(0f, Math.min(1f, (rmsdB - QUIET_DB) / (LOUD_DB - QUIET_DB))));
            notifyListeners("level", event);
        }
        @Override public void onBufferReceived(byte[] buffer) {}
        // End of speech is not the end of recognition: the final result or an error still follows.
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int eventType, Bundle params) {}

        @Override
        public void onPartialResults(Bundle partialResults) {
            String text = first(partialResults);
            if (text == null || recognizer != owner) return;
            heard = text;
            partial();
        }

        // A segmented session's stretch of speech is final: it joins the words and listening goes on.
        @Override
        public void onSegmentResults(Bundle segmentResults) {
            if (recognizer != owner) return;
            String text = first(segmentResults);
            said = join(said, text != null ? text : heard);
            heard = "";
            partial();
        }

        @Override
        public void onEndOfSegmentedSession() {
            if (recognizer == owner) finish(words(), null);
        }

        private void partial() {
            JSObject event = new JSObject();
            event.put("text", words());
            notifyListeners("partial", event);
        }

        @Override
        public void onResults(Bundle results) {
            if (recognizer != owner) return;
            String text = first(results);
            finish(join(said, text != null ? text : heard), null);
        }

        @Override
        public void onError(int error) {
            if (recognizer != owner) return;
            String code = code(error);
            String words = words();
            // A pause (no match, or silence) ends the recognition with the words heard so far, and
            // the app listens on. Any other error ends dictation: it goes back as that error, with
            // the segments already finished as "text" for the app to keep.
            if ("no_speech".equals(code) && !words.trim().isEmpty()) {
                finish(words, null);
                return;
            }
            JSObject finished = new JSObject();
            finished.put("text", said);
            settle(null, code, false, finished);
        }
    }
}
