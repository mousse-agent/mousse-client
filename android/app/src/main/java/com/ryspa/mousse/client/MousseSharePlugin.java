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
import androidx.core.content.pm.ShortcutManagerCompat;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Supplier;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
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
     * Reads shares off the activity's thread, one at a time, in the order they came. `pending()` does not wait for it:
     * it answers with the share read last (empty while the first is still being read), and `shareReceived` follows
     * once a read ends.
     */
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    /**
     * Each file's name, size and type lookup (the ContentResolver's `query` and `getType`) runs here, so a stalled
     * provider holds only its own worker: the share is published after `LOOKUP_DEADLINE_MS` with what the URI and the
     * intent tell, and a lookup that ends later is ignored. A few workers at most: a sender can't tie up more on a
     * stalled provider, and lookups past them wait their turn within the same deadline.
     */
    private final ExecutorService lookups = newLookupPool();
    static final int LOOKUP_WORKERS = 4;
    /** The most files taken from one share; the rest are left out. */
    static final int MAX_SHARED_FILES = 50;
    private static final long LOOKUP_DEADLINE_MS = 3_000;
    /** Guards `pending`, its id, its intent and the sequence numbers: published, taken and cleared as one. */
    private final Object lock = new Object();
    private long started;
    private long published;
    private JSObject pending;
    private String pendingId;
    private Intent pendingIntent;
    private long pendingGeneration;
    private long pendingPage;
    /** Whether a page started on this screen: until then a share is taken for the page about to load. */
    private boolean pageLive;
    /** The last intent taken: the launch intent can come both to `load()` and through `onNewIntent`. */
    private Intent lastTaken;
    /**
     * Handovers the page told of in this process (`handedOver`), counted, not timed: a share stamped with fewer was taken
     * before one, so it was the last person's. Kept for the process, so a screen made again still knows them.
     */
    private static final AtomicLong generation = new AtomicLong();
    /**
     * Pages started in this process (`pageStarted`): a share taken for an earlier page goes, as that page may have known
     * of a handover the next one doesn't (its report lost, its flag not kept). A page loaded again loses its share.
     */
    private static final AtomicLong pageEpoch = new AtomicLong();
    /**
     * Where a share's intent keeps its stamp: given once, as it is first taken, so a screen made again reads the same.
     * Named anew for each process, so no sending app can set it.
     */
    private static final String GENERATION = "com.ryspa.mousse.client.share.generation." + UUID.randomUUID();
    /** The screen being made is one Android restored from saved state (`screenCreated`). */
    private static boolean restoring;

    /** Called by the screen as it is made, before its plugins load; `restored`: Android gave it saved state. */
    static void screenCreated(boolean restored) {
        restoring = restored;
    }

    @Override
    public void load() {
        Intent intent = getActivity().getIntent();
        if (intent == null || !isShare(intent)) return;
        if (takenInEarlierLife(intent)) {
            // Capacitor hands the screen's intent to `handleOnNewIntent` as well, once the screen is made
            // (BridgeActivity.load): known as taken, so that is no new share either.
            synchronized (lock) {
                lastTaken = intent;
            }
            return;
        }
        take(intent, false);
    }

    /**
     * Whether the screen's own share was taken by an earlier screen, so it may be from before a handover this one can't
     * know of: reopened from recents, or restored by Android from saved state with an intent that has no stamp of this
     * process (the app was killed meanwhile, or the screen alone was). It is never taken again; the person shares
     * again. A screen made again with its own intent (its renderer gone) reads it under its stamps, so it goes too: it
     * was taken for the page before (`pageStarted`). A share sent to the open screen is always new.
     */
    private static boolean takenInEarlierLife(Intent intent) {
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return true;
        if (!restoring) return false;
        try {
            return !intent.hasExtra(GENERATION);
        } catch (RuntimeException unreadable) {
            return true;
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null && isShare(intent)) take(intent, true);
    }

    @Override
    protected void handleOnDestroy() {
        reader.shutdownNow();
        lookups.shutdownNow();
        super.handleOnDestroy();
    }

    /**
     * Reads a share on the reader thread; it is published (and announced) only once read, only if no newer one was, and
     * only if no handover came since it was taken. It carries its stamp (`generation`), so the page can check it too.
     */
    private void take(Intent intent, boolean announce) {
        final long number;
        final long stamp;
        final long page;
        synchronized (lock) {
            // The same intent object is one share, however it reached the plugin; a later share is its own.
            if (intent == lastTaken) return;
            lastTaken = intent;
            number = ++started;
            long stamped;
            long forPage = pageLive ? pageEpoch.get() : pageEpoch.get() + 1;
            try {
                if (!intent.hasExtra(GENERATION)) {
                    intent.putExtra(GENERATION, generation.get());
                    intent.putExtra(GENERATION + ".page", forPage);
                }
                stamped = intent.getLongExtra(GENERATION, generation.get());
                forPage = intent.getLongExtra(GENERATION + ".page", forPage);
            } catch (RuntimeException unreadable) {
                // Extras another app made unreadable: stamped now, and not kept on the intent.
                stamped = generation.get();
            }
            stamp = stamped;
            page = forPage;
        }
        try {
            reader.execute(() -> {
                JSObject share;
                try {
                    share = read(intent);
                } catch (RuntimeException unreadable) {
                    // Extras another app made unreadable: no share, and Mousse goes on.
                    return;
                }
                if (share == null) return;
                share.put("generation", stamp);
                String id = share.getString("id");
                synchronized (lock) {
                    if (number < published) return;
                    // A handover came while it was read, or before a screen made again read it: the last person's.
                    if (stamp < generation.get() || page < pageEpoch.get()) return;
                    published = number;
                    pending = share;
                    pendingId = id;
                    pendingIntent = intent;
                    pendingGeneration = stamp;
                    pendingPage = page;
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
        JSObject share;
        synchronized (lock) {
            share = pending;
        }
        call.resolve(share != null ? share : new JSObject());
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

    /** A page starts loading (MainActivity, onPageStarted): a share taken for an earlier page goes. */
    void pageStarted() {
        synchronized (lock) {
            pageLive = true;
            long now = pageEpoch.incrementAndGet();
            if (pending != null && pendingPage < now) {
                pending = null;
                pendingId = null;
                pendingIntent = null;
            }
        }
    }

    /**
     * A share is told, also one Capacitor kept for a listener still to come, only while it is still the one kept here:
     * checked and told under the lock a page starting takes (`pageStarted`), so a share checked for one page never
     * reaches the next page's listener. Telling never waits on the main thread: Capacitor only posts it to the page.
     */
    @Override
    protected void notifyListeners(String eventName, JSObject data, boolean retainUntilConsumed) {
        if (!"shareReceived".equals(eventName)) {
            super.notifyListeners(eventName, data, retainUntilConsumed);
            return;
        }
        synchronized (lock) {
            if (data == pending) super.notifyListeners(eventName, data, retainUntilConsumed);
        }
    }

    /**
     * A computer's phone changed hands: every share taken before goes, published or still being read, and later ones
     * are stamped anew. Answers { generation }, the handovers told so far; a share stamped with fewer was the last person's.
     */
    @PluginMethod
    public void handedOver(PluginCall call) {
        final long before = generation.getAndIncrement();
        synchronized (lock) {
            if (pending != null && pendingGeneration <= before) {
                pending = null;
                pendingId = null;
                pendingIntent = null;
            }
        }
        JSObject result = new JSObject();
        result.put("generation", before + 1);
        call.resolve(result);
    }

    /**
     * Puts these direct-share shortcuts in the share sheet ({ shortcuts: [{ id, label, icon }] }), replacing the ones
     * there before. Each is checked here too: an opaque id, a name, a PNG icon or none.
     */
    @PluginMethod
    public void setShortcuts(PluginCall call) {
        JSArray asked = call.getArray("shortcuts", new JSArray());
        List<ShareShortcuts.Spec> specs = new ArrayList<>();
        for (int i = 0; i < asked.length(); i++) {
            JSONObject entry = asked.optJSONObject(i);
            if (entry == null) continue;
            specs.add(ShareShortcuts.spec(entry.optString("id", null), entry.optString("label", null), entry.optString("icon", null)));
        }
        try {
            if (ShareShortcuts.publish(getContext(), specs)) call.resolve();
            else call.reject("Android refused the shortcuts for now");
        } catch (Exception error) {
            call.reject("Shortcuts were not published");
        }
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
        // A text-only share has no files, so it never waits on a provider.
        String sharedType = intent.getType();
        List<Callable<JSObject>> described = new ArrayList<>();
        List<Supplier<JSObject>> told = new ArrayList<>();
        for (Uri uri : streams(intent)) {
            if (described.size() >= MAX_SHARED_FILES) break;
            if (!isForeignContent(uri)) continue;
            String clipType = clipType(intent);
            described.add(() -> describe(uri, sharedType, clipType));
            told.add(() -> fallback(uri, sharedType, clipType));
        }
        for (JSObject file : lookUpAll(described, told, lookups, LOOKUP_DEADLINE_MS)) items.put(file);
        if (items.length() == 0) return null;
        JSObject share = new JSObject();
        share.put("id", UUID.randomUUID().toString());
        share.put("items", items);
        // A share through a direct-share shortcut names it: only an id of the page's shape, which the page looks up.
        String shortcutId = intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID);
        if (ShareShortcuts.isShortcutId(shortcutId)) share.put("shortcutId", shortcutId);
        return share;
    }

    /**
     * The clip's type, only when it names one type for the whole clip. Its types describe the clip as a whole, not
     * one per item, so they are never matched to files by position.
     */
    private static String clipType(Intent intent) {
        ClipData clip = intent.getClipData();
        if (clip == null) return null;
        android.content.ClipDescription description = clip.getDescription();
        String[] types = new String[description.getMimeTypeCount()];
        for (int i = 0; i < types.length; i++) types[i] = description.getMimeType(i);
        return commonType(types);
    }

    /** The one type all of these name, or null when there are none or they differ. */
    static String commonType(String[] types) {
        String common = null;
        for (String type : types) {
            if (type == null) return null;
            String plain = type.trim().toLowerCase(java.util.Locale.ROOT);
            if (common == null) common = plain;
            else if (!common.equals(plain)) return null;
        }
        return common;
    }

    /**
     * Runs each lookup on the pool and waits for all of them until one shared deadline. A lookup that failed, timed
     * out or never got a worker in time gets its fallback (what the share itself tells), so no file is dropped.
     */
    static <T> List<T> lookUpAll(List<Callable<T>> lookups, List<Supplier<T>> fallbacks, ExecutorService pool, long deadlineMs) {
        List<Future<T>> found = new ArrayList<>();
        for (Callable<T> lookup : lookups) {
            try {
                found.add(pool.submit(lookup));
            } catch (RejectedExecutionException closing) {
                found.add(null);
            }
        }
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(deadlineMs);
        List<T> results = new ArrayList<>();
        for (int i = 0; i < found.size(); i++) {
            Future<T> lookup = found.get(i);
            T result = null;
            if (lookup != null) {
                try {
                    result = lookup.get(Math.max(0, deadline - System.nanoTime()), TimeUnit.NANOSECONDS);
                } catch (Exception stalled) {
                    // Timed out, failed or still queued: the late answer is ignored.
                    lookup.cancel(true);
                }
            }
            results.add(result != null ? result : fallbacks.get(i).get());
        }
        return results;
    }

    static ExecutorService newLookupPool() {
        return Executors.newFixedThreadPool(LOOKUP_WORKERS);
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> streams(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> list = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) for (Uri uri : list) if (uri != null && uris.size() < MAX_SHARED_FILES && !uris.contains(uri)) uris.add(uri);
        } else {
            Uri uri = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) uris.add(uri);
        }
        // The clip is a fallback for files. A plain-text share with text (a browser's link) carries the share sheet's
        // preview image (the page's icon) there, which is not part of what was shared; any other share's clip is.
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        boolean textPreview = text != null && !text.toString().trim().isEmpty() && "text/plain".equals(intent.getType());
        if (uris.isEmpty() && !textPreview) {
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount() && uris.size() < MAX_SHARED_FILES; i++) {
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

    /** A file whose provider did not answer in time: its name from the URI, size unknown, the type the intent named. */
    private static JSObject fallback(Uri uri, String sharedType, String clipType) {
        String name = uri.getLastPathSegment();
        JSObject file = new JSObject();
        file.put("kind", "file");
        file.put("uri", uri.toString());
        file.put("name", name != null && !name.isEmpty() ? name : "file");
        file.put("mimeType", fallbackType(sharedType, clipType));
        file.put("size", -1);
        return file;
    }

    /**
     * The type a file gets when its lookup did not finish in time: what the share itself says, the clip's type for
     * that file first, then the intent's. A wildcard keeps the kind (`image/*`), so a picture still goes as one; the
     * page tells the exact type when it reads the file. Never a reason to drop a file.
     */
    static String fallbackType(String sharedType, String clipType) {
        return bestType(clipType, sharedType);
    }

    /** The first exact type of these, else the first kind (`image/*`), else empty; generic ones are skipped. */
    static String bestType(String... candidates) {
        // An exact type first (a wildcard clip type never hides the intent's exact one), then a kind.
        for (String type : candidates) {
            String plain = plainType(type);
            if (plain != null && !plain.contains("*")) return plain;
        }
        for (String type : candidates) {
            String plain = plainType(type);
            if (plain != null) return plain.substring(0, plain.indexOf('/')) + "/*";
        }
        return "";
    }

    /** A type as `kind/sub`, lower case, or null when it has no kind (`*\/*`, empty, malformed). */
    private static String plainType(String type) {
        if (type == null) return null;
        String plain = type.trim().toLowerCase(java.util.Locale.ROOT);
        int slash = plain.indexOf('/');
        if (slash <= 0 || slash == plain.length() - 1) return null;
        if (plain.substring(0, slash).contains("*")) return null;
        // Generic: says nothing about the file, so it never hides a kind or an exact type.
        if (plain.equals("application/octet-stream")) return null;
        return plain;
    }

    private JSObject describe(Uri uri, String sharedType, String clipType) {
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
        type = bestType(type, clipType, sharedType);
        JSObject file = new JSObject();
        file.put("kind", "file");
        file.put("uri", uri.toString());
        file.put("name", name != null ? name : "file");
        file.put("mimeType", type);
        file.put("size", size);
        return file;
    }
}
