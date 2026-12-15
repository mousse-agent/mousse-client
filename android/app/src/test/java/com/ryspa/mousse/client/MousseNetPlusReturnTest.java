package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** The Mousse Plus return link (`com.ryspa.mousse:/plus/return?code=…`) and what the page hears about it. */
public class MousseNetPlusReturnTest {
    @Test
    public void theReturnLinkGivesItsCode() {
        assertEquals("BCDF-GHJK", MousseNetEngineKt.plusReturnCode("com.ryspa.mousse:/plus/return?code=BCDF-GHJK"));
        assertEquals("bcdfghjk", MousseNetEngineKt.plusReturnCode(" COM.RYSPA.MOUSSE:/plus/return?code=bcdfghjk#x "));
        assertEquals("BCDFGHJK", MousseNetEngineKt.plusReturnCode("com.ryspa.mousse:/plus/return?state=1&code=BCDFGHJK"));
        assertEquals(MousseNetEngineKt.PLUS_RETURN_LINK + "?code=X", "com.ryspa.mousse:/plus/return?code=X");
    }

    @Test
    public void anyOtherLinkGivesNoCode() {
        String[] others = {
            null,
            "",
            "com.ryspa.mousse:/oauth/callback?code=BCDFGHJK",
            "com.ryspa.mousse://plus/return?code=BCDFGHJK",
            "com.ryspa.mousse:/plus/return/?code=BCDFGHJK",
            "com.ryspa.mousse:/plus/returnx?code=BCDFGHJK",
            "com.ryspa.mousse:/plus/return",
            "com.ryspa.mousse:/plus/return?code=",
            "com.ryspa.mousse:/plus/return?code=A&code=B",
            "com.ryspa.mousse:/plus/return?code=BCDFGHJKBCDFGHJKX",
            "mousse://thread/abc",
            "https://dash.mousse.work/plus/return?code=BCDFGHJK",
        };
        for (String other : others) {
            assertNull(other, MousseNetEngineKt.plusReturnCode(other));
        }
    }

    @Test
    public void thePageHearsWhyACodeWasNotTaken() {
        assertNull(MousseNetEngineKt.plusReturnError(null));
        assertEquals("code_rejected", MousseNetEngineKt.plusReturnError(new MousseNetFailure("code_rejected", "Plus did not accept that code")));
        assertEquals("local", MousseNetEngineKt.plusReturnError(new IllegalStateException("boom")));
    }

    @Test
    public void aReDeliveredReturnLinkIsHandedInOnce() {
        String link = "com.ryspa.mousse:/plus/return?code=ONCEONCE" + System.nanoTime();
        assertEquals(true, MousseNetEngine.INSTANCE.takeReturn(link));
        assertEquals(false, MousseNetEngine.INSTANCE.takeReturn(link));
        assertEquals(true, MousseNetEngine.INSTANCE.takeReturn(link + "2"));
    }
}
