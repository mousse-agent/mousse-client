package com.ryspa.mousse.client

import android.app.KeyguardManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/**
 * A change of who may use a bot, and an answer from private notes, need the person: their fingerprint, face or screen
 * lock, asked for here, under the page. The page can neither skip it nor say it was given. A phone without a screen lock
 * has nothing to ask for. The same calls as `GROUP_CONSENT_METHODS` in src/ui/groups/groupPermissions.ts.
 */
internal object MousseConsent {
    private val METHODS = setOf(
        "groups.roles.save", "groups.roles.remove", "groups.rights.save", "groups.rights.agree",
        "groups.personal.add", "groups.approvals.decide", "groups.approvals.revise", "groups.approvals.end",
        "groups.requests.confirm", "groups.requests.mine",
    )

    fun needs(method: String?) = method in METHODS

    /** Calls back once, on the main thread: whether the person confirmed. */
    fun ask(activity: FragmentActivity?, done: (Boolean) -> Unit) {
        if (activity == null) return done(false)
        activity.runOnUiThread {
            if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return@runOnUiThread done(true)
            try {
                BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = done(true)
                    // Cancelled, locked out or not possible now. A finger not recognised is asked for again by the prompt.
                    override fun onAuthenticationError(code: Int, message: CharSequence) = done(false)
                }).authenticate(
                    BiometricPrompt.PromptInfo.Builder()
                        .setTitle(activity.getString(R.string.groups_consent_title))
                        .setAllowedAuthenticators(BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
                        .build(),
                )
            } catch (_: Exception) {
                done(false)
            }
        }
    }
}
