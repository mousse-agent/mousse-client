package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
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
}
