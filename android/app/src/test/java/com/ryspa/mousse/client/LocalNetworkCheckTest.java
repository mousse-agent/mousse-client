package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class LocalNetworkCheckTest {
    @Test
    public void wifiOrWiredIsALocalNetwork() {
        assertEquals(LocalNetworkCheck.LOCAL, LocalNetworkCheckKt.localNetworkCheck(true));
    }

    @Test
    public void mobileDataIsNotALocalNetwork() {
        assertEquals(LocalNetworkCheck.OTHER, LocalNetworkCheckKt.localNetworkCheck(false));
    }

    @Test
    public void noVisibleNetworkIsNotKnownRatherThanOffWifi() {
        assertEquals(LocalNetworkCheck.UNKNOWN, LocalNetworkCheckKt.localNetworkCheck(null));
    }
}
