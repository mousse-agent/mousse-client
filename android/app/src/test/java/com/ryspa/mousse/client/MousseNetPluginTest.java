package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.lang.reflect.Method;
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

    /** The Plus calls src/net/engine/contract.ts expects, as plugin methods the bridge exposes. */
    @Test
    public void thePluginExposesThePlusCallsTheAppExpects() throws NoSuchMethodException {
        String[] calls = {"plusLinkStart", "plusLinkStatus", "plusLinkCancel", "plusUnlink", "plusAccount"};
        for (String name : calls) {
            Method method = MousseNetPlugin.class.getMethod(name, PluginCall.class);
            assertNotNull(name + " is a @PluginMethod", method.getAnnotation(PluginMethod.class));
        }
    }
}
