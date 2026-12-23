package com.ryspa.mousse.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LanLookupsTest {
    private val asked = mutableListOf<String>()
    private val cancelled = mutableListOf<String>()
    private val answers = mutableMapOf<String, (LanLookup) -> Unit>()
    private val waiting = mutableListOf<() -> Unit>()
    private val found = mutableListOf<String>()

    private val lookups = LanLookups<String>(
        lookUp = { name, answer ->
            asked += name
            answers[name] = answer
            { cancelled += name }
        },
        found = { found += it },
        later = { _, task -> waiting += task },
    )

    private fun answer(name: String, vararg addresses: String) =
        answers.getValue(name)(LanLookup.Found(addresses.toList()))

    /** The name from before Mousse restarted is still offered, and looking it up never ends. */
    @Test
    fun anOldNameDoesNotHoldUpTheComputer() {
        lookups.add("old")
        lookups.add("now")
        assertEquals(listOf("old", "now"), asked)
        answer("now", "192.168.1.20:47100")
        assertEquals(listOf("192.168.1.20:47100"), found)
    }

    /** Older Android versions refuse a lookup while another one runs. */
    @Test
    fun aRefusedLookupIsAskedAgain() {
        lookups.add("now")
        answers.getValue("now")(LanLookup.Missed)
        assertTrue(found.isEmpty())
        waiting.removeAt(0)()
        assertEquals(listOf("now", "now"), asked)
        answer("now", "192.168.1.20:47100")
        assertEquals(listOf("192.168.1.20:47100"), found)
    }

    @Test
    fun theEndOfTheBrowseCancelsWhatStillRuns() {
        lookups.add("old")
        lookups.add("now")
        lookups.add("refused")
        answer("now", "192.168.1.20:47100")
        answers.getValue("refused")(LanLookup.Missed)
        lookups.stop()
        assertEquals(listOf("old"), cancelled)
        waiting.removeAt(0)()
        answer("old", "192.168.1.9:47100")
        lookups.add("late")
        assertEquals(listOf("old", "now", "refused"), asked)
        assertEquals(listOf("192.168.1.20:47100"), found)
    }

    @Test
    fun aCrowdedNetworkIsBounded() {
        repeat(40) { lookups.add("computer $it") }
        assertEquals(LanLookups.MAX, asked.size)
    }
}
