package com.ryspa.mousse.client

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class MousseLocalProfileTest {
    private fun root() = Files.createTempDirectory("mousse-groups").toFile().also { it.deleteOnExit() }
    private fun kept(root: File) = File(root, MousseLocalProfile.NAME)

    @Test fun makesOneIdOnceAndKeepsIt() {
        val root = File(root(), "mousse-groups")
        val first = MousseLocalProfile.ensure(root)
        assertTrue(first, Regex("[0-9a-f]{32}").matches(first))
        assertEquals(first, MousseLocalProfile.ensure(root))
        assertEquals(first, kept(root).readText())
        // Only the ID: no half-written file is left beside it.
        assertEquals(listOf(MousseLocalProfile.NAME), root.list()!!.toList())
    }

    @Test fun twoCallsAtOnceMakeOne() {
        val root = root()
        val pool = Executors.newFixedThreadPool(8)
        val start = CountDownLatch(1)
        val ids = (1..8).map { pool.submit<String> { start.await(); MousseLocalProfile.ensure(root) } }
        start.countDown()
        assertEquals(1, ids.map { it.get(5, TimeUnit.SECONDS) }.toSet().size)
        pool.shutdown()
    }

    @Test fun aBrokenOneIsNeverReplaced() {
        for (text in listOf("", "zz", "0123456789abcdef0123456789abcde", "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef0123456789abcdef\n")) {
            val root = root()
            kept(root).writeText(text)
            assertTrue(MousseLocalProfile.read(root) is MousseLocalProfile.Kept.Broken)
            try {
                MousseLocalProfile.ensure(root)
                fail(text)
            } catch (failure: MousseGroupsFailure) {
                assertEquals("broken_profile", failure.code)
            }
            assertEquals(text, kept(root).readText())
        }
    }

    @Test fun nothingSavedSaysSo() {
        val root = File(root(), "mousse-groups").also { it.writeText("a file where the folder goes") }
        try {
            MousseLocalProfile.ensure(root)
            fail()
        } catch (failure: MousseGroupsFailure) {
            assertEquals("storage_unavailable", failure.code)
        }
        assertEquals("a file where the folder goes", root.readText())
    }

    @Test fun aFolderInItsPlaceIsBrokenToo() {
        val root = root()
        assertTrue(kept(root).mkdirs())
        assertTrue(MousseLocalProfile.read(root) is MousseLocalProfile.Kept.Broken)
    }

    @Test fun whatACrashLeftBehindIsNoProfile() {
        val root = root()
        File(root, "${MousseLocalProfile.NAME}123.new").writeText("0123456789abcdef")
        assertTrue(MousseLocalProfile.read(root) is MousseLocalProfile.Kept.None)
        val id = MousseLocalProfile.ensure(root)
        assertEquals(id, (MousseLocalProfile.read(root) as MousseLocalProfile.Kept.Id).hex)
    }
}
