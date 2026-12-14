package com.ryspa.mousse.client;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import org.junit.Test;

public class ShareShortcutsTest {
    private static final String ID = "s0123456789abcdef";
    private static final byte[] PNG = { (byte) 0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0 };

    @Test
    public void onlyThePagesOpaqueIdShapeIsAnId() {
        assertTrue(ShareShortcuts.isShortcutId(ID));
        assertFalse(ShareShortcuts.isShortcutId(null));
        assertFalse(ShareShortcuts.isShortcutId(""));
        assertFalse(ShareShortcuts.isShortcutId("s0123456789ABCDEF"));
        assertFalse(ShareShortcuts.isShortcutId("s0123456789abcdef0"));
        assertFalse(ShareShortcuts.isShortcutId("thread:node-1:t-2"));
        assertFalse(ShareShortcuts.isShortcutId("../s0123456789abcdef"));
    }

    @Test
    public void aNameIsOneTrimmedLineCutToTheLimit() {
        assertEquals("Phone app redesign", ShareShortcuts.label("  Phone app\n redesign "));
        assertNull(ShareShortcuts.label(" \n "));
        assertNull(ShareShortcuts.label(null));
        String cut = ShareShortcuts.label("x".repeat(60));
        assertEquals(ShareShortcuts.LABEL_MAX, cut.codePointCount(0, cut.length()));
        assertTrue(cut.endsWith("…"));
    }

    @Test
    public void anIconIsAPngOrNothing() {
        assertArrayEquals(PNG, ShareShortcuts.icon(Base64.getEncoder().encodeToString(PNG)));
        assertNull(ShareShortcuts.icon(Base64.getEncoder().encodeToString("GIF89a....".getBytes())));
        assertNull(ShareShortcuts.icon("not base64!"));
        assertNull(ShareShortcuts.icon(null));
        byte[] huge = new byte[ShareShortcuts.ICON_MAX_BYTES + 1];
        System.arraycopy(PNG, 0, huge, 0, PNG.length);
        assertNull(ShareShortcuts.icon(Base64.getEncoder().encodeToString(huge)));
    }

    @Test
    public void aShortcutNeedsAnIdAndANameAndKeepsGoingWithoutItsIcon() {
        ShareShortcuts.Spec spec = ShareShortcuts.spec(ID, "Chat", "????");
        assertNotNull(spec);
        assertEquals(ID, spec.id);
        assertEquals("Chat", spec.label);
        assertNull(spec.icon);
        assertNull(ShareShortcuts.spec("thread-1", "Chat", null));
        assertNull(ShareShortcuts.spec(ID, "  ", null));
    }

    @Test
    public void thePlanKeepsUsableShortcutsOnceEachUpToTheMost() {
        List<ShareShortcuts.Spec> asked = new ArrayList<>(Arrays.asList(
            ShareShortcuts.spec("s0000000000000001", "One", null),
            null,
            ShareShortcuts.spec("s0000000000000001", "One again", null),
            ShareShortcuts.spec("s0000000000000002", "Two", null),
            ShareShortcuts.spec("s0000000000000003", "Three", null),
            ShareShortcuts.spec("s0000000000000004", "Four", null),
            ShareShortcuts.spec("s0000000000000005", "Five", null)));
        List<ShareShortcuts.Spec> plan = ShareShortcuts.plan(asked);
        assertEquals(ShareShortcuts.MAX, plan.size());
        assertEquals("One", plan.get(0).label);
        assertEquals("Four", plan.get(3).label);
    }

    /** Records what publishing asked of Android; `accepts` is Android's answer to a new set. */
    private static final class FakeManager implements ShareShortcuts.Manager {
        final List<String> published = new ArrayList<>();
        final List<String> removed = new ArrayList<>();
        boolean accepts = true;
        boolean clearedAll;

        @Override
        public List<String> publishedIds() {
            return new ArrayList<>(published);
        }

        @Override
        public void remove(List<String> ids) {
            removed.addAll(ids);
            published.removeAll(ids);
        }

        @Override
        public void removeAll() {
            clearedAll = true;
            published.clear();
        }

        @Override
        public boolean set(List<ShareShortcuts.Spec> specs) {
            if (!accepts) return false;
            published.clear();
            for (ShareShortcuts.Spec spec : specs) published.add(spec.id);
            return true;
        }
    }

    @Test
    public void aRefusedSetIsReportedSoThePageTriesAgain() {
        FakeManager android = new FakeManager();
        android.accepts = false;
        assertFalse(ShareShortcuts.publish(android, Arrays.asList(ShareShortcuts.spec(ID, "Chat", null))));
        android.accepts = true;
        assertTrue(ShareShortcuts.publish(android, Arrays.asList(ShareShortcuts.spec(ID, "Chat", null))));
        assertEquals(Arrays.asList(ID), android.published);
    }

    @Test
    public void shortcutsLeftOutAreRemovedAndNoneClearsThemAll() {
        FakeManager android = new FakeManager();
        android.published.addAll(Arrays.asList(ID, "s00000000000000ff"));
        assertTrue(ShareShortcuts.publish(android, Arrays.asList(ShareShortcuts.spec(ID, "Chat", null))));
        assertEquals(Arrays.asList("s00000000000000ff"), android.removed);
        assertTrue(ShareShortcuts.publish(android, new ArrayList<>()));
        assertTrue(android.clearedAll);
        assertTrue(android.published.isEmpty());
    }
}
