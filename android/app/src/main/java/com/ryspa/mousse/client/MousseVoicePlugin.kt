package com.ryspa.mousse.client

import android.Manifest
import android.app.ActivityManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * The page's side of MousseVoiceService and MousseVoicePill (`src/ui/speech/backgroundVoice.ts`): `show` while a
 * message is read aloud or voice chat runs, `hide` once it ends, and an `action` event for each button pressed outside
 * the app. `prepare` asks once (Android 13+) for leave to show voice chat's notification; `pillAccess` and `allowPill`
 * read and ask for "Display over other apps".
 */
@CapacitorPlugin(
    name = "MousseVoice",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class MousseVoicePlugin : Plugin() {
    override fun load() {
        current = this
    }

    override fun handleOnStart() {
        MousseVoicePill.appShown(context, true)
    }

    override fun handleOnStop() {
        MousseVoicePill.appShown(context, false)
    }

    override fun handleOnDestroy() {
        // The page that speaks and listens is gone. A newer activity may have loaded first (an overlap): its own stays.
        if (current !== this) return
        current = null
        MousseVoiceService.hide(context)
    }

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
        // Voice chat goes on either way; without leave its notification is only hidden.
        call.resolve()
    }

    @PluginMethod
    fun show(call: PluginCall) {
        val state = VoiceState(
            voiceChat = call.getString("kind") == "voiceChat",
            status = call.getString("status") ?: "",
            label = call.getString("label") ?: "",
            note = call.getString("note"),
            muted = call.getBoolean("muted", false) == true,
            heard = call.getBoolean("heard", false) == true,
            pill = call.getBoolean("pill", false) == true,
        )
        activity.runOnUiThread { call.resolve(JSObject().put("shown", MousseVoiceService.show(context, state))) }
    }

    @PluginMethod
    fun hide(call: PluginCall) {
        activity.runOnUiThread {
            MousseVoiceService.hide(context)
            call.resolve()
        }
    }

    /** Whether this phone can show the pill (phones with little memory cannot), and whether the person allows it. */
    private fun access(): JSObject = JSObject()
        .put("supported", context.getSystemService(ActivityManager::class.java)?.isLowRamDevice != true)
        .put("allowed", Settings.canDrawOverlays(context))

    @PluginMethod
    fun pillAccess(call: PluginCall) = call.resolve(access())

    /** Opens Android's "Display over other apps" page; answers once the person comes back. */
    @PluginMethod
    fun allowPill(call: PluginCall) {
        val page = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))
        if (Settings.canDrawOverlays(context) || page.resolveActivity(context.packageManager) == null) call.resolve(access())
        else startActivityForResult(call, page, "pillAnswered")
    }

    @ActivityCallback
    private fun pillAnswered(call: PluginCall?, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        call?.resolve(access())
    }

    companion object {
        private var current: MousseVoicePlugin? = null

        /**
         * Hands the page a button pressed outside the app: `pause`, `resume`, `stop` for read aloud, `mute`, `unmute`,
         * `end` for voice chat; or `refused` when Android did not let it go on in the background.
         */
        fun act(action: String) {
            current?.notifyListeners("action", JSObject().put("action", action))
        }
    }
}
