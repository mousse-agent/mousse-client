import Capacitor
import Foundation
import LocalAuthentication

/// A change of who may use a bot, and an answer from private notes, need the person: Face ID, Touch ID or the passcode,
/// asked for here, under the page. The page can neither skip it nor say it was given. A phone without a passcode has
/// nothing to ask for. The same rule as `needsSystemConsent` in src/ui/groups/groupPermissions.ts: a plain no, or an end,
/// gives nobody anything and needs no prompt. Whatever is not exactly that does.
enum MousseConsent {
    private static let methods: Set<String> = [
        "groups.roles.save", "groups.roles.remove", "groups.rights.save", "groups.rights.agree",
        "groups.personal.add", "groups.approvals.decide", "groups.approvals.revise", "groups.approvals.end",
        "groups.requests.confirm", "groups.requests.mine",
    ]

    /// Whether the person is asked first, and the input to send. It decides on the input that is then sent. A plain no goes
    /// as it was read here: a field given twice, which the client may read the other way, goes once.
    static func check(_ method: String?, _ inputJson: String) -> (asks: Bool, inputJson: String) {
        guard let method, methods.contains(method), method != "groups.approvals.end" else { return (false, inputJson) }
        guard let input = try? JSONSerialization.jsonObject(with: Data(inputJson.utf8)) as? [String: Any],
              isPlainNo(method, input),
              let read = try? JSONSerialization.data(withJSONObject: input) else { return (true, inputJson) }
        return (false, String(decoding: read, as: UTF8.self))
    }

    private static func isPlainNo(_ method: String, _ input: [String: Any]) -> Bool {
        switch method {
        case "groups.approvals.decide": return (input["decision"] as? String) == "reject"
        case "groups.requests.confirm", "groups.rights.agree": return isFalse(input["yes"])
        default: return false
        }
    }

    /// `as? Bool` would take the number 0 for false.
    private static func isFalse(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return false }
        return !number.boolValue
    }

    static func ask() async -> Bool {
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            return problem?.code == LAError.passcodeNotSet.rawValue
        }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Confirm this change in your Group.")) ?? false
    }
}

/// The phone-local Groups capability (`PhoneGroups` in `src/ui/groups/native.ts`), backed by an enrolled Spaces
/// profile (`PhoneSpacesProfile`, docs/phone-spaces.md). Never reached through a paired computer. Without an
/// enrolled profile, or in a build without the Rust bindings, `session()` reports Groups as unavailable.
@objc(MousseGroupsPlugin)
public class MousseGroupsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MousseGroupsPlugin"
    public let jsName = "MousseGroups"
    public let pluginMethods: [CAPPluginMethod] = ["session", "request"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// PhoneSpacesProfile wants one caller at a time, outside any Tokio runtime.
    private let worker = DispatchQueue(label: "com.ryspa.mousse.groups")
    /// Only older pages (`groups.history`) run beside `worker`, as they may take long and nobody waits for them: the
    /// profile itself lets every other call go first.
    private let older = DispatchQueue(label: "com.ryspa.mousse.groups.older", attributes: .concurrent)
    private struct Opened {
        var backend: MousseGroupsBackend?
        var profileId = ""
        var sessionId = ""
    }
    /// Written once, on `worker`; read on both queues.
    private let opened = Locked(Opened())

    override public func load() {
        worker.async {
            self.open()
            #if DEBUG && targetEnvironment(simulator)
            NSLog("MousseGroups channelsV1=%@", self.opened.value.backend != nil ? "true" : "false")
            #endif
        }
    }

    deinit {
        let backend = opened.value.backend
        worker.async { backend?.shutdown() }
    }

    /// Opens the enrolled profile, if there is one. Runs on `worker`.
    private func open() {
        guard let root = MousseGroupsStore.root(), (try? MousseGroupsStore.protect(root: root)) != nil,
              let data = try? Data(contentsOf: root.appendingPathComponent("profile.json")),
              let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = record["profileId"] as? String,
              let backend = MousseGroupsBackend.open(root: root, record: record) else { return }
        opened.value = Opened(backend: backend, profileId: id, sessionId: UUID().uuidString)
    }

    @objc func session(_ call: CAPPluginCall) {
        worker.async {
            let opened = self.opened.value
            let ready = opened.backend != nil
            call.resolve([
                "sessionId": opened.sessionId,
                "profileId": opened.profileId,
                "channelsV1": ready,
                "chatV1": ready,
                "audienceV1": ready,
                "permissionMethods": opened.backend?.permissionMethods() ?? [],
                "manageV1": ready,
                // Group edits are not mapped yet; chatV1 gates sending on its own.
                "writable": false,
            ])
        }
    }

    @objc func request(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId")
        let method = call.getString("method") ?? ""
        let input = call.getObject("input") ?? [:]
        guard let data = try? JSONSerialization.data(withJSONObject: input) else { return call.reject("unavailable", "unavailable") }
        let checked = MousseConsent.check(method, String(decoding: data, as: UTF8.self))
        guard checked.asks else { return ask(call, sessionId, method, checked.inputJson) }
        Task {
            guard await MousseConsent.ask() else { return call.reject("not_confirmed", "not_confirmed") }
            self.ask(call, sessionId, method, checked.inputJson)
        }
    }

    private func ask(_ call: CAPPluginCall, _ sessionId: String?, _ method: String, _ inputJson: String) {
        let asked = DispatchTime.now().uptimeNanoseconds
        (method == "groups.history" ? older : worker).async {
            let opened = self.opened.value
            guard let backend = opened.backend, sessionId == opened.sessionId else { return call.reject("closed", "closed") }
            // How long it waited for its turn, so a read the app gave up on meanwhile is not made.
            let waitedMs = (DispatchTime.now().uptimeNanoseconds - asked) / 1_000_000
            do {
                let reply = try backend.request(method, inputJson, waitedMs)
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

/// A value read and written from any queue.
private final class Locked<Value> {
    private let lock = NSLock()
    private var held: Value

    init(_ value: Value) { held = value }

    var value: Value {
        get {
            lock.lock()
            defer { lock.unlock() }
            return held
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            held = newValue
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
///    enrollments: [{ groupId: hex, devicePublicKey: b64, keyAlias }], servers }`.
/// The optional `servers` lists further private servers, each with its own `address` to `enrollments` as above.
final class MousseGroupsBackend {
    private let profile: PhoneSpacesProfile

    private init(profile: PhoneSpacesProfile) {
        self.profile = profile
    }

    static func open(root: URL, record: [String: Any]) -> MousseGroupsBackend? {
        guard let id = record["profileId"] as? String, let profileId = hex(id), let first = server(record) else { return nil }
        var servers: [SpacesServer] = []
        var entries = first.entries
        if let value = record["servers"] {
            guard let rows = value as? [[String: Any]] else { return nil }
            for row in rows {
                guard let next = server(row) else { return nil }
                servers.append(next.trust)
                entries += next.entries
            }
        }
        do {
            let directory = try MousseGroupsStore.privateDirectory(root: root, profileId: id)
            let config = SpacesProfileConfig(
                privateRoot: directory.path, profileId: profileId, address: first.trust.address, caDer: first.trust.caDer,
                spkiSha256: first.trust.spkiSha256, serverPublicKeySec1: first.trust.serverPublicKeySec1,
                enrollments: first.trust.enrollments, servers: servers
            )
            let keys = MousseGroupsKeys(keys: root.appendingPathComponent("keys", isDirectory: true), entries: entries)
            return MousseGroupsBackend(profile: try PhoneSpacesProfile(config: config, signer: keys))
        } catch {
            return nil
        }
    }

    /// The permission calls this build of the client has.
    func permissionMethods() -> [String] { profile.permissionMethods() }

    func request(_ operation: String, _ inputJson: String, _ waitedMs: UInt64) throws -> String {
        do {
            return try profile.request(operation: operation, inputJson: inputJson, waitedMs: waitedMs)
        } catch SpacesError.Failed(let code) {
            throw MousseGroupsFailure(code: code)
        }
    }

    func shutdown() {
        try? profile.shutdown()
    }

    private static func server(_ record: [String: Any]) -> (trust: SpacesServer, entries: [MousseGroupsKeys.Entry])? {
        func b64(_ key: String, _ from: [String: Any]) -> Data? {
            (from[key] as? String).flatMap { Data(base64Encoded: $0) }
        }
        guard let address = record["address"] as? String, let ca = b64("caDer", record),
              let spki = b64("spkiSha256", record), let key = b64("serverPublicKey", record),
              let rows = record["enrollments"] as? [[String: Any]] else { return nil }
        var entries: [MousseGroupsKeys.Entry] = []
        for row in rows {
            guard let group = (row["groupId"] as? String).flatMap(hex), let device = b64("devicePublicKey", row),
                  let alias = row["keyAlias"] as? String else { return nil }
            entries.append(.init(group: group, publicKey: device, alias: alias))
        }
        let trust = SpacesServer(
            address: address, caDer: ca, spkiSha256: spki, serverPublicKeySec1: key,
            enrollments: entries.map { SpacesEnrollment(groupId: $0.group, devicePublicKeySec1: $0.publicKey) }
        )
        return (trust, entries)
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
    func permissionMethods() -> [String] { [] }
    func request(_ operation: String, _ inputJson: String, _ waitedMs: UInt64) throws -> String { throw MousseGroupsFailure(code: "unavailable") }
    func shutdown() {}
}
#endif
