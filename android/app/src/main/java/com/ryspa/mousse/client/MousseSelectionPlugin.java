package com.ryspa.mousse.client;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.webkit.WebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Select text starts with words picked. The WebView draws its drag handles only for a selection a finger made, so the
 * page asks for a press and hold on the first word here; it then widens the selection to the sentence, and the
 * handles follow it.
 */
@CapacitorPlugin(name = "MousseSelection")
public class MousseSelectionPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());

    /** The page reports whether a text field has focus; its selection then keeps the system menu (SelectionMenu). */
    @PluginMethod
    public void setEditing(PluginCall call) {
        SelectionMenu.editing = Boolean.TRUE.equals(call.getBoolean("editing", false));
        call.resolve();
    }

    /** Presses and holds at (x, y) in the page's CSS pixels, long enough to pick the word there. */
    @PluginMethod
    public void pressAt(PluginCall call) {
        Double x = call.getDouble("x");
        Double y = call.getDouble("y");
        if (x == null || y == null) {
            call.reject("x and y are needed", "invalid");
            return;
        }
        main.post(() -> {
            WebView view = getBridge().getWebView();
            float density = view.getResources().getDisplayMetrics().density;
            float px = (float) (x * density);
            float py = (float) (y * density);
            long down = SystemClock.uptimeMillis();
            MotionEvent press = MotionEvent.obtain(down, down, MotionEvent.ACTION_DOWN, px, py, 0);
            view.dispatchTouchEvent(press);
            press.recycle();
            long hold = ViewConfiguration.getLongPressTimeout() + 150L;
            main.postDelayed(() -> {
                MotionEvent lift = MotionEvent.obtain(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, px, py, 0);
                view.dispatchTouchEvent(lift);
                lift.recycle();
                call.resolve();
            }, hold);
        });
    }

    /** Drags from one point to another in CSS pixels, as a finger moving a selection handle. */
    @PluginMethod
    public void drag(PluginCall call) {
        Double fromX = call.getDouble("fromX");
        Double fromY = call.getDouble("fromY");
        Double toX = call.getDouble("toX");
        Double toY = call.getDouble("toY");
        if (fromX == null || fromY == null || toX == null || toY == null) {
            call.reject("fromX, fromY, toX and toY are needed", "invalid");
            return;
        }
        main.post(() -> {
            WebView view = getBridge().getWebView();
            float density = view.getResources().getDisplayMetrics().density;
            float x0 = (float) (fromX * density);
            float y0 = (float) (fromY * density);
            float x1 = (float) (toX * density);
            float y1 = (float) (toY * density);
            long down = SystemClock.uptimeMillis();
            MotionEvent press = MotionEvent.obtain(down, down, MotionEvent.ACTION_DOWN, x0, y0, 0);
            view.dispatchTouchEvent(press);
            press.recycle();
            final int steps = 8;
            for (int i = 1; i <= steps; i++) {
                final float t = i / (float) steps;
                main.postDelayed(() -> {
                    MotionEvent move = MotionEvent.obtain(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_MOVE, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0);
                    view.dispatchTouchEvent(move);
                    move.recycle();
                }, 20L * i);
            }
            main.postDelayed(() -> {
                MotionEvent lift = MotionEvent.obtain(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x1, y1, 0);
                view.dispatchTouchEvent(lift);
                lift.recycle();
                call.resolve();
            }, 20L * steps + 40L);
        });
    }
}
