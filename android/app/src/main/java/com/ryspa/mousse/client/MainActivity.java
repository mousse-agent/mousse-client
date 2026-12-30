package com.ryspa.mousse.client;

import android.content.res.Configuration;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import java.util.Locale;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    /** The script that sets the page's safe-area variables to the system bars' insets; run again on each page load. */
    private String safeAreaScript;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The last crash is kept on the phone for Copy diagnostics (CrashLog).
        CrashLog.install(this);
        // Local plugins must be registered before the bridge starts.
        registerPlugin(MousseCrashLogPlugin.class);
        registerPlugin(MousseSelectionPlugin.class);
        registerPlugin(MousseNetPlugin.class);
        registerPlugin(MousseGroupsPlugin.class);
        registerPlugin(MousseFilesPlugin.class);
        registerPlugin(MoussePrivacyPlugin.class);
        registerPlugin(MousseWindowPlugin.class);
        registerPlugin(MousseUploadsPlugin.class);
        registerPlugin(MousseVoicePlugin.class);
        registerPlugin(MousseSharePlugin.class);
        // Start the mousse-net engine (Rust transport and its loopback byte path) while the WebView
        // is still loading. It runs off the main thread, and does nothing in builds without the engine.
        MousseNetEngine.INSTANCE.prewarm(this);
        // A screen Android restores from saved state never takes a share an earlier screen took (MousseSharePlugin).
        MousseSharePlugin.screenCreated(savedInstanceState != null);
        super.onCreate(savedInstanceState);
        // i502 diag branch only, never merged: the page's own [groups-diag] lines (codes and booleans only) reach logcat.
        // Bridge logging stays off, so nothing a plugin call carries is written.
        bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                String text = message.message();
                if (text != null && text.startsWith("[groups-diag]")) Log.i("GroupsDiag", text);
                return super.onConsoleMessage(message);
            }
        });
        // When the WebView's renderer dies (a GPU driver fault, or Android reclaiming memory),
        // Android ends the whole app unless someone handles it. Start the screen again instead.
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                Log.w("Mousse", "WebView renderer gone (crashed: " + detail.didCrash() + "); starting the screen again");
                recreate();
                return true;
            }

            @Override
            public void onPageStarted(WebView view) {
                // A page that starts again (Reload after an error) no longer speaks or listens.
                MousseVoiceService.Companion.hide(MainActivity.this);
                // Nor does it get a share taken for an earlier page (MousseSharePlugin).
                PluginHandle share = bridge.getPlugin("MousseShare");
                if (share != null) ((MousseSharePlugin) share.getInstance()).pageStarted();
            }

            @Override
            public void onPageLoaded(WebView view) {
                if (safeAreaScript != null) view.evaluateJavascript(safeAreaScript, null);
            }
        });
        // Android's WebView multiplies every font size by the system font scale (often 1.15–1.3 by default on
        // phones), which blows text up against icons sized in CSS pixels and makes the app look zoomed in. Draw the
        // page at its own sizes, which match the native app's on the same screen.
        bridge.getWebView().getSettings().setTextZoom(100);
        // Picked words in the page get the app's own bar (Reply, Read aloud, Copy), not Android's menu (ActionModeFrame).
        ActionModeFrame.around(bridge.getWebView());
        keepWebViewAboveKeyboard(bridge.getWebView());
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // The Browser screen's picture-in-picture on leaving the app, before Android 12 (MousseWindowPlugin).
        MousseWindowPlugin.userLeaving(this);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean active, Configuration newConfig) {
        super.onPictureInPictureModeChanged(active, newConfig);
        MousseWindowPlugin.changed(active);
    }

    /**
     * The app draws edge to edge (the status bar overlays the WebView, and Android 15 enforces it),
     * so Android no longer shrinks the window when the keyboard opens. Left alone, the keyboard
     * either covers the bottom of the page or, in newer WebViews, shrinks only the visual viewport:
     * the page keeps its full height under the keyboard, and a swipe on the composer pans the whole
     * screen up into that hidden strip. Ending the WebView at the top of the keyboard instead gives
     * the page the space it can really show, so there is nothing to pan.
     */
    private void keepWebViewAboveKeyboard(WebView webView) {
        // Listen on the WebView's parent: a listener on the WebView itself would replace the
        // WebView's own, which turns the page's safe-area insets into zero.
        View parent = (View) webView.getParent();
        ViewCompat.setOnApplyWindowInsetsListener(parent, (view, insets) -> {
            int keyboard = insets.isVisible(WindowInsetsCompat.Type.ime())
                ? insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
                : 0;
            ViewGroup.MarginLayoutParams params = (ViewGroup.MarginLayoutParams) webView.getLayoutParams();
            if (params.bottomMargin != keyboard) {
                params.bottomMargin = keyboard;
                webView.setLayoutParams(params);
            }
            exposeSafeArea(webView, insets, keyboard > 0);
            // The keyboard is handled here, so the WebView must not also shrink its visual viewport for it.
            return new WindowInsetsCompat.Builder(insets)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                .setVisible(WindowInsetsCompat.Type.ime(), false)
                .build();
        });
    }

    /**
     * Drawn edge to edge, the WebView reports env(safe-area-inset-bottom) as 0 here, so the page's bottom bars and the
     * composer would sit under the gesture or navigation bar. The page reads its insets from --safe-top, --safe-right,
     * --safe-bottom and --safe-left (tokens.css): set them to the system bars' insets, in CSS pixels, never below what
     * the WebView reports itself. With the keyboard up the WebView ends above it, so nothing is under the bottom bar.
     */
    private void exposeSafeArea(WebView webView, WindowInsetsCompat insets, boolean keyboard) {
        Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
        float density = webView.getResources().getDisplayMetrics().density;
        String script = String.format(Locale.ROOT,
            "(function(s){s.setProperty('--safe-top','max(env(safe-area-inset-top, 0px), %.1fpx)');"
                + "s.setProperty('--safe-right','max(env(safe-area-inset-right, 0px), %.1fpx)');"
                + "s.setProperty('--safe-bottom','max(env(safe-area-inset-bottom, 0px), %.1fpx)');"
                + "s.setProperty('--safe-left','max(env(safe-area-inset-left, 0px), %.1fpx)');})(document.documentElement.style)",
            bars.top / density, bars.right / density, keyboard ? 0f : bars.bottom / density, bars.left / density);
        if (script.equals(safeAreaScript)) return;
        safeAreaScript = script;
        webView.evaluateJavascript(script, null);
    }
}
