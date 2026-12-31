package com.ryspa.mousse.client

import android.content.Context
import android.net.ConnectivityManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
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
    /** [events] hears of every watched Group from now on. This and the calls below never wait for a running [request]. */
    fun listen(events: MousseGroupsEvents)
    /**
     * Watches these channels until [unwatch]; called again, it only changes them. [places]: the channels whose messages
     * the page keeps, each with the last place it has, empty for none. Throws [MousseGroupsFailure].
     */
    fun watch(groupId: String, channelIds: List<String>, places: Map<String, String>)
    fun unwatch(groupId: String)
    /** Whether the app is in front. Not, until told: a watch is up only while it is. */
    fun setForeground(open: Boolean)
    fun networkChanged()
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
 * The ID of a local profile, made once when the person first connects to a private server from this phone
 * (docs/phone-spaces.md, "Private server enrollment"). Only the ID is kept here: the client keeps the servers it trusts in
 * its own database. `profile.json`, where there is one, wins and is never touched.
 */
internal object MousseLocalProfile {
    const val NAME = "local-profile"

    /** Whether the bundled client can open a profile without a server. Its class is not known to this source set. */
    val opens: Boolean by lazy {
        try {
            Class.forName("uniffi.mousse_phone_net.PhoneSpacesProfile").getField("Companion").type.methods.any { it.name == "local" }
        } catch (_: Throwable) {
            false
        }
    }
    private val ID = Regex("[0-9a-f]{32}")

    sealed class Kept {
        object None : Kept()
        class Id(val hex: String) : Kept()
        /** There, but no ID that can be read. Never replaced: the Groups in its profile would be lost. */
        object Broken : Kept()
    }

    fun read(root: File): Kept {
        val file = File(root, NAME)
        if (!file.exists()) return Kept.None
        val text = try { file.readText() } catch (_: IOException) { return Kept.Broken }
        return if (file.isFile && ID.matches(text)) Kept.Id(text) else Kept.Broken
    }

    /**
     * The ID, made now if there is none. Written to a new file and moved in place, so a crash leaves none or a whole one.
     * Two calls at once make one. Throws [MousseGroupsFailure] `broken_profile` for a file that can't be read, and
     * `storage_unavailable` when nothing could be saved.
     */
    @Synchronized
    fun ensure(root: File, random: SecureRandom = SecureRandom()): String {
        when (val kept = read(root)) {
            is Kept.Id -> return kept.hex
            Kept.Broken -> throw MousseGroupsFailure("broken_profile")
            Kept.None -> Unit
        }
        if (!root.mkdirs() && !root.isDirectory) throw MousseGroupsFailure("storage_unavailable")
        narrow(root, "rwx------")
        val hex = ByteArray(16).also(random::nextBytes).joinToString("") { "%02x".format(it) }
        val temp = File.createTempFile(NAME, ".new", root)
        try {
            narrow(temp, "rw-------")
            FileOutputStream(temp).use { out ->
                out.write(hex.toByteArray(Charsets.US_ASCII))
                out.fd.sync()
            }
            Files.move(temp.toPath(), File(root, NAME).toPath(), StandardCopyOption.ATOMIC_MOVE)
        } catch (_: IOException) {
            throw MousseGroupsFailure("storage_unavailable")
        } finally {
            temp.delete()
        }
        return hex
    }

    private fun narrow(file: File, mode: String) {
        try {
            Files.setPosixFilePermissions(file.toPath(), PosixFilePermissions.fromString(mode))
        } catch (_: UnsupportedOperationException) {
            // Not a POSIX file system (a unit test on Windows): nothing more to narrow.
        }
    }
}

/**
 * Threads for calls into the Groups client. It goes deep: joining a Group overflowed the 1 MB that Android gives a thread
 * of its own, which ends the app. 8 MB is what a program's main thread has. Only what is used of it takes memory.
 */
internal object MousseGroupsThreads : ThreadFactory {
    private const val STACK_BYTES = 8L * 1024 * 1024

    override fun newThread(work: Runnable) = Thread(null, work, "mousse-groups", STACK_BYTES)
}

/**
 * Runs each call of the profile off the main thread, one after the other. Only older pages (`groups.history`) and
 * pictures of people (`groups.picture.read`) run beside them, as they may take long and nobody waits for them: the
 * profile itself lets every other call go first.
 */
internal class MousseGroupsCalls {
    // PhoneSpacesProfile wants one caller at a time but for [BESIDE], outside any Tokio runtime.
    private val worker = Executors.newSingleThreadExecutor(MousseGroupsThreads)
    private val beside = Executors.newCachedThreadPool(MousseGroupsThreads)

    /** [call] is told how long it waited for its turn, so a read the app gave up on meanwhile is not made. */
    fun run(operation: String = "", call: (waitedMs: Long) -> Unit) {
        val asked = System.nanoTime()
        val lane = if (operation in BESIDE) beside else worker
        lane.execute { call(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - asked)) }
    }

    private companion object {
        val BESIDE = setOf("groups.history", "groups.picture.read")
    }
}

/**
 * The process-wide open profile. The client holds an exclusive SQLite lock, so a recreated Activity (and its new
 * plugin instance) reuses this profile rather than racing the old one for the lock.
 */
internal object MousseGroupsHolder {
    val calls = MousseGroupsCalls()
    val live = MousseGroupsLive()
    @Volatile var backend: MousseGroupsBackend? = null
    @Volatile var profileId = ""
    @Volatile var sessionId = ""
    private var tried = false

    /** Opens the enrolled profile once per process, if there is one, or else a local one made before. Runs in [calls]. */
    fun open(context: Context) {
        if (tried) return
        tried = true
        val file = MousseGroupsStore.profile(context)
        if (!file.isFile) {
            val kept = MousseLocalProfile.read(MousseGroupsStore.root(context))
            if (kept is MousseLocalProfile.Kept.Id) try { use(openLocal(context, kept.hex), kept.hex) } catch (_: MousseGroupsFailure) {}
            return
        }
        val opened = try {
            val json = file.readText()
            val type = Class.forName("com.ryspa.mousse.client.MousseGroupsUniffiBackend")
            type.getConstructor(Context::class.java, String::class.java)
                .newInstance(context.applicationContext, json) as MousseGroupsBackend
        } catch (_: Throwable) {
            null
        }
        backend = opened
        if (opened != null) {
            profileId = org.json.JSONObject(file.readText()).getString("profileId")
            sessionId = UUID.randomUUID().toString()
            opened.listen(live.events)
            live.opened(opened, sessionId)
        }
    }

    /**
     * The person connects to a private server from this phone. Whatever profile is open stays. Without one, a local
     * profile is made once and opened. True when the session changed. Runs in [calls]. Throws [MousseGroupsFailure]:
     * `broken_profile` for a kept profile that can't be read, `storage_unavailable` when nothing could be saved,
     * `unavailable` while the client can't open a local profile.
     */
    fun local(context: Context): Boolean {
        open(context)
        return prepare(MousseGroupsStore.root(context), MousseGroupsStore.profile(context).exists()) { openLocal(context, it) }
    }

    /**
     * [local] without Android: [root] is the private folder, [enrolled] whether `profile.json` is there, [opens] opens the
     * client for an ID or throws [MousseGroupsFailure]. A client that doesn't open leaves no session, and the ID stays for
     * the next try: never a new one.
     */
    fun prepare(root: File, enrolled: Boolean, opens: (String) -> MousseGroupsBackend): Boolean {
        if (backend != null) return false
        // Enrolled, but it didn't open: never put another in its place.
        if (enrolled) throw MousseGroupsFailure("broken_profile")
        val hex = MousseLocalProfile.ensure(root)
        use(opens(hex), hex)
        return true
    }

    /** For tests: as after a restart, with no profile open. */
    internal fun forget() {
        backend?.shutdown()
        backend = null
        profileId = ""
        sessionId = ""
        tried = false
    }

    private fun openLocal(context: Context, hex: String): MousseGroupsBackend =
        try {
            val type = Class.forName("com.ryspa.mousse.client.MousseGroupsUniffiBackend")
            type.getConstructor(Context::class.java, String::class.java, java.lang.Boolean.TYPE)
                .newInstance(context.applicationContext, hex, true) as MousseGroupsBackend
        } catch (failure: java.lang.reflect.InvocationTargetException) {
            throw (failure.cause as? MousseGroupsFailure) ?: MousseGroupsFailure("unavailable")
        } catch (_: Throwable) {
            throw MousseGroupsFailure("unavailable")
        }

    private fun use(opened: MousseGroupsBackend, hex: String) {
        backend = opened
        profileId = hex
        sessionId = UUID.randomUUID().toString()
        opened.listen(live.events)
        live.opened(opened, sessionId)
    }
}

/** The phone-local Groups capability (`PhoneGroups` in `src/ui/groups/native.ts`). Never reached through a computer. */
@CapacitorPlugin(name = "MousseGroups")
class MousseGroupsPlugin : Plugin() {
    private val holder = MousseGroupsHolder
    private val live = holder.live

    /** This activity's page as the listener; destroying this activity releases only this one. */
    private val page = MousseGroupsEvents { json ->
        groupsEvent(json)?.let { notifyListeners("groups.changed", it, false) }
    }
    private val network = DefaultNetwork { live.networkChanged() }

    override fun load() {
        live.arrived(page)
        val context = context.applicationContext
        holder.calls.run { holder.open(context) }
        context.getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(network)
    }

    // In front and away as MousseNetPlugin tells the engine: in picture-in-picture the page is still on screen.
    override fun handleOnStart() {
        if (activity?.isInPictureInPictureMode == true) live.front(page, true)
    }

    override fun handleOnResume() {
        live.front(page, true)
    }

    override fun handleOnPause() {
        if (activity?.isInPictureInPictureMode != true) live.front(page, false)
    }

    override fun handleOnStop() {
        live.front(page, false)
    }

    /** Capacitor calls this on each page load. */
    override fun removeAllListeners() {
        super.removeAllListeners()
        live.reloaded(page)
    }

    override fun handleOnDestroy() {
        live.left(page)
        context.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(network)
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
            put("watchV1", holder.backend != null)
            // No session yet, and `prepare` can make one.
            put("prepareV1", holder.backend == null && MousseLocalProfile.opens)
            put("permissionMethods", JSArray(holder.backend?.permissionMethods() ?: emptyList<String>()))
            // Group edits are not mapped yet; chatV1 gates sending on its own.
            put("writable", false)
        })
    }

    /**
     * Asked only when the person opens a link to a private server or sets one up, never at start. Answers `{}` once a
     * private session exists; the page hears `sessionChanged` once, when a profile was opened by it. Asked again, it
     * changes nothing.
     */
    @PluginMethod
    fun prepare(call: PluginCall) {
        val context = context.applicationContext
        holder.calls.run {
            val changed = try {
                holder.local(context)
            } catch (failure: MousseGroupsFailure) {
                return@run call.reject(failure.code, failure.code)
            }
            if (changed) notifyListeners("sessionChanged", JSObject())
            call.resolve(JSObject())
        }
    }

    @PluginMethod
    fun request(call: PluginCall) {
        val operation = call.getString("method") ?: return call.reject("unsupported", "unsupported")
        val checked = MousseConsent.check(operation, (call.getObject("input") ?: JSObject()).toString())
        if (!checked.asks) return ask(call, operation, checked.inputJson)
        MousseConsent.ask(activity) { if (it) ask(call, operation, checked.inputJson) else call.reject("not_confirmed", "not_confirmed") }
    }

    @PluginMethod
    fun watch(call: PluginCall) = live.watch(
        page, call.getString("sessionId"), call.getString("groupId"), groupsChannels(call.getArray("channelIds")), groupsPlaces(call.getObject("places")),
    ) { settle(call, it) }

    @PluginMethod
    fun unwatch(call: PluginCall) = live.unwatch(page, call.getString("sessionId"), call.getString("groupId")) { settle(call, it) }

    private fun settle(call: PluginCall, failed: String?) {
        if (failed == null) call.resolve() else call.reject(failed, failed)
    }

    private fun ask(call: PluginCall, operation: String, inputJson: String) {
        holder.calls.run(operation) { waitedMs ->
            val current = holder.backend
            if (current == null || call.getString("sessionId") != holder.sessionId) return@run call.reject("closed", "closed")
            try {
                call.answer(current.request(operation, inputJson, waitedMs))
            } catch (failure: MousseGroupsFailure) {
                call.reject(failure.code, failure.code)
            } catch (_: Exception) {
                call.reject("unavailable", "unavailable")
            }
        }
    }
}
