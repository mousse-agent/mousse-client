package com.ryspa.mousse.client

import android.content.Context
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * An enrolled Spaces profile on this phone (`PhoneSpacesProfile`, docs/phone-spaces.md). The implementation,
 * [MousseGroupsUniffiBackend], lives in `src/mousseNet/kotlin` with the other UniFFI code, so builds without the
 * Rust library still compile and report Groups as unavailable.
 */
internal interface MousseGroupsBackend {
    /** The client's JSON reply to [operation], asked for [waitedMs] ago. Throws [MousseGroupsFailure]. */
    fun request(operation: String, inputJson: String, waitedMs: Long): String
    /** The permission calls this build of the client has. None until the library says so. */
    fun permissionMethods(): List<String> = emptyList()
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
 * Runs each call of the profile off the main thread, one after the other. Only older pages (`groups.history`) run beside
 * them, as they may take long and nobody waits for them: the profile itself lets every other call go first.
 */
internal class MousseGroupsCalls {
    // PhoneSpacesProfile wants one caller at a time but for older pages, outside any Tokio runtime.
    private val worker = Executors.newSingleThreadExecutor()
    private val older = Executors.newCachedThreadPool()

    /** [call] is told how long it waited for its turn, so a read the app gave up on meanwhile is not made. */
    fun run(operation: String = "", call: (waitedMs: Long) -> Unit) {
        val asked = System.nanoTime()
        val lane = if (operation == "groups.history") older else worker
        lane.execute { call(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - asked)) }
    }
}

/**
 * The process-wide open profile. The client holds an exclusive SQLite lock, so a recreated Activity (and its new
 * plugin instance) reuses this profile rather than racing the old one for the lock.
 */
internal object MousseGroupsHolder {
    val calls = MousseGroupsCalls()
    @Volatile var backend: MousseGroupsBackend? = null
    @Volatile var profileId = ""
    @Volatile var sessionId = ""
    private var tried = false

    /** Opens the enrolled profile once per process, if there is one. Runs in [calls]. */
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
        holder.calls.run { holder.open(context) }
    }

    @PluginMethod
    fun session(call: PluginCall) = holder.calls.run {
        call.resolve(JSObject().apply {
            put("sessionId", holder.sessionId)
            put("profileId", holder.profileId)
            put("channelsV1", holder.backend != null)
            put("manageV1", holder.backend != null)
            put("chatV1", holder.backend != null)
            put("audienceV1", holder.backend != null)
            put("permissionMethods", JSArray(holder.backend?.permissionMethods() ?: emptyList<String>()))
            // Group edits are not mapped yet; chatV1 gates sending on its own.
            put("writable", false)
        })
    }

    @PluginMethod
    fun request(call: PluginCall) {
        val operation = call.getString("method") ?: return call.reject("unsupported", "unsupported")
        val checked = MousseConsent.check(operation, (call.getObject("input") ?: JSObject()).toString())
        if (!checked.asks) return ask(call, operation, checked.inputJson)
        MousseConsent.ask(activity) { if (it) ask(call, operation, checked.inputJson) else call.reject("not_confirmed", "not_confirmed") }
    }

    private fun ask(call: PluginCall, operation: String, inputJson: String) {
        holder.calls.run(operation) { waitedMs ->
            val current = holder.backend
            if (current == null || call.getString("sessionId") != holder.sessionId) return@run call.reject("closed", "closed")
            try {
                call.resolve(JSObject(current.request(operation, inputJson, waitedMs)))
            } catch (failure: MousseGroupsFailure) {
                call.reject(failure.code, failure.code)
            } catch (_: Exception) {
                call.reject("unavailable", "unavailable")
            }
        }
    }
}
