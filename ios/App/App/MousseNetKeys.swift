#if canImport(mousse_phone_netFFI)
import CryptoKit
import Foundation
import Security

/// The phone's identity key: P-256 in the Secure Enclave (a file-protected software key on the simulator).
/// Signatures go to the engine as raw `r || s` (64 bytes).
final class MousseNetKeys: PlatformIdentitySigner {
    private static let lock = NSLock()
    #if targetEnvironment(simulator)
    private let key: P256.Signing.PrivateKey
    #else
    private let key: SecureEnclave.P256.Signing.PrivateKey
    #endif

    init(directory: URL) throws {
        Self.lock.lock()
        defer { Self.lock.unlock() }

        let file = directory.appendingPathComponent("mousse-net-identity-key-v1")
        let saved: Data?
        do {
            saved = try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile {
            saved = nil
        }

        #if targetEnvironment(simulator)
        // The command-line simulator build has no Secure Enclave.
        if let saved = saved {
            key = try P256.Signing.PrivateKey(rawRepresentation: saved)
        } else {
            key = P256.Signing.PrivateKey()
            try key.rawRepresentation.write(to: file, options: [.atomic, .completeFileProtection])
        }
        #else
        if let saved = saved {
            key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: saved)
        } else {
            guard let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil
            ) else { throw IdentityError.PlatformKey }
            key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
            // This representation can only be reopened by the originating enclave.
            try key.dataRepresentation.write(to: file, options: [.atomic, .completeFileProtection])
        }
        #endif
    }

    func publicKeySec1() throws -> Data {
        key.publicKey.x963Representation
    }

    func signDer(record: Data) throws -> Data {
        do {
            return try key.signature(for: record).derRepresentation
        } catch {
            throw IdentityError.PlatformKey
        }
    }
}

/// The engine's private folder, excluded from backups.
func mousseNetDirectory() throws -> URL {
    let support = try FileManager.default.url(
        for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    )
    var directory = support.appendingPathComponent("MousseNet", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    return directory
}

/// What this phone's Plus device mark is made from: 32 random bytes in a Keychain item of their own,
/// made on first read. The item stays on this device (not synced, not restored to another device) and
/// in practice outlives deleting and reinstalling the app, though Apple does not promise that. The bytes
/// stay on the phone (Plus gets only a hash) and are never logged. Nil on any Keychain error: then no
/// mark goes.
func mousseNetDeviceSource() -> Data? {
    let item: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.ryspa.mousse.client.plus-device-source",
        kSecAttrAccount as String: "v1",
        kSecAttrSynchronizable as String: false,
    ]
    func readSaved() -> (status: OSStatus, source: Data?) {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        guard status == errSecSuccess else { return (status, nil) }
        guard let source = found as? Data, source.count == 32 else { return (errSecDecode, nil) }
        return (status, source)
    }

    let saved = readSaved()
    guard saved.status == errSecItemNotFound else { return saved.source }
    var source = Data(count: 32)
    let made = source.withUnsafeMutableBytes { buf in
        SecRandomCopyBytes(kSecRandomDefault, 32, buf.baseAddress!)
    }
    guard made == errSecSuccess else { return nil }
    var add = item
    add[kSecValueData as String] = source
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    switch SecItemAdd(add as CFDictionary, nil) {
    case errSecSuccess:
        return source
    case errSecDuplicateItem:
        // Made meanwhile: the saved one is the source.
        return readSaved().source
    default:
        return nil
    }
}

/// Hardware-backed device keys for NEW hosted Group enrollments only.
/// Uses Secure Enclave P-256 on device and a file-protected P-256 key on the simulator.
/// Never touches the engine identity key or private-server keys in MousseGroupsKeys.
final class MousseHostedKeys: PlatformHostedKeyStore, @unchecked Sendable {
    private static let lock = NSLock()
    private static let prefix = "hosted-v1-"
    private let directory: URL

    init(root: URL) throws {
        var dir = root.appendingPathComponent("hosted-keys", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        self.directory = dir
    }

    private func fileURL(for alias: String) throws -> URL {
        guard alias.hasPrefix(Self.prefix) else {
            throw SpacesError.Failed(code: "signer_unavailable")
        }
        let body = alias.dropFirst(Self.prefix.count)
        let parts = body.split(separator: "-", omittingEmptySubsequences: false)
        let isLowerHex: (Substring) -> Bool = { s in
            s.allSatisfy { $0.isASCII && ($0.isNumber || ("a"..."f").contains($0)) }
        }
        guard parts.count == 2, parts[0].count == 32, parts[1].count == 16,
              isLowerHex(parts[0]), isLowerHex(parts[1]) else {
            throw SpacesError.Failed(code: "signer_unavailable")
        }
        return directory.appendingPathComponent(alias)
    }

    #if targetEnvironment(simulator)
    private func loadKey(alias: String) throws -> P256.Signing.PrivateKey {
        let url = try fileURL(for: alias)
        let saved: Data
        do {
            saved = try Data(contentsOf: url)
        } catch {
            throw SpacesError.Failed(code: "signer_unavailable")
        }
        do {
            return try P256.Signing.PrivateKey(rawRepresentation: saved)
        } catch {
            throw SpacesError.Failed(code: "signer_unavailable")
        }
    }
    #else
    private func loadKey(alias: String) throws -> SecureEnclave.P256.Signing.PrivateKey {
        let url = try fileURL(for: alias)
        let saved: Data
        do {
            saved = try Data(contentsOf: url)
        } catch {
            throw SpacesError.Failed(code: "signer_unavailable")
        }
        do {
            return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: saved)
        } catch {
            throw SpacesError.Failed(code: "signer_unavailable")
        }
    }
    #endif

    func createKey(spaceId: Data) throws -> HostedKeyCreated {
        guard spaceId.count == 16 else {
            throw SpacesError.Failed(code: "invalid_request")
        }
        Self.lock.lock()
        defer { Self.lock.unlock() }
        var nonce = Data(count: 8)
        let status = nonce.withUnsafeMutableBytes { buf in
            SecRandomCopyBytes(kSecRandomDefault, 8, buf.baseAddress!)
        }
        guard status == errSecSuccess else {
            throw SpacesError.Failed(code: "storage_unavailable")
        }
        let hexSpace = spaceId.map { String(format: "%02x", $0) }.joined()
        let hexNonce = nonce.map { String(format: "%02x", $0) }.joined()
        let alias = "\(Self.prefix)\(hexSpace)-\(hexNonce)"
        let url = try fileURL(for: alias)
        do {
            #if targetEnvironment(simulator)
            let key = P256.Signing.PrivateKey()
            try key.rawRepresentation.write(to: url, options: [.atomic, .completeFileProtection])
            return HostedKeyCreated(alias: alias, publicKeySec1: key.publicKey.x963Representation)
            #else
            guard let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil
            ) else {
                throw SpacesError.Failed(code: "storage_unavailable")
            }
            let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
            try key.dataRepresentation.write(to: url, options: [.atomic, .completeFileProtection])
            return HostedKeyCreated(alias: alias, publicKeySec1: key.publicKey.x963Representation)
            #endif
        } catch let error as SpacesError {
            throw error
        } catch {
            throw SpacesError.Failed(code: "storage_unavailable")
        }
    }

    func publicKeySec1(alias: String) throws -> Data {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        return try loadKey(alias: alias).publicKey.x963Representation
    }

    func signDer(alias: String, record: Data) throws -> Data {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let key = try loadKey(alias: alias)
        do {
            return try key.signature(for: record).derRepresentation
        } catch {
            throw SpacesError.Failed(code: "signer_unavailable")
        }
    }

    func deleteKey(alias: String) {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        guard let url = try? fileURL(for: alias) else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
#endif
