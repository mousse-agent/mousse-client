package com.ryspa.mousse.client;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Direct-share shortcuts: recent threads and bot chats in other apps' share sheets (Android 10 and later, through the
 * share-target in res/xml/shortcuts.xml). A shortcut carries only an opaque id; the page keeps what it stands for and
 * looks it up when a share comes through it (src/ui/share/shareShortcuts.ts).
 */
final class ShareShortcuts {
    /** Must match the share-target's category in res/xml/shortcuts.xml. */
    static final String CATEGORY = "com.ryspa.mousse.client.category.SHARE_TARGET";
    /** Android shows about four per app. */
    static final int MAX = 4;
    static final int LABEL_MAX = 40;
    /** A 216 px PNG is far smaller; anything larger is not an icon the page drew. */
    static final int ICON_MAX_BYTES = 512 * 1024;
    /** The page's id shape (SHORTCUT_ID in shareShortcuts.ts). */
    private static final Pattern ID = Pattern.compile("s[0-9a-f]{16}");

    private ShareShortcuts() {}

    /** One shortcut to publish: its opaque id, the name shown and its PNG icon, if any. */
    static final class Spec {
        final String id;
        final String label;
        final byte[] icon;

        Spec(String id, String label, byte[] icon) {
            this.id = id;
            this.label = label;
            this.icon = icon;
        }
    }

    static boolean isShortcutId(String id) {
        return id != null && ID.matcher(id).matches();
    }

    /** The name as shown: trimmed, on one line, cut to `LABEL_MAX` characters. Null when nothing is left. */
    static String label(String name) {
        if (name == null) return null;
        String line = name.replaceAll("\\s+", " ").trim();
        if (line.isEmpty()) return null;
        if (line.codePointCount(0, line.length()) <= LABEL_MAX) return line;
        int end = line.offsetByCodePoints(0, LABEL_MAX - 1);
        return line.substring(0, end).trim() + "…";
    }

    /** A PNG from base64, or null when it is missing, malformed, too large or not a PNG. */
    static byte[] icon(String base64) {
        if (base64 == null || base64.isEmpty() || base64.length() > ICON_MAX_BYTES * 4 / 3 + 4) return null;
        byte[] bytes;
        try {
            bytes = Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException malformed) {
            return null;
        }
        boolean png = bytes.length > 8 && (bytes[0] & 0xff) == 0x89 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G';
        return png && bytes.length <= ICON_MAX_BYTES ? bytes : null;
    }

    /** A shortcut from the page's fields, or null when its id or name is not usable. */
    static Spec spec(String id, String name, String iconBase64) {
        String label = label(name);
        if (!isShortcutId(id) || label == null) return null;
        return new Spec(id, label, icon(iconBase64));
    }

    /** The shortcuts to publish: usable ones, each id once, at most `MAX`, in the page's order. */
    static List<Spec> plan(List<Spec> asked) {
        List<Spec> kept = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (Spec spec : asked) {
            if (spec == null || !seen.add(spec.id)) continue;
            kept.add(spec);
            if (kept.size() >= MAX) break;
        }
        return kept;
    }

    /** What publishing needs from Android's shortcut manager; a test stands in for it. */
    interface Manager {
        /** The ids published now, dynamic or cached by the share sheet. */
        List<String> publishedIds();
        void remove(List<String> ids);
        void removeAll();
        /** False when Android refused the set (it limits how often an app may change them). */
        boolean set(List<Spec> specs);
    }

    /**
     * Replaces the published shortcuts with these; the ones left out are removed, also from the share sheet's cache.
     * False when Android refused the new set: the page tries the same set again later.
     */
    static boolean publish(Manager manager, List<Spec> specs) {
        List<Spec> kept = plan(specs);
        Set<String> ids = new HashSet<>();
        for (Spec spec : kept) ids.add(spec.id);
        List<String> gone = new ArrayList<>();
        for (String id : manager.publishedIds()) if (!ids.contains(id)) gone.add(id);
        if (!gone.isEmpty()) manager.remove(gone);
        if (kept.isEmpty()) {
            manager.removeAll();
            return true;
        }
        return manager.set(kept);
    }

    static boolean publish(Context context, List<Spec> specs) {
        return publish(new Manager() {
            @Override
            public List<String> publishedIds() {
                List<String> ids = new ArrayList<>();
                for (ShortcutInfoCompat shortcut : ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_DYNAMIC | ShortcutManagerCompat.FLAG_MATCH_CACHED)) ids.add(shortcut.getId());
                return ids;
            }

            @Override
            public void remove(List<String> ids) {
                ShortcutManagerCompat.removeLongLivedShortcuts(context, ids);
            }

            @Override
            public void removeAll() {
                ShortcutManagerCompat.removeAllDynamicShortcuts(context);
            }

            @Override
            public boolean set(List<Spec> kept) {
                List<ShortcutInfoCompat> shortcuts = new ArrayList<>();
                int rank = 0;
                for (Spec spec : kept) shortcuts.add(build(context, spec, rank++));
                return ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts);
            }
        }, specs);
    }

    private static ShortcutInfoCompat build(Context context, Spec spec, int rank) {
        // Opening the app is all the shortcut itself does; a share through it names its id (EXTRA_SHORTCUT_ID).
        Intent open = new Intent(Intent.ACTION_MAIN).setClass(context, MainActivity.class);
        IconCompat icon = null;
        if (spec.icon != null) {
            Bitmap bitmap = BitmapFactory.decodeByteArray(spec.icon, 0, spec.icon.length);
            if (bitmap != null) icon = IconCompat.createWithAdaptiveBitmap(bitmap);
        }
        if (icon == null) icon = IconCompat.createWithResource(context, R.mipmap.ic_launcher);
        return new ShortcutInfoCompat.Builder(context, spec.id)
            .setShortLabel(spec.label)
            .setLongLabel(spec.label)
            .setIcon(icon)
            .setIntent(open)
            .setRank(rank)
            .setLongLived(true)
            .setCategories(Collections.singleton(CATEGORY))
            .build();
    }
}
