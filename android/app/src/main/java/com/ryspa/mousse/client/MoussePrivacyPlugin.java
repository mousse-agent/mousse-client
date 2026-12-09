package com.ryspa.mousse.client;

import android.view.WindowManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * While the page holds secrets (the /secform form), the window is secure: no screenshots or screen recordings, and
 * Recents shows a blank card instead of the app. The page turns it off once the form closes.
 */
@CapacitorPlugin(name = "MoussePrivacy")
public class MoussePrivacyPlugin extends Plugin {
    @PluginMethod
    public void setSecure(PluginCall call) {
        boolean secure = Boolean.TRUE.equals(call.getBoolean("secure", false));
        getActivity().runOnUiThread(() -> {
            if (secure) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            call.resolve();
        });
    }
}
