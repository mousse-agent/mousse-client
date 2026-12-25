package com.ryspa.mousse.client;

import android.os.Build;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * While the page holds secrets (the /secform form, a secret's sheet), the window is secure: no screenshots or screen
 * recordings, and Recents shows a blank card instead of the app. The page turns it off once the form is out of the page;
 * the window stays secure until the page without it is on the screen, as the last picture of the form is still there.
 */
@CapacitorPlugin(name = "MoussePrivacy")
public class MoussePrivacyPlugin extends Plugin {
    /** From the page's new picture being drawn to it being on the screen, with room to spare: a busy phone is slow. */
    private static final long SHOWN_MS = 300;

    /** Counts the calls, so a form that opens while the last one's end still waits stays secure. UI thread only. */
    private long asked = 0;

    @PluginMethod
    public void setSecure(PluginCall call) {
        boolean secure = Boolean.TRUE.equals(call.getBoolean("secure", false));
        getActivity().runOnUiThread(() -> {
            long now = ++asked;
            Window window = getActivity().getWindow();
            if (secure) {
                window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            } else {
                WebView page = getBridge().getWebView();
                Runnable clear = () -> {
                    if (asked == now) window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                };
                // The page without the form is ready, then drawn, then on the screen.
                page.postVisualStateCallback(now, new WebView.VisualStateCallback() {
                    @Override
                    public void onComplete(long requestId) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            page.getViewTreeObserver().registerFrameCommitCallback(() -> page.postDelayed(clear, SHOWN_MS));
                            page.invalidate();
                        } else {
                            page.postDelayed(clear, SHOWN_MS);
                        }
                    }
                });
            }
            call.resolve();
        });
    }
}
