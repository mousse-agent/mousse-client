package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class MousseNetPluginTest {
    @Test
    public void aStartInPictureInPictureTellsTheEngineItIsInTheForeground() {
        assertEquals("onForeground", MousseNetPluginKt.startMethod(true));
    }

    @Test
    public void anOrdinaryStartLeavesItToTheResume() {
        assertNull(MousseNetPluginKt.startMethod(false));
    }
}
