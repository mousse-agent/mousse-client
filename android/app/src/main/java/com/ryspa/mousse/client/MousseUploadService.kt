package com.ryspa.mousse.client

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the app running while messages with pictures or files go up (or a commit goes on to its pull request), so
 * leaving the app does not stop them: a
 * foreground service (type dataSync) with a "Sending" notification that shows how far they have come. Without it
 * Android freezes the app soon after it leaves the screen, and the send stalls until the person comes back.
 *
 * The page starts it when a send with files starts and stops it when none is left (MousseUploadsPlugin). While it
 * runs, the engine keeps its connections as in the foreground (MousseNetEngine.holdForeground).
 */
class MousseUploadService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val state = State.from(intent)
        val notification = notification(this, state)
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0,
            )
        } catch (error: Exception) {
            // Android refused (started from the background, or the day's dataSync time is used up): nothing to keep.
            Log.w(TAG, "could not keep sending in the background: $error")
            release()
            return START_NOT_STICKY
        }
        MousseNetEngine.holdForeground(TAG, true)
        return START_NOT_STICKY
    }

    /** Android 15: the day's time for dataSync services is up. The send goes on while the app is on screen. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "background sending time is up for today")
        release()
    }

    /** The app was swiped away: its page, which sends, is gone with it. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        release()
    }

    override fun onDestroy() {
        running = false
        MousseNetEngine.holdForeground(TAG, false)
        super.onDestroy()
    }

    private fun release() {
        running = false
        MousseNetEngine.holdForeground(TAG, false)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** What the notification says: how many messages, and how far their bytes have gone up, or words of its own. */
    data class State(val count: Int, val sent: Long, val total: Long, val title: String? = null, val text: String? = null) {
        fun put(intent: Intent): Intent = intent.putExtra("count", count).putExtra("sent", sent).putExtra("total", total).putExtra("title", title).putExtra("text", text)

        companion object {
            fun from(intent: Intent?): State =
                State(intent?.getIntExtra("count", 1) ?: 1, intent?.getLongExtra("sent", 0) ?: 0, intent?.getLongExtra("total", 0) ?: 0, intent?.getStringExtra("title"), intent?.getStringExtra("text"))
        }
    }

    companion object {
        private const val TAG = "MousseUploads"
        private const val CHANNEL_ID = "sending"
        private const val NOTIFICATION_ID = 7301

        @Volatile
        private var running = false

        /**
         * Shows or updates the notification, starting the service the first time. False when Android refused to start
         * it (the app is not on screen): the send goes on as long as Android lets the app run.
         */
        fun show(context: Context, state: State): Boolean {
            val app = context.applicationContext
            if (running) {
                app.getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, notification(app, state))
                return true
            }
            // Held before the service starts, so a pause in between never takes the engine to the background.
            MousseNetEngine.holdForeground(TAG, true)
            return try {
                ContextCompat.startForegroundService(app, state.put(Intent(app, MousseUploadService::class.java)))
                running = true
                true
            } catch (error: Exception) {
                // ForegroundServiceStartNotAllowedException (Android 12+) when the app is in the background.
                Log.w(TAG, "could not start sending in the background: $error")
                MousseNetEngine.holdForeground(TAG, false)
                false
            }
        }

        fun hide(context: Context) {
            if (!running) return
            running = false
            val app = context.applicationContext
            app.stopService(Intent(app, MousseUploadService::class.java))
            MousseNetEngine.holdForeground(TAG, false)
        }

        private fun channel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            // Low importance: shown in the shade without a sound or a pop-up.
            val channel = NotificationChannel(CHANNEL_ID, "Sending", NotificationManager.IMPORTANCE_LOW)
            channel.description = "Shows pictures and files going up to your computer while you use other apps."
            channel.setShowBadge(false)
            manager.createNotificationChannel(channel)
        }

        private fun notification(context: Context, state: State): Notification {
            channel(context)
            val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
                PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            }
            val title = state.title ?: if (state.count > 1) "Sending ${state.count} messages" else "Sending a message"
            val builder = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_upload)
                .setContentTitle(title)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            if (open != null) builder.setContentIntent(open)
            if (state.total > 0) {
                val percent = ((state.sent.coerceIn(0, state.total) * 100) / state.total).toInt()
                builder.setContentText("${megabytes(state.sent)} of ${megabytes(state.total)}").setProgress(100, percent, false)
            } else {
                builder.setContentText(state.text ?: "Waiting for the connection").setProgress(0, 0, true)
            }
            return builder.build()
        }

        private fun megabytes(bytes: Long): String =
            if (bytes < 1_000_000) "${(bytes + 999) / 1000} KB" else String.format(java.util.Locale.ROOT, "%.1f MB", bytes / 1_000_000.0)
    }
}
