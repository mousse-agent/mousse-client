package com.ryspa.mousse.client

import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import java.security.Signature
import java.security.interfaces.ECPublicKey
import uniffi.mousse_phone_net.IdentityException
import uniffi.mousse_phone_net.PlatformPlusKey

/**
 * The Mousse Plus key: ECDSA P-256 in the Android Keystore under its own alias, apart from the identity
 * key ([MousseNetKeys]), so Mousse Plus never learns the identity key. Made on the first link; the
 * private key never leaves the keystore. Signatures go to the engine DER encoded.
 */
internal class MousseNetPlusKey(private val alias: String = "com.ryspa.mousse.client.plus.v1") : PlatformPlusKey {
    private fun store(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    override fun publicKeySec1(): ByteArray? = guard {
        val entry = store().getEntry(alias, null) as? KeyStore.PrivateKeyEntry ?: return@guard null
        MousseNetKeys.sec1(entry.certificate.publicKey as ECPublicKey)
    }

    override fun create(): ByteArray = guard {
        synchronized(MousseNetPlusKey::class.java) {
            val keys = store()
            if (keys.containsAlias(alias)) keys.deleteEntry(alias)
            val entry = MousseNetKeys.loadOrCreate(alias)
            MousseNetKeys.sec1(entry.certificate.publicKey as ECPublicKey)
        }
    }

    override fun signDer(message: ByteArray): ByteArray = guard {
        val entry = store().getEntry(alias, null) as? KeyStore.PrivateKeyEntry
            ?: throw IdentityException.PlatformKey()
        Signature.getInstance("SHA256withECDSA").run {
            initSign(entry.privateKey)
            update(message)
            sign()
        }
    }

    private inline fun <T> guard(block: () -> T): T = try {
        block()
    } catch (error: IdentityException) {
        throw error
    } catch (_: GeneralSecurityException) {
        throw IdentityException.PlatformKey()
    } catch (_: ProviderException) {
        throw IdentityException.PlatformKey()
    } catch (_: IllegalArgumentException) {
        throw IdentityException.PlatformKey()
    }
}
