package com.ryspa.mousse.client

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import org.json.JSONObject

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
}

/**
 * One engine per process. MainActivity pre-warms it in onCreate so the Rust transport starts while the
 * WebView is still loading; the plugin then reuses the same engine and its started byte path.
 */
internal object MousseNetEngine {
    private const val TAG = "MousseNet"
    private const val BACKEND = "com.ryspa.mousse.client.MousseNetUniffiBackend"

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    var listener: MousseNetEvents? = null

    private val events = object : MousseNetEvents {
        override fun computersChanged(json: String) {
            listener?.computersChanged(json)
        }

        override fun pairingUpdate(json: String) {
            listener?.pairingUpdate(json)
        }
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
