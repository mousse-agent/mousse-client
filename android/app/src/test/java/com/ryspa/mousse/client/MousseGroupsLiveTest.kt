package com.ryspa.mousse.client

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit.SECONDS
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MousseGroupsLiveTest {
    /** One activity's plugin: what its page heard. */
    private class Page : MousseGroupsEvents {
        val heard = mutableListOf<String>()
        override fun groupsChanged(json: String) {
            heard.add(json)
        }
    }

    /** The profile: what it was told, in order. */
    private class Profile(private val refuses: Exception? = null) : MousseGroupsBackend {
        val told = CopyOnWriteArrayList<String>()
        override fun request(operation: String, inputJson: String, waitedMs: Long) = "{}"
        override fun listen(events: MousseGroupsEvents) = Unit
        override fun watch(groupId: String, channelIds: List<String>, places: Map<String, String>) {
            refuses?.let { throw it }
            told.add("watch $groupId $channelIds" + if (places.isEmpty()) "" else " $places")
        }
        override fun unwatch(groupId: String) {
            told.add("unwatch $groupId")
        }
        override fun setForeground(open: Boolean) {
            told.add(if (open) "front" else "away")
        }
        override fun networkChanged() {
            told.add("network")
        }
        override fun shutdown() = Unit
    }

    private val live = MousseGroupsLive()
    private val answers = LinkedBlockingQueue<String>()

    private fun watch(
        page: Page, groupId: String? = "club", channels: List<String>? = listOf("design"), session: String? = "s1", places: Map<String, String> = emptyMap(),
    ): String {
        live.watch(page, session, groupId, channels, places) { answers.add(it ?: "ok") }
        return answers.poll(5, SECONDS) ?: "no answer"
    }

    private fun unwatch(page: Page, groupId: String? = "club", session: String? = "s1"): String {
        live.unwatch(page, session, groupId) { answers.add(it ?: "ok") }
        return answers.poll(5, SECONDS) ?: "no answer"
    }

    /** Everything asked for so far is done. */
    private fun settled(profile: Profile): List<String> {
        val done = CountDownLatch(1)
        live.unwatch(Page(), null, null) { done.countDown() }
        assertTrue(done.await(5, SECONDS))
        return profile.told.toList()
    }

    private fun open(vararg pages: Page, profile: Profile = Profile()): Profile {
        pages.forEach(live::arrived)
        live.opened(profile, "s1")
        settled(profile)
        profile.told.clear()
        return profile
    }

    @Test fun anOlderActivityThatGoesAwayLeavesTheNewerOneListening() {
        val slot = MousseGroupsEventSlot()
        val older = Page()
        val newer = Page()
        slot.take(older)
        slot.take(newer)
        slot.release(older)
        slot.groupsChanged("{}")
        assertEquals(listOf("{}"), newer.heard)
        slot.release(newer)
        slot.groupsChanged("{}")
        assertEquals(1, newer.heard.size)
        assertEquals(emptyList<String>(), older.heard)
    }

    @Test fun whatIsNoObjectNeverReachesThePage() {
        for (json in listOf("", "null", "[]", "\"x\"", "{\"groupId\":")) assertNull(json, groupsEvent(json))
        assertEquals("club", groupsEvent("""{"groupId":"club","reason":"coverage"}""")?.getString("groupId"))
    }

    @Test fun onlyNamedChannelsAreWatched() {
        assertEquals(listOf("a", "b"), groupsChannels(JSONArray("""["a","b"]""")))
        for (json in listOf("[]", """["a",""]""", """["a",1]""", """["a",null]""", """[["a"]]""")) assertNull(json, groupsChannels(JSONArray(json)))
        assertNull(groupsChannels(null))
    }

    @Test fun whatThePageKeepsIsWatchedFromItsPlace() {
        assertEquals(mapOf("a" to "p1", "b" to "", "c" to ""), groupsPlaces(JSONObject("""{"a":"p1","b":"","c":null}""")))
        assertEquals(emptyMap<String, String>(), groupsPlaces(null))
        val page = Page()
        val profile = open(page)
        assertEquals("ok", watch(page, places = mapOf("design" to "p1")))
        assertEquals(listOf("watch club [design] {design=p1}"), settled(profile))
    }

    @Test fun aWatchAndItsUnwatchKeepTheirOrder() {
        val page = Page()
        val profile = open(page)
        val expected = mutableListOf<String>()
        repeat(50) {
            live.watch(page, "s1", "g$it", listOf("c"), emptyMap()) {}
            live.unwatch(page, "s1", "g$it") {}
            expected += listOf("watch g$it [c]", "unwatch g$it")
        }
        assertEquals(expected, settled(profile))
    }

    @Test fun aStaleOrEarlySessionIsClosed() {
        val page = Page()
        live.arrived(page)
        assertEquals("closed", watch(page))
        assertEquals("closed", watch(page, session = ""))
        val profile = open(page)
        assertEquals("closed", watch(page, session = "s0"))
        assertEquals("closed", watch(page, session = null))
        assertEquals("ok", watch(page))
        assertEquals("closed", unwatch(page, session = "s0"))
        assertEquals(listOf("watch club [design]"), settled(profile))
    }

    @Test fun aWatchWithoutAGroupOrChannelsIsInvalid() {
        val page = Page()
        val profile = open(page)
        assertEquals("invalid_request", watch(page, channels = null))
        assertEquals("invalid_request", watch(page, channels = emptyList()))
        assertEquals("invalid_request", watch(page, groupId = null))
        assertEquals("invalid_request", unwatch(page, groupId = ""))
        assertEquals(emptyList<String>(), settled(profile))
    }

    @Test fun aRefusedWatchSaysWhyAndLeavesNothing() {
        for ((refusal, code) in listOf(MousseGroupsFailure("access_denied") to "access_denied", IllegalStateException("x") to "unavailable")) {
            val page = Page()
            val profile = open(page, profile = Profile(refusal))
            assertEquals(code, watch(page))
            live.left(page)
            assertEquals(emptyList<String>(), settled(profile))
        }
    }

    @Test fun whatHappenedBeforeTheProfileOpenedIsToldAfter() {
        val page = Page()
        val profile = Profile()
        live.arrived(page)
        live.front(page, true)
        live.networkChanged()
        live.opened(profile, "s1")
        assertEquals(listOf("front"), settled(profile))
    }

    @Test fun anAppThatLeftBeforeTheProfileOpenedIsAway() {
        val page = Page()
        val profile = Profile()
        live.arrived(page)
        live.front(page, true)
        live.front(page, false)
        live.opened(profile, "s1")
        assertEquals(listOf("away"), settled(profile))
    }

    @Test fun theAppIsInFrontWhileAnyActivityIs() {
        val older = Page()
        val newer = Page()
        val profile = open(older, newer)
        live.front(older, true)
        live.front(newer, true)
        live.front(older, false)
        live.left(older)
        live.networkChanged()
        assertEquals(listOf("front", "network"), settled(profile))
        live.left(newer)
        assertEquals(listOf("front", "network", "away"), settled(profile))
    }

    @Test fun anActivityThatGoesAwayEndsItsOwnWatchesOnly() {
        val older = Page()
        val newer = Page()
        val profile = open(older, newer)
        watch(older, "club")
        watch(older, "team")
        // The newer page takes this one over, from the start: it has to hear that the watch is up.
        watch(newer, "team")
        live.left(older)
        assertEquals("closed", watch(older, "late"))
        assertEquals("ok", unwatch(newer, "club"))
        assertEquals(listOf("watch club [design]", "watch team [design]", "unwatch team", "watch team [design]", "unwatch club"), settled(profile))
    }

    @Test fun aPageLoadedAnewStartsItsWatchesAgain() {
        val page = Page()
        val profile = open(page)
        watch(page)
        watch(page, channels = listOf("design", "news"))
        live.reloaded(page)
        watch(page)
        assertEquals(listOf("watch club [design]", "watch club [design, news]", "unwatch club", "watch club [design]"), settled(profile))
    }
}
