package com.ryspa.mousse.client;

import android.content.Context;
import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Keeps the app's last crash on the phone, so it can be read without adb: an uncaught exception writes its time,
 * thread and stack to one small file in app storage, then goes on to Android's own handler, which ends the app.
 * Nothing is sent anywhere; Copy diagnostics on the connection screen includes it (MousseCrashLogPlugin).
 */
final class CrashLog {
    static final String FILE = "last-crash.txt";
    /** Enough for a deep stack with its causes; the rest is cut. */
    private static final int MAX_CHARS = 16_000;

    private CrashLog() {}

    static void install(Context context) {
        Context app = context.getApplicationContext();
        Thread.UncaughtExceptionHandler next = Thread.getDefaultUncaughtExceptionHandler();
        if (next instanceof Handler) return;
        Thread.setDefaultUncaughtExceptionHandler(new Handler(app, next));
    }

    static File file(Context context) {
        return new File(context.getFilesDir(), FILE);
    }

    /** The text written for a crash: when, on which thread, and the stack with its causes. */
    static String describe(Thread thread, Throwable error, long at) {
        StringWriter stack = new StringWriter();
        error.printStackTrace(new PrintWriter(stack));
        String time = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.ROOT).format(new Date(at));
        String text = "Crash at " + time + " on thread \"" + thread.getName() + "\" (app " + BuildConfig.VERSION_NAME + ", " + BuildConfig.BUILD_TYPE + ")\n" + stack;
        return text.length() > MAX_CHARS ? text.substring(0, MAX_CHARS) + "\n…" : text;
    }

    private static final class Handler implements Thread.UncaughtExceptionHandler {
        private final Context context;
        private final Thread.UncaughtExceptionHandler next;

        Handler(Context context, Thread.UncaughtExceptionHandler next) {
            this.context = context;
            this.next = next;
        }

        @Override
        public void uncaughtException(Thread thread, Throwable error) {
            try (FileOutputStream out = new FileOutputStream(file(context))) {
                out.write(describe(thread, error, System.currentTimeMillis()).getBytes(StandardCharsets.UTF_8));
            } catch (Throwable ignored) {
                // Writing the log must never stop Android from handling the crash.
            }
            if (next != null) next.uncaughtException(thread, error);
        }
    }
}
