package com.ryspa.mousse.client

import org.junit.Assert.assertEquals
import org.junit.Test

class DefaultNetworkTest {
    @Test
    fun onlyAnotherNetworkIsAChange() {
        var changes = 0
        val network = DefaultNetwork { changes++ }
        network.now("wifi")
        network.now("wifi")
        assertEquals("the app's first network, named twice", 0, changes)
        network.now("vpn over the same wifi")
        assertEquals(1, changes)
        network.now("wifi")
        assertEquals("the VPN went off", 2, changes)
    }
}
