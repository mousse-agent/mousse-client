package com.ryspa.mousse.client

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.net.Inet6Address

/**
 * Browses `_mousse._tcp` for the instances one invitation names and reports their addresses to the engine
 * (`updatePairingDiscovery`). An in-person QR code can carry only these names, so pairing has no route
 * without this. Runs only while its pairing attempt is in progress.
 */
internal class MousseNetPairingDiscovery(
    context: Context,
    private val instances: Set<String>,
    private val report: (instance: String, addresses: List<String>) -> Unit,
) : AutoCloseable {
    private val manager = context.getSystemService(NsdManager::class.java)
    private val lock = runCatching {
        context.applicationContext.getSystemService(WifiManager::class.java)
            .createMulticastLock("mousse-pair").apply { setReferenceCounted(false) }
    }.getOrNull()
    private val main = Handler(Looper.getMainLooper())
    private val found = mutableMapOf<String, NsdServiceInfo>()
    private val pending = ArrayDeque<String>()
    private var resolving = false
    private var listening = false
    private var closed = false

    private val listener = object : NsdManager.DiscoveryListener {
        override fun onDiscoveryStarted(type: String) = Unit
        override fun onDiscoveryStopped(type: String) = Unit
        override fun onStopDiscoveryFailed(type: String, error: Int) = Unit
        override fun onStartDiscoveryFailed(type: String, error: Int) {
            Log.w(TAG, "pairing discovery failed to start: $error")
            main.post { stop() }
        }

        override fun onServiceFound(info: NsdServiceInfo) {
            main.post {
                val name = info.serviceName
                if (!closed && name in instances && name !in found) {
                    found[name] = info
                    pending.addLast(name)
                    resolveNext()
                }
            }
        }

        override fun onServiceLost(info: NsdServiceInfo) {
            main.post {
                val name = info.serviceName
                if (!closed && found.remove(name) != null) {
                    pending.remove(name)
                    report(name, emptyList())
                }
            }
        }
    }

    init {
        main.post {
            if (closed || instances.isEmpty()) return@post
            runCatching { lock?.acquire() }
            listening = runCatching {
                manager.discoverServices("_mousse._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
            }.onFailure { Log.w(TAG, "pairing discovery unavailable", it) }.isSuccess
        }
    }

    // Older Android versions only allow one resolution at a time.
    @Suppress("DEPRECATION")
    private fun resolveNext() {
        if (closed || resolving || pending.isEmpty()) return
        val name = pending.removeFirst()
        val service = found[name] ?: return resolveNext()
        resolving = true
        val sent = runCatching {
            manager.resolveService(service, object : NsdManager.ResolveListener {
                override fun onResolveFailed(info: NsdServiceInfo, error: Int) {
                    main.post { resolved(name, service, null) }
                }

                override fun onServiceResolved(info: NsdServiceInfo) {
                    main.post { resolved(name, service, info) }
                }
            })
        }.isSuccess
        if (!sent) resolved(name, service, null)
    }

    @Suppress("DEPRECATION")
    private fun resolved(name: String, service: NsdServiceInfo, result: NsdServiceInfo?) {
        resolving = false
        if (closed) return
        if (result != null && found[name] === service) {
            val hosts = if (Build.VERSION.SDK_INT >= 34) result.hostAddresses else listOfNotNull(result.host)
            val sockets = hosts.mapNotNull { host ->
                val address = host.hostAddress ?: return@mapNotNull null
                if (host is Inet6Address) "[${address.substringBefore('%')}]:${result.port}"
                else "$address:${result.port}"
            }
            Log.i(TAG, "pairing discovery resolved $name -> $sockets")
            runCatching { report(name, sockets) }.onFailure { Log.w(TAG, "pairing discovery report failed", it) }
        }
        resolveNext()
    }

    private fun stop() {
        if (listening) {
            listening = false
            runCatching { manager.stopServiceDiscovery(listener) }
        }
        runCatching { lock?.release() }
    }

    override fun close() {
        main.post {
            closed = true
            stop()
        }
    }

    private companion object {
        const val TAG = "MousseNet"
    }
}
