package com.ryspa.mousse.client

/** What the app's default network says about browsing the local network for Mousse computers. */
internal enum class LocalNetworkCheck {
    /** Wi-Fi or wired: browse. */
    LOCAL,

    /** Another network, such as mobile data: nothing to browse. */
    OTHER,

    /**
     * The app sees no default network right now. Android reports none while it still blocks the app's network,
     * for example for a moment after the app returns from the background. Not known, so not "off Wi-Fi".
     */
    UNKNOWN,
}

/** One of the phone's networks, as the check sees it. */
internal data class SeenNetwork(val wifiOrWired: Boolean, val vpn: Boolean)

/**
 * [default] is null when the app sees no default network or no capabilities for it. A VPN shows the networks below it
 * only as far as its app told Android, and that may be none, or only mobile data, while the phone is on Wi-Fi. Then
 * [localBesideVpn] decides: whether the phone has Wi-Fi or a cable whose own addresses do not go into the VPN.
 */
internal fun localNetworkCheck(default: SeenNetwork?, localBesideVpn: () -> Boolean): LocalNetworkCheck = when {
    default == null -> LocalNetworkCheck.UNKNOWN
    default.wifiOrWired -> LocalNetworkCheck.LOCAL
    default.vpn && localBesideVpn() -> LocalNetworkCheck.LOCAL
    else -> LocalNetworkCheck.OTHER
}
