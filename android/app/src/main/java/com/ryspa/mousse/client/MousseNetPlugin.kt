package com.ryspa.mousse.client

import android.content.Intent
import android.net.ConnectivityManager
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
    /** This activity's page as the engine's listener; destroying this activity releases only this one. */
    private val events = object : MousseNetEvents {
        override fun computersChanged(json: String) {
            notifyListeners("computersChanged", JSObject(json), true)
        }

        override fun pairingUpdate(json: String) {
            notifyListeners("pairingUpdate", JSObject(json), true)
        }

        override fun plusChanged(json: String) {
            notifyListeners("plusChanged", JSObject(json), true)
        }

        override fun accountChanged() {
            notifyListeners("accountChanged", JSObject(), true)
        }

        override fun groupsChanged(json: String) {
            notifyListeners("groups.changed", JSObject(json), false)
        }
    }

    private val network = DefaultNetwork { notifyListeners("networkReplaced", JSObject(), true) }

    override fun load() {
        MousseNetEngine.events.take(events)
        context.getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(network)
        // A cold start from the return link: the browser brought the sign-in code back to a killed app.
        activity?.intent?.let(::takePlusReturn)
    }

    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        takePlusReturn(intent)
    }

    /**
     * The browser came back from Mousse Plus sign-in to `com.ryspa.mousse:/plus/return?code=…`: the code goes to
     * the engine at once, before the page is ready, and the page hears how it went (`plusReturn`).
     */
    private fun takePlusReturn(intent: Intent) {
        val link = intent.dataString
        val code = plusReturnCodeOf(intent.action, intent.flags, link) ?: return
        activity?.let { activity ->
            forgetPlusReturn(activity.intent, intent) { activity.intent = Intent(Intent.ACTION_MAIN) }
        }
        if (link == null || !MousseNetEngine.takeReturn(link)) return
        val engine = MousseNetEngine.backend(context) ?: return
        MousseNetEngine.scope.launch {
            val error = try {
                // Not plusLinkCode: any app can fire this link, so its codes are capped per sign-in.
                engine.call("plusLinkReturned", JSONObject().put("code", code))
                null
            } catch (error: CancellationException) {
                throw error
            } catch (error: Throwable) {
                android.util.Log.w("MousseNet", "the returned sign-in code was not taken: ${(error as? MousseNetFailure)?.code ?: error.javaClass.simpleName}")
                MousseNetEngine.forgetReturn(link)
                error
            }
            val event = JSObject().put("accepted", error == null)
            plusReturnError(error)?.let { event.put("error", it) }
            notifyListeners("plusReturn", event, true)
        }
    }

    override fun handleOnDestroy() {
        // A newer activity may have loaded first (an overlap): its listener stays.
        MousseNetEngine.events.release(events)
        context.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(network)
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
        if (error is MousseNetFailure) {
            // The wait Plus asked for reaches the page as the error's `data.retryAfter`.
            val wait = error.retryAfter
            if (wait != null) call.reject(detail, error.code, JSObject().put("retryAfter", wait)) else call.reject(detail, error.code)
            return
        }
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
    @PluginMethod fun proofContext(call: PluginCall) { if (needs(call, "identity")) run(call, "proofContext") }
    @PluginMethod fun probeDirectNow(call: PluginCall) { if (needs(call, "identity")) run(call, "probeDirectNow") }
    @PluginMethod fun parsePairingInput(call: PluginCall) { if (needs(call, "raw")) run(call, "parsePairingInput") }
    @PluginMethod fun startPairing(call: PluginCall) { if (needs(call, "raw")) run(call, "startPairing") }
    @PluginMethod fun pairWithIp(call: PluginCall) { if (needs(call, "host", "code")) run(call, "pairWithIp") }
    @PluginMethod fun cancelPairing(call: PluginCall) { if (needs(call, "attemptId")) run(call, "cancelPairing") }
    @PluginMethod fun onForeground(call: PluginCall) = run(call, "onForeground")
    @PluginMethod fun onBackground(call: PluginCall) = run(call, "onBackground")
    @PluginMethod fun onNetworkChange(call: PluginCall) = run(call, "onNetworkChange")
    @PluginMethod fun perfSpans(call: PluginCall) = run(call, "perfSpans")
    @PluginMethod fun plusOpen(call: PluginCall) { if (needs(call, "url")) run(call, "plusOpen") }
    @PluginMethod fun hostedSession(call: PluginCall) = run(call, "hostedSession")
    @PluginMethod fun hostedRequest(call: PluginCall) {
        val checked = MousseConsent.check(call.getString("method"), call.getString("inputJson") ?: "")
        call.data.put("inputJson", checked.inputJson)
        if (!checked.asks) return run(call, "hostedRequest")
        MousseConsent.ask(activity) { if (it) run(call, "hostedRequest") else call.reject("not_confirmed", "not_confirmed") }
    }
    @PluginMethod fun hostedWatch(call: PluginCall) { if (needs(call, "sessionId", "groupId")) run(call, "hostedWatch") }
    @PluginMethod fun hostedUnwatch(call: PluginCall) { if (needs(call, "sessionId", "groupId")) run(call, "hostedUnwatch") }
    @PluginMethod fun plusStatus(call: PluginCall) = run(call, "plusStatus")
    @PluginMethod fun plusLinkStart(call: PluginCall) = run(call, "plusLinkStart")
    @PluginMethod fun plusLinkCode(call: PluginCall) { if (needs(call, "code")) run(call, "plusLinkCode") }
    @PluginMethod fun plusLinkCancel(call: PluginCall) = run(call, "plusLinkCancel")
    @PluginMethod fun plusUnlink(call: PluginCall) = run(call, "plusUnlink")
    // The Mousse ID profile (mousse-plus-client profile calls).
    @PluginMethod fun plusProfile(call: PluginCall) = run(call, "plusProfile")
    @PluginMethod fun plusSetProfile(call: PluginCall) = run(call, "plusSetProfile")
    @PluginMethod fun plusUploadAvatar(call: PluginCall) { if (needs(call, "data")) run(call, "plusUploadAvatar") }
    @PluginMethod fun plusAvatarDefaults(call: PluginCall) = run(call, "plusAvatarDefaults")
    @PluginMethod fun plusCheckUsername(call: PluginCall) { if (needs(call, "username")) run(call, "plusCheckUsername") }
    @PluginMethod fun accountStatus(call: PluginCall) = run(call, "accountStatus")
    @PluginMethod fun accountDevices(call: PluginCall) = run(call, "accountDevices")
    @PluginMethod fun accountRefresh(call: PluginCall) = run(call, "accountRefresh")
    @PluginMethod fun accountConnect(call: PluginCall) { if (needs(call, "identity", "name")) run(call, "accountConnect") }
    @PluginMethod fun accountDisconnect(call: PluginCall) { if (needs(call, "identity")) run(call, "accountDisconnect") }
    @PluginMethod fun accountShortId(call: PluginCall) = run(call, "accountShortId")
}

/** What a start of the activity tells the engine: foreground in picture-in-picture, where no resume follows. */
internal fun startMethod(inPictureInPicture: Boolean): String? = if (inPictureInPicture) "onForeground" else null
