package com.ryspa.mousse.client

import android.content.Context
import android.os.Build
import android.provider.Settings
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import uniffi.mousse_phone_net.AccountDevice
import uniffi.mousse_phone_net.AccountStatus
import uniffi.mousse_phone_net.BytePathEndpoint
import uniffi.mousse_phone_net.EngineComputersChanged
import uniffi.mousse_phone_net.EngineConnectionInfo
import uniffi.mousse_phone_net.EngineException
import uniffi.mousse_phone_net.EnginePerfSpan
import uniffi.mousse_phone_net.EngineProtocol
import uniffi.mousse_phone_net.EngineRelayKind
import uniffi.mousse_phone_net.EngineStart
import uniffi.mousse_phone_net.MobileReach
import uniffi.mousse_phone_net.PairingUpdate
import uniffi.mousse_phone_net.ParsedPairingInput
import uniffi.mousse_phone_net.ProofContext
import uniffi.mousse_phone_net.PhoneNetEngine
import uniffi.mousse_phone_net.PhoneNetEvents
import uniffi.mousse_phone_net.PlusAvatarDefault
import uniffi.mousse_phone_net.PlusEvent
import uniffi.mousse_phone_net.PlusEvents
import uniffi.mousse_phone_net.PlusLinkStart
import uniffi.mousse_phone_net.PlusPendingLink
import uniffi.mousse_phone_net.PlusProfile
import uniffi.mousse_phone_net.PlusStatus
import uniffi.mousse_phone_net.PlusUsernameCheck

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

    init {
        MousseNetTls.initAndroidTls(context)
        val directory = File(context.noBackupFilesDir, "mousse-net")
        check(directory.mkdirs() || directory.isDirectory)
        val deviceName = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android"
        engine = PhoneNetEngine(
            MousseNetKeys(),
            directory.absolutePath,
            deviceName,
            deviceSource(context),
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
        engine.setHostedKeyStore(MousseHostedKeys())
        engine.setGroupsListener(
            object : uniffi.mousse_phone_net.GroupsEvents {
                override fun groupsChanged(eventJson: String) {
                    events.groupsChanged(eventJson)
                }
            },
        )
        engine.setPlusListener(
            object : PlusEvents {
                override fun plusChanged(event: PlusEvent) {
                    events.plusChanged(event.toJson().toString())
                }

                override fun accountChanged() {
                    events.accountChanged()
                }
            },
        )
    }

    override suspend fun call(method: String, options: JSONObject): String? = try {
        dispatch(method, options)
    } catch (error: uniffi.mousse_phone_net.SpacesException.Failed) {
        throw MousseNetFailure(error.code, error.code)
    } catch (error: EngineException.Plus) {
        // Mousse Plus failures reject with their contract code (`PlusErrorCode`), and the wait Plus asked for.
        throw MousseNetFailure(error.code, error.detail, error.retryAfter?.toLong())
    }

    private fun dispatch(method: String, options: JSONObject): String? {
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
            "proofContext" -> engine.proofContext(text("identity")).toJson().toString()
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
            "plusOpen" -> engine.plusOpen(text("url")).toJson().toString()
            "hostedSession" -> engine.hostedSession()
            "hostedRequest" -> engine.hostedRequest(text("sessionId"), text("method"), text("inputJson"))
            "hostedWatch" -> {
                val array = options.optJSONArray("channelIds") ?: JSONArray()
                val channels = (0 until array.length()).map { array.getString(it) }
                engine.hostedWatch(text("sessionId"), text("groupId"), channels)
            }
            "hostedUnwatch" -> {
                engine.hostedUnwatch(text("sessionId"), text("groupId"))
                null
            }
            "plusStatus" -> engine.plusStatus().toJson().toString()
            "plusLinkStart" -> engine.plusLinkStart(optional("url")).toJson().toString()
            "plusLinkCode" -> { engine.plusLinkCode(text("code"), optional("url")); null }
            // Native only: the code the return link brought (MousseNetPlugin), capped per sign-in.
            "plusLinkReturned" -> { engine.plusLinkReturned(text("code")); null }
            "plusLinkCancel" -> { engine.plusLinkCancel(optional("url")); null }
            "plusUnlink" -> { engine.plusUnlink(optional("url")); null }
            "plusProfile" -> engine.plusProfile(optional("url")).toJson().toString()
            "plusSetProfile" -> engine.plusSetProfile(optional("username"), optional("defaultId"), optional("url")).toJson().toString()
            "plusUploadAvatar" -> {
                val data = text("data")
                if (!avatarBase64Fits(data)) throw MousseNetFailure("avatar_too_large", "A picture is at most 5 MB")
                val image = try {
                    android.util.Base64.decode(data, android.util.Base64.DEFAULT)
                } catch (_: IllegalArgumentException) {
                    throw MousseNetFailure("avatar_type", "Not a picture")
                }
                JSONObject().put("url", engine.plusUploadAvatar(image, optional("url"))).toString()
            }
            "plusAvatarDefaults" -> JSONObject().put(
                "defaults",
                JSONArray(engine.plusAvatarDefaults().map(PlusAvatarDefault::toJson)),
            ).toString()
            "plusCheckUsername" -> engine.plusCheckUsername(text("username")).toJson().toString()
            "accountStatus" -> engine.accountStatus().toJson().toString()
            "accountDevices" -> JSONObject().put(
                "devices",
                JSONArray(engine.accountDevices().map(AccountDevice::toJson)),
            ).toString()
            "accountRefresh" -> { engine.accountRefresh(); null }
            "accountConnect" -> { engine.accountConnect(text("identity"), text("name")); null }
            "accountDisconnect" -> { engine.accountDisconnect(text("identity")); null }
            "accountShortId" -> JSONObject().put("shortId", engine.accountShortId()).toString()
            else -> throw IllegalArgumentException("unknown method $method")
        }
    }
}

/**
 * What this phone's Plus device mark is made from: `ANDROID_ID`, one per signing key, OS user and
 * device, which outlives cleared app data and a reinstall. Its UTF-8 bytes stay on the phone (Plus
 * gets only a hash) and are never logged. Null when there is none to trust: then no mark goes.
 */
private fun deviceSource(context: Context): ByteArray? {
    val id = try {
        Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
    } catch (_: Exception) {
        null
    }
    if (id.isNullOrEmpty() || id == SHARED_ANDROID_ID) return null
    return id.toByteArray(Charsets.UTF_8)
}

/** The `ANDROID_ID` many old emulators and devices share, so it tells no phone apart. */
private const val SHARED_ANDROID_ID = "9774d56d682e549c"

private fun BytePathEndpoint.toJson() = JSONObject()
    .put("url", url)
    .put("token", token)
    .put("port", port.toInt())

private fun ProofContext.toJson() = JSONObject()
    .put("endpoint", endpoint)
    .put("enrollment", enrollment)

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
        if (relayKind == EngineRelayKind.MOUSSE) put("relayKind", "mousse")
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
    .put("own", own)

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

private fun PlusPendingLink.toJson() = JSONObject()
    .put("userCode", userCode)
    .put("verifyUrl", verifyUrl)
    .put("expiresAt", expiresAt.toLong())
    .apply { browserUrl?.let { put("browserUrl", it) } }

private fun PlusStatus.toJson() = JSONObject()
    .put("state", state)
    .put("fetchedAt", fetchedAt.toLong())
    .apply {
        url?.let { put("url", it) }
        link?.let { put("link", it.toJson()) }
        linkResult?.let { put("linkResult", it) }
        linkedAccount?.let { put("linkedAccount", it) }
        plan?.let { put("plan", it) }
        periodEndsAt?.let { put("periodEndsAt", it.toLong()) }
        since?.let { put("since", it.toLong()) }
    }

private fun PlusLinkStart.toJson() = JSONObject()
    .put("userCode", userCode)
    .put("verifyUrl", verifyUrl)
    .put("expiresAt", expiresAt.toLong())
    .apply { browserUrl?.let { put("browserUrl", it) } }

private fun PlusEvent.toJson() = JSONObject()
    .put("kind", kind)
    .apply {
        state?.let { put("state", it) }
        linkedAccount?.let { put("linkedAccount", it) }
        since?.let { put("since", it.toLong()) }
        alreadyUnlinked?.let { put("alreadyUnlinked", it) }
    }

private fun PlusProfile.toJson() = JSONObject()
    .put("username", username ?: JSONObject.NULL)
    .put("avatarUrl", avatarUrl ?: JSONObject.NULL)
    .put("revision", revision.toLong())

private fun PlusAvatarDefault.toJson() = JSONObject()
    .put("id", id)
    .put("url", url)

private fun PlusUsernameCheck.toJson() = JSONObject()
    .put("available", available)
    .apply {
        reason?.let { put("reason", it) }
        suggestion?.let { put("suggestion", it) }
    }

private fun AccountStatus.toJson() = JSONObject()
    .put("state", state)
    .apply {
        account?.let { put("account", it) }
        epoch?.let { put("epoch", it.toLong()) }
        sequence?.let { put("sequence", it.toLong()) }
        notAfter?.let { put("notAfter", it.toLong()) }
        why?.let { put("why", it) }
    }

private fun AccountDevice.toJson() = JSONObject()
    .put("identity", identity)
    .put("endpoint", endpoint)
    .put("kind", kind)
    .put("platform", platform)

private val ENDED = setOf("paired", "failed", "cancelled")
