package com.ryspa.mousse.client

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** What read aloud or voice chat is doing, as the page says it (`src/ui/speech/backgroundVoice.ts`). */
internal data class VoiceState(
    /** Voice chat, which listens; else read aloud, which only plays. */
    val voiceChat: Boolean,
    /** `loading`, `playing` or `paused` for read aloud; voice chat's phase otherwise. */
    val status: String,
    /** The words for [status]. */
    val label: String,
    /** A passing note ("The message could not be sent."), which the notification shows instead of [label]. */
    val note: String? = null,
    val muted: Boolean = false,
    /** The person has started speaking. */
    val heard: Boolean = false,
    /** The floating pill is on in Settings. */
    val pill: Boolean = false,
) {
    val paused: Boolean get() = !voiceChat && status == "paused"
}

/**
 * Keeps read aloud and voice chat going while the app is in the background or the phone is locked: a foreground service
 * (type mediaPlayback, with microphone for voice chat) whose notification shows what goes on and controls it. Without
 * it Android freezes the app soon after it leaves the screen and silences its microphone.
 *
 * The audio, the microphone and all decisions stay in the page. It starts the service while the app is on screen,
 * keeps it told ([show], [hide]) and takes its buttons' actions (MousseVoicePlugin). While something is read or voice
 * chat runs, the engine keeps its connections as on screen (MousseNetEngine.holdForeground); a paused read keeps them
 * for [PAUSED_HOLD_MS].
 *
 * All of it runs on the main thread.
 */
class MousseVoiceService : Service() {
    private var session: MediaSession? = null
    private var wakeLock: PowerManager.WakeLock? = null

    /** Headphones unplugged or disconnected: reading pauses instead of going on through the speaker. */
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (current?.voiceChat == false) MousseVoicePlugin.act("pause")
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action != null) {
            // A button of the notification, not a start.
            if (current != null) MousseVoicePlugin.act(action) else if (!starting) stopSelf()
            return START_NOT_STICKY
        }
        starting = false
        // One that is no longer needed (a read that ended at once) becomes foreground first and stops then (see
        // [starting]).
        val state = current
        val type = when {
            Build.VERSION.SDK_INT < Build.VERSION_CODES.Q -> 0
            state?.voiceChat == true && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ->
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        }
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(state ?: ENDED), type)
        } catch (error: Exception) {
            // Android refused (the app had left the screen, or the microphone is not allowed): the page falls back to
            // stopping with the app.
            Log.w(TAG, "could not go on in the background: $error")
            if (current != null) {
                hide(this)
                MousseVoicePlugin.act("refused")
            }
            stopSelf()
            return START_NOT_STICKY
        }
        if (current == null) release() else update()
        return START_NOT_STICKY
    }

    /** The app was swiped away: its page, which speaks and listens, is gone with it. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        hide(this)
    }

    override fun onDestroy() {
        // Android stopped it by itself: the page hears that nothing keeps it going any more.
        if (instance === this) {
            val going = current != null
            hide(this)
            instance = null
            if (going) MousseVoicePlugin.act("refused")
        }
        unregisterReceiver(noisy)
        stayAwake(false)
        session?.release()
        session = null
        super.onDestroy()
    }

    /** Shows [current]: the notification and, with it, the lock screen's controls. */
    private fun update() {
        val state = current ?: return
        stayAwake(!state.paused)
        getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, notification(state))
    }

    private fun release() {
        if (instance === this) instance = null
        stayAwake(false)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** Keeps the phone from sleeping between two pieces of audio while something is read or voice chat runs. */
    @SuppressLint("WakelockTimeout")
    private fun stayAwake(on: Boolean) {
        val lock = wakeLock ?: getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mousse:voice")
            .also { it.setReferenceCounted(false); wakeLock = it }
        if (on) lock.acquire() else if (lock.isHeld) lock.release()
    }

    /** The media session behind read aloud's controls: the lock screen, quick settings and headset buttons. */
    private fun mediaSession(state: VoiceState): MediaSession {
        val session = session ?: MediaSession(this, TAG).also { created ->
            created.setCallback(object : MediaSession.Callback() {
                override fun onPlay() = MousseVoicePlugin.act("resume")
                override fun onPause() = MousseVoicePlugin.act("pause")
                override fun onStop() = MousseVoicePlugin.act("stop")
                override fun onCustomAction(action: String, extras: android.os.Bundle?) = MousseVoicePlugin.act(action)
            })
            session = created
        }
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, READ_ALOUD_TITLE)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, "Mousse")
                .build(),
        )
        val (code, speed) = when (state.status) {
            "playing" -> PlaybackState.STATE_PLAYING to 1f
            "loading" -> PlaybackState.STATE_BUFFERING to 0f
            else -> PlaybackState.STATE_PAUSED to 0f
        }
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP)
                .setState(code, PlaybackState.PLAYBACK_POSITION_UNKNOWN, speed)
                // The controls of Android 13 and up have no Stop of their own.
                .addCustomAction("stop", "Stop", R.drawable.ic_voice_stop)
                .build(),
        )
        if (!session.isActive) session.isActive = true
        return session
    }

    private fun notification(state: VoiceState): Notification {
        channel(this)
        val builder = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_voice)
            .setColor(BRAND)
            .setContentTitle(if (state.voiceChat) "Voice chat" else READ_ALOUD_TITLE)
            .setContentText(state.note ?: state.label)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setShowWhen(false)
            // Its words name no message, so it shows whole on the lock screen, where it is needed most.
            .setVisibility(Notification.VISIBILITY_PUBLIC)
        openApp(this)?.let { builder.setContentIntent(PendingIntent.getActivity(this, 0, it, PENDING)) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        if (state.voiceChat) {
            builder.addAction(if (state.muted) button(R.drawable.ic_voice_mic, "Unmute", "unmute") else button(R.drawable.ic_voice_mic_off, "Mute", "mute"))
            builder.addAction(button(R.drawable.ic_voice_close, "End", "end"))
            // Mute and End show without opening the notification up, on the lock screen too.
            builder.setStyle(Notification.MediaStyle().setShowActionsInCompactView(0, 1))
        } else {
            builder.addAction(if (state.paused) button(R.drawable.ic_voice_play, "Resume", "resume") else button(R.drawable.ic_voice_pause, "Pause", "pause"))
            builder.addAction(button(R.drawable.ic_voice_stop, "Stop", "stop"))
            builder.setCategory(Notification.CATEGORY_TRANSPORT)
            builder.setStyle(Notification.MediaStyle().setMediaSession(mediaSession(state).sessionToken).setShowActionsInCompactView(0, 1))
        }
        return builder.build()
    }

    private fun button(icon: Int, title: String, action: String): Notification.Action {
        val intent = Intent(this, MousseVoiceService::class.java).setAction(action)
        return Notification.Action.Builder(Icon.createWithResource(this, icon), title, PendingIntent.getService(this, 0, intent, PENDING)).build()
    }

    companion object {
        private const val TAG = "MousseVoice"
        private const val CHANNEL_ID = "voice"
        private const val NOTIFICATION_ID = 7302
        private const val READ_ALOUD_TITLE = "Reading aloud"

        /** How long a paused read keeps the engine's connections: going on needs the one it was read over. */
        private const val PAUSED_HOLD_MS = 10 * 60_000L
        private const val PENDING = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

        /** The logo's accent (`--mousse-accent`). */
        private const val BRAND = 0xFF8A66B6.toInt()

        private val ENDED = VoiceState(voiceChat = false, status = "paused", label = "")

        /** What goes on now, or null when nothing does. */
        private var current: VoiceState? = null

        /** The running service; null while it starts. */
        private var instance: MousseVoiceService? = null

        /**
         * A start was asked for and has not arrived (onStartCommand). Android ends the app when a service it was asked
         * to start as foreground stops before it is one, so nothing stops the service until then.
         */
        private var starting = false

        private val main = Handler(Looper.getMainLooper())
        private val letGo = Runnable { MousseNetEngine.holdForeground(TAG, false) }

        /**
         * Shows or updates what goes on, starting the service the first time. False when Android refused to start it
         * (the app is not on screen).
         */
        internal fun show(context: Context, state: VoiceState): Boolean {
            val app = context.applicationContext
            val before = current
            current = state
            // Held before the service starts, so a pause in between never takes the engine to the background.
            if (!state.paused || before?.paused != true) {
                main.removeCallbacks(letGo)
                MousseNetEngine.holdForeground(TAG, true)
                if (state.paused) main.postDelayed(letGo, PAUSED_HOLD_MS)
            }
            MousseVoicePill.follow(app, state)
            // One still starting shows the latest when it runs. Voice chat after read aloud starts it again, as it
            // needs the microphone too.
            if (before != null && before.voiceChat == state.voiceChat) {
                instance?.update()
                return true
            }
            return try {
                ContextCompat.startForegroundService(app, Intent(app, MousseVoiceService::class.java))
                starting = true
                true
            } catch (error: Exception) {
                // ForegroundServiceStartNotAllowedException (Android 12+) when the app is in the background.
                Log.w(TAG, "could not start in the background: $error")
                hide(app)
                false
            }
        }

        fun hide(context: Context) {
            current = null
            main.removeCallbacks(letGo)
            MousseNetEngine.holdForeground(TAG, false)
            MousseVoicePill.follow(context.applicationContext, null)
            // One still starting stops itself once it is foreground (onStartCommand).
            if (!starting) instance?.release()
        }

        /** Opens the app where it was left. */
        internal fun openApp(context: Context): Intent? = context.packageManager.getLaunchIntentForPackage(context.packageName)

        private fun channel(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            // Without a sound, but not of low importance: Android leaves those off the lock screen.
            val channel = NotificationChannel(CHANNEL_ID, "Voice chat and read aloud", NotificationManager.IMPORTANCE_DEFAULT)
            channel.setSound(null, null)
            channel.enableVibration(false)
            channel.description = "Controls voice chat and read aloud while you use other apps or the phone is locked."
            channel.setShowBadge(false)
            manager.createNotificationChannel(channel)
        }
    }
}
