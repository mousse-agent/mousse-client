import Capacitor
import Foundation
import LocalAuthentication
import Network
import Security
import UIKit

/// A change of who may use a bot, and an answer from private notes, need the person: Face ID, Touch ID or the passcode,
/// asked for here, under the page. The page can neither skip it nor say it was given. A phone without a passcode has
/// nothing to ask for. The same rule as `needsSystemConsent` in src/ui/groups/groupPermissions.ts: a plain no, or an end,
/// gives nobody anything and needs no prompt. Whatever is not exactly that does.
enum MousseConsent {
    private static let methods: Set<String> = [
        "groups.roles.save", "groups.roles.remove", "groups.rights.save", "groups.rights.agree",
        "groups.personal.add", "groups.approvals.decide", "groups.approvals.revise", "groups.approvals.end",
        "groups.requests.confirm", "groups.requests.mine",
        "groups.tools.signIn", "groups.tools.remove",
        // The phone's own: trusting a private server, always. Its review asks nothing.
        "groups.server.trust",
    ]

    /// Whether the person is asked first, and the input to send. It decides on the input that is then sent. A plain no goes
    /// as it was read here. A field named twice anywhere in it may be read either way, here or by the client: that is never
    /// a plain no, and the person is asked.
    static func check(_ method: String?, _ inputJson: String) -> (asks: Bool, inputJson: String) {
        guard let method, methods.contains(method), method != "groups.approvals.end" else { return (false, inputJson) }
        guard !namedTwice(inputJson), let input = try? JSONSerialization.jsonObject(with: Data(inputJson.utf8)) as? [String: Any],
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

    /// Whether some object in `text` names a field twice, compared as the decoded names. A name that can't be decoded
    /// counts as twice. As `MousseConsent.namedTwice` on Android.
    static func namedTwice(_ text: String) -> Bool {
        let chars = Array(text.utf16)
        let quote = UInt16(UInt8(ascii: "\"")), slash = UInt16(UInt8(ascii: "\\")), colon = UInt16(UInt8(ascii: ":"))
        let open = UInt16(UInt8(ascii: "{")), list = UInt16(UInt8(ascii: "[")), close = UInt16(UInt8(ascii: "}")), end = UInt16(UInt8(ascii: "]"))
        let space: Set<UInt16> = [0x20, 0x09, 0x0a, 0x0d]
        // One entry for each open object or array; nil for an array.
        var levels: [Set<String>?] = []
        var at = 0
        while at < chars.count {
            switch chars[at] {
            case open: levels.append([])
            case list: levels.append(nil)
            case close, end: _ = levels.popLast()
            case quote:
                let start = at
                at += 1
                while at < chars.count, chars[at] != quote { at += chars[at] == slash ? 2 : 1 }
                var next = at + 1
                while next < chars.count, space.contains(chars[next]) { next += 1 }
                if next < chars.count, chars[next] == colon {
                    let literal = String(decoding: chars[start..<min(at + 1, chars.count)], as: UTF16.self)
                    guard let name = (try? JSONSerialization.jsonObject(with: Data(literal.utf8), options: .fragmentsAllowed)) as? String else { return true }
                    if let index = levels.indices.last, levels[index] != nil {
                        if levels[index]!.contains(name) { return true }
                        levels[index]!.insert(name)
                    }
                }
            default: break
            }
            at += 1
        }
        return false
    }

    /// One prompt at a time: a request while one is open waits its turn, and each is answered by its own prompt. The
    /// system ends a prompt when the app goes away, which is a no.
    private actor Turns {
        private var last: Task<Bool, Never>?
        func next(_ prompt: @escaping @Sendable () async -> Bool) async -> Bool {
            let before = last
            let mine = Task { _ = await before?.value; return await prompt() }
            last = mine
            return await mine.value
        }
    }
    private static let turns = Turns()

    static func ask() async -> Bool {
        await turns.next { await MousseConsent.prompt() }
    }

    private static func prompt() async -> Bool {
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
    public let pluginMethods: [CAPPluginMethod] = ["session", "request", "watch", "unwatch", "prepare"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// PhoneSpacesProfile wants one caller at a time, outside any Tokio runtime.
    private let worker = DispatchQueue(label: "com.ryspa.mousse.groups")
    /// Only older pages and pictures of people run beside `worker`, as they may take long and nobody waits for them: the
    /// profile itself lets every other call go first.
    private static let besides = ["groups.history", "groups.picture.read"]
    private let beside = DispatchQueue(label: "com.ryspa.mousse.groups.beside", attributes: .concurrent)
    private struct Opened {
        var backend: MousseGroupsBackend?
        var profileId = ""
        var sessionId = ""
    }
    /// Written once, on `worker`; read on every queue.
    private let opened = Locked(Opened())

    /// Watches, and what they go by (the app in front, the network). None of it waits for a running request, so it has a
    /// queue of its own. There a watch and its unwatch keep their order.
    private let live = DispatchQueue(label: "com.ryspa.mousse.groups.live")
    private let paths = NWPathMonitor()
    /// These three only on `live`.
    private var front = false
    private var watched: Set<String> = []
    private var route = GroupsRoute()

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(cameToFront), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(wentAway), name: UIApplication.didEnterBackgroundNotification, object: nil)
        DispatchQueue.main.async { [weak self] in self?.show(UIApplication.shared.applicationState != .background) }
        paths.pathUpdateHandler = { [weak self] path in
            guard let self, self.route.changed(to: path) else { return }
            self.opened.value.backend?.networkChanged()
        }
        paths.start(queue: live)
        worker.async {
            self.open()
            #if DEBUG && targetEnvironment(simulator)
            NSLog("MousseGroups channelsV1=%@", self.opened.value.backend != nil ? "true" : "false")
            #endif
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        paths.cancel()
        let backend = opened.value.backend
        let groups = watched
        worker.async {
            for group in groups { backend?.unwatch(group) }
            backend?.shutdown()
        }
    }

    @objc private func cameToFront() { show(true) }
    @objc private func wentAway() { show(false) }

    /// Before the profile is open this is only kept: `open()` tells it.
    private func show(_ front: Bool) {
        live.async {
            self.front = front
            self.opened.value.backend?.setForeground(front)
        }
    }

    /// Opens the enrolled profile, if there is one, or else a local one made before. Runs on `worker`.
    private func open() {
        guard let root = MousseGroupsStore.root(), (try? MousseGroupsStore.protect(root: root)) != nil else { return }
        let file = root.appendingPathComponent("profile.json")
        guard FileManager.default.fileExists(atPath: file.path) else {
            if case .id(let id) = MousseLocalProfile.read(root: root) { _ = try? openLocal(root: root, id: id) }
            return
        }
        guard let data = try? Data(contentsOf: file),
              let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = record["profileId"] as? String,
              let backend = MousseGroupsBackend.open(root: root, record: record) else { return }
        use(backend, id: id)
    }

    /// Runs on `worker`. Throws `MousseGroupsFailure` `unavailable` where the client can't open a local profile.
    private func openLocal(root: URL, id: String) throws {
        use(try MousseGroupsBackend.openLocal(root: root, profileId: id), id: id)
    }

    private func use(_ backend: MousseGroupsBackend, id: String) {
        backend.listen { [weak self] json in
            guard let event = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else { return }
            self?.notifyListeners("groups.changed", data: event)
        }
        opened.value = Opened(backend: backend, profileId: id, sessionId: UUID().uuidString)
        live.async { backend.setForeground(self.front) }
    }

    /// Capacitor calls this on each page load, then without a call. Nobody listens to what the last page watched, and a
    /// watch that goes on would not tell the new one that it is up.
    override public func removeAllListeners(_ call: CAPPluginCall?) {
        if let call { return super.removeAllListeners(call) }
        eventListeners?.removeAllObjects()
        live.async {
            for group in self.watched { self.opened.value.backend?.unwatch(group) }
            self.watched.removeAll()
        }
    }

    @objc func watch(_ call: CAPPluginCall) {
        let given = call.getArray("channelIds") ?? []
        let channels = given.compactMap { $0 as? String }.filter { !$0.isEmpty }
        // The channels whose messages the page keeps, each with the last place it has: empty where it has none.
        let places = (call.getObject("places") ?? [:]).mapValues { $0 as? String ?? "" }
        onLive(call) { plugin, backend, groupId in
            guard !channels.isEmpty, channels.count == given.count else { throw MousseGroupsFailure(code: "invalid_request") }
            try backend.watch(groupId, channels, places)
            plugin.watched.insert(groupId)
        }
    }

    @objc func unwatch(_ call: CAPPluginCall) {
        onLive(call) { plugin, backend, groupId in
            plugin.watched.remove(groupId)
            backend.unwatch(groupId)
        }
    }

    private func onLive(_ call: CAPPluginCall, _ work: @escaping (MousseGroupsPlugin, MousseGroupsBackend, String) throws -> Void) {
        let sessionId = call.getString("sessionId")
        let groupId = call.getString("groupId") ?? ""
        live.async {
            let opened = self.opened.value
            guard let backend = opened.backend, sessionId == opened.sessionId else { return call.reject("closed", "closed") }
            guard !groupId.isEmpty else { return call.reject("invalid_request", "invalid_request") }
            do {
                try work(self, backend, groupId)
                call.resolve()
            } catch let failure as MousseGroupsFailure {
                call.reject(failure.code, failure.code)
            } catch {
                call.reject("unavailable", "unavailable")
            }
        }
    }

    /// Asked only when the person opens a link to a private server or sets one up, never at start. Answers `{}` once a
    /// private session exists. Whatever profile is open stays; without one a local profile is made once and opened, and
    /// the page hears `sessionChanged` once. `broken_profile`: a kept profile that can't be read, which is never replaced;
    /// `storage_unavailable`: nothing could be saved.
    @objc func prepare(_ call: CAPPluginCall) {
        worker.async {
            if self.opened.value.backend == nil {
                guard let root = MousseGroupsStore.root() else { return call.reject("storage_unavailable", "storage_unavailable") }
                do {
                    // Enrolled, but it didn't open: never put another in its place.
                    if FileManager.default.fileExists(atPath: root.appendingPathComponent("profile.json").path) {
                        throw MousseGroupsFailure(code: "broken_profile")
                    }
                    try self.openLocal(root: root, id: try MousseLocalProfile.ensure(root: root))
                } catch let failure as MousseGroupsFailure {
                    return call.reject(failure.code, failure.code)
                } catch {
                    return call.reject("unavailable", "unavailable")
                }
                self.notifyListeners("sessionChanged", data: [:])
            }
            call.resolve([:])
        }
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
                "watchV1": ready,
                // No session yet, and `prepare` can make one.
                "prepareV1": !ready && MousseGroupsBackend.opensLocal,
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
        (Self.besides.contains(method) ? beside : worker).async {
            let opened = self.opened.value
            guard let backend = opened.backend, sessionId == opened.sessionId else { return call.reject("closed", "closed") }
            // How long it waited for its turn, so a read the app gave up on meanwhile is not made.
            let waitedMs = (DispatchTime.now().uptimeNanoseconds - asked) / 1_000_000
            do {
                let reply = try backend.request(method, inputJson, waitedMs)
                if let object = try mousseAnswer(reply) { call.resolve(object) } else { call.resolve() }
            } catch let failure as MousseGroupsFailure {
                call.reject(failure.code, failure.code)
            } catch {
                call.reject("unavailable", "unavailable")
            }
        }
    }
}

/// Says when iOS puts the app on another network, or gives it one back. The first is where the app starts, not a change.
private struct GroupsRoute {
    private var current: [String]?
    private var lost = false

    mutating func changed(to path: NWPath) -> Bool {
        guard path.status == .satisfied else {
            lost = current != nil
            return false
        }
        // Another Wi-Fi has the same interface, but as a rule another gateway.
        let now = path.availableInterfaces.prefix(1).map { $0.name } + path.gateways.map { "\($0)" }
        defer {
            current = now
            lost = false
        }
        return current != nil && (lost || current != now)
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

/// The ID of a local profile, made once when the person first connects to a private server from this phone
/// (docs/phone-spaces.md, "Private server enrollment"). Only the ID is kept here: the client keeps the servers it trusts in
/// its own database. `profile.json`, where there is one, wins and is never touched. Used on `worker` only.
enum MousseLocalProfile {
    static let name = "local-profile"

    enum Kept: Equatable {
        case none
        case id(String)
        /// There, but no ID that can be read. Never replaced: the Groups in its profile would be lost.
        case broken
    }

    static func read(root: URL) -> Kept {
        let file = root.appendingPathComponent(name)
        var folder: ObjCBool = false
        guard FileManager.default.fileExists(atPath: file.path, isDirectory: &folder) else { return .none }
        guard !folder.boolValue, let data = try? Data(contentsOf: file),
              let text = String(data: data, encoding: .ascii),
              text.count == 32, text.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) }) else { return .broken }
        return .id(text)
    }

    /// The ID, made now if there is none. `.atomic` writes a new file and moves it in place, so a crash leaves none or a
    /// whole one; complete file protection, mode 0700 for the folder and no backup, as `MousseGroupsStore.protect`.
    static func ensure(root: URL) throws -> String {
        switch read(root: root) {
        case .id(let id): return id
        case .broken: throw MousseGroupsFailure(code: "broken_profile")
        case .none: break
        }
        var bytes = [UInt8](repeating: 0, count: 16)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw MousseGroupsFailure(code: "storage_unavailable")
        }
        let id = bytes.map { String(format: "%02x", $0) }.joined()
        do {
            try MousseGroupsStore.protect(root: root)
            try Data(id.utf8).write(to: root.appendingPathComponent(name), options: [.atomic, .completeFileProtection])
            try MousseGroupsStore.protect(root: root)
        } catch {
            throw MousseGroupsFailure(code: "storage_unavailable")
        }
        return id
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

    /// A clean local profile: its private folder as `open` makes it, its 16-byte ID and a signer with no keys yet
    /// (`PhoneSpacesProfile.local`). An ID of another form is a broken record, never sent (`broken_profile`); a client
    /// that refuses to open leaves no profile behind (`unavailable`).
    static func openLocal(root: URL, profileId: String) throws -> MousseGroupsBackend {
        guard profileId.count == 32, profileId.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) }),
              let id = hex(profileId), id.count == 16 else { throw MousseGroupsFailure(code: "broken_profile") }
        do {
            let directory = try MousseGroupsStore.privateDirectory(root: root, profileId: profileId)
            let keys = MousseGroupsKeys(keys: root.appendingPathComponent("keys", isDirectory: true), entries: [])
            return MousseGroupsBackend(profile: try PhoneSpacesProfile.local(privateRoot: directory.path, profileId: id, signer: keys))
        } catch {
            throw MousseGroupsFailure(code: "unavailable")
        }
    }
    /// Whether `openLocal` can work in this build.
    static let opensLocal = true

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

    /// `changed` hears of every watched Group. This and the calls below never wait for a running `request`.
    func listen(_ changed: @escaping (String) -> Void) { profile.setGroupsListener(listener: Changes(changed)) }

    /// Watches these channels until `unwatch`. Called again, it only changes them.
    func watch(_ groupId: String, _ channelIds: [String], _ places: [String: String]) throws {
        do {
            _ = try profile.watch(groupId: groupId, channelIds: channelIds, places: places)
        } catch SpacesError.Failed(let code) {
            throw MousseGroupsFailure(code: code)
        }
    }

    func unwatch(_ groupId: String) { profile.unwatch(groupId: groupId) }

    /// Whether the app is in front. Not, until told: a watch is up only while it is.
    func setForeground(_ open: Bool) { profile.setForeground(open: open) }

    func networkChanged() { profile.networkChanged() }

    private final class Changes: GroupsEvents, @unchecked Sendable {
        private let changed: (String) -> Void
        init(_ changed: @escaping (String) -> Void) { self.changed = changed }
        func groupsChanged(eventJson: String) { changed(eventJson) }
    }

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
    static func openLocal(root: URL, profileId: String) throws -> MousseGroupsBackend { throw MousseGroupsFailure(code: "unavailable") }
    /// Whether `openLocal` can work in this build.
    static let opensLocal = false
    func permissionMethods() -> [String] { [] }
    func listen(_ changed: @escaping (String) -> Void) {}
    func watch(_ groupId: String, _ channelIds: [String], _ places: [String: String]) throws { throw MousseGroupsFailure(code: "unavailable") }
    func unwatch(_ groupId: String) {}
    func setForeground(_ open: Bool) {}
    func networkChanged() {}
    func request(_ operation: String, _ inputJson: String, _ waitedMs: UInt64) throws -> String { throw MousseGroupsFailure(code: "unavailable") }
    func shutdown() {}
}
#endif
