package com.ryspa.mousse.client;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.view.Menu;
import android.view.MenuItem;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class SelectionMenuTest {
    /** A menu holding items with these ids; only findItem, size and clear do anything. */
    private static Menu menu(List<Integer> ids) {
        return (Menu) Proxy.newProxyInstance(Menu.class.getClassLoader(), new Class<?>[] { Menu.class }, (proxy, method, args) -> {
            switch (method.getName()) {
                case "findItem":
                    return ids.contains((Integer) args[0]) ? Proxy.newProxyInstance(MenuItem.class.getClassLoader(), new Class<?>[] { MenuItem.class }, (p, m, a) -> null) : null;
                case "size":
                    return ids.size();
                case "clear":
                    ids.clear();
                    return null;
                default:
                    return null;
            }
        });
    }

    @Test
    public void emptiesTheMenuOverPageText() {
        List<Integer> ids = new ArrayList<>(List.of(android.R.id.copy, android.R.id.selectAll, android.R.id.shareText));
        Menu page = menu(ids);
        assertTrue(SelectionMenu.hides(page));
        SelectionMenu.apply(page);
        assertEquals(0, ids.size());
    }

    @Test
    public void keepsTheMenuWhileATextFieldHasFocus() {
        List<Integer> ids = new ArrayList<>(List.of(1001, 1002, 1003));
        SelectionMenu.editing = true;
        try {
            SelectionMenu.apply(menu(ids));
            assertEquals(3, ids.size());
        } finally {
            SelectionMenu.editing = false;
        }
        SelectionMenu.apply(menu(ids));
        assertEquals(0, ids.size());
    }

    @Test
    public void keepsTheMenuInATextField() {
        List<Integer> withPaste = new ArrayList<>(List.of(android.R.id.copy, android.R.id.paste, android.R.id.selectAll));
        Menu field = menu(withPaste);
        assertFalse(SelectionMenu.hides(field));
        SelectionMenu.apply(field);
        assertEquals(3, withPaste.size());

        List<Integer> withCut = new ArrayList<>(List.of(android.R.id.cut, android.R.id.copy));
        SelectionMenu.apply(menu(withCut));
        assertEquals(2, withCut.size());
    }
}
