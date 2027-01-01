package com.ryspa.mousse.client

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** `prepare` of the plugin, without Android or the Rust library: the holder's step, run in the profile's own lane. */
class MousseGroupsPrepareTest {
    private val holder = MousseGroupsHolder

    @After fun forget() = holder.forget()

    private fun root(): File = Files.createTempDirectory("mousse-groups").toFile()
    private fun kept(root: File) = File(root, MousseLocalProfile.NAME)

    private class Client : MousseGroupsBackend {
        override fun request(operation: String, inputJson: String, waitedMs: Long) = "{}"
        override fun listen(events: MousseGroupsEvents) {}
        override fun watch(groupId: String, channelIds: List<String>, places: Map<String, String>) {}
        override fun unwatch(groupId: String) {}
        override fun setForeground(open: Boolean) {}
        override fun networkChanged() {}
        override fun shutdown() {}
    }

    /** As the plugin does it: true is when it tells `sessionChanged`. */
    private fun prepare(root: File, enrolled: Boolean = false, opens: (String) -> MousseGroupsBackend): CompletableFuture<Result<Boolean>> {
        val done = CompletableFuture<Result<Boolean>>()
        holder.calls.run { done.complete(runCatching { holder.prepare(root, enrolled, opens) }) }
        return done
    }

    private fun code(result: Result<Boolean>) = (result.exceptionOrNull() as MousseGroupsFailure).code

    @Test fun twoCallsMakeOneSessionAndTellItOnce() {
        val root = root()
        val opened = AtomicInteger()
        val start = CountDownLatch(1)
        val calls = (1..2).map { CompletableFuture.supplyAsync { start.await(); prepare(root) { opened.incrementAndGet(); Client() }.get(5, TimeUnit.SECONDS) } }
        start.countDown()
        val told = calls.map { it.get(5, TimeUnit.SECONDS).getOrThrow() }
        assertEquals(listOf(false, true), told.sorted())
        assertEquals(1, opened.get())
        assertNotEquals("", holder.sessionId)
        assertEquals(kept(root).readText(), holder.profileId)
        // Asked again, it changes nothing.
        val session = holder.sessionId
        assertEquals(false, prepare(root) { opened.incrementAndGet(); Client() }.get(5, TimeUnit.SECONDS).getOrThrow())
        assertEquals(session, holder.sessionId)
        assertEquals(1, opened.get())
    }

    @Test fun aDamagedFileIsBrokenProfileAndStaysAsItIs() {
        val root = root()
        kept(root).writeText("not an id")
        val result = prepare(root) { throw AssertionError("never opened") }.get(5, TimeUnit.SECONDS)
        assertEquals("broken_profile", code(result))
        assertNull(holder.backend)
        assertEquals("", holder.sessionId)
        assertEquals("not an id", kept(root).readText())
    }

    @Test fun anEnrolledProfileThatDidNotOpenIsNeverReplaced() {
        val root = root()
        val result = prepare(root, enrolled = true) { throw AssertionError("never opened") }.get(5, TimeUnit.SECONDS)
        assertEquals("broken_profile", code(result))
        assertTrue(!kept(root).exists())
        assertNull(holder.backend)
    }

    @Test fun aClientThatRefusesLeavesNoSessionAndTheSameIdIsTriedAgain() {
        val root = root()
        val asked = mutableListOf<String>()
        val refused = prepare(root) { asked += it; throw MousseGroupsFailure("unavailable") }.get(5, TimeUnit.SECONDS)
        assertEquals("unavailable", code(refused))
        assertNull(holder.backend)
        assertEquals("", holder.sessionId)
        assertEquals("", holder.profileId)
        assertEquals(true, prepare(root) { asked += it; Client() }.get(5, TimeUnit.SECONDS).getOrThrow())
        // Never a new ID.
        assertEquals(1, asked.toSet().size)
        assertEquals(asked.first(), kept(root).readText())
        assertEquals(asked.first(), holder.profileId)
    }
}
