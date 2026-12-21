package com.ryspa.mousse.client

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.math.BigInteger
import java.security.GeneralSecurityException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.ProviderException
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import uniffi.mousse_phone_net.IdentityException
import uniffi.mousse_phone_net.PlatformIdentitySigner

/**
 * The phone's identity key: ECDSA P-256 in the Android Keystore (StrongBox when the device has it). The
 * private key never leaves the keystore. Signatures go to the engine as raw `r || s` (64 bytes).
 */
internal class MousseNetKeys(alias: String = "com.ryspa.mousse.client.identity.v1") : PlatformIdentitySigner {
    private val entry = loadOrCreate(alias)

    override fun publicKeySec1(): ByteArray {
        val point = (entry.certificate.publicKey as ECPublicKey).w
        return byteArrayOf(4) + coordinate(point.affineX) + coordinate(point.affineY)
    }

    override fun signDer(record: ByteArray): ByteArray = try {
        Signature.getInstance("SHA256withECDSA").run {
            initSign(entry.privateKey)
            update(record)
            sign()
        }
    } catch (_: GeneralSecurityException) {
        throw IdentityException.PlatformKey()
    } catch (_: ProviderException) {
        throw IdentityException.PlatformKey()
    } catch (_: IllegalArgumentException) {
        throw IdentityException.PlatformKey()
    }

    companion object {
        /** A 32-byte big-endian field element, dropping a sign byte and left-padding with zeros. */
        private fun coordinate(value: BigInteger): ByteArray = fixed(value.toByteArray())

        private fun fixed(encoded: ByteArray): ByteArray {
            var start = 0
            while (encoded.size - start > 32 && encoded[start] == 0.toByte()) start++
            val length = encoded.size - start
            require(length <= 32) { "integer too long" }
            return ByteArray(32).also { encoded.copyInto(it, 32 - length, start) }
        }

        /** `SEQUENCE { INTEGER r, INTEGER s }` to `r || s`. */
        internal fun derToRaw(der: ByteArray): ByteArray {
            var at = 0
            fun byte(): Int {
                require(at < der.size) { "truncated signature" }
                return der[at++].toInt() and 0xff
            }
            fun length(): Int {
                val first = byte()
                if (first < 0x80) return first
                val count = first and 0x7f
                require(count in 1..2) { "bad length" }
                var value = 0
                repeat(count) { value = (value shl 8) or byte() }
                return value
            }
            fun integer(): ByteArray {
                require(byte() == 0x02) { "expected INTEGER" }
                val size = length()
                require(size in 1..33 && at + size <= der.size) { "bad INTEGER" }
                return der.copyOfRange(at, at + size).also { at += size }
            }
            require(byte() == 0x30) { "expected SEQUENCE" }
            val total = length()
            require(at + total == der.size) { "bad SEQUENCE length" }
            return fixed(integer()) + fixed(integer())
        }

        @Synchronized
        private fun loadOrCreate(alias: String): KeyStore.PrivateKeyEntry {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (!store.containsAlias(alias)) {
                if (Build.VERSION.SDK_INT >= 28) {
                    try {
                        generate(alias, strongBox = true)
                    } catch (error: Exception) {
                        // StrongBox can fail in more ways than StrongBoxUnavailableException (a
                        // ProviderException or InvalidAlgorithmParameterException on some phones).
                        // Any of them falls back to the ordinary keystore; a failure there is real.
                        if (error !is GeneralSecurityException && error !is ProviderException) throw error
                        if (store.containsAlias(alias)) store.deleteEntry(alias)
                        generate(alias, strongBox = false)
                    }
                } else {
                    generate(alias, strongBox = false)
                }
            }
            return store.getEntry(alias, null) as KeyStore.PrivateKeyEntry
        }

        private fun generate(alias: String, strongBox: Boolean) {
            val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
            if (Build.VERSION.SDK_INT >= 28 && strongBox) spec.setIsStrongBoxBacked(true)
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
                initialize(spec.build())
                generateKeyPair()
            }
        }
    }
}

/**
 * Hardware-backed device keys for NEW hosted Group enrollments only. Grandfathered software keys in
 * `discovered_hosted.secret` and private-server keys in [MousseGroupsKeys] are untouched.
 */
internal class MousseHostedKeys : uniffi.mousse_phone_net.PlatformHostedKeyStore {
    override fun createKey(spaceId: ByteArray): uniffi.mousse_phone_net.HostedKeyCreated {
        if (spaceId.size != 16) throw uniffi.mousse_phone_net.SpacesException.Failed("invalid_request")
        val nonce = ByteArray(8).also { java.security.SecureRandom().nextBytes(it) }
        val alias = PREFIX + hex(spaceId) + "." + hex(nonce)
        return try {
            val entry = createNew(alias)
            uniffi.mousse_phone_net.HostedKeyCreated(alias = alias, publicKeySec1 = sec1(entry))
        } catch (_: GeneralSecurityException) {
            throw uniffi.mousse_phone_net.SpacesException.Failed("storage_unavailable")
        } catch (_: ProviderException) {
            throw uniffi.mousse_phone_net.SpacesException.Failed("storage_unavailable")
        }
    }

    override fun publicKeySec1(alias: String): ByteArray {
        val entry = loadEntry(alias)
        return sec1(entry)
    }

    override fun signDer(alias: String, record: ByteArray): ByteArray {
        val entry = loadEntry(alias)
        return try {
            Signature.getInstance("SHA256withECDSA").run {
                initSign(entry.privateKey)
                update(record)
                sign()
            }
        } catch (_: GeneralSecurityException) {
            throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        } catch (_: ProviderException) {
            throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        } catch (_: IllegalArgumentException) {
            throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        }
    }

    override fun deleteKey(alias: String) {
        if (!isHostedAlias(alias)) return
        try {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (store.containsAlias(alias)) store.deleteEntry(alias)
        } catch (_: Exception) {
            // Best-effort cleanup on sign-out / unlink.
        }
    }

    private fun loadEntry(alias: String): KeyStore.PrivateKeyEntry {
        if (!isHostedAlias(alias)) throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        return try {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            store.getEntry(alias, null) as? KeyStore.PrivateKeyEntry
                ?: throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        } catch (error: uniffi.mousse_phone_net.SpacesException.Failed) {
            throw error
        } catch (_: GeneralSecurityException) {
            throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        } catch (_: ProviderException) {
            throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        }
    }

    private fun sec1(entry: KeyStore.PrivateKeyEntry): ByteArray {
        val point = (entry.certificate.publicKey as ECPublicKey).w
        return byteArrayOf(4) + fixed(point.affineX.toByteArray()) + fixed(point.affineY.toByteArray())
    }

    private fun fixed(encoded: ByteArray): ByteArray {
        var start = 0
        while (encoded.size - start > 32 && encoded[start] == 0.toByte()) start++
        val length = encoded.size - start
        if (length > 32) throw uniffi.mousse_phone_net.SpacesException.Failed("signer_unavailable")
        return ByteArray(32).also { encoded.copyInto(it, 32 - length, start) }
    }

    private fun createNew(alias: String): KeyStore.PrivateKeyEntry {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (Build.VERSION.SDK_INT >= 28) {
            try {
                generateHosted(alias, strongBox = true)
            } catch (error: Exception) {
                if (error !is GeneralSecurityException && error !is ProviderException) throw error
                if (store.containsAlias(alias)) store.deleteEntry(alias)
                generateHosted(alias, strongBox = false)
            }
        } else {
            generateHosted(alias, strongBox = false)
        }
        return store.getEntry(alias, null) as KeyStore.PrivateKeyEntry
    }

    private fun generateHosted(alias: String, strongBox: Boolean) {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
        if (Build.VERSION.SDK_INT >= 28 && strongBox) spec.setIsStrongBoxBacked(true)
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
            initialize(spec.build())
            generateKeyPair()
        }
    }

    internal companion object {
        const val PREFIX = "com.ryspa.mousse.client.hosted.v1."
        private val ALIAS_PATTERN = Regex("^com\\.ryspa\\.mousse\\.client\\.hosted\\.v1\\.[0-9a-f]{32}\\.[0-9a-f]{16}$")

        internal fun isHostedAlias(alias: String): Boolean = ALIAS_PATTERN.matches(alias)

        private fun hex(bytes: ByteArray): String = buildString(bytes.size * 2) {
            for (b in bytes) {
                val v = b.toInt() and 0xff
                append("0123456789abcdef"[v ushr 4])
                append("0123456789abcdef"[v and 0x0f])
            }
        }
    }
}
