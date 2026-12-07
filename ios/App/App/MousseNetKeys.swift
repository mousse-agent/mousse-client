#if canImport(mousse_phone_netFFI)
import CryptoKit
import Foundation
#if !targetEnvironment(simulator)
import Security
#endif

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

    func signRaw(record: Data) throws -> Data {
        do {
            return try key.signature(for: record).rawRepresentation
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
#endif
