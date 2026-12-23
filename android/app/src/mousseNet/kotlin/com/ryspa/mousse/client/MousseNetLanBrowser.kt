package com.ryspa.mousse.client

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.net.Inet6Address
import uniffi.mousse_phone_net.LocalNetworkBrowse
import uniffi.mousse_phone_net.LocalNetworkBrowser
import uniffi.mousse_phone_net.LocalNetworkOutcome

/**
 * Looks for Mousse computers (`_mousse._tcp`) on the Wi-Fi when the core asks: when it connects, after a network
 * change and on its direct-path probes, a few seconds at a time and never in the background. What it finds is only an
 * address; the core still checks that the computer there is the paired one. Android needs no permission prompt for
 * this; the multicast lock is held only while a browse runs.
 */
internal class MousseNetLanBrowser(context: Context) : LocalNetworkBrowser {
    private val app = context.applicationContext
    private val nsd = app.getSystemService(NsdManager::class.java)
    private val connectivity = app.getSystemService(ConnectivityManager::class.java)
    private val wifi = app.getSystemService(WifiManager::class.java)
    private val main = Handler(Looper.getMainLooper())

    /** Debug builds only: addresses reported as if found, for the emulator, whose NAT hides multicast. */
    @Volatile
    var testAddresses: List<String> = emptyList()

    override fun browse(waitMs: UInt, results: LocalNetworkBrowse) {
        main.post { start(waitMs.toLong(), results) }
    }

    private fun localNetwork(): LocalNetworkCheck {
        val capabilities = connectivity.activeNetwork?.let { connectivity.getNetworkCapabilities(it) }
        return localNetworkCheck(
            capabilities?.let {
                it.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    it.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            },
        )
    }

    private fun start(waitMs: Long, results: LocalNetworkBrowse) {
        val test = if (BuildConfig.DEBUG) testAddresses else emptyList()
        if (test.isNotEmpty()) {
            results.found(test)
            results.finish(LocalNetworkOutcome.DONE)
            return
        }
        when (localNetwork()) {
            LocalNetworkCheck.LOCAL -> Browse(waitMs, results).start()
            LocalNetworkCheck.OTHER -> results.finish(LocalNetworkOutcome.NO_LOCAL_NETWORK)
            // "Off Wi-Fi" would keep LAN paths off; a failed browse leaves them to be tried.
            LocalNetworkCheck.UNKNOWN -> results.finish(LocalNetworkOutcome.FAILED)
        }
    }

    /** One browse: discover, resolve each service in turn, and stop after the wait. */
    private inner class Browse(private val waitMs: Long, private val results: LocalNetworkBrowse) {
        private val lock = runCatching {
            wifi.createMulticastLock("mousse-browse").apply { setReferenceCounted(false) }
        }.getOrNull()
        private val pending = ArrayDeque<NsdServiceInfo>()
        private var resolving = false
        private var listening = false
        private var done = false

        private val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(type: String) = Unit
            override fun onDiscoveryStopped(type: String) = Unit
            override fun onStopDiscoveryFailed(type: String, error: Int) = Unit
            override fun onStartDiscoveryFailed(type: String, error: Int) {
                main.post {
                    listening = false
                    finish(LocalNetworkOutcome.FAILED)
                }
            }

            override fun onServiceFound(info: NsdServiceInfo) {
                main.post {
                    if (done || pending.size >= 16) return@post
                    pending.addLast(info)
                    resolveNext()
                }
            }

            override fun onServiceLost(info: NsdServiceInfo) = Unit
        }

        fun start() {
            runCatching { lock?.acquire() }
            listening = runCatching {
                nsd.discoverServices("_mousse._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
            }.isSuccess
            if (!listening) {
                finish(LocalNetworkOutcome.FAILED)
                return
            }
            main.postDelayed({ finish(LocalNetworkOutcome.DONE) }, waitMs)
        }

        // Older Android versions only allow one resolution at a time.
        @Suppress("DEPRECATION")
        private fun resolveNext() {
            if (done || resolving || pending.isEmpty()) return
            val service = pending.removeFirst()
            resolving = true
            val sent = runCatching {
                nsd.resolveService(service, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, error: Int) {
                        main.post { resolved(null) }
                    }

                    override fun onServiceResolved(info: NsdServiceInfo) {
                        main.post { resolved(info) }
                    }
                })
            }.isSuccess
            if (!sent) resolved(null)
        }

        @Suppress("DEPRECATION")
        private fun resolved(result: NsdServiceInfo?) {
            resolving = false
            if (done) return
            if (result != null) {
                val hosts = if (Build.VERSION.SDK_INT >= 34) result.hostAddresses else listOfNotNull(result.host)
                val sockets = hosts.mapNotNull { host ->
                    val address = host.hostAddress ?: return@mapNotNull null
                    if (host is Inet6Address) "[${address.substringBefore('%')}]:${result.port}"
                    else "$address:${result.port}"
                }
                if (sockets.isNotEmpty()) results.found(sockets)
            }
            resolveNext()
        }

        private fun finish(outcome: LocalNetworkOutcome) {
            if (done) return
            done = true
            if (listening) {
                listening = false
                runCatching { nsd.stopServiceDiscovery(listener) }
            }
            runCatching { lock?.release() }
            results.finish(outcome)
        }
    }
}
