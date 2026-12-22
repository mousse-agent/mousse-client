package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;

/** Engine events reach the plugin of the newest activity, also when an older activity is destroyed after it loaded. */
public class MousseNetEventSlotTest {
    /** One activity's plugin: what its page heard from the engine. */
    private static final class Page implements MousseNetEvents {
        final List<String> heard = new ArrayList<>();

        @Override public void computersChanged(String json) { heard.add("computersChanged " + json); }
        @Override public void pairingUpdate(String json) { heard.add("pairingUpdate " + json); }
        @Override public void plusChanged(String json) { heard.add("plusChanged " + json); }
        @Override public void accountChanged() { heard.add("accountChanged"); }
        @Override public void groupsChanged(String json) { heard.add("groupsChanged " + json); }
    }

    @Test
    public void anOlderActivityDestroyedAfterANewerOneLoadedLeavesTheNewerOneListening() {
        MousseNetEventSlot slot = new MousseNetEventSlot();
        Page restored = new Page();
        Page opened = new Page();
        slot.take(restored);
        slot.take(opened);
        slot.release(restored);

        slot.computersChanged("{\"revision\":2}");
        slot.pairingUpdate("{\"phase\":\"paired\"}");
        slot.plusChanged("{\"kind\":\"status\"}");
        slot.accountChanged();

        assertEquals(Arrays.asList(
            "computersChanged {\"revision\":2}",
            "pairingUpdate {\"phase\":\"paired\"}",
            "plusChanged {\"kind\":\"status\"}",
            "accountChanged"), opened.heard);
        assertEquals(Collections.emptyList(), restored.heard);
    }

    @Test
    public void theLastActivityDestroyedHearsNothingMore() {
        MousseNetEventSlot slot = new MousseNetEventSlot();
        Page page = new Page();
        slot.take(page);
        slot.release(page);

        slot.computersChanged("{\"revision\":3}");

        assertEquals(Collections.emptyList(), page.heard);
    }

    @Test
    public void anActivityLoadedAfterTheLastWasDestroyedHearsTheEngine() {
        MousseNetEventSlot slot = new MousseNetEventSlot();
        Page before = new Page();
        Page after = new Page();
        slot.take(before);
        slot.release(before);
        slot.take(after);

        slot.computersChanged("{\"revision\":4}");

        assertEquals(Collections.singletonList("computersChanged {\"revision\":4}"), after.heard);
        assertEquals(Collections.emptyList(), before.heard);
    }
}
