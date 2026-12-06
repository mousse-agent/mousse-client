package com.ryspa.mousse.client;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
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

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private PluginCall active;
    private String heard = "";
    private Runnable stopTimeout;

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
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphoneAnswered");
            return;
        }
        main.post(() -> begin(call));
    }

    @PermissionCallback
    private void microphoneAnswered(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Microphone permission denied", "denied");
            return;
        }
        main.post(() -> begin(call));
    }

    private void begin(PluginCall call) {
        if (active != null) {
            call.reject("Already listening", "busy");
            return;
        }
        boolean onDevice = Boolean.TRUE.equals(call.getBoolean("onDevice", false));
        try {
            if (onDevice) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
                    call.reject("On-device recognition is unavailable", "unavailable");
                    return;
                }
                recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            } else {
                if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                    call.reject("Speech recognition is unavailable", "unavailable");
                    return;
                }
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            }
        } catch (RuntimeException error) {
            call.reject("Speech recognition is unavailable", "unavailable");
            return;
        }
        active = call;
        heard = "";
        recognizer.setRecognitionListener(new Listener());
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
            if (active != null && recognizer != null) {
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
            if (recognizer != null) recognizer.cancel();
            settle(null, null, true);
        });
    }

    @Override
    protected void handleOnDestroy() {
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
        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        // End of speech is not the end of recognition: the final result or an error still follows.
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int eventType, Bundle params) {}

        @Override
        public void onPartialResults(Bundle partialResults) {
            String text = first(partialResults);
            if (text == null || active == null) return;
            heard = text;
            JSObject event = new JSObject();
            event.put("text", text);
            notifyListeners("partial", event);
        }

        @Override
        public void onResults(Bundle results) {
            String text = first(results);
            finish(text != null ? text : heard, null);
        }

        @Override
        public void onError(int error) {
            String code = code(error);
            // Words already heard still count when the recognizer ends without a final match.
            if ("no_speech".equals(code) && !heard.isEmpty()) finish(heard, null);
            else finish(null, code);
        }
    }
}
