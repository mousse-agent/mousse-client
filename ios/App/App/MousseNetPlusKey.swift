#if canImport(mousse_phone_netFFI)
import CryptoKit
import Foundation
#if !targetEnvironment(simulator)
import Security
#endif

/// The Mousse Plus key: P-256 in the Secure Enclave (a file-protected software key on the simulator),
/// apart from the identity key (`MousseNetKeys`), so Mousse Plus never learns the identity key. Made on
/// the first link. Signatures go to the engine DER encoded.
final class MousseNetPlusKey: PlatformPlusKey, @unchecked Sendable {
    private let lock = NSLock()
    private let file: URL
    #if targetEnvironment(simulator)
    private var key: P256.Signing.PrivateKey?
    #else
    private var key: SecureEnclave.P256.Signing.PrivateKey?
    #endif

    init(directory: URL) {
        file = directory.appendingPathComponent("mousse-plus-key-v1")
    }

    func publicKeySec1() throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return try loaded()?.publicKey.x963Representation
    }

    func create() throws -> Data {
        lock.lock()
        defer { lock.unlock() }
        do {
            #if targetEnvironment(simulator)
            let made = P256.Signing.PrivateKey()
            try made.rawRepresentation.write(to: file, options: [.atomic, .completeFileProtection])
            #else
            guard let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil
            ) else { throw IdentityError.PlatformKey }
            let made = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
            // This representation can only be reopened by the originating enclave.
            try made.dataRepresentation.write(to: file, options: [.atomic, .completeFileProtection])
            #endif
            key = made
            return made.publicKey.x963Representation
        } catch let error as IdentityError {
            throw error
        } catch {
            throw IdentityError.PlatformKey
        }
    }

    func signDer(message: Data) throws -> Data {
        lock.lock()
        defer { lock.unlock() }
        guard let key = try loaded() else { throw IdentityError.PlatformKey }
        do {
            return try key.signature(for: message).derRepresentation
        } catch {
            throw IdentityError.PlatformKey
        }
    }

    #if targetEnvironment(simulator)
    private func loaded() throws -> P256.Signing.PrivateKey? {
        if let key { return key }
        guard let saved = try saved() else { return nil }
        do { key = try P256.Signing.PrivateKey(rawRepresentation: saved) } catch { throw IdentityError.PlatformKey }
        return key
    }
    #else
    private func loaded() throws -> SecureEnclave.P256.Signing.PrivateKey? {
        if let key { return key }
        guard let saved = try saved() else { return nil }
        do { key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: saved) } catch { throw IdentityError.PlatformKey }
        return key
    }
    #endif

    private func saved() throws -> Data? {
        do {
            return try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        } catch {
            throw IdentityError.PlatformKey
        }
    }
}

/// The Plus origin: `MoussePlusURL` in Info.plist (the `MOUSSE_PLUS_URL` build setting, for a dev
/// server), else empty, which the engine reads as https://mousse.work.
func moussePlusURL() -> String {
    (Bundle.main.object(forInfoDictionaryKey: "MoussePlusURL") as? String ?? "")
        .trimmingCharacters(in: .whitespacesAndNewlines)
}
#endif
