package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import java.lang.reflect.Method;
import org.junit.Test;

/** The account-computer and Mousse ID profile calls the web side makes (contract.ts) are plugin methods the bridge exposes. */
public class MousseNetAccountMethodsTest {
    @Test
    public void theAccountComputerCallsArePluginMethods() throws NoSuchMethodException {
        for (String name : new String[] {"accountConnect", "accountDisconnect", "accountShortId", "accountDevices", "accountRefresh"}) {
            Method method = MousseNetPlugin.class.getMethod(name, PluginCall.class);
            assertNotNull(name, method.getAnnotation(PluginMethod.class));
        }
    }

    @Test
    public void theMousseIdProfileCallsArePluginMethods() throws NoSuchMethodException {
        for (String name : new String[] {"plusProfile", "plusSetProfile", "plusUploadAvatar", "plusAvatarDefaults", "plusCheckUsername"}) {
            Method method = MousseNetPlugin.class.getMethod(name, PluginCall.class);
            assertNotNull(name, method.getAnnotation(PluginMethod.class));
        }
    }

    @Test
    public void aPictureOverFiveMegabytesIsRefusedBeforeItIsDecoded() {
        // 5 MB of bytes is 6,990,508 base64 characters (padded to a multiple of 4).
        assertEquals(6_990_508, MousseNetEngineKt.AVATAR_BASE64_MAX);
        assertTrue(MousseNetEngineKt.avatarBase64Fits(repeat('A', 6_990_508)));
        assertFalse(MousseNetEngineKt.avatarBase64Fits(repeat('A', 6_990_512)));
        assertTrue(MousseNetEngineKt.avatarBase64Fits(""));
    }

    private static String repeat(char c, int n) {
        char[] chars = new char[n];
        java.util.Arrays.fill(chars, c);
        return new String(chars);
    }
}
