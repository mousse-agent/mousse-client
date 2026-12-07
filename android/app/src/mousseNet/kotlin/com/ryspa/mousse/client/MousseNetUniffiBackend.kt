package com.ryspa.mousse.client

import android.content.Context
import java.io.File
import org.json.JSONObject
import uniffi.mousse_phone_net.EngineEvents
import uniffi.mousse_phone_net.PhoneNetEngine

/** Loads the Rust library and hands rustls-platform-verifier the Android context it needs. */
internal object MousseNetTls {
    init {
        System.loadLibrary("mousse_phone_net")
    }

    /** JNI: `Java_com_ryspa_mousse_client_MousseNetTls_initAndroidTls`. */
    external fun initAndroidTls(context: Context)
}

/**
 * The engine over its UniFFI bindings (crate `native/mousse-phone-net`, package `uniffi.mousse_phone_net`).
 * Expected binding surface:
 *  - `PhoneNetEngine(signer, browser, dataDir, webOrigin, events)` with suspend methods named as in
 *    `MousseNetPluginInterface`, each returning the contract result as a JSON string (Unit for void calls);
 *  - `PlatformIdentitySigner { publicKeySec1(); signRaw(record) }`, `LocalNetworkBrowser`, `EngineEvents`.
 * Loaded by reflection from [MousseNetEngine], so this file must keep its (Context, MousseNetEvents) constructor.
 */
internal class MousseNetUniffiBackend(context: Context, events: MousseNetEvents) : MousseNetBackend {
    private val engine: PhoneNetEngine

    init {
        MousseNetTls.initAndroidTls(context)
        val directory = File(context.noBackupFilesDir, "mousse-net")
        check(directory.mkdirs() || directory.isDirectory)
        engine = PhoneNetEngine(
            MousseNetKeys(),
            MousseNetLanBrowser(context),
            directory.absolutePath,
            "https://localhost",
            object : EngineEvents {
                override fun computersChanged(json: String) = events.computersChanged(json)
                override fun pairingUpdate(json: String) = events.pairingUpdate(json)
            },
        )
    }

    override suspend fun call(method: String, options: JSONObject): String? {
        fun text(key: String): String = options.getString(key)
        fun optional(key: String): String? = if (options.isNull(key)) null else options.optString(key)
        return when (method) {
            "start" -> engine.start()
            "stop" -> { engine.stop(); null }
            "engineProtocol" -> engine.engineProtocol()
            "bytePathEndpoint" -> engine.bytePathEndpoint()
            "listComputers" -> engine.listComputers()
            "connectionInfo" -> engine.connectionInfo(text("identity"))
            "reaches" -> engine.reaches(text("identity"))
            "forgetComputer" -> { engine.forgetComputer(text("identity")); null }
            "probeDirectNow" -> { engine.probeDirectNow(text("identity")); null }
            "parsePairingInput" -> engine.parsePairingInput(text("raw"))
            "startPairing" -> engine.startPairing(text("raw"), optional("code"), optional("deviceName"))
            "pairWithIp" -> engine.pairWithIp(
                text("host"),
                if (options.has("port") && !options.isNull("port")) options.getInt("port").toUShort() else null,
                text("code"),
                optional("deviceName"),
            )
            "cancelPairing" -> { engine.cancelPairing(text("attemptId")); null }
            "onForeground" -> { engine.onForeground(); null }
            "onBackground" -> { engine.onBackground(); null }
            "onNetworkChange" -> { engine.onNetworkChange(); null }
            "perfSpans" -> engine.perfSpans()
            else -> throw IllegalArgumentException("unknown method $method")
        }
    }
}
