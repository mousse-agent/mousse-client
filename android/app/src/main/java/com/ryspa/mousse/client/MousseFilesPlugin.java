package com.ryspa.mousse.client;

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Opens a file the app wrote to its cache (a file a reply hands over, read from the computer) with the app the system
 * picks for its type: a video in the player, a PDF in a reader, an .apk in the package installer. The file is shared
 * through the app's FileProvider, read-only, for that one intent. A picture can also be saved among the phone's own.
 */
@CapacitorPlugin(name = "MousseFiles")
public class MousseFilesPlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        String mimeType = call.getString("mimeType", "*/*");
        File file = cachedFile(call);
        if (file == null) return;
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

    /**
     * Saves a picture in Pictures/Mousse, where the gallery shows it. Android takes it without asking from version 10 on,
     * and numbers a name that is there already.
     */
    @PluginMethod
    public void savePicture(PluginCall call) {
        File file = cachedFile(call);
        if (file == null) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("This phone takes no pictures without being asked.", "unsupported");
            return;
        }
        ContentResolver pictures = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, call.getString("name", file.getName()));
        values.put(MediaStore.MediaColumns.MIME_TYPE, call.getString("mimeType"));
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Mousse");
        // Nobody sees it before all of it is there.
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri saved = null;
        try {
            saved = pictures.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values);
            if (saved == null) throw new IOException("no place for it");
            try (InputStream from = new FileInputStream(file); OutputStream to = pictures.openOutputStream(saved)) {
                byte[] piece = new byte[64 * 1024];
                for (int read; (read = from.read(piece)) >= 0; ) to.write(piece, 0, read);
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            pictures.update(saved, values, null, null);
            call.resolve();
        } catch (IOException | RuntimeException error) {
            if (saved != null) pictures.delete(saved, null, null);
            call.reject("That picture can't be saved.", "not_saved");
        }
    }

    /** The file a call names: only one in this app's own cache, never another app's or in the phone's other folders. */
    private File cachedFile(PluginCall call) {
        String uri = call.getString("uri");
        if (uri == null || uri.isEmpty()) {
            call.reject("Name the file.", "invalid_params");
            return null;
        }
        File file = new File(Uri.parse(uri).getPath());
        try {
            String cache = getContext().getCacheDir().getCanonicalPath() + File.separator;
            if (file.getCanonicalPath().startsWith(cache) && file.isFile()) return file;
        } catch (IOException error) {
            // Not one this app can read either.
        }
        call.reject("That file is not one this app keeps.", "invalid_params");
        return null;
    }
}
