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
    /** The client's JSON reply to [operation] ("List", "Info", "ChannelInfo", "Open" or "Send"). Throws [MousseGroupsFailure]. */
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

/**
 * The process-wide open profile. The client holds an exclusive SQLite lock, so a recreated Activity (and its new
 * plugin instance) reuses this profile rather than racing the old one for the lock.
 */
internal object MousseGroupsHolder {
    // PhoneSpacesProfile wants one caller at a time, outside any Tokio runtime.
    val worker: java.util.concurrent.ExecutorService = Executors.newSingleThreadExecutor()
    var backend: MousseGroupsBackend? = null
    var profileId = ""
    var sessionId = ""
    private var tried = false

    /** Opens the enrolled profile once per process, if there is one. Runs on [worker]. */
    fun open(context: Context) {
        if (tried) return
        tried = true
        val file = MousseGroupsStore.profile(context)
        if (!file.isFile) return
        backend = try {
            val json = file.readText()
            val type = Class.forName("com.ryspa.mousse.client.MousseGroupsUniffiBackend")
            type.getConstructor(Context::class.java, String::class.java)
                .newInstance(context.applicationContext, json) as MousseGroupsBackend
        } catch (_: Throwable) {
            null
        }
        if (backend != null) {
            profileId = org.json.JSONObject(file.readText()).getString("profileId")
            sessionId = UUID.randomUUID().toString()
        }
    }
}

/** The phone-local Groups capability (`PhoneGroups` in `src/ui/groups/native.ts`). Never reached through a computer. */
@CapacitorPlugin(name = "MousseGroups")
class MousseGroupsPlugin : Plugin() {
    private val holder = MousseGroupsHolder

    override fun load() {
        val context = context.applicationContext
        holder.worker.execute { holder.open(context) }
    }

    @PluginMethod
    fun session(call: PluginCall) = holder.worker.execute {
        call.resolve(JSObject().apply {
            put("sessionId", holder.sessionId)
            put("profileId", holder.profileId)
            put("channelsV1", holder.backend != null)
            put("manageV1", holder.backend != null)
            put("chatV1", holder.backend != null)
            // Group edits are not mapped yet; chatV1 gates sending on its own.
            put("writable", false)
        })
    }

    @PluginMethod
    fun protectInput(call: PluginCall) = call.reject("unsupported", "unsupported")

    @PluginMethod
    fun request(call: PluginCall) = holder.worker.execute {
        val current = holder.backend
        if (current == null || call.getString("sessionId") != holder.sessionId) return@execute call.reject("closed", "closed")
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

    private companion object {
        val OPERATIONS = mapOf(
            "groups.list" to "List",
            "groups.info" to "Info",
            "groups.channels.info" to "ChannelInfo",
            "groups.join.preview" to "JoinPreview",
            "groups.join" to "Join",
            "groups.join.status" to "JoinStatus",
            "groups.pending.list" to "PendingList",
            "groups.pending.decide" to "PendingDecide",
            "groups.leave" to "Leave",
            "groups.delete" to "Delete",
            "groups.commands.status" to "CommandStatus",
            "groups.open" to "Open",
            "groups.send" to "Send",
        )
    }
}
