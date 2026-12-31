package com.ryspa.mousse.client

import com.getcapacitor.JSObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONException

/** What a live watch tells of a Group, as JSON (`GroupsEvents` of the Rust library). */
internal fun interface MousseGroupsEvents {
    fun groupsChanged(json: String)
}

/** Forwards to the plugin of the newest activity, as [MousseNetEventSlot] does: an older one that goes away leaves it be. */
internal class MousseGroupsEventSlot : MousseGroupsEvents {
    private val listener = AtomicReference<MousseGroupsEvents?>()

    fun take(events: MousseGroupsEvents) = listener.set(events)

    fun release(events: MousseGroupsEvents) {
        listener.compareAndSet(events, null)
    }

    override fun groupsChanged(json: String) {
        listener.get()?.groupsChanged(json)
    }
}

/** What the page is told, or null for what is no JSON object. */
internal fun groupsEvent(json: String): JSObject? = try {
    JSObject(json)
} catch (_: JSONException) {
    null
}

/** The channels to watch, or null unless each is named. */
internal fun groupsChannels(given: JSONArray?): List<String>? {
    val ids = (0 until (given?.length() ?: 0)).map { given?.opt(it) as? String }
    return ids.filterNotNull().filter { it.isNotEmpty() }.takeIf { it.isNotEmpty() && it.size == ids.size }
}

/** The channels whose messages the page keeps, each with the last place it has: empty where it has none. */
internal fun groupsPlaces(given: JSONObject?): Map<String, String> =
    given?.keys()?.asSequence()?.associateWith { given.opt(it) as? String ?: "" }.orEmpty()

/**
 * The live side of the open profile: its watches, and what they go by (the app in front, the network). None of it waits
 * for a running request, so it has a queue of its own. There a watch and its unwatch keep their order, and what came
 * before the profile was open is told right after. Each plugin is known by the [MousseGroupsEvents] it listens with.
 */
internal class MousseGroupsLive {
    val events = MousseGroupsEventSlot()
    private val lane = Executors.newSingleThreadExecutor(MousseGroupsThreads)

    // Only read and written on [lane].
    private var backend: MousseGroupsBackend? = null
    private var sessionId = ""
    private val pages = mutableSetOf<MousseGroupsEvents>()
    private val inFront = mutableSetOf<MousseGroupsEvents>()
    private val watched = mutableMapOf<String, MousseGroupsEvents>()

    fun opened(backend: MousseGroupsBackend, sessionId: String) = lane.execute {
        this.backend = backend
        this.sessionId = sessionId
        tell { it.setForeground(inFront.isNotEmpty()) }
    }

    fun arrived(page: MousseGroupsEvents) {
        events.take(page)
        lane.execute { pages.add(page) }
    }

    /** The plugin goes away, and its watches with it. */
    fun left(page: MousseGroupsEvents) {
        events.release(page)
        lane.execute {
            pages.remove(page)
            show(page, false)
            end(page)
        }
    }

    /** The page was loaded anew: nobody listens to what the last one watched. */
    fun reloaded(page: MousseGroupsEvents) = lane.execute { end(page) }

    /** The app is in front while any of its activities is: an older one may go after a newer one came. */
    fun front(page: MousseGroupsEvents, front: Boolean) = lane.execute { show(page, front) }

    fun networkChanged() = lane.execute { tell { it.networkChanged() } }

    /** [done] gets null, or why not. */
    fun watch(
        page: MousseGroupsEvents, sessionId: String?, groupId: String?, channelIds: List<String>?, places: Map<String, String>, done: (String?) -> Unit,
    ) = ask(page, sessionId, done) { open ->
        if (groupId.isNullOrEmpty() || channelIds.isNullOrEmpty()) throw MousseGroupsFailure("invalid_request")
        // A watch that goes on does not say again that it is up, and a new page has to hear it.
        val other = watched[groupId]
        if (other != null && other !== page) {
            watched.remove(groupId)
            open.unwatch(groupId)
        }
        open.watch(groupId, channelIds, places)
        watched[groupId] = page
    }

    fun unwatch(page: MousseGroupsEvents, sessionId: String?, groupId: String?, done: (String?) -> Unit) =
        ask(page, sessionId, done) { open ->
            if (groupId.isNullOrEmpty()) throw MousseGroupsFailure("invalid_request")
            if (watched[groupId] === page) {
                watched.remove(groupId)
                open.unwatch(groupId)
            }
        }

    private fun ask(page: MousseGroupsEvents, session: String?, done: (String?) -> Unit, call: (MousseGroupsBackend) -> Unit) = lane.execute {
        val open = backend
        done(
            try {
                if (open == null || session != sessionId || page !in pages) throw MousseGroupsFailure("closed")
                call(open)
                null
            } catch (failure: MousseGroupsFailure) {
                failure.code
            } catch (_: Exception) {
                "unavailable"
            },
        )
    }

    private fun show(page: MousseGroupsEvents, front: Boolean) {
        val before = inFront.isNotEmpty()
        if (front && page in pages) inFront.add(page) else inFront.remove(page)
        val now = inFront.isNotEmpty()
        if (now != before) tell { it.setForeground(now) }
    }

    private fun end(page: MousseGroupsEvents) {
        for (groupId in watched.filterValues { it === page }.keys) {
            watched.remove(groupId)
            tell { it.unwatch(groupId) }
        }
    }

    private fun tell(what: (MousseGroupsBackend) -> Unit) {
        try {
            backend?.let(what)
        } catch (_: Exception) {
            // Nobody waits for it, and the queue goes on.
        }
    }
}
