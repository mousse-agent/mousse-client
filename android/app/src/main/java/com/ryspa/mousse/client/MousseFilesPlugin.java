package com.ryspa.mousse.client;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;

/**
 * Opens a file the app wrote to its cache (a file a reply hands over, read from the computer) with the app the system
 * picks for its type: a video in the player, a PDF in a reader, an .apk in the package installer. The file is shared
 * through the app's FileProvider, read-only, for that one intent.
 */
@CapacitorPlugin(name = "MousseFiles")
public class MousseFilesPlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        String uri = call.getString("uri");
        String mimeType = call.getString("mimeType", "*/*");
        if (uri == null || uri.isEmpty()) {
            call.reject("Name the file to open.", "invalid_params");
            return;
        }
        File file = new File(Uri.parse(uri).getPath());
        try {
            // Only a file in this app's own cache: never one of another app's or the phone's other folders.
            String cache = getContext().getCacheDir().getCanonicalPath() + File.separator;
            if (!file.getCanonicalPath().startsWith(cache) || !file.isFile()) {
                call.reject("That file is not one this app keeps.", "invalid_params");
                return;
            }
        } catch (IOException error) {
            call.reject("That file can't be opened.", "invalid_params");
            return;
        }
        Uri content = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(content, mimeType);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException error) {
            call.reject("No app on this phone opens this file.", "no_app");
        }
    }
}
