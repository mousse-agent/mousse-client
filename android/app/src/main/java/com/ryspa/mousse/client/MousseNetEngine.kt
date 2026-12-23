package com.ryspa.mousse.client

import android.content.Context
import android.content.Intent
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

/**
 * What the plugin needs from the native engine. The implementation, [MousseNetUniffiBackend], lives in
 * `src/mousseNet/kotlin` and is compiled only when the Rust crate's UniFFI bindings have been generated,
 * so a JS-only debug build (no `.so`, no bindings) still compiles; the plugin then answers every call
 * with "unavailable".
 *
 * Every call takes the plugin options and returns the result as JSON in the shapes of
 * `src/net/engine/contract.ts`, or null for calls that return nothing.
 */
internal interface MousseNetBackend {
    suspend fun call(method: String, options: JSONObject): String?
}

/** Engine events, already JSON in the contract's shapes. */
internal interface MousseNetEvents {
    fun computersChanged(json: String)
    fun pairingUpdate(json: String)
    fun plusChanged(json: String)
    fun accountChanged()
    fun groupsChanged(json: String)
}

/**
 * Forwards engine events to one listener: the plugin of the newest MainActivity. Two activities can overlap, as when
 * the installer's Open starts one while Android is still restoring the last: the older one is destroyed after the newer
 * one loaded, and its [release] must leave the newer one listening, or the page hears no engine event again.
 */
internal class MousseNetEventSlot : MousseNetEvents {
    private val listener = AtomicReference<MousseNetEvents?>()

    /** [events] hears engine events from now on, in place of any earlier listener. */
    fun take(events: MousseNetEvents) {
        listener.set(events)
    }

    /** [events] stops hearing engine events, unless a newer listener has already taken its place. */
    fun release(events: MousseNetEvents) {
        listener.compareAndSet(events, null)
    }

    override fun computersChanged(json: String) {
        listener.get()?.computersChanged(json)
    }

    override fun pairingUpdate(json: String) {
        listener.get()?.pairingUpdate(json)
    }

    override fun plusChanged(json: String) {
        listener.get()?.plusChanged(json)
    }

    override fun accountChanged() {
        listener.get()?.accountChanged()
    }

    override fun groupsChanged(json: String) {
        listener.get()?.groupsChanged(json)
    }
}

/**
 * A failed engine call with the contract's error code (a `PlusErrorCode` for the Mousse Plus calls), so the
 * plugin rejects with that code rather than an exception class name.
 */
internal class MousseNetFailure @JvmOverloads constructor(
    val code: String,
    message: String,
    /** The seconds Plus asked to wait (`rate_limited`, `unavailable`), when it gave them. */
    val retryAfter: Long? = null,
) : Exception(message)

/** The largest picture a Mousse ID profile takes (5 MB), as Plus checks it. */
internal const val AVATAR_MAX_BYTES = 5 * 1024 * 1024

/** That size as the base64 the page sends: a longer picture is refused before it is decoded. */
internal const val AVATAR_BASE64_MAX = ((AVATAR_MAX_BYTES + 2) / 3) * 4

/** Whether a picture sent as base64 (`plusUploadAvatar`'s `data`) can be at most 5 MB. */
internal fun avatarBase64Fits(data: String): Boolean = data.length <= AVATAR_BASE64_MAX

/** The app's return link for sign-in through the browser (`PLUS_RETURN_LINK` in the contract). */
internal const val PLUS_RETURN_LINK = "com.ryspa.mousse:/plus/return"

/**
 * The `code` of a return link `com.ryspa.mousse:/plus/return?code=<code>` (the browser coming back from Mousse
 * Plus sign-in), or null for any other link. The engine checks the code itself. Same rules as `plusReturnCode` in
 * `src/net/engine/contract.ts`.
 */
internal fun plusReturnCode(link: String?): String? {
    val text = link?.trim() ?: return null
    val colon = text.indexOf(':')
    if (colon < 0 || !text.substring(0, colon).equals("com.ryspa.mousse", ignoreCase = true)) return null
    val rest = text.substring(colon + 1).substringBefore('#')
    val question = rest.indexOf('?')
    if (question < 0 || rest.substring(0, question) != "/plus/return") return null
    val codes = rest.substring(question + 1)
        .split('&')
        .filter { it.substringBefore('=') == "code" }
        .map { it.substringAfter('=', "") }
    if (codes.size != 1 || codes[0].isEmpty() || codes[0].length > 16) return null
    return codes[0]
}

/**
 * The code of a launch intent (its [action], [flags] and [link]) that brings Mousse Plus sign-in back, or null.
 * A launch from Recents re-delivers the intent the activity was first started with, so it never carries a code.
 */
internal fun plusReturnCodeOf(action: String?, flags: Int, link: String?): String? {
    if (action != Intent.ACTION_VIEW) return null
    if (flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    return plusReturnCode(link)
}

/**
 * After a return link's code is taken: if the activity's [current] intent is still the one [taken] from, [replace]
 * it, so a re-created activity (or a later restart from it) does not hand the code in again. A newer intent stays.
 */
internal fun <T : Any> forgetPlusReturn(current: T?, taken: T, replace: () -> Unit) {
    if (current === taken) replace()
}

/**
 * The `error` of the `plusReturn` event after the engine was handed a returned code: null when it took the code,
 * otherwise its `PlusErrorCode` (`local` for a failure that has none).
 */
internal fun plusReturnError(error: Throwable?): String? =
    if (error == null) null else (error as? MousseNetFailure)?.code ?: "local"

/**
 * One engine per process. MainActivity pre-warms it in onCreate so the Rust transport starts while the
 * WebView is still loading; the plugin then reuses the same engine and its started byte path.
 */
internal object MousseNetEngine {
    private const val TAG = "MousseNet"
    private const val BACKEND = "com.ryspa.mousse.client.MousseNetUniffiBackend"

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Engine events go to the plugin of the newest activity (MousseNetPlugin.load). */
    val events = MousseNetEventSlot()

    /** The last return link handed to the engine, so a re-delivered launch intent does not send its code twice. */
    private var lastReturn: String? = null

    /** Whether [link] is a return link not yet handed in; remembers it. */
    @Synchronized
    fun takeReturn(link: String): Boolean {
        if (link == lastReturn) return false
        lastReturn = link
        return true
    }

    /** The engine did not take [link]'s code: the same link may be handed in again (after a repair). */
    @Synchronized
    fun forgetReturn(link: String) {
        if (link == lastReturn) lastReturn = null
    }

    private var backend: MousseNetBackend? = null
    private var loaded = false
    private var warm: Deferred<String?>? = null

    /** The engine, or null when this build carries no native library or bindings. */
    @Synchronized
    fun backend(context: Context): MousseNetBackend? {
        if (loaded) return backend
        loaded = true
        backend = try {
            Class.forName(BACKEND)
                .getConstructor(Context::class.java, MousseNetEvents::class.java)
                .newInstance(context.applicationContext, events) as MousseNetBackend
        } catch (error: ClassNotFoundException) {
            Log.i(TAG, "engine bindings not bundled in this build")
            null
        } catch (error: Throwable) {
            // UnsatisfiedLinkError (no .so for this ABI) arrives wrapped in an InvocationTargetException.
            Log.w(TAG, "engine unavailable: ${error.cause ?: error}")
            null
        }
        return backend
    }

    /** Starts the engine in the background; safe to call more than once and without the native library. */
    @Synchronized
    fun prewarm(context: Context) {
        if (warm != null) return
        val app = context.applicationContext
        warm = scope.async {
            val engine = backend(app) ?: return@async null
            engine.call("start", JSONObject())
        }
    }

    private class Step(val engine: MousseNetBackend, val method: String, val done: (Result<String?>) -> Unit)

    /** Foreground and background calls, applied by one consumer in the order they were sent. */
    private val lifecycle = Channel<Step>(Channel.UNLIMITED).also { steps ->
        scope.launch {
            for (step in steps) step.done(runCatching { step.engine.call(step.method, JSONObject()) })
        }
    }

    /**
     * Sends `onForeground` or `onBackground` to the engine. Calls reach it one at a time, in the order
     * they were sent, so the last one sent is the state the engine keeps. Separate jobs on the IO pool
     * could arrive out of order and leave a visible app marked as in the background, which closes its
     * connections when the background grace ends.
     */
    fun lifecycle(engine: MousseNetBackend, method: String, done: (Result<String?>) -> Unit = {}) {
        synchronized(this) {
            if (method == "onBackground" && holders.isNotEmpty()) {
                // Sends with files are on their way (MousseUploadService), or voice chat or read aloud goes on
                // (MousseVoiceService): connections stay as in the foreground, and the app goes to the background
                // only once they are done.
                deferredBackground = engine
                done(Result.success(null))
                return
            }
            if (method == "onForeground") deferredBackground = null
            lastSent = method
            lastEngine = engine
            lifecycle.trySend(Step(engine, method, done))
        }
    }

    /** The last lifecycle call sent to the engine, and the engine it went to. */
    private var lastSent = "onForeground"
    private var lastEngine: MousseNetBackend? = null

    /** The services that hold the engine in the foreground now, by name. */
    private val holders = mutableSetOf<String>()

    /** The background the app went to while held, sent once the hold ends. */
    private var deferredBackground: MousseNetBackend? = null

    /**
     * While [holder] works in the background (sends with files, voice chat, read aloud), the engine keeps its
     * connections and direct path as in the foreground: its background grace would otherwise close them midway (after
     * 20 s). A background that arrived meanwhile is sent when the last hold ends.
     */
    @Synchronized
    fun holdForeground(holder: String, hold: Boolean) {
        val before = holders.isNotEmpty()
        if (hold) holders.add(holder) else holders.remove(holder)
        if (holders.isNotEmpty() == before) return
        if (hold) {
            // The app went to the background just before the hold began: bring the engine back to the foreground
            // now, so its grace does not close the connections in use, and go to the background once the hold ends.
            val engine = lastEngine
            if (lastSent == "onBackground" && engine != null) {
                deferredBackground = engine
                lastSent = "onForeground"
                lifecycle.trySend(Step(engine, "onForeground") {})
            }
            return
        }
        val engine = deferredBackground ?: return
        deferredBackground = null
        lastSent = "onBackground"
        lifecycle.trySend(Step(engine, "onBackground") {})
    }

    /** start(): the pre-warmed result when there is one, otherwise a fresh start. */
    suspend fun start(context: Context): String? {
        val engine = backend(context) ?: return null
        val pending = synchronized(this) { warm.also { warm = null } }
        if (pending != null) {
            val result = runCatching { pending.await() }
            result.getOrNull()?.let { return it }
        }
        return engine.call("start", JSONObject())
    }
}
