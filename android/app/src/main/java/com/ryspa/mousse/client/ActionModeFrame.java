package com.ryspa.mousse.client;

import android.content.Context;
import android.view.ActionMode;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

/**
 * Holds the WebView so the page's text-selection menu passes through here on its way to the window: a floating
 * selection menu gets SelectionMenu's callback, which empties it over page text (the app shows its own bar) and leaves
 * text fields their Paste and Cut. Android builds a floating menu from the callback it is given here, and builds it
 * again on each refresh, so this is the one place the menu stays empty.
 */
final class ActionModeFrame extends FrameLayout {
    ActionModeFrame(Context context) {
        super(context);
    }

    @Override
    public ActionMode startActionModeForChild(View originalView, ActionMode.Callback callback, int type) {
        return super.startActionModeForChild(originalView, type == ActionMode.TYPE_FLOATING ? SelectionMenu.wrap(callback) : callback, type);
    }

    /** Puts `child` inside a new frame, in its place in its parent, with its layout. Returns the frame. */
    static ActionModeFrame around(View child) {
        ViewGroup parent = (ViewGroup) child.getParent();
        int index = parent.indexOfChild(child);
        ViewGroup.LayoutParams params = child.getLayoutParams();
        parent.removeViewAt(index);
        ActionModeFrame frame = new ActionModeFrame(child.getContext());
        frame.addView(child, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        parent.addView(frame, index, params);
        return frame;
    }
}
