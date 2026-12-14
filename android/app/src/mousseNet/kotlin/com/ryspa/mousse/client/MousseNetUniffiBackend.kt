package com.ryspa.mousse.client

import android.content.Context
import android.os.Build
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import uniffi.mousse_phone_net.BytePathEndpoint
import uniffi.mousse_phone_net.EngineComputersChanged
import uniffi.mousse_phone_net.EngineConnectionInfo
import uniffi.mousse_phone_net.EnginePerfSpan
import uniffi.mousse_phone_net.EngineProtocol
import uniffi.mousse_phone_net.EngineStart
import uniffi.mousse_phone_net.MobileReach
import uniffi.mousse_phone_net.PairingUpdate
import uniffi.mousse_phone_net.ParsedPairingInput
import uniffi.mousse_phone_net.PhoneNetEngine
import uniffi.mousse_phone_net.PhoneNetEvents
import uniffi.mousse_phone_net.PhonePlus
import uniffi.mousse_phone_net.PlusLinkStarted
import uniffi.mousse_phone_net.PlusLinkState

/** Loads the Rust library and hands rustls-platform-verifier the Android context it needs. */
internal object MousseNetTls {
    init {
        System.loadLibrary("mousse_phone_net")
    }

    /** JNI: `Java_com_ryspa_mousse_client_MousseNetTls_initAndroidTls`. */
    external fun initAndroidTls(context: Context)
}

/**
 * Bridges Capacitor's JSON control plane to the generated UniFFI bindings of `native/mousse-phone-net`
 * (`uniffi.mousse_phone_net.PhoneNetEngine`). Loaded by reflection from [MousseNetEngine], so this
 * class must keep its `(Context, MousseNetEvents)` constructor.
 */
internal class MousseNetUniffiBackend(context: Context, events: MousseNetEvents) : MousseNetBackend {
    private val engine: PhoneNetEngine
    private val appContext: Context = context.applicationContext
    /** Pairing-time mDNS browses, by attempt id; closed when the attempt ends. */
    private val discoveries = java.util.concurrent.ConcurrentHashMap<String, MousseNetPairingDiscovery>()
    private val directory: File

    /** Mousse Plus, opened on its first call; its key is made on the first link. */
    private val plus: PhonePlus by lazy {
        PhonePlus(plusUrl(), directory.absolutePath, MousseNetPlusKey())
    }

    init {
        MousseNetTls.initAndroidTls(context)
        directory = File(context.noBackupFilesDir, "mousse-net")
        check(directory.mkdirs() || directory.isDirectory)
        val deviceName = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android"
        engine = PhoneNetEngine(
            MousseNetKeys(),
            directory.absolutePath,
            deviceName,
            "https://localhost",
            object : PhoneNetEvents {
                override fun computersChanged(event: EngineComputersChanged) {
                    events.computersChanged(event.toJson().toString())
                }

                override fun pairingUpdate(event: PairingUpdate) {
                    if (event.phase in ENDED) discoveries.remove(event.attemptId)?.close()
                    if (event.phase == "failed") {
                        android.util.Log.w("MousseNet", "pairing ${event.attemptId} failed: ${event.errorCode} ${event.message ?: ""}")
                    }
                    events.pairingUpdate(event.toJson().toString())
                }
            },
        )
        engine.setLocalNetworkBrowser(MousseNetLanBrowser(context))
    }

    override suspend fun call(method: String, options: JSONObject): String? {
        fun text(key: String): String = options.getString(key)
        fun optional(key: String): String? = if (options.isNull(key)) null else options.optString(key)
        return when (method) {
            "start" -> engine.start().toJson().toString()
            "stop" -> { engine.stop(); null }
            "engineProtocol" -> engine.engineProtocol().toJson().toString()
            "bytePathEndpoint" -> engine.bytePathEndpoint().toJson().toString()
            "listComputers" -> engine.listComputers().toJson().toString()
            "connectionInfo" -> engine.connectionInfo(text("identity")).toJson().toString()
            "reaches" -> JSONObject().put(
                "reaches",
                JSONArray(engine.reaches(text("identity")).map(MobileReach::toJson)),
            ).toString()
            "forgetComputer" -> { engine.forgetComputer(text("identity")); null }
            "probeDirectNow" -> { engine.probeDirectNow(text("identity")); null }
            "parsePairingInput" -> engine.parsePairingInput(text("raw")).toJson().toString()
            "startPairing" -> {
                val scanned = options.optBoolean("scanned", false)
                val raw = text("raw")
                val instances = runCatching { engine.parsePairingInput(raw).discoveryInstances.toSet() }.getOrDefault(emptySet())
                val attemptId = engine.startPairing(raw, optional("code"), optional("deviceName"), scanned)
                if (instances.isNotEmpty()) {
                    discoveries[attemptId] = MousseNetPairingDiscovery(appContext, instances) { name, addresses ->
                        engine.updatePairingDiscovery(attemptId, name, addresses)
                    }
                }
                JSONObject().put("attemptId", attemptId).toString()
            }
            "pairWithIp" -> {
                val port = if (options.has("port") && !options.isNull("port")) options.getInt("port").toUShort() else null
                val attemptId = engine.pairWithIp(text("host"), port, text("code"), optional("deviceName"))
                JSONObject().put("attemptId", attemptId).toString()
            }
            "cancelPairing" -> {
                val id = text("attemptId")
                discoveries.remove(id)?.close()
                engine.cancelPairing(id)
                null
            }
            "onForeground" -> { engine.onForeground(); null }
            "onBackground" -> { engine.onBackground(); null }
            "onNetworkChange" -> { engine.onNetworkChange(); null }
            "perfSpans" -> JSONObject().put(
                "spans",
                JSONArray(engine.perfSpans().map(EnginePerfSpan::toJson)),
            ).toString()
            "plusLinkStart" -> plus.linkStart().toJson().toString()
            "plusLinkStatus" -> plus.linkStatus().toJson().toString()
            "plusLinkCancel" -> { plus.linkCancel(); null }
            "plusUnlink" -> { plus.unlink(); null }
            "plusAccount" -> plus.account()
            else -> throw IllegalArgumentException("unknown method $method")
        }
    }
}

private fun PlusLinkStarted.toJson() = JSONObject()
    .put("userCode", userCode)
    .put("verifyUrl", verifyUrl)
    .put("expiresAt", expiresAt.toLong())
    .put("pollMs", pollMs.toLong())

private fun PlusLinkState.toJson() = JSONObject()
    .put("linked", linked)
    .put("pending", pending)
    .apply { linkResult?.let { put("linkResult", it) } }

private fun BytePathEndpoint.toJson() = JSONObject()
    .put("url", url)
    .put("token", token)
    .put("port", port.toInt())

private fun EngineProtocol.toJson() = JSONObject()
    .put("protocol", protocol)
    .put("minor", minor.toLong())

private fun EngineStart.toJson() = JSONObject()
    .put("protocol", protocol)
    .put("minor", minor.toLong())
    .put("bytePath", bytePath.toJson())

private fun EngineComputersChanged.toJson() = JSONObject()
    .put("revision", revision.toLong())
    .put(
        "computers",
        JSONArray(
            computers.map { c ->
                JSONObject()
                    .put("identity", c.identity)
                    .put("name", c.name)
                    .put("kind", c.kind)
                    .apply { c.reason?.let { put("reason", it) } }
            },
        ),
    )

private fun EngineConnectionInfo.toJson() = JSONObject()
    .put("identity", identity)
    .put("kind", kind)
    .put("directFailed", directFailed)
    .apply {
        path?.let { put("path", it) }
        connectMs?.let { put("connectMs", it.toLong()) }
        directKind?.let { put("directKind", it) }
        changedAtMs?.let { put("changedAtMs", it.toLong()) }
        change?.let { put("change", it) }
        directProblem?.let { put("directProblem", it) }
    }

private fun MobileReach.toJson() = JSONObject()
    .put("kind", kind)
    .put("host", host)
    .put("last", last)

private fun ParsedPairingInput.toJson() = JSONObject()
    .put("kind", kind)
    .put("requiresCode", requiresCode)
    .apply {
        computerName?.let { put("computerName", it) }
        host?.let { put("host", it) }
        port?.let { put("port", it.toInt()) }
        error?.let { put("error", it) }
    }

private fun PairingUpdate.toJson() = JSONObject()
    .put("attemptId", attemptId)
    .put("phase", phase)
    .apply {
        identity?.let { put("identity", it) }
        computerName?.let { put("computerName", it) }
        attemptsRemaining?.let { put("attemptsRemaining", it.toInt()) }
        errorCode?.let { put("errorCode", it) }
        message?.let { put("message", it) }
    }

private fun EnginePerfSpan.toJson() = JSONObject()
    .put("name", name)
    .put("subject", subject)
    .put("startedAtMs", startedAtMs.toLong())
    .put(
        "marks",
        JSONArray(marks.map { JSONObject().put("label", it.label).put("elapsedMs", it.elapsedMs.toLong()) }),
    )
    .put("calls", calls.toLong())
    .put("bytesIn", bytesIn.toLong())
    .put("bytesOut", bytesOut.toLong())
    .put("notes", JSONArray(notes))

private val ENDED = setOf("paired", "failed", "cancelled")
