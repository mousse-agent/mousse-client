package com.ryspa.mousse.client;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.regex.Pattern;

/**
 * What another app shared to Mousse from its share sheet (SEND or SEND_MULTIPLE): text, and files as content URIs with
 * their name, size and type. Only those are read here: the page reads each file's bytes itself, through the WebView's
 * local server, so nothing is copied. The contents are never logged.
 */
@CapacitorPlugin(name = "MousseShare")
public class MousseSharePlugin extends Plugin {
    /**
     * Reads shares (the ContentResolver's query and type lookups) off the activity's thread, one at a time, in the
     * order they came. `pending()` runs on the same queue, so it answers only after every share that came before it
     * is read: it waits for a read under way rather than answering empty.
     */
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    /** Guards `pending`, its id, its intent and the sequence numbers: published, taken and cleared as one. */
    private final Object lock = new Object();
    private long started;
    private long published;
    private JSObject pending;
    private String pendingId;
    private Intent pendingIntent;

    @Override
    public void load() {
        Intent intent = getActivity().getIntent();
        if (intent != null && isShare(intent)) take(intent, false);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null && isShare(intent)) take(intent, true);
    }

    @Override
    protected void handleOnDestroy() {
        reader.shutdownNow();
        super.handleOnDestroy();
    }

    /** Reads a share on the reader thread; it is published (and announced) only once read, and only if no newer one was. */
    private void take(Intent intent, boolean announce) {
        final long number;
        synchronized (lock) {
            number = ++started;
        }
        try {
            reader.execute(() -> {
                JSObject share = read(intent);
                if (share == null) return;
                String id = share.getString("id");
                synchronized (lock) {
                    if (number < published) return;
                    published = number;
                    pending = share;
                    pendingId = id;
                    pendingIntent = intent;
                }
                if (announce) {
                    // The screen's intent becomes this share, so it is still there if the screen is made again.
                    getActivity().runOnUiThread(() -> {
                        synchronized (lock) {
                            if (!id.equals(pendingId)) return;
                            getActivity().setIntent(intent);
                        }
                    });
                }
                notifyListeners("shareReceived", share, true);
            });
        } catch (RejectedExecutionException closing) {
            // The screen is going away: the share is not taken.
        }
    }

    @PluginMethod
    public void pending(PluginCall call) {
        try {
            reader.execute(() -> {
                JSObject share;
                synchronized (lock) {
                    share = pending;
                }
                call.resolve(share != null ? share : new JSObject());
            });
        } catch (RejectedExecutionException closing) {
            call.resolve(new JSObject());
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        String id = call.getString("id");
        final Intent done;
        synchronized (lock) {
            if (id == null || pending == null || !id.equals(pendingId)) {
                call.resolve();
                return;
            }
            done = pendingIntent;
            pending = null;
            pendingId = null;
            pendingIntent = null;
        }
        // A share that is done with is not taken again when the screen is made again; a newer share's intent stays.
        getActivity().runOnUiThread(() -> {
            synchronized (lock) {
                if (pendingId != null) return;
                Intent current = getActivity().getIntent();
                if (current != null && isShare(current) && (done == null || current == done)) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
            }
        });
        call.resolve();
    }

    private static boolean isShare(Intent intent) {
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    private JSObject read(Intent intent) {
        if (!isShare(intent)) return null;
        JSArray items = new JSArray();
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        String words = text != null ? text.toString().trim() : "";
        if (subject != null && !subject.trim().isEmpty() && !words.startsWith(subject.trim())) {
            words = words.isEmpty() ? subject.trim() : subject.trim() + "\n" + words;
        }
        if (!words.isEmpty()) {
            JSObject item = new JSObject();
            item.put("kind", "text");
            item.put("text", words);
            items.put(item);
        }
        for (Uri uri : streams(intent)) {
            JSObject file = describe(uri, intent.getType());
            if (file != null) items.put(file);
        }
        if (items.length() == 0) return null;
        JSObject share = new JSObject();
        share.put("id", UUID.randomUUID().toString());
        share.put("items", items);
        return share;
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> streams(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> list = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) for (Uri uri : list) if (uri != null && !uris.contains(uri)) uris.add(uri);
        } else {
            Uri uri = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) uris.add(uri);
        }
        if (uris.isEmpty()) {
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri uri = clip.getItemAt(i).getUri();
                    if (uri != null && !uris.contains(uri)) uris.add(uri);
                }
            }
        }
        return uris;
    }

    /**
     * Only a content URI another app serves. A file URI, or a content URI of one of Mousse's own providers, could name
     * Mousse's private files (its keys and saved sessions): read with Mousse's own rights, they would be attached and
     * sent. Such a share is dropped, whatever app sent it.
     */
    private boolean isForeignContent(Uri uri) {
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) return false;
        if (!isPlainPath(uri)) return false;
        String authority = uri.getAuthority();
        if (authority == null || authority.isEmpty()) return false;
        try {
            ProviderInfo provider = getContext().getPackageManager().resolveContentProvider(authority, 0);
            if (provider != null && getContext().getPackageName().equals(provider.packageName)) return false;
        } catch (Exception error) {
            return false;
        }
        return !authority.startsWith(getContext().getPackageName());
    }

    private static final Pattern AUTHORITY = Pattern.compile("[A-Za-z0-9._-]+");
    /** A path segment the WebView's URL parser takes as `.` or `..`, its dots percent-encoded or not. */
    private static final Pattern DOT_SEGMENT = Pattern.compile("(?:\\.|%2e){1,2}", Pattern.CASE_INSENSITIVE);

    /**
     * The page reads a shared file at `/_capacitor_content_/<authority><path>`, and the WebView normalises `..` before
     * Capacitor routes it: a dot segment, an encoded dot, slash or backslash, or an odd authority could climb out to
     * the local file handler and Mousse's private files. Such a URI is refused.
     */
    static boolean isPlainPath(Uri uri) {
        String raw = uri.toString();
        // A backslash is a slash to the WebView in an https URL. Encoded slashes and backslashes (%2F, %5C) are not
        // separators to it, and other apps' URIs carry them (Google Photos, documents), so they are allowed.
        if (raw.indexOf('\\') >= 0) return false;
        String authority = uri.getEncodedAuthority();
        if (authority == null || !AUTHORITY.matcher(authority).matches() || authority.equals(".") || authority.equals("..")) return false;
        String path = uri.getEncodedPath();
        if (path != null) {
            for (String segment : path.split("/", -1)) {
                if (DOT_SEGMENT.matcher(segment).matches()) return false;
            }
        }
        return true;
    }

    private JSObject describe(Uri uri, String sharedType) {
        if (!isForeignContent(uri)) return null;
        ContentResolver resolver = getContext().getContentResolver();
        String name = null;
        long size = -1;
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameAt = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeAt = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameAt >= 0 && !cursor.isNull(nameAt)) name = cursor.getString(nameAt);
                if (sizeAt >= 0 && !cursor.isNull(sizeAt)) size = cursor.getLong(sizeAt);
            }
        } catch (Exception error) {
            // A provider that refuses the query still lets the page try to read the file.
        }
        if (name == null || name.isEmpty()) name = uri.getLastPathSegment();
        String type = null;
        try {
            type = resolver.getType(uri);
        } catch (Exception error) {
            // Falls back to the type the sharing app named.
        }
        if (type == null || type.isEmpty() || type.contains("*")) type = sharedType != null && !sharedType.contains("*") ? sharedType : "";
        JSObject file = new JSObject();
        file.put("kind", "file");
        file.put("uri", uri.toString());
        file.put("name", name != null ? name : "file");
        file.put("mimeType", type);
        file.put("size", size);
        return file;
    }
}
