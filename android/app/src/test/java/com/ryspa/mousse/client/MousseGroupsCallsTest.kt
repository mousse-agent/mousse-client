package com.ryspa.mousse.client

import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit.SECONDS
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MousseGroupsCallsTest {
    private val calls = MousseGroupsCalls()
    private val done = LinkedBlockingQueue<String>()

    @Test
    fun olderPagesThatGetNoAnswerHoldNothingBack() {
        val answer = CountDownLatch(1)
        val asked = CountDownLatch(1)
        calls.run("groups.history") {
            asked.countDown()
            answer.await()
            done.add("first pages")
        }
        assertTrue(asked.await(5, SECONDS))
        calls.run("groups.open") { done.add("chat") }
        assertEquals("chat", done.poll(5, SECONDS))
        // Nor the newer read of older pages, which ends the first one in the profile.
        calls.run("groups.history") { done.add("newer pages") }
        assertEquals("newer pages", done.poll(5, SECONDS))
        answer.countDown()
        assertEquals("first pages", done.poll(5, SECONDS))
    }

    @Test
    fun aPictureThatIsStillReadHoldsNothingBack() {
        val answer = CountDownLatch(1)
        calls.run("groups.picture.read") {
            answer.await()
            done.add("picture")
        }
        calls.run("groups.send") { done.add("send") }
        assertEquals("send", done.poll(5, SECONDS))
        answer.countDown()
        assertEquals("picture", done.poll(5, SECONDS))
    }

    @Test
    fun everythingElseRunsOneAfterTheOtherAndIsToldHowLongItWaited() {
        val answer = CountDownLatch(1)
        val waits = LinkedBlockingQueue<Long>()
        calls.run("groups.open") {
            answer.await()
            waits.add(it)
            done.add("chat")
        }
        calls.run("groups.send") {
            waits.add(it)
            done.add("send")
        }
        calls.run { done.add("session") }
        Thread.sleep(200)
        assertTrue("the send went before the chat was read", done.isEmpty())
        answer.countDown()
        assertEquals(listOf("chat", "send", "session"), List(3) { done.poll(5, SECONDS) })
        assertTrue(waits.poll()!! < 150)
        assertTrue(waits.poll()!! >= 150)
    }

    private fun deep(left: Int): Int = if (left == 0) 0 else 1 + deep(left - 1)

    /** As deep as the Groups client goes when it joins a Group: more than a thread has by default. */
    @Test
    fun aCallMayGoDeep() {
        for (operation in listOf("groups.join", "groups.history")) {
            val reached = LinkedBlockingQueue<Any>()
            calls.run(operation) { reached.add(try { deep(40_000) } catch (error: StackOverflowError) { "overflow" }) }
            assertEquals(operation, 40_000 as Any, reached.poll(10, SECONDS))
        }
    }
}
