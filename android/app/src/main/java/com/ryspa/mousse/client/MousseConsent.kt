package com.ryspa.mousse.client

import android.app.KeyguardManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import org.json.JSONException
import org.json.JSONObject

/**
 * A change of who may use a bot, and an answer from private notes, need the person: their fingerprint, face or screen
 * lock, asked for here, under the page. The page can neither skip it nor say it was given. A phone without a screen lock
 * has nothing to ask for. The same rule as `needsSystemConsent` in src/ui/groups/groupPermissions.ts: a plain no, or an
 * end, gives nobody anything and needs no prompt. Whatever is not exactly that does.
 */
internal object MousseConsent {
    private val METHODS = setOf(
        "groups.roles.save", "groups.roles.remove", "groups.rights.save", "groups.rights.agree",
        "groups.personal.add", "groups.approvals.decide", "groups.approvals.revise", "groups.approvals.end",
        "groups.requests.confirm", "groups.requests.mine",
        "groups.tools.signIn", "groups.tools.remove",
        // The phone's own: trusting a private server, always. Its review asks nothing.
        "groups.server.trust",
    )

    /** Whether the person is asked first, and the input to send. */
    class Checked(val asks: Boolean, val inputJson: String)

    /**
     * Decides on the input that is then sent. A plain no goes as it was read here: a field given twice, which the client
     * may read the other way, goes once.
     */
    fun check(method: String?, inputJson: String): Checked {
        if (method == null || method !in METHODS || method == "groups.approvals.end") return Checked(false, inputJson)
        val input = try {
            JSONObject(inputJson)
        } catch (_: JSONException) {
            return Checked(true, inputJson)
        }
        return if (isPlainNo(method, input)) Checked(false, input.toString()) else Checked(true, inputJson)
    }

    private fun isPlainNo(method: String, input: JSONObject): Boolean = when (method) {
        "groups.approvals.decide" -> input.opt("decision") == "reject"
        "groups.requests.confirm", "groups.rights.agree" -> input.opt("yes") == false
        else -> false
    }

    /** Calls back once, on the main thread: whether the person confirmed. */
    fun ask(activity: FragmentActivity?, done: (Boolean) -> Unit) {
        if (activity == null) return done(false)
        activity.runOnUiThread {
            if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return@runOnUiThread done(true)
            // Once the activity has saved its state, authenticate() only logs and never calls back: say no instead.
            if (activity.isFinishing || activity.isDestroyed || activity.supportFragmentManager.isStateSaved) return@runOnUiThread done(false)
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
