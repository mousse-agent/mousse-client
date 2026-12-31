package com.ryspa.mousse.client

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class MousseAnswerTest {
    /** What the page gets for [reply]: the object as it came, or nothing. */
    private fun page(reply: String?): String {
        val said = mutableListOf<String>()
        object : PluginCall(null, "MousseGroups", "1", "request", JSObject()) {
            override fun resolve() { said.add("nothing") }
            override fun resolve(data: JSObject) { said.add(data.toString()) }
        }.answer(reply)
        return said.single()
    }

    @Test
    fun anObjectReachesThePageAsItCame() {
        assertEquals("""{"conversationId":"c1"}""", page("""{"conversationId":"c1"}"""))
        assertEquals("{}", page("{}"))
        // A field of it may be null, and stays one.
        assertEquals("""{"pending":null}""", page("""{"pending":null}"""))
    }

    @Test
    fun nullIsAnAnswerAndNoFailure() {
        assertEquals("nothing", page("null"))
        // As from a call that answers nothing at all.
        assertEquals("nothing", page(null))
    }

    @Test
    fun whatCannotBeReadIsNeverTakenForNull() {
        for (reply in listOf("", "nul", "[]", "\"null\"", "false", "{\"a\":")) assertThrows(reply, Exception::class.java) { page(reply) }
    }
}
