package com.ryspa.mousse.client

import android.content.Context
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/**
 * An enrolled Spaces profile on this phone (`PhoneSpacesProfile`, docs/phone-spaces.md). The implementation,
 * [MousseGroupsUniffiBackend], lives in `src/mousseNet/kotlin` with the other UniFFI code, so builds without the
 * Rust library still compile and report Groups as unavailable.
 */
internal interface MousseGroupsBackend {
    /** The client's JSON reply to [operation] ("List", "Info" or "ChannelInfo"). Throws [MousseGroupsFailure]. */
    fun request(operation: String, inputJson: String): String
    fun shutdown()
}

internal class MousseGroupsFailure(val code: String) : Exception(code)

/**
 * Where a provisioned profile lives: `profile.json` (written by enrollment, never by the WebView) and the client's
 * private database directory, both under no-backup storage.
 */
internal object MousseGroupsStore {
    fun root(context: Context) = File(context.noBackupFilesDir, "mousse-groups")
    fun profile(context: Context) = File(root(context), "profile.json")
}

/** The phone-local Groups capability (`PhoneGroups` in `src/ui/groups/native.ts`). Never reached through a computer. */
@CapacitorPlugin(name = "MousseGroups")
class MousseGroupsPlugin : Plugin() {
    // PhoneSpacesProfile wants one caller at a time, outside any Tokio runtime.
    private val worker = Executors.newSingleThreadExecutor()
    private var backend: MousseGroupsBackend? = null
    private var profileId = ""
    private var sessionId = ""

    override fun load() {
        worker.execute(::open)
    }

    /** Opens the enrolled profile, if there is one. Runs on [worker]. */
    private fun open() {
        val file = MousseGroupsStore.profile(context)
        if (!file.isFile) return
        backend = try {
            val json = file.readText()
            val type = Class.forName("com.ryspa.mousse.client.MousseGroupsUniffiBackend")
            type.getConstructor(Context::class.java, String::class.java).newInstance(context, json) as MousseGroupsBackend
        } catch (_: Throwable) {
            null
        }
        if (backend != null) {
            profileId = org.json.JSONObject(file.readText()).getString("profileId")
            sessionId = UUID.randomUUID().toString()
        }
    }

    @PluginMethod
    fun session(call: PluginCall) = worker.execute {
        val open = backend != null
        call.resolve(JSObject().apply {
            put("sessionId", sessionId)
            put("profileId", profileId)
            put("channelsV1", open)
            // Changes to Groups come in later slices; this one reads them.
            put("writable", false)
        })
    }

    @PluginMethod
    fun protectInput(call: PluginCall) = call.reject("unsupported", "unsupported")

    @PluginMethod
    fun request(call: PluginCall) = worker.execute {
        val current = backend
        if (current == null || call.getString("sessionId") != sessionId) return@execute call.reject("closed", "closed")
        val operation = OPERATIONS[call.getString("method")]
            ?: return@execute call.reject("unsupported", "unsupported")
        val input = call.getObject("input") ?: JSObject()
        try {
            call.resolve(JSObject(current.request(operation, input.toString())))
        } catch (failure: MousseGroupsFailure) {
            call.reject(failure.code, failure.code)
        } catch (_: Exception) {
            call.reject("unavailable", "unavailable")
        }
    }

    override fun handleOnDestroy() {
        worker.execute {
            try { backend?.shutdown() } catch (_: Exception) {}
            backend = null
            sessionId = ""
        }
        worker.shutdown()
    }

    private companion object {
        val OPERATIONS = mapOf(
            "groups.list" to "List",
            "groups.info" to "Info",
            "groups.channels.info" to "ChannelInfo",
        )
    }
}
