package com.ryspa.mousse.client

import android.app.KeyguardManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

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
     * Decides on the input that is then sent. A plain no goes as it was read here. A field named twice anywhere in it may
     * be read either way, here or by the client: that is never a plain no, and the person is asked.
     */
    fun check(method: String?, inputJson: String): Checked {
        if (method == null || method !in METHODS || method == "groups.approvals.end") return Checked(false, inputJson)
        if (namedTwice(inputJson)) return Checked(true, inputJson)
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

    /**
     * Whether some object in [text] names a field twice, compared as the decoded names. A name that can't be decoded
     * counts as twice. Text that is no JSON at all is left to the reader, which then fails.
     */
    fun namedTwice(text: String): Boolean {
        // One entry for each open object or array; null for an array.
        val levels = ArrayDeque<MutableSet<String>?>()
        var at = 0
        while (at < text.length) {
            when (text[at]) {
                '{' -> levels.addLast(mutableSetOf())
                '[' -> levels.addLast(null)
                '}', ']' -> levels.removeLastOrNull()
                '"' -> {
                    val start = at++
                    while (at < text.length && text[at] != '"') at += if (text[at] == '\\') 2 else 1
                    var next = at + 1
                    while (next < text.length && text[next].isWhitespace()) next++
                    if (next < text.length && text[next] == ':') {
                        val name = try {
                            JSONTokener(text.substring(start, minOf(at + 1, text.length))).nextValue() as? String
                        } catch (_: JSONException) {
                            null
                        } ?: return true
                        if (levels.lastOrNull()?.add(name) == false) return true
                    }
                }
            }
            at++
        }
        return false
    }

    /** One prompt at a time. Each request is answered once, by its own prompt. */
    private val turns = ConsentTurns<FragmentActivity> { activity, end -> activity.runOnUiThread { prompt(activity, end) } }

    /**
     * Calls back once: whether the person confirmed. A request while a prompt is open waits its turn; nobody's yes counts
     * for another. Without an activity, nothing is confirmed.
     */
    fun ask(activity: FragmentActivity?, done: (Boolean) -> Unit) {
        if (activity == null) return done(false)
        turns.ask(activity, done)
    }

    /** On the main thread. Calls [end] at least once; only the first call counts. */
    private fun prompt(activity: FragmentActivity, end: (Boolean) -> Unit) {
        if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return end(true)
        // Once the activity has saved its state, authenticate() only logs and never calls back: say no instead.
        if (activity.isFinishing || activity.isDestroyed || activity.supportFragmentManager.isStateSaved) return end(false)
        val lifecycle = activity.lifecycle
        var shown: BiometricPrompt? = null
        // The activity is gone, or made anew while the prompt is open: its callback would never come. A screen lock
        // asked for in its own screen only stops this one, which is no end.
        val gone = LifecycleEventObserver { _, event ->
            if (event != Lifecycle.Event.ON_DESTROY) return@LifecycleEventObserver
            try { shown?.cancelAuthentication() } catch (_: Exception) {}
            end(false)
        }
        val finish = { yes: Boolean ->
            lifecycle.removeObserver(gone)
            end(yes)
        }
        try {
            lifecycle.addObserver(gone)
            val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = finish(true)
                // Cancelled, locked out or not possible now. A finger not recognised is asked for again by the prompt.
                override fun onAuthenticationError(code: Int, message: CharSequence) = finish(false)
            })
            shown = prompt
            prompt.authenticate(
                BiometricPrompt.PromptInfo.Builder()
                    .setTitle(activity.getString(R.string.groups_consent_title))
                    .setAllowedAuthenticators(BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
                    .build(),
            )
        } catch (_: Exception) {
            finish(false)
        }
    }
}

/**
 * Requests for the person's yes, one after the other. [show] asks for one and calls its end with the answer; a later call
 * of that end, or one that comes once the request was answered, counts for nothing. A [show] that throws is a no.
 */
internal class ConsentTurns<T>(private val show: (T, (Boolean) -> Unit) -> Unit) {
    private class Request<T>(val target: T, val done: (Boolean) -> Unit)

    private val waiting = ArrayDeque<Request<T>>()
    private var open: Request<T>? = null

    @Synchronized
    fun ask(target: T, done: (Boolean) -> Unit) {
        waiting.addLast(Request(target, done))
        next()
    }

    @Synchronized
    private fun next() {
        if (open != null) return
        val request = waiting.removeFirstOrNull() ?: return
        open = request
        val ended = AtomicBoolean()
        val end = { yes: Boolean -> if (ended.compareAndSet(false, true)) settle(request, yes) }
        try {
            show(request.target, end)
        } catch (_: Exception) {
            end(false)
        }
    }

    @Synchronized
    private fun settle(request: Request<T>, yes: Boolean) {
        if (open !== request) return
        open = null
        try {
            request.done(yes)
        } finally {
            next()
        }
    }
}
