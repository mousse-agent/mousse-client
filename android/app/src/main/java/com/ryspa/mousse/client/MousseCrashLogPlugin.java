package com.ryspa.mousse.client;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/** Reads and clears the last crash CrashLog kept, for Copy diagnostics. */
@CapacitorPlugin(name = "MousseCrashLog")
public class MousseCrashLogPlugin extends Plugin {
    @PluginMethod
    public void read(PluginCall call) {
        JSObject result = new JSObject();
        File file = CrashLog.file(getContext());
        try {
            if (file.isFile()) result.put("text", new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
        } catch (Exception ignored) {
            // No log is the same as an unreadable one.
        }
        call.resolve(result);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        CrashLog.file(getContext()).delete();
        call.resolve();
    }
}
