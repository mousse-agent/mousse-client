package com.ryspa.mousse.client

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A send with files and voice chat can both keep the engine in the foreground: it goes to the background after the last. */
class MousseNetHoldTest {
    private val calls = LinkedBlockingQueue<String>()
    private val engine = object : MousseNetBackend {
        override suspend fun call(method: String, options: JSONObject): String? {
            calls.add(method)
            return null
        }
    }

    private fun next(): String? = calls.poll(5, TimeUnit.SECONDS)

    /** Nothing more was sent: a marker sent now is the next to arrive. */
    private fun nothingBefore(marker: String) {
        MousseNetEngine.lifecycle(engine, marker)
        assertEquals(marker, next())
        assertNull(calls.poll())
    }

    @After
    fun letGo() {
        MousseNetEngine.holdForeground("upload", false)
        MousseNetEngine.holdForeground("voice", false)
        MousseNetEngine.lifecycle(engine, "onForeground")
    }

    @Test
    fun theAppGoesToTheBackgroundOnceTheLastHoldEnds() {
        MousseNetEngine.holdForeground("upload", true)
        MousseNetEngine.holdForeground("voice", true)
        MousseNetEngine.lifecycle(engine, "onBackground")
        MousseNetEngine.holdForeground("upload", false)
        assertNull(calls.poll(200, TimeUnit.MILLISECONDS))
        MousseNetEngine.holdForeground("voice", false)
        assertEquals("onBackground", next())
    }

    @Test
    fun aHoldThatBeginsJustAfterLeavingBringsTheEngineBackOnce() {
        MousseNetEngine.lifecycle(engine, "onBackground")
        assertEquals("onBackground", next())
        MousseNetEngine.holdForeground("voice", true)
        assertEquals("onForeground", next())
        MousseNetEngine.holdForeground("upload", true)
        MousseNetEngine.holdForeground("upload", true)
        MousseNetEngine.holdForeground("upload", false)
        assertNull(calls.poll(200, TimeUnit.MILLISECONDS))
        MousseNetEngine.holdForeground("voice", false)
        assertEquals("onBackground", next())
    }

    @Test
    fun comingBackWhileHeldSendsNoBackgroundAtTheEnd() {
        MousseNetEngine.holdForeground("voice", true)
        MousseNetEngine.lifecycle(engine, "onBackground")
        MousseNetEngine.lifecycle(engine, "onForeground")
        assertEquals("onForeground", next())
        MousseNetEngine.holdForeground("voice", false)
        nothingBefore("onForeground")
    }
}
