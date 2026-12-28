package com.ryspa.mousse.client

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MousseConsentTest {
    private fun source(path: String) =
        generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, path) }.first { it.isFile }.readText()

    private fun asks(method: String?, input: String = "{}") = MousseConsent.check(method, input).asks

    @Test fun readsAndMessagesNeedNoPrompt() {
        for (method in listOf(null, "", "groups.send", "groups.private.send", "groups.roles.list", "groups.approvals.list")) assertFalse("$method", asks(method))
    }

    /** The list the page knows and the one asked for here are the same but for an end: neither may gain a call alone. */
    @Test fun sameCallsAsThePage() {
        val contract = source("src/ui/groups/groupPermissions.ts")
        val listed = Regex("'(groups\\.[A-Za-z.]+)'").findAll(contract.substringAfter("GROUP_CONSENT_METHODS").substringBefore("])")).map { it.groupValues[1] }.toSet()
        assertTrue(listed.isNotEmpty())
        val every = Regex("'(groups\\.[A-Za-z.]+)'").findAll(contract).map { it.groupValues[1] }.toSet()
        assertEquals(listed - "groups.approvals.end", every.filter { asks(it) }.toSet())
    }

    /** The cases `tests/consentMethods.test.ts` puts to the page. */
    @Test fun sameAnswersAsThePage() {
        val cases = JSONArray(source("tests/fixtures/consentCases.json"))
        assertTrue(cases.length() > 0)
        for (at in 0 until cases.length()) {
            val case = cases.getJSONObject(at)
            val method = case.getString("method")
            val input = case.getString("input")
            assertEquals("$method $input", case.getBoolean("asks"), asks(method, input))
        }
    }

    @Test fun sendsTheInputItDecidedOn() {
        val no = JSONObject(MousseConsent.check("groups.approvals.decide", """{"requestId":"r1","decision":"reject"}""").inputJson)
        assertEquals("reject", no.getString("decision"))
        assertEquals("r1", no.getString("requestId"))
        for (input in listOf("""{"decision":"allow"}""", "", "[]")) assertEquals(input, MousseConsent.check("groups.approvals.decide", input).inputJson)
        val message = """{ "body": "Hi" }"""
        assertEquals(message, MousseConsent.check("groups.send", message).inputJson)
    }

    @Test fun withoutAScreenNothingIsConfirmed() {
        var answer: Boolean? = null
        MousseConsent.ask(null) { answer = it }
        assertEquals(false, answer)
    }

    // A field named twice can be read two ways, here, on Android, or in the client: never a plain no.
    @Test fun aFieldNamedTwiceIsAlwaysAsked() {
        for (input in listOf(
            """{"decision":"reject","decision":"once"}""", """{"decision":"allow","decision":"reject"}""",
            """{"decision":"reject","decision":"reject"}""", """{"decision":"reject","\u0064ecision":"allow"}""",
            """{"requestId":"r1","yes":false,"yes":true}""", """{"yes":false,"x":{"a":1,"a":2}}""",
        )) {
            val method = if (input.contains("decision")) "groups.approvals.decide" else "groups.requests.confirm"
            val checked = MousseConsent.check(method, input)
            assertTrue(input, checked.asks)
            assertEquals(input, checked.inputJson)
        }
    }

    @Test fun findsNamesTwiceOnlyInTheSameObject() {
        assertFalse(MousseConsent.namedTwice("""{"a":{"b":1},"c":{"b":2},"d":[{"b":3},{"b":4}],"e":"a:","f":"\"a\":"}"""))
        assertTrue(MousseConsent.namedTwice("""{"a":1, "a" :2}"""))
        assertTrue(MousseConsent.namedTwice("""[{"a":1,"b":{"c":1,"c":2}}]"""))
        assertTrue(MousseConsent.namedTwice("""{"a\u":1}"""))
    }

    // What was checked is what goes: read again, it says the same, and names nothing twice.
    @Test fun aPlainNoGoesAsItWasRead() {
        for ((method, input) in listOf(
            "groups.approvals.decide" to """{"requestId":"r1","opId":"o1","decision":"reject"}""",
            "groups.requests.confirm" to """{"requestId":"r1","yes":false}""",
            "groups.rights.agree" to """{"botId":"b1","yes":false}""",
        )) {
            val checked = MousseConsent.check(method, input)
            assertFalse(input, checked.asks)
            assertFalse(MousseConsent.namedTwice(checked.inputJson))
            val sent = JSONObject(checked.inputJson)
            if (method == "groups.approvals.decide") assertEquals("reject", sent.get("decision")) else assertEquals(false, sent.get("yes"))
            assertEquals(JSONObject(input).keySet(), sent.keySet())
        }
    }

    private class Prompts {
        val shown = mutableListOf<String>()
        val ends = mutableListOf<(Boolean) -> Unit>()
        val turns = ConsentTurns<String> { target, end -> shown += target; ends += end }
    }

    @Test fun aSecondRequestWaitsItsTurnAndNobodysYesCountsForAnother() {
        val prompts = Prompts()
        val answers = mutableListOf<Pair<String, Boolean>>()
        prompts.turns.ask("first") { answers += "first" to it }
        prompts.turns.ask("second") { answers += "second" to it }
        assertEquals(listOf("first"), prompts.shown)
        prompts.ends[0](true)
        // The first's yes, said again or late, counts for nobody.
        prompts.ends[0](true)
        assertEquals(listOf("first" to true), answers)
        assertEquals(listOf("first", "second"), prompts.shown)
        prompts.ends[1](false)
        prompts.ends[1](true)
        assertEquals(listOf("first" to true, "second" to false), answers)
    }

    @Test fun aPromptThatEndsAtOnceOrFailsStillLetsTheNextOneAsk() {
        val answers = mutableListOf<Boolean>()
        var calls = 0
        val turns = ConsentTurns<String> { target, end ->
            calls++
            when (target) {
                "no lock" -> end(true)
                "broken" -> throw IllegalStateException()
                "cancelled" -> { end(false); end(true) }
            }
        }
        for (target in listOf("no lock", "broken", "cancelled", "no lock")) turns.ask(target) { answers += it }
        assertEquals(4, calls)
        assertEquals(listOf(true, false, false, true), answers)
    }

    @Test fun anActivityMadeAnewWhileItsPromptIsOpenEndsItWithANo() {
        // As the prompt does it: the old activity's end says no once, its prompt's late answer counts for nothing.
        val prompts = Prompts()
        val answers = mutableListOf<Boolean>()
        prompts.turns.ask("old activity") { answers += it }
        prompts.turns.ask("new activity") { answers += it }
        prompts.ends[0](false)
        prompts.ends[0](true)
        assertEquals(listOf(false), answers)
        assertEquals(listOf("old activity", "new activity"), prompts.shown)
        prompts.ends[1](true)
        assertEquals(listOf(false, true), answers)
    }
}
