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

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private PluginCall active;
    private String heard = "";
    private Runnable stopTimeout;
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
        heard = "";
        recognizer.setRecognitionListener(new Listener(recognizer));
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        String language = call.getString("language");
        if (language != null) intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        if (onDevice) intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        recognizer.startListening(intent);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            if (recognizer != null) {
                recognizer.stopListening();
                if (stopTimeout == null) {
                    stopTimeout = () -> finish(heard, null);
                    main.postDelayed(stopTimeout, STOP_GRACE_MS);
                }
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
            if (recognizer != null) recognizer.cancel();
            settle(null, null, true);
        });
    }

    @Override
    protected void handleOnDestroy() {
        asking = false;
        handleOnPause();
    }

    private void finish(String text, String error) {
        settle(text, error, false);
    }

    /** Settles the start() call once and releases the recognizer. */
    private void settle(String text, String error, boolean cancelled) {
        if (stopTimeout != null) {
            main.removeCallbacks(stopTimeout);
            stopTimeout = null;
        }
        if (recognizer != null) {
            recognizer.destroy();
            recognizer = null;
        }
        PluginCall call = active;
        active = null;
        asking = false;
        if (call == null) return;
        if (error != null) {
            call.reject(error, error);
            return;
        }
        JSObject result = new JSObject();
        result.put("text", cancelled ? "" : (text == null ? "" : text));
        result.put("cancelled", cancelled);
        call.resolve(result);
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
            JSObject event = new JSObject();
            event.put("text", text);
            notifyListeners("partial", event);
        }

        @Override
        public void onResults(Bundle results) {
            if (recognizer != owner) return;
            String text = first(results);
            finish(text != null ? text : heard, null);
        }

        @Override
        public void onError(int error) {
            if (recognizer != owner) return;
            String code = code(error);
            // Words already heard still count when the recognizer ends without a final match.
            if ("no_speech".equals(code) && !heard.isEmpty()) finish(heard, null);
            else finish(null, code);
        }
    }
}
