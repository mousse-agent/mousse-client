package com.ryspa.mousse.client

import android.content.Context
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Whether what secure storage took is on the disk (`unsentStorage` in `src/storage.ts`). Its plugin encrypts a value and
 * has Android write it a moment later, without hearing of a failure: the app could end in between.
 */
@CapacitorPlugin(name = "MousseStorage")
class MousseStoragePlugin : Plugin() {
    /** `key`: as the storage plugin names it, with its prefix. */
    @PluginMethod
    fun settle(call: PluginCall) {
        val saved = context.getSharedPreferences(SECURE_STORAGE, Context.MODE_PRIVATE)
        // An empty commit writes what is not written yet, waits for it, and says whether that worked.
        if (saved.contains(call.getString("key")) && saved.edit().commit()) call.resolve()
        else call.reject("storage_unavailable", "storage_unavailable")
    }

    private companion object {
        /** The file of @aparajita/capacitor-secure-storage. */
        const val SECURE_STORAGE = "WSSecureStorageSharedPreferences"
    }
}
