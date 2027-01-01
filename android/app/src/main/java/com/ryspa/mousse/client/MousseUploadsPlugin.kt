package com.ryspa.mousse.client

import android.Manifest
import android.os.Build
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * The page's side of MousseUploadService (`src/connection/uploadKeepAlive.ts`): `show` while sends with files are on
 * their way, `hide` once none is left, and `prepare` to ask once (Android 13+) for leave to show their notification.
 */
@CapacitorPlugin(
    name = "MousseUploads",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class MousseUploadsPlugin : Plugin() {
    @PluginMethod
    fun prepare(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "prepared")
            return
        }
        call.resolve()
    }

    @PermissionCallback
    private fun prepared(call: PluginCall) {
        // Sending keeps going either way; without leave the notification is only hidden.
        call.resolve()
    }

    @PluginMethod
    fun show(call: PluginCall) {
        val state = MousseUploadService.State(
            call.getInt("count", 1) ?: 1,
            call.getDouble("sent", 0.0)?.toLong() ?: 0,
            call.getDouble("total", 0.0)?.toLong() ?: 0,
            call.getObject("words")?.getString("title"),
            call.getObject("words")?.getString("text"),
        )
        val shown = MousseUploadService.show(context, state)
        call.resolve(com.getcapacitor.JSObject().put("shown", shown))
    }

    @PluginMethod
    fun hide(call: PluginCall) {
        MousseUploadService.hide(context)
        call.resolve()
    }
}
