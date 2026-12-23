package com.ryspa.mousse.client

/** How one lookup of a service ended. */
internal sealed interface LanLookup {
    data class Found(val addresses: List<String>) : LanLookup

    /** It failed, or an older Android is still busy with another one. */
    data object Missed : LanLookup
}

/**
 * The address lookups of one browse. A computer takes a new name each time Mousse starts, and Android can go on
 * offering an old one for over an hour. Looking that one up never ends, so each lookup runs on its own and none waits
 * for another. Older Android versions do one at a time and refuse the rest: those are asked again until the browse
 * stops. Everything runs on one thread.
 *
 * [lookUp] starts a lookup, answers once, and returns how to cancel it. [later] runs a task after some milliseconds.
 */
internal class LanLookups<T>(
    private val lookUp: (service: T, answer: (LanLookup) -> Unit) -> (() -> Unit),
    private val found: (List<String>) -> Unit,
    private val later: (delayMs: Long, task: () -> Unit) -> Unit,
) {
    private val running = mutableMapOf<Int, () -> Unit>()
    private var added = 0
    private var stopped = false

    fun add(service: T) {
        if (stopped || added >= MAX) return
        start(added++, service)
    }

    private fun start(id: Int, service: T) {
        if (stopped) return
        var answered = false
        val cancel = lookUp(service) { result ->
            if (answered) return@lookUp
            answered = true
            running.remove(id)
            if (stopped) return@lookUp
            when (result) {
                is LanLookup.Found -> if (result.addresses.isNotEmpty()) found(result.addresses)
                LanLookup.Missed -> later(RETRY_MS) { start(id, service) }
            }
        }
        if (!answered) running[id] = cancel
    }

    /** The browse ended: cancels what still runs. */
    fun stop() {
        stopped = true
        val cancels = running.values.toList()
        running.clear()
        cancels.forEach { it() }
    }

    companion object {
        const val MAX = 16
        const val RETRY_MS = 250L
    }
}
