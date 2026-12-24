package com.ryspa.mousse.client

import android.net.ConnectivityManager
import android.net.Network

/**
 * Says when Android puts the app on another network. Capacitor's network event names only the kind (Wi-Fi, mobile),
 * so a VPN turned on or off, or another Wi-Fi, can look like no change there.
 */
internal class DefaultNetwork(private val replaced: () -> Unit) : ConnectivityManager.NetworkCallback() {
    private var current: Any? = null

    override fun onAvailable(network: Network) = now(network)

    /** The first network is where the app starts, not a change. */
    fun now(network: Any) {
        val before = current
        current = network
        if (before != null && before != network) replaced()
    }
}
