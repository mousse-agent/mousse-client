package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class LocalNetworkCheckTest {
    private static final SeenNetwork WIFI = new SeenNetwork(true, false);
    private static final SeenNetwork MOBILE = new SeenNetwork(false, false);
    /** A VPN whose app named no network below it, or only mobile data. */
    private static final SeenNetwork VPN = new SeenNetwork(false, true);

    private static LocalNetworkCheck check(SeenNetwork byDefault, boolean localBesideVpn) {
        return LocalNetworkCheckKt.localNetworkCheck(byDefault, () -> localBesideVpn);
    }

    @Test
    public void wifiOrWiredIsALocalNetwork() {
        assertEquals(LocalNetworkCheck.LOCAL, check(WIFI, false));
    }

    @Test
    public void mobileDataIsNotALocalNetwork() {
        // Also with Wi-Fi on: the app's connections go over mobile data then.
        assertEquals(LocalNetworkCheck.OTHER, check(MOBILE, true));
    }

    @Test
    public void aVpnCountsOnlyByTheWifiBesideIt() {
        assertEquals(LocalNetworkCheck.LOCAL, check(VPN, true));
        assertEquals(LocalNetworkCheck.OTHER, check(VPN, false));
    }

    @Test
    public void noVisibleNetworkIsNotKnownRatherThanOffWifi() {
        assertEquals(LocalNetworkCheck.UNKNOWN, check(null, true));
    }
}
