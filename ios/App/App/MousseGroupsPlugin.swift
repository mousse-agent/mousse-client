import Capacitor
import Foundation

/// The phone-local Groups capability (`PhoneGroups` in `src/ui/groups/native.ts`), backed by an enrolled Spaces
/// profile (`PhoneSpacesProfile`, docs/phone-spaces.md). Never reached through a paired computer. Without an
/// enrolled profile, or in a build without the Rust bindings, `session()` reports Groups as unavailable.
@objc(MousseGroupsPlugin)
public class MousseGroupsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MousseGroupsPlugin"
    public let jsName = "MousseGroups"
    public let pluginMethods: [CAPPluginMethod] = ["session", "protectInput", "request"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// PhoneSpacesProfile wants one caller at a time, outside any Tokio runtime.
    private let worker = DispatchQueue(label: "com.ryspa.mousse.groups")
    private var backend: MousseGroupsBackend?
    private var channelsV1: Bool { backend != nil }
    private var profileId = ""
    private var sessionId = ""

    private static let operations = [
        "groups.list": "List", "groups.info": "Info", "groups.channels.info": "ChannelInfo",
        "groups.open": "Open", "groups.send": "Send",
        "groups.join.preview": "JoinPreview",
        "groups.join": "Join",
        "groups.join.status": "JoinStatus",
        "groups.pending.list": "PendingList",
        "groups.pending.decide": "PendingDecide",
        "groups.leave": "Leave",
        "groups.delete": "Delete",
        "groups.commands.status": "CommandStatus",
    ]

    override public func load() {
        worker.async {
            self.open()
            #if DEBUG && targetEnvironment(simulator)
            NSLog("MousseGroups channelsV1=%@", self.channelsV1 ? "true" : "false")
            #endif
        }
    }

    deinit {
        let backend = self.backend
        worker.async { backend?.shutdown() }
    }

    /// Opens the enrolled profile, if there is one. Runs on `worker`.
    private func open() {
        guard let root = MousseGroupsStore.root(), (try? MousseGroupsStore.protect(root: root)) != nil,
              let data = try? Data(contentsOf: root.appendingPathComponent("profile.json")),
              let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = record["profileId"] as? String,
              let opened = MousseGroupsBackend.open(root: root, record: record) else { return }
        backend = opened
        profileId = id
        sessionId = UUID().uuidString
    }

    @objc func session(_ call: CAPPluginCall) {
        worker.async {
            call.resolve([
                "sessionId": self.sessionId,
                "profileId": self.profileId,
                "channelsV1": self.channelsV1,
                "chatV1": self.channelsV1,
                "manageV1": self.channelsV1,
                // Group edits are not mapped yet; chatV1 gates sending on its own.
                "writable": false,
            ])
        }
    }

    @objc func protectInput(_ call: CAPPluginCall) {
        call.reject("unsupported", "unsupported")
    }

    @objc func request(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId")
        let method = call.getString("method") ?? ""
        let input = call.getObject("input") ?? [:]
        worker.async {
            guard let backend = self.backend, sessionId == self.sessionId else { return call.reject("closed", "closed") }
            guard let operation = Self.operations[method] else { return call.reject("unsupported", "unsupported") }
            do {
                let json = String(decoding: try JSONSerialization.data(withJSONObject: input), as: UTF8.self)
                let reply = try backend.request(operation, json)
                guard let object = try JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any] else {
                    return call.reject("unavailable", "unavailable")
                }
                call.resolve(object)
            } catch let failure as MousseGroupsFailure {
                call.reject(failure.code, failure.code)
            } catch {
                call.reject("unavailable", "unavailable")
            }
        }
    }
}

struct MousseGroupsFailure: Error {
    let code: String
}

/// Where a provisioned profile lives: `profile.json` (written by enrollment, never by the WebView), device key
/// blobs and the client's private database directory, all in Application Support and excluded from backup.
enum MousseGroupsStore {
    static func root() -> URL? {
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return support.appendingPathComponent("mousse-groups", isDirectory: true)
    }

    /// Keeps the whole store (`profile.json`, `keys/` and every profile) out of iCloud and computer backups, with
    /// complete file protection. Called on every open, since replacing files can drop the backup flag.
    static func protect(root: URL) throws {
        let manager = FileManager.default
        try manager.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var items = [root]
        if let walk = manager.enumerator(at: root, includingPropertiesForKeys: nil) {
            for case let url as URL in walk { items.append(url) }
        }
        for var item in items {
            try manager.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: item.path)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try item.setResourceValues(values)
        }
    }

    /// A private directory (mode 0700, no backup) for this profile's database.
    static func privateDirectory(root: URL, profileId: String) throws -> URL {
        var directory = root.appendingPathComponent(profileId, isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory
    }
}

#if canImport(mousse_phone_netFFI)
import CryptoKit
#if !targetEnvironment(simulator)
import Security
#endif

/// The opened `PhoneSpacesProfile`. The record:
/// `{ profileId: hex, address, caDer: b64, spkiSha256: b64, serverPublicKey: b64,
///    enrollments: [{ groupId: hex, devicePublicKey: b64, keyAlias }] }`.
final class MousseGroupsBackend {
    private let profile: PhoneSpacesProfile

    private init(profile: PhoneSpacesProfile) {
        self.profile = profile
    }

    static func open(root: URL, record: [String: Any]) -> MousseGroupsBackend? {
        func b64(_ key: String, _ from: [String: Any] = record) -> Data? {
            (from[key] as? String).flatMap { Data(base64Encoded: $0) }
        }
        guard let id = record["profileId"] as? String, let profileId = hex(id),
              let address = record["address"] as? String,
              let ca = b64("caDer"), let spki = b64("spkiSha256"), let server = b64("serverPublicKey"),
              let rows = record["enrollments"] as? [[String: Any]] else { return nil }
        var entries: [MousseGroupsKeys.Entry] = []
        for row in rows {
            guard let group = (row["groupId"] as? String).flatMap(hex), let key = b64("devicePublicKey", row),
                  let alias = row["keyAlias"] as? String else { return nil }
            entries.append(.init(group: group, publicKey: key, alias: alias))
        }
        do {
            let directory = try MousseGroupsStore.privateDirectory(root: root, profileId: id)
            let config = SpacesProfileConfig(
                privateRoot: directory.path, profileId: profileId, address: address, caDer: ca,
                spkiSha256: spki, serverPublicKeySec1: server,
                enrollments: entries.map { SpacesEnrollment(groupId: $0.group, devicePublicKeySec1: $0.publicKey) }
            )
            let keys = MousseGroupsKeys(keys: root.appendingPathComponent("keys", isDirectory: true), entries: entries)
            return MousseGroupsBackend(profile: try PhoneSpacesProfile(config: config, signer: keys))
        } catch {
            return nil
        }
    }

    func request(_ operation: String, _ inputJson: String) throws -> String {
        let value: SpacesOperation
        switch operation {
        case "List": value = .list
        case "Info": value = .info
        case "ChannelInfo": value = .channelInfo
        case "Open": value = .open
        case "Send": value = .send
        case "JoinPreview": value = .joinPreview
        case "Join": value = .join
        case "JoinStatus": value = .joinStatus
        case "PendingList": value = .pendingList
        case "PendingDecide": value = .pendingDecide
        case "Leave": value = .leave
        case "Delete": value = .delete
        case "CommandStatus": value = .commandStatus
        default: throw MousseGroupsFailure(code: "unsupported")
        }
        do {
            return try profile.request(operation: value, inputJson: inputJson)
        } catch SpacesError.Failed(let code) {
            throw MousseGroupsFailure(code: code)
        }
    }

    func shutdown() {
        try? profile.shutdown()
    }

    private static func hex(_ text: String) -> Data? {
        guard text.count % 2 == 0 else { return nil }
        var bytes: [UInt8] = []
        var index = text.startIndex
        while index < text.endIndex {
            let next = text.index(index, offsetBy: 2)
            guard let byte = UInt8(text[index..<next], radix: 16) else { return nil }
            bytes.append(byte)
            index = next
        }
        return Data(bytes)
    }
}

/// Device keys for Groups: P-256 keys in the Secure Enclave (a file-protected software key on the simulator), one
/// per enrollment, stored as `keys/<keyAlias>`. A Secure Enclave key blob only reopens in the enclave that made it.
/// Signs only when the Group and the key's public point both match the enrollment. Never logs what it signs.
final class MousseGroupsKeys: PlatformSpacesSigner {
    struct Entry {
        let group: Data
        let publicKey: Data
        let alias: String
    }

    private let keys: URL
    private let entries: [Entry]

    init(keys: URL, entries: [Entry]) {
        self.keys = keys
        self.entries = entries
    }

    func signDer(groupId: Data, devicePublicKeySec1: Data, purpose: SpacesPurpose, record: Data) throws -> Data {
        let unavailable = SpacesError.Failed(code: "signer_unavailable")
        guard let entry = entries.first(where: { $0.group == groupId && $0.publicKey == devicePublicKeySec1 }),
              !entry.alias.contains("/"),
              let saved = try? Data(contentsOf: keys.appendingPathComponent(entry.alias)) else { throw unavailable }
        do {
            #if targetEnvironment(simulator)
            let key = try P256.Signing.PrivateKey(rawRepresentation: saved)
            #else
            let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: saved)
            #endif
            // A replaced key must not sign for the old enrollment.
            guard key.publicKey.x963Representation == entry.publicKey else { throw unavailable }
            return try key.signature(for: record).derRepresentation
        } catch {
            throw unavailable
        }
    }
}
#else
/// Builds without the Rust bindings: Groups stay unavailable.
final class MousseGroupsBackend {
    static func open(root: URL, record: [String: Any]) -> MousseGroupsBackend? { nil }
    func request(_ operation: String, _ inputJson: String) throws -> String { throw MousseGroupsFailure(code: "unavailable") }
    func shutdown() {}
}
#endif
