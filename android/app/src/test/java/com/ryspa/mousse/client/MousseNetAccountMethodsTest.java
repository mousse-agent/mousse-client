package com.ryspa.mousse.client;

import static org.junit.Assert.assertNotNull;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.lang.reflect.Method;
import org.junit.Test;

/** The account-computer calls the web side makes (contract.ts) are plugin methods the bridge exposes. */
public class MousseNetAccountMethodsTest {
    @Test
    public void theAccountComputerCallsArePluginMethods() throws NoSuchMethodException {
        for (String name : new String[] {"accountConnect", "accountDisconnect", "accountShortId", "accountDevices", "accountRefresh", "accountRole"}) {
            Method method = MousseNetPlugin.class.getMethod(name, PluginCall.class);
            assertNotNull(name, method.getAnnotation(PluginMethod.class));
        }
    }
}
