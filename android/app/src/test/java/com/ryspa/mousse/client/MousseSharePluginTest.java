package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.function.Supplier;
import org.junit.Test;

public class MousseSharePluginTest {
    @Test
    public void lookupsRunOnAFewWorkersAtMost() {
        ExecutorService pool = MousseSharePlugin.newLookupPool();
        try {
            assertTrue(pool instanceof ThreadPoolExecutor);
            assertEquals(MousseSharePlugin.LOOKUP_WORKERS, ((ThreadPoolExecutor) pool).getMaximumPoolSize());
            assertTrue(MousseSharePlugin.LOOKUP_WORKERS <= 8);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    public void oneShareTakesAtMostFiftyFiles() {
        assertEquals(50, MousseSharePlugin.MAX_SHARED_FILES);
    }

    @Test
    public void aPictureWhoseLookupWaitsBehindStalledOnesStillGoesAsAPicture() {
        ExecutorService pool = MousseSharePlugin.newLookupPool();
        CountDownLatch stalled = new CountDownLatch(1);
        try {
            List<Callable<String>> lookups = new ArrayList<>();
            List<Supplier<String>> fallbacks = new ArrayList<>();
            for (int i = 0; i < MousseSharePlugin.LOOKUP_WORKERS; i++) {
                lookups.add(() -> { stalled.await(); return "late"; });
                fallbacks.add(() -> MousseSharePlugin.fallbackType("image/*", null));
            }
            lookups.add(() -> "image/png");
            fallbacks.add(() -> MousseSharePlugin.fallbackType("image/*", null));
            List<String> types = MousseSharePlugin.lookUpAll(lookups, fallbacks, pool, 200);
            assertEquals(5, types.size());
            for (String type : types) assertTrue(type, type.startsWith("image/"));
        } finally {
            stalled.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    public void aMissingTypeKeepsTheKindTheShareNamed() {
        assertEquals("image/*", MousseSharePlugin.fallbackType("image/*", null));
        assertEquals("image/png", MousseSharePlugin.fallbackType("image/*", "image/png"));
        assertEquals("video/mp4", MousseSharePlugin.fallbackType("video/mp4", null));
        assertEquals("image/*", MousseSharePlugin.fallbackType("*/*", "image/*"));
        assertEquals("", MousseSharePlugin.fallbackType("*/*", null));
        assertEquals("", MousseSharePlugin.fallbackType(null, null));
    }

    @Test
    public void aClipsTypesAreUsedOnlyWhenTheyNameOneTypeForAll() {
        assertEquals(null, MousseSharePlugin.commonType(new String[] { "application/pdf", "image/png" }));
        assertEquals("image/png", MousseSharePlugin.commonType(new String[] { "image/png", "image/png" }));
        assertEquals("image/png", MousseSharePlugin.commonType(new String[] { "image/png" }));
        assertEquals(null, MousseSharePlugin.commonType(new String[0]));
        // A mixed share of a PNG and a PDF: no type from the clip, none from the intent, so the read decides.
        assertEquals("", MousseSharePlugin.fallbackType("*/*", MousseSharePlugin.commonType(new String[] { "application/pdf", "image/png" })));
    }

    @Test
    public void aWildcardClipTypeNeverHidesTheIntentsExactType() {
        assertEquals("image/jpeg", MousseSharePlugin.fallbackType("image/jpeg", "image/*"));
    }

    @Test
    public void aGenericTypeNeverReplacesAKind() {
        assertEquals("image/*", MousseSharePlugin.fallbackType("application/octet-stream", "image/*"));
        assertEquals("image/png", MousseSharePlugin.fallbackType("application/octet-stream", "image/png"));
        assertEquals("", MousseSharePlugin.fallbackType("application/octet-stream", null));
        assertEquals("", MousseSharePlugin.fallbackType("*/*", null));
    }
}
