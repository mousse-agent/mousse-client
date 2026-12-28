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
}
