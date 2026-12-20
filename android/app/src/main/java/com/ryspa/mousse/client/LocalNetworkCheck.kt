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

/** [wifiOrWired] is null when the app sees no default network or no capabilities for it. */
internal fun localNetworkCheck(wifiOrWired: Boolean?): LocalNetworkCheck = when (wifiOrWired) {
    null -> LocalNetworkCheck.UNKNOWN
    true -> LocalNetworkCheck.LOCAL
    false -> LocalNetworkCheck.OTHER
}
