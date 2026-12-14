package com.ryspa.mousse.client

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * The control plane of the embedded mousse-net engine (`MousseNetPluginInterface` in
 * `src/net/engine/contract.ts`). App traffic does not pass through here: it rides the loopback byte path
 * that start() returns.
 */
@CapacitorPlugin(name = "MousseNet")
class MousseNetPlugin : Plugin() {
    override fun load() {
        MousseNetEngine.listener = object : MousseNetEvents {
            override fun computersChanged(json: String) {
                notifyListeners("computersChanged", JSObject(json), true)
            }

            override fun pairingUpdate(json: String) {
                notifyListeners("pairingUpdate", JSObject(json), true)
            }
        }
    }

    override fun handleOnDestroy() {
        MousseNetEngine.listener = null
    }

    override fun handleOnStart() {
        // In picture-in-picture, the screen coming back on starts the activity without resuming it, so
        // handleOnResume never runs: the engine still thinks the app is away until the JS call gets through.
        startMethod(activity?.isInPictureInPictureMode == true)?.let(::background)
    }

    override fun handleOnResume() {
        background("onForeground")
    }

    override fun handleOnPause() {
        // Entering picture-in-picture pauses the app while its page stays on screen and streams: it goes to the
        // background only once it stops (the screen turned off, the window closed).
        if (activity?.isInPictureInPictureMode == true) return
        background("onBackground")
    }

    override fun handleOnStop() {
        if (activity?.isInPictureInPictureMode == true) background("onBackground")
    }

    private fun background(method: String) {
        val engine = MousseNetEngine.backend(context) ?: return
        MousseNetEngine.lifecycle(engine, method)
    }

    /** Runs one engine call off the main thread and settles [call] exactly once. */
    private fun run(call: PluginCall, method: String) {
        val engine = MousseNetEngine.backend(context)
        if (engine == null) {
            call.unavailable("The mousse-net engine is not bundled in this build")
            return
        }
        if (method == "onForeground" || method == "onBackground") {
            // In order with the Activity's own lifecycle calls (MousseNetEngine.lifecycle).
            MousseNetEngine.lifecycle(engine, method) { result ->
                result.fold({ json -> settle(call, json) }, { error -> fail(call, method, error) })
            }
            return
        }
        MousseNetEngine.scope.launch {
            try {
                val json = if (method == "start") MousseNetEngine.start(context) else engine.call(method, call.data)
                settle(call, json)
            } catch (error: CancellationException) {
                call.reject("cancelled", "cancelled")
                throw error
            } catch (error: Throwable) {
                fail(call, method, error)
            }
        }
    }

    private fun settle(call: PluginCall, json: String?) {
        if (json == null) call.resolve() else call.resolve(JSObject(json))
    }

    private fun fail(call: PluginCall, method: String, error: Throwable) {
        android.util.Log.w("MousseNet", "$method failed", error)
        val detail = error.message?.takeIf { it.isNotBlank() } ?: error.toString()
        call.reject("${error.javaClass.simpleName}: $detail", error.javaClass.simpleName)
    }

    private fun needs(call: PluginCall, vararg keys: String): Boolean {
        for (key in keys) {
            if (call.getString(key).isNullOrEmpty()) {
                call.reject("Missing $key", "invalid_argument")
                return false
            }
        }
        return true
    }

    @PluginMethod fun start(call: PluginCall) = run(call, "start")
    @PluginMethod fun stop(call: PluginCall) = run(call, "stop")
    @PluginMethod fun engineProtocol(call: PluginCall) = run(call, "engineProtocol")
    @PluginMethod fun bytePathEndpoint(call: PluginCall) = run(call, "bytePathEndpoint")
    @PluginMethod fun listComputers(call: PluginCall) = run(call, "listComputers")
    @PluginMethod fun connectionInfo(call: PluginCall) { if (needs(call, "identity")) run(call, "connectionInfo") }
    @PluginMethod fun reaches(call: PluginCall) { if (needs(call, "identity")) run(call, "reaches") }
    @PluginMethod fun forgetComputer(call: PluginCall) { if (needs(call, "identity")) run(call, "forgetComputer") }
    @PluginMethod fun probeDirectNow(call: PluginCall) { if (needs(call, "identity")) run(call, "probeDirectNow") }
    @PluginMethod fun parsePairingInput(call: PluginCall) { if (needs(call, "raw")) run(call, "parsePairingInput") }
    @PluginMethod fun startPairing(call: PluginCall) { if (needs(call, "raw")) run(call, "startPairing") }
    @PluginMethod fun pairWithIp(call: PluginCall) { if (needs(call, "host", "code")) run(call, "pairWithIp") }
    @PluginMethod fun cancelPairing(call: PluginCall) { if (needs(call, "attemptId")) run(call, "cancelPairing") }
    @PluginMethod fun onForeground(call: PluginCall) = run(call, "onForeground")
    @PluginMethod fun onBackground(call: PluginCall) = run(call, "onBackground")
    @PluginMethod fun onNetworkChange(call: PluginCall) = run(call, "onNetworkChange")
    @PluginMethod fun perfSpans(call: PluginCall) = run(call, "perfSpans")

    // Mousse Plus sign-in (src/net/engine/contract.ts). The engine polls Plus; the app reads the status.
    @PluginMethod fun plusLinkStart(call: PluginCall) = run(call, "plusLinkStart")
    @PluginMethod fun plusLinkStatus(call: PluginCall) = run(call, "plusLinkStatus")
    @PluginMethod fun plusLinkCancel(call: PluginCall) = run(call, "plusLinkCancel")
    @PluginMethod fun plusUnlink(call: PluginCall) = run(call, "plusUnlink")
    @PluginMethod fun plusAccount(call: PluginCall) = run(call, "plusAccount")
}

/**
 * The Plus origin: `MOUSSE_PLUS_URL` when the build set one (a dev server), else empty, which the engine
 * reads as https://mousse.work.
 */
internal fun plusUrl(): String = BuildConfig.MOUSSE_PLUS_URL.trim()

/** What a start of the activity tells the engine: foreground in picture-in-picture, where no resume follows. */
internal fun startMethod(inPictureInPicture: Boolean): String? = if (inPictureInPicture) "onForeground" else null
