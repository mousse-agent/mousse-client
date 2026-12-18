package com.ryspa.mousse.client

import android.content.Context
import android.system.Os
import android.util.Base64
import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import java.security.Signature
import java.security.interfaces.ECPublicKey
import org.json.JSONObject
import uniffi.mousse_phone_net.PhoneSpacesProfile
import uniffi.mousse_phone_net.PlatformSpacesSigner
import uniffi.mousse_phone_net.SpacesEnrollment
import uniffi.mousse_phone_net.SpacesException
import uniffi.mousse_phone_net.SpacesOperation
import uniffi.mousse_phone_net.SpacesProfileConfig
import uniffi.mousse_phone_net.SpacesPurpose

/**
 * Opens `PhoneSpacesProfile` from the enrolled profile record. Loaded by reflection from [MousseGroupsPlugin], so
 * keep the `(Context, String)` constructor. The record:
 * `{ profileId: hex, address, caDer: b64, spkiSha256: b64, serverPublicKey: b64,
 *    enrollments: [{ groupId: hex, devicePublicKey: b64, keyAlias }] }`.
 */
internal class MousseGroupsUniffiBackend(context: Context, json: String) : MousseGroupsBackend {
    private val profile: PhoneSpacesProfile

    init {
        val record = JSONObject(json)
        val profileId = record.getString("profileId")
        val directory = File(MousseGroupsStore.root(context), profileId)
        check(directory.mkdirs() || directory.isDirectory)
        Os.chmod(directory.absolutePath, "700".toInt(8))
        val rows = record.getJSONArray("enrollments")
        val keys = (0 until rows.length()).map { index ->
            val row = rows.getJSONObject(index)
            MousseGroupsKeys.Entry(hex(row.getString("groupId")), b64(row.getString("devicePublicKey")), row.getString("keyAlias"))
        }
        profile = PhoneSpacesProfile(
            SpacesProfileConfig(
                privateRoot = directory.absolutePath,
                profileId = hex(profileId),
                address = record.getString("address"),
                caDer = b64(record.getString("caDer")),
                spkiSha256 = b64(record.getString("spkiSha256")),
                serverPublicKeySec1 = b64(record.getString("serverPublicKey")),
                enrollments = keys.map { SpacesEnrollment(it.group, it.publicKey) },
            ),
            MousseGroupsKeys(keys),
        )
    }

    override fun request(operation: String, inputJson: String): String = try {
        profile.request(SpacesOperation.valueOf(OPERATION_NAMES.getValue(operation)), inputJson)
    } catch (failure: SpacesException.Failed) {
        throw MousseGroupsFailure(failure.code)
    }

    override fun shutdown() {
        profile.shutdown()
        profile.destroy()
    }

    private companion object {
        val OPERATION_NAMES = mapOf("List" to "LIST", "Info" to "INFO", "ChannelInfo" to "CHANNEL_INFO", "JoinPreview" to "JOIN_PREVIEW", "Join" to "JOIN", "JoinStatus" to "JOIN_STATUS", "PendingList" to "PENDING_LIST", "PendingDecide" to "PENDING_DECIDE", "Leave" to "LEAVE", "Delete" to "DELETE", "CommandStatus" to "COMMAND_STATUS", "Open" to "OPEN", "Send" to "SEND")
        fun b64(text: String): ByteArray = Base64.decode(text, Base64.NO_WRAP)
        fun hex(text: String): ByteArray = ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    }
}

/**
 * Device keys for Groups: non-exportable ECDSA P-256 keys in the Android Keystore, one per enrollment. Signs only
 * when the Group and the key's public point both match the enrollment. Never logs what it signs.
 */
internal class MousseGroupsKeys(private val entries: List<Entry>) : PlatformSpacesSigner {
    class Entry(val group: ByteArray, val publicKey: ByteArray, val alias: String)

    override fun signDer(
        groupId: ByteArray,
        devicePublicKeySec1: ByteArray,
        purpose: SpacesPurpose,
        record: ByteArray,
    ): ByteArray {
        val entry = entries.firstOrNull { it.group.contentEquals(groupId) && it.publicKey.contentEquals(devicePublicKeySec1) }
            ?: throw SpacesException.Failed("signer_unavailable")
        return try {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val key = store.getEntry(entry.alias, null) as? KeyStore.PrivateKeyEntry
                ?: throw SpacesException.Failed("signer_unavailable")
            // A replaced key must not sign for the old enrollment.
            if (!sec1(key.certificate.publicKey as ECPublicKey).contentEquals(entry.publicKey)) {
                throw SpacesException.Failed("signer_unavailable")
            }
            Signature.getInstance("SHA256withECDSA").run {
                initSign(key.privateKey)
                update(record)
                sign()
            }
        } catch (_: GeneralSecurityException) {
            throw SpacesException.Failed("signer_unavailable")
        } catch (_: ProviderException) {
            throw SpacesException.Failed("signer_unavailable")
        } catch (_: ClassCastException) {
            throw SpacesException.Failed("signer_unavailable")
        }
    }

    private companion object {
        fun sec1(key: ECPublicKey): ByteArray = byteArrayOf(4) + fixed(key.w.affineX.toByteArray()) + fixed(key.w.affineY.toByteArray())

        fun fixed(encoded: ByteArray): ByteArray {
            val trimmed = encoded.dropWhile { it == 0.toByte() }.toByteArray()
            return ByteArray(32 - trimmed.size) + trimmed
        }
    }
}
