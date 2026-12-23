package com.ryspa.mousse.client

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.provider.Settings
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Voice chat's floating pill: over other apps while Mousse is off screen, it shows whether voice chat listens, thinks
 * or speaks, with Mute and End. A tap opens Mousse; a drag moves it. It needs the person's leave to display over other
 * apps, and can be turned off in Settings; the notification (MousseVoiceService) is there either way.
 *
 * All of it runs on the main thread.
 */
internal object MousseVoicePill {
    private const val TAG = "MousseVoicePill"

    /** Voice chat as it is now; null while there is none to show. */
    private var state: VoiceState? = null
    private var appShown = true
    private var view: PillView? = null

    /** Where the person dragged it, kept while the app runs. */
    private var place: Pair<Int, Int>? = null

    fun follow(context: Context, next: VoiceState?) {
        state = next?.takeIf { it.voiceChat && it.pill }
        refresh(context)
    }

    fun appShown(context: Context, shown: Boolean) {
        appShown = shown
        refresh(context)
    }

    private fun refresh(context: Context) {
        val app = context.applicationContext
        val now = state
        if (now == null || appShown || !Settings.canDrawOverlays(app)) {
            remove(app)
            return
        }
        val pill = view ?: add(app) ?: return
        pill.show(now)
    }

    private fun add(context: Context): PillView? {
        val windows = context.getSystemService(WindowManager::class.java) ?: return null
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            // Never takes the keyboard or touches meant for the app under it.
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        )
        params.gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
        params.title = "Mousse voice chat"
        params.x = place?.first ?: 0
        params.y = place?.second ?: (72 * context.resources.displayMetrics.density).roundToInt()
        val pill = PillView(context) { dx, dy ->
            val pill = view ?: return@PillView
            val bounds = context.resources.displayMetrics
            val side = ((bounds.widthPixels - pill.width) / 2).coerceAtLeast(0)
            params.x = (params.x + dx).coerceIn(-side, side)
            params.y = (params.y - dy).coerceIn(0, (bounds.heightPixels - pill.height).coerceAtLeast(0))
            place = params.x to params.y
            windows.updateViewLayout(pill, params)
        }
        return try {
            windows.addView(pill, params)
            view = pill
            pill.enter()
            pill
        } catch (error: RuntimeException) {
            // The leave was taken back a moment ago: the notification is still there.
            Log.w(TAG, "could not show the pill: $error")
            null
        }
    }

    private fun remove(context: Context) {
        val pill = view ?: return
        view = null
        try {
            context.getSystemService(WindowManager::class.java)?.removeViewImmediate(pill)
        } catch (error: RuntimeException) {
            Log.w(TAG, "could not remove the pill: $error")
        }
    }
}

/** The pill itself, in the app's dark surface and accent; it floats over any app, so it looks the same in light mode. */
@SuppressLint("ViewConstructor")
private class PillView(context: Context, private val moved: (dx: Int, dy: Int) -> Unit) : LinearLayout(context) {
    private val wave = WaveView(context)
    private val label = TextView(context)
    private val mute = button(R.drawable.ic_voice_mic, "Mute")
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var dragging = false

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(16), dp(4), dp(4), dp(4))
        background = GradientDrawable().apply {
            cornerRadius = dp(28).toFloat()
            setColor(SURFACE)
            setStroke(dp(1), LINE)
        }
        contentDescription = "Voice chat"
        addView(wave, LayoutParams(dp(22), dp(18)))
        label.setTextColor(TEXT)
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        label.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        label.maxLines = 1
        // Wide enough for its longest word, so the buttons stay where the finger expects them.
        label.minWidth = label.paint.measureText("Transcribing…").roundToInt()
        addView(label, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = dp(10); marginEnd = dp(6) })
        addView(mute, LayoutParams(dp(48), dp(48)))
        val end = button(R.drawable.ic_voice_close, "End voice chat")
        end.setOnClickListener { MousseVoicePlugin.act("end") }
        addView(end, LayoutParams(dp(48), dp(48)))
        setOnClickListener {
            MousseVoiceService.openApp(context)?.let { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }

    fun show(state: VoiceState) {
        label.text = state.label
        wave.show(state)
        mute.setImageResource(if (state.muted) R.drawable.ic_voice_mic_off else R.drawable.ic_voice_mic)
        mute.imageTintList = ColorStateList.valueOf(if (state.muted) DANGER else TEXT)
        mute.contentDescription = if (state.muted) "Unmute" else "Mute"
        mute.setOnClickListener { MousseVoicePlugin.act(if (state.muted) "unmute" else "mute") }
    }

    fun enter() {
        alpha = 0f
        translationY = dp(12).toFloat()
        animate().alpha(1f).translationY(0f).setDuration(180).start()
    }

    /** A drag anywhere on the pill, its buttons too, moves it; a tap goes to what is under the finger. */
    override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
        track(event)
        return dragging
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        track(event)
        if (!dragging) return super.onTouchEvent(event)
        isPressed = false
        return true
    }

    private fun track(event: MotionEvent) {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.rawX
                downY = event.rawY
                lastX = downX
                lastY = downY
                dragging = false
            }
            MotionEvent.ACTION_MOVE -> {
                if (!dragging && (abs(event.rawX - downX) > slop || abs(event.rawY - downY) > slop)) dragging = true
                if (!dragging) return
                val dx = (event.rawX - lastX).roundToInt()
                val dy = (event.rawY - lastY).roundToInt()
                if (dx == 0 && dy == 0) return
                lastX += dx
                lastY += dy
                moved(dx, dy)
            }
        }
    }

    private fun button(icon: Int, name: String) = ImageButton(context).apply {
        setImageResource(icon)
        imageTintList = ColorStateList.valueOf(TEXT)
        contentDescription = name
        setPadding(dp(14), dp(14), dp(14), dp(14))
        scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
        background = RippleDrawable(ColorStateList.valueOf(LINE), null, GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.WHITE) })
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()

    companion object {
        /** The app's dark theme (`tokens.css`): surface-base, text-primary, danger and accent. */
        const val SURFACE = 0xFF1B1C23.toInt()
        const val TEXT = 0xFFF0F0F0.toInt()
        const val DANGER = 0xFFF26D7D.toInt()
        const val ACCENT = 0xFFC5A7D9.toInt()
        const val LINE = 0x33FFFFFF
    }
}

/** The voice bar's four-bar wave: red while it listens, accent while it speaks, still while it waits or is muted. */
private class WaveView(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeCap = Paint.Cap.ROUND }
    private var swing = 0f
    private var turn = 0f
    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 900
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            turn = it.animatedValue as Float
            invalidate()
        }
    }

    fun show(state: VoiceState) {
        val listening = state.status == "listening" && !state.muted
        paint.color = if (listening) PillView.DANGER else if (state.status == "speaking") PillView.ACCENT else 0x99FFFFFF.toInt()
        swing = when {
            state.status == "speaking" || (listening && state.heard) -> 1f
            state.muted || listening -> 0f
            // Transcribing and thinking: a small, calm movement.
            else -> 0.35f
        }
        if (swing > 0f) { if (!animator.isStarted) animator.start() } else animator.cancel()
        invalidate()
    }

    override fun onDetachedFromWindow() {
        animator.cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val bar = width / 7f
        paint.strokeWidth = bar
        for (index in 0 until 4) {
            val rise = (sin(2 * PI * (turn - index * 0.16)).toFloat() + 1) / 2
            val size = height * (0.35f + 0.6f * swing * rise)
            val x = bar / 2 + index * bar * 2
            val half = ((size - bar) / 2).coerceAtLeast(0.5f)
            canvas.drawLine(x, height / 2f - half, x, height / 2f + half, paint)
        }
    }
}
