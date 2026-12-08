package com.ryspa.mousse.client;

import android.graphics.Rect;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;

/**
 * Hides Android's own menu (Copy, Select all, Web search…) over picked words in the page, where the app shows its own
 * bar of Reply, Read aloud and Copy. The selection and its drag handles stay. A selection in a text field (the
 * composer) keeps the system menu, so Paste and Cut still work there: its menu is the one with Paste or Cut in it.
 */
final class SelectionMenu {
    private SelectionMenu() {}

    /**
     * True while a text field in the page has focus (the page says so through MousseSelectionPlugin.setEditing): its
     * selection keeps the system menu. The WebView's menu items carry its own ids, so the menu alone cannot tell.
     */
    static volatile boolean editing;

    /** True for the menu over picked page text: no text field has focus, and no Paste or Cut in it. */
    static boolean hides(Menu menu) {
        return !editing && menu.findItem(android.R.id.paste) == null && menu.findItem(android.R.id.cut) == null;
    }

    /** Empties the menu over page text; an empty floating toolbar is not shown, so nothing flashes. */
    static void apply(Menu menu) {
        if (menu != null && menu.size() > 0 && hides(menu)) menu.clear();
    }

    /** Wraps a floating selection callback so its menu is emptied as it is made and each time it is redone (ActionModeFrame). */
    static ActionMode.Callback wrap(ActionMode.Callback inner) {
        return new ActionMode.Callback2() {
            @Override
            public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                boolean show = inner.onCreateActionMode(mode, menu);
                apply(menu);
                return show;
            }

            @Override
            public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                boolean changed = inner.onPrepareActionMode(mode, menu);
                apply(menu);
                return changed;
            }

            @Override
            public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                return inner.onActionItemClicked(mode, item);
            }

            @Override
            public void onDestroyActionMode(ActionMode mode) {
                inner.onDestroyActionMode(mode);
            }

            @Override
            public void onGetContentRect(ActionMode mode, View view, Rect outRect) {
                // The handles and the selection's place on screen still come from the WebView.
                if (inner instanceof ActionMode.Callback2) ((ActionMode.Callback2) inner).onGetContentRect(mode, view, outRect);
                else super.onGetContentRect(mode, view, outRect);
            }
        };
    }
}
