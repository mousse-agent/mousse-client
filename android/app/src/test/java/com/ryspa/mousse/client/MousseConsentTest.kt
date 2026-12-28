package com.ryspa.mousse.client

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MousseConsentTest {
    @Test fun readsAndMessagesNeedNoPrompt() {
        for (method in listOf(null, "", "groups.send", "groups.private.send", "groups.roles.list", "groups.approvals.list")) assertFalse("$method", MousseConsent.needs(method))
    }

    /** The list the page knows and the one asked for here are the same: neither may gain a call alone. */
    @Test fun sameCallsAsThePage() {
        val contract = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "src/ui/groups/groupPermissions.ts") }.first { it.isFile }.readText()
        val listed = Regex("'(groups\\.[a-z.]+)'").findAll(contract.substringAfter("GROUP_CONSENT_METHODS").substringBefore("])")).map { it.groupValues[1] }.toSet()
        assertTrue(listed.isNotEmpty())
        val every = Regex("'(groups\\.[a-z.]+)'").findAll(contract).map { it.groupValues[1] }.toSet()
        assertEquals(listed, every.filter { MousseConsent.needs(it) }.toSet())
    }

    @Test fun withoutAScreenNothingIsConfirmed() {
        var answer: Boolean? = null
        MousseConsent.ask(null) { answer = it }
        assertEquals(false, answer)
    }
}
