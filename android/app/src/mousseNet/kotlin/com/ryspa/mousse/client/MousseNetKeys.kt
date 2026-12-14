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

    override fun publicKeySec1(): ByteArray = sec1(entry.certificate.publicKey as ECPublicKey)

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
        /** A P-256 public key as SEC1 uncompressed bytes (65). */
        internal fun sec1(key: ECPublicKey): ByteArray =
            byteArrayOf(4) + coordinate(key.w.affineX) + coordinate(key.w.affineY)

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
        internal fun loadOrCreate(alias: String): KeyStore.PrivateKeyEntry {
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
