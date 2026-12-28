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
import org.json.JSONArray
import org.json.JSONObject
import uniffi.mousse_phone_net.GroupsEvents
import uniffi.mousse_phone_net.PhoneSpacesProfile
import uniffi.mousse_phone_net.PlatformSpacesSigner
import uniffi.mousse_phone_net.SpacesEnrollment
import uniffi.mousse_phone_net.SpacesException
import uniffi.mousse_phone_net.SpacesProfileConfig
import uniffi.mousse_phone_net.SpacesPurpose
import uniffi.mousse_phone_net.SpacesServer

/**
 * Opens `PhoneSpacesProfile` from the enrolled profile record. Loaded by reflection from [MousseGroupsPlugin], so
 * keep the `(Context, String)` constructor. The record:
 * `{ profileId: hex, address, caDer: b64, spkiSha256: b64, serverPublicKey: b64,
 *    enrollments: [{ groupId: hex, devicePublicKey: b64, keyAlias }], servers }`.
 * The optional `servers` lists further private servers, each with its own `address` to `enrollments` as above.
 *
 * Or a local profile with no server yet (`(Context, String, Boolean)`), which the client keeps the servers of itself.
 */
internal class MousseGroupsUniffiBackend private constructor(private val profile: PhoneSpacesProfile) : MousseGroupsBackend {
    constructor(context: Context, json: String) : this(enrolled(context, json))

    /**
     * A local profile: only its private folder, its ID ([profileIdHex], 32 hex) and the signer. Throws
     * [MousseGroupsFailure] `unavailable` while the client has no such constructor (`localProfile`).
     */
    @Suppress("UNUSED_PARAMETER")
    constructor(context: Context, profileIdHex: String, local: Boolean) : this(localProfile(context, profileIdHex))

    override fun permissionMethods(): List<String> = profile.permissionMethods()

    override fun request(operation: String, inputJson: String, waitedMs: Long): String = try {
        profile.request(operation, inputJson, waitedMs.toULong())
    } catch (failure: SpacesException.Failed) {
        throw MousseGroupsFailure(failure.code)
    }

    override fun listen(events: MousseGroupsEvents) = profile.setGroupsListener(
        object : GroupsEvents {
            override fun groupsChanged(eventJson: String) = events.groupsChanged(eventJson)
        },
    )

    override fun watch(groupId: String, channelIds: List<String>) {
        try {
            profile.watch(groupId, channelIds)
        } catch (failure: SpacesException.Failed) {
            throw MousseGroupsFailure(failure.code)
        }
    }

    override fun unwatch(groupId: String) = profile.unwatch(groupId)

    override fun setForeground(open: Boolean) = profile.setForeground(open)

    override fun networkChanged() = profile.networkChanged()

    override fun shutdown() {
        profile.shutdown()
        profile.destroy()
    }

    private class Server(val trust: SpacesServer, val keys: List<MousseGroupsKeys.Entry>)

    private companion object {
        fun directory(context: Context, profileId: String): File {
            val directory = File(MousseGroupsStore.root(context), profileId)
            check(directory.mkdirs() || directory.isDirectory)
            Os.chmod(directory.absolutePath, "700".toInt(8))
            return directory
        }

        fun enrolled(context: Context, json: String): PhoneSpacesProfile {
            val record = JSONObject(json)
            val profileId = record.getString("profileId")
            val directory = directory(context, profileId)
            val first = server(record)
            val more = if (record.has("servers")) record.getJSONArray("servers") else JSONArray()
            val servers = (0 until more.length()).map { server(more.getJSONObject(it)) }
            return PhoneSpacesProfile(
                SpacesProfileConfig(
                    privateRoot = directory.absolutePath,
                    profileId = hex(profileId),
                    address = first.trust.address,
                    caDer = first.trust.caDer,
                    spkiSha256 = first.trust.spkiSha256,
                    serverPublicKeySec1 = first.trust.serverPublicKeySec1,
                    enrollments = first.trust.enrollments,
                    servers = servers.map { it.trust },
                ),
                MousseGroupsKeys(first.keys + servers.flatMap { it.keys }),
            )
        }

        /**
         * The one call to the proposed `PhoneSpacesProfile.local(privateRoot, profileId, signer)` (docs/phone-spaces.md,
         * "Private server enrollment"). Looked up, not linked, so this compiles against bindings without it; replace it by
         * the plain call once they have it.
         */
        fun localProfile(context: Context, profileIdHex: String): PhoneSpacesProfile {
            val companion = try {
                PhoneSpacesProfile::class.java.getField("Companion").get(null)
            } catch (_: ReflectiveOperationException) {
                throw MousseGroupsFailure("unavailable")
            }
            val local = try {
                companion.javaClass.getMethod("local", String::class.java, ByteArray::class.java, PlatformSpacesSigner::class.java)
            } catch (_: NoSuchMethodException) {
                throw MousseGroupsFailure("unavailable")
            }
            val directory = directory(context, profileIdHex)
            return try {
                local.invoke(companion, directory.absolutePath, hex(profileIdHex), MousseGroupsKeys(emptyList())) as PhoneSpacesProfile
            } catch (failure: java.lang.reflect.InvocationTargetException) {
                val cause = failure.cause
                throw if (cause is SpacesException.Failed) MousseGroupsFailure(cause.code) else MousseGroupsFailure("unavailable")
            }
        }

        fun server(row: JSONObject): Server {
            val rows = row.getJSONArray("enrollments")
            val keys = (0 until rows.length()).map { index ->
                val entry = rows.getJSONObject(index)
                MousseGroupsKeys.Entry(hex(entry.getString("groupId")), b64(entry.getString("devicePublicKey")), entry.getString("keyAlias"))
            }
            val trust = SpacesServer(
                address = row.getString("address"),
                caDer = b64(row.getString("caDer")),
                spkiSha256 = b64(row.getString("spkiSha256")),
                serverPublicKeySec1 = b64(row.getString("serverPublicKey")),
                enrollments = keys.map { SpacesEnrollment(it.group, it.publicKey) },
            )
            return Server(trust, keys)
        }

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
