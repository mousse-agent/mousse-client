package com.ryspa.mousse.client;

import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.util.Log;
import android.util.Rational;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The app's window: picture-in-picture for the thread's Browser screen (a small floating window of the live page while
 * the person uses other apps), immersive mode (system bars hidden, a swipe from the edge shows them for a moment), and the
 * colour behind the page.
 * A phone without PiP answers { supported: false } and nothing else happens. MainActivity passes it the activity's PiP
 * changes and the moment the person leaves the app.
 */
@CapacitorPlugin(name = "MousseWindow")
public class MousseWindowPlugin extends Plugin {
    /** Android's allowed PiP shapes: from 1:2.39 to 2.39:1. */
    private static final double MAX_RATIO = 2.39;

    private static MousseWindowPlugin current;

    /** Whether leaving the app enters PiP by itself, and at what shape. */
    private boolean autoEnter;
    private Rational autoAspect = new Rational(16, 10);
    /** In PiP mode, and whether the activity is started (shown). Turning the screen off stops it while PiP mode stays. */
    private boolean active;
    private boolean started = true;

    @Override
    public void load() {
        current = this;
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        started = true;
        send();
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        started = false;
        send();
    }

    /** The current pair, sent on every change: PiP changes and start/stop can come in either order. */
    private void send() {
        JSObject event = new JSObject();
        event.put("active", active);
        event.put("started", started);
        notifyListeners("pictureInPictureChanged", event);
    }

    private boolean supported() {
        Activity activity = getActivity();
        return activity != null
            && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    /** The page's shape, kept inside the range Android accepts. */
    static Rational aspect(int width, int height) {
        if (width <= 0 || height <= 0) return new Rational(16, 10);
        double ratio = (double) width / height;
        if (ratio > MAX_RATIO) return new Rational(239, 100);
        if (ratio < 1 / MAX_RATIO) return new Rational(100, 239);
        return new Rational(width, height);
    }

    private static JSObject answer(boolean supported) {
        JSObject result = new JSObject();
        result.put("supported", supported);
        return result;
    }

    private PictureInPictureParams params(Rational ratio, boolean auto) {
        PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder().setAspectRatio(ratio);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setAutoEnterEnabled(auto).setSeamlessResizeEnabled(true);
        return builder.build();
    }

    @PluginMethod
    public void isPictureInPictureSupported(PluginCall call) {
        call.resolve(answer(supported()));
    }

    @PluginMethod
    public void enterPictureInPicture(PluginCall call) {
        if (!supported()) {
            call.resolve(answer(false));
            return;
        }
        Rational ratio = aspect(call.getInt("aspectWidth", 16), call.getInt("aspectHeight", 10));
        getActivity().runOnUiThread(() -> {
            boolean entered;
            try {
                entered = getActivity().enterPictureInPictureMode(params(ratio, autoEnter));
            } catch (RuntimeException e) {
                Log.w("Mousse", "Couldn't enter picture-in-picture", e);
                entered = false;
            }
            call.resolve(answer(entered));
        });
    }

    @PluginMethod
    public void setAutoEnterPictureInPicture(PluginCall call) {
        if (!supported()) {
            call.resolve(answer(false));
            return;
        }
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Rational ratio = aspect(call.getInt("aspectWidth", 16), call.getInt("aspectHeight", 10));
        getActivity().runOnUiThread(() -> {
            autoEnter = enabled;
            autoAspect = ratio;
            try {
                // Android 12+ shrinks the app on Home itself, with a smooth animation; older ones wait for onUserLeaveHint.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) getActivity().setPictureInPictureParams(params(ratio, enabled));
            } catch (RuntimeException e) {
                Log.w("Mousse", "Couldn't set picture-in-picture", e);
            }
            call.resolve(answer(true));
        });
    }

    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getActivity().getWindow(), getActivity().getWindow().getDecorView());
            if (on) {
                controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsetsCompat.Type.systemBars());
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars());
            }
            call.resolve();
        });
    }

    /** The colour that shows wherever the page is not drawn, such as behind a keyboard that opens. */
    @PluginMethod
    public void setBackground(PluginCall call) {
        int color;
        try {
            color = Color.parseColor(call.getString("color", ""));
        } catch (RuntimeException e) {
            call.reject("Not a colour");
            return;
        }
        getActivity().runOnUiThread(() -> {
            getActivity().getWindow().setBackgroundDrawable(new ColorDrawable(color));
            call.resolve();
        });
    }

    /** The person is leaving the app (Home, another app): before Android 12, enter PiP here when it is on. */
    static void userLeaving(Activity activity) {
        MousseWindowPlugin plugin = current;
        if (plugin == null || !plugin.autoEnter || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S || !plugin.supported()) return;
        try {
            activity.enterPictureInPictureMode(plugin.params(plugin.autoAspect, false));
        } catch (RuntimeException e) {
            Log.w("Mousse", "Couldn't enter picture-in-picture on leaving", e);
        }
    }

    /** The activity went into PiP or came out of it. */
    static void changed(boolean active) {
        MousseWindowPlugin plugin = current;
        if (plugin == null) return;
        plugin.active = active;
        plugin.send();
    }
}
