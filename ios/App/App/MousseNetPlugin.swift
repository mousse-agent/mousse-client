import Capacitor
import Foundation
import UIKit

/// The control plane of the embedded mousse-net engine (`MousseNetPluginInterface` in
/// `src/net/engine/contract.ts`). App traffic does not pass through here: it rides the loopback byte
/// path that start() returns. Builds without the Rust engine bindings keep the plugin, which then
/// answers every call with "unavailable".
@objc(MousseNetPlugin)
public class MousseNetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MousseNetPlugin"
    public let jsName = "MousseNet"
    public let pluginMethods: [CAPPluginMethod] = [
        "plusOpen", "plusStatus", "plusLinkStart", "plusLinkCode", "plusLinkCancel", "plusUnlink", "accountStatus",
        "accountDevices", "accountRefresh", "accountConnect", "accountDisconnect", "accountShortId",
        "hostedSession", "hostedRequest", "hostedWatch", "hostedUnwatch", "start", "stop", "engineProtocol", "bytePathEndpoint", "listComputers", "connectionInfo",
        "reaches", "forgetComputer", "proofContext", "probeDirectNow", "parsePairingInput", "startPairing", "pairWithIp",
        "cancelPairing", "onForeground", "onBackground", "onNetworkChange", "perfSpans",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// Calls in flight by callback id, cancelled when the plugin goes away.
    private var tasks: [String: Task<Void, Never>] = [:]
    private let tasksLock = NSLock()

    /// Starts the engine before the WebView finishes loading. Called from MainViewController.
    static func prewarm() {
        MousseNetHost.shared.prewarm()
    }

    override public func load() {
        MousseNetHost.shared.onEvent = { [weak self] name, json in
            guard let self, let data = json.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            self.notifyListeners(name, data: object, retainUntilConsumed: true)
        }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(foreground), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        tasksLock.lock()
        let running = tasks.values
        tasks.removeAll()
        tasksLock.unlock()
        running.forEach { $0.cancel() }
    }

    @objc private func foreground() { Task { try? await MousseNetHost.shared.call("onForeground", [:]) } }
    @objc private func background() { Task { try? await MousseNetHost.shared.call("onBackground", [:]) } }

    /// Runs one engine call and settles `call` exactly once.
    private func run(_ call: CAPPluginCall, _ method: String, needs: [String] = []) {
        for key in needs where (call.getString(key) ?? "").isEmpty {
            return call.reject("Missing \(key)", "invalid_argument")
        }
        guard MousseNetHost.available else {
            return call.unavailable("The mousse-net engine is not bundled in this build")
        }
        let id = call.callbackId ?? UUID().uuidString
        let given = call.options as? [String: Any] ?? [:]
        let task = Task { [weak self] in
            var options = given
            if method == "hostedRequest" {
                let checked = MousseConsent.check(options["method"] as? String, options["inputJson"] as? String ?? "")
                options["inputJson"] = checked.inputJson
                if checked.asks, !(await MousseConsent.ask()) {
                    call.reject("not_confirmed", "not_confirmed")
                    self?.finished(id)
                    return
                }
            }
            do {
                let json = try await MousseNetHost.shared.call(method, options)
                if Task.isCancelled { throw CancellationError() }
                if let json, let data = json.data(using: .utf8),
                   let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    call.resolve(object)
                } else {
                    call.resolve()
                }
            } catch is CancellationError {
                call.reject("cancelled", "cancelled")
            } catch {
                #if canImport(mousse_phone_netFFI)
                switch error {
                case EngineError.Plus(let code, let detail, _): call.reject(detail, code)
                case EngineError.Pairing(let code), EngineError.Identity(let code), SpacesError.Failed(let code):
                    call.reject(code, code)
                case EngineError.NotFound: call.reject("not_found", "not_found")
                case EngineError.NotRunning: call.reject("not_running", "not_running")
                case EngineError.Io(let detail): call.reject(detail, "io")
                default: call.reject("unavailable", "unavailable")
                }
                #else
                call.reject("unavailable", "unavailable")
                #endif
            }
            self?.finished(id)
        }
        tasksLock.lock()
        tasks[id] = task
        tasksLock.unlock()
    }

    private func finished(_ id: String) {
        tasksLock.lock()
        tasks.removeValue(forKey: id)
        tasksLock.unlock()
    }

    @objc func start(_ call: CAPPluginCall) { run(call, "start") }
    @objc func plusOpen(_ call: CAPPluginCall) { run(call, "plusOpen", needs: ["url"]) }
    @objc func plusStatus(_ call: CAPPluginCall) { run(call, "plusStatus") }
    @objc func plusLinkStart(_ call: CAPPluginCall) { run(call, "plusLinkStart") }
    @objc func plusLinkCode(_ call: CAPPluginCall) { run(call, "plusLinkCode", needs: ["code"]) }
    @objc func plusLinkCancel(_ call: CAPPluginCall) { run(call, "plusLinkCancel") }
    @objc func plusUnlink(_ call: CAPPluginCall) { run(call, "plusUnlink") }
    @objc func accountDevices(_ call: CAPPluginCall) { run(call, "accountDevices") }
    @objc func accountRefresh(_ call: CAPPluginCall) { run(call, "accountRefresh") }
    @objc func accountConnect(_ call: CAPPluginCall) { run(call, "accountConnect", needs: ["identity", "name"]) }
    @objc func accountDisconnect(_ call: CAPPluginCall) { run(call, "accountDisconnect", needs: ["identity"]) }
    @objc func accountShortId(_ call: CAPPluginCall) { run(call, "accountShortId") }
    @objc func accountStatus(_ call: CAPPluginCall) { run(call, "accountStatus") }
    @objc func hostedSession(_ call: CAPPluginCall) { run(call, "hostedSession") }
    @objc func hostedRequest(_ call: CAPPluginCall) { run(call, "hostedRequest") }
    @objc func hostedWatch(_ call: CAPPluginCall) { run(call, "hostedWatch", needs: ["sessionId", "groupId"]) }
    @objc func hostedUnwatch(_ call: CAPPluginCall) { run(call, "hostedUnwatch", needs: ["sessionId", "groupId"]) }
    @objc func stop(_ call: CAPPluginCall) { run(call, "stop") }
    @objc func engineProtocol(_ call: CAPPluginCall) { run(call, "engineProtocol") }
    @objc func bytePathEndpoint(_ call: CAPPluginCall) { run(call, "bytePathEndpoint") }
    @objc func listComputers(_ call: CAPPluginCall) { run(call, "listComputers") }
    @objc func connectionInfo(_ call: CAPPluginCall) { run(call, "connectionInfo", needs: ["identity"]) }
    @objc func reaches(_ call: CAPPluginCall) { run(call, "reaches", needs: ["identity"]) }
    @objc func forgetComputer(_ call: CAPPluginCall) { run(call, "forgetComputer", needs: ["identity"]) }
    @objc func proofContext(_ call: CAPPluginCall) { run(call, "proofContext", needs: ["identity"]) }
    @objc func probeDirectNow(_ call: CAPPluginCall) { run(call, "probeDirectNow", needs: ["identity"]) }
    @objc func parsePairingInput(_ call: CAPPluginCall) { run(call, "parsePairingInput", needs: ["raw"]) }
    @objc func startPairing(_ call: CAPPluginCall) { run(call, "startPairing", needs: ["raw"]) }
    @objc func pairWithIp(_ call: CAPPluginCall) { run(call, "pairWithIp", needs: ["host", "code"]) }
    @objc func cancelPairing(_ call: CAPPluginCall) { run(call, "cancelPairing", needs: ["attemptId"]) }
    @objc func onForeground(_ call: CAPPluginCall) { run(call, "onForeground") }
    @objc func onBackground(_ call: CAPPluginCall) { run(call, "onBackground") }
    @objc func onNetworkChange(_ call: CAPPluginCall) { run(call, "onNetworkChange") }
    @objc func perfSpans(_ call: CAPPluginCall) { run(call, "perfSpans") }
}

/// One engine per process, shared by the pre-warm hook and the plugin.
///
/// Expected UniFFI binding surface (crate `native/mousse-phone-net`, module `mousse_phone_netFFI`):
/// `PhoneNetEngine(signer:browser:dataDir:webOrigin:events:)` with async throwing methods named as in
/// `MousseNetPluginInterface`, each returning the contract result as a JSON string (nothing for void
/// calls); `PlatformIdentitySigner { publicKeySec1(); signRaw(record:) }`, `LocalNetworkBrowser`,
/// and `EngineEvents { computersChanged(json:); pairingUpdate(json:) }`.
final class MousseNetHost: @unchecked Sendable {
    static let shared = MousseNetHost()

    /// Forwards engine events to the plugin: (event name, JSON).
    var onEvent: ((String, String) -> Void)?

    private let lock = NSLock()
    private var warm: Task<String?, Error>?

    #if canImport(mousse_phone_netFFI)
    static let available = true
    private var engine: PhoneNetEngine?
    /// This device's name, as the engine was made with it; `start` hands it to the WebView for its hello.
    private var deviceName = ""

    private final class Events: PhoneNetEvents, PlusEvents, GroupsEvents, @unchecked Sendable {
        func groupsChanged(eventJson: String) {
            MousseNetHost.shared.onEvent?("groups.changed", eventJson)
        }
        func plusChanged(event: PlusEvent) {
            let fields: [String: Any?] = [
                "kind": event.kind, "state": event.state, "linkedAccount": event.linkedAccount,
                "since": event.since, "alreadyUnlinked": event.alreadyUnlinked,
            ]
            if let json = Self.encode(fields.compactMapValues { $0 }) {
                MousseNetHost.shared.onEvent?("plusChanged", json)
            }
        }
        func accountChanged() { MousseNetHost.shared.onEvent?("accountChanged", "{}") }
        static func link(_ code: String, _ page: String, _ expires: UInt64, _ browser: String?) -> [String: Any] {
            var result: [String: Any] = ["userCode": code, "verifyUrl": page, "expiresAt": expires]
            result["browserUrl"] = browser
            return result
        }
        static func status(_ status: PlusStatus) -> String? {
            let fields: [String: Any?] = [
                "url": status.url, "state": status.state, "linkedAccount": status.linkedAccount,
                "link": status.link.map { link($0.userCode, $0.verifyUrl, $0.expiresAt, $0.browserUrl) },
                "linkResult": status.linkResult, "plan": status.plan, "periodEndsAt": status.periodEndsAt,
                "fetchedAt": status.fetchedAt, "since": status.since,
            ]
            return encode(fields.compactMapValues { $0 })
        }
        func computersChanged(event: EngineComputersChanged) {
            if let json = Self.encode(Self.computersDict(event)) {
                MousseNetHost.shared.onEvent?("computersChanged", json)
            }
        }
        func pairingUpdate(event: PairingUpdate) {
            if let json = Self.encode(Self.pairingDict(event)) {
                MousseNetHost.shared.onEvent?("pairingUpdate", json)
            }
        }
        static func encode(_ object: [String: Any]) -> String? {
            guard let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
            return String(data: data, encoding: .utf8)
        }
        static func bytePathDict(_ ep: BytePathEndpoint) -> [String: Any] {
            ["url": ep.url, "token": ep.token, "port": Int(ep.port)]
        }
        static func computersDict(_ event: EngineComputersChanged) -> [String: Any] {
            [
                "revision": Int(event.revision),
                "computers": event.computers.map { c -> [String: Any] in
                    var d: [String: Any] = ["identity": c.identity, "name": c.name, "kind": c.kind]
                    if let reason = c.reason { d["reason"] = reason }
                    return d
                },
            ]
        }
        static func pairingDict(_ event: PairingUpdate) -> [String: Any] {
            var d: [String: Any] = ["attemptId": event.attemptId, "phase": event.phase]
            if let v = event.identity { d["identity"] = v }
            if let v = event.computerName { d["computerName"] = v }
            if let v = event.attemptsRemaining { d["attemptsRemaining"] = Int(v) }
            if let v = event.errorCode { d["errorCode"] = v }
            if let v = event.message { d["message"] = v }
            return d
        }
    }

    private func current() throws -> PhoneNetEngine {
        lock.lock()
        defer { lock.unlock() }
        if let engine { return engine }
        let directory = try mousseNetDirectory()
        let name = UIDevice.current.name
        let made = try PhoneNetEngine(
            signer: try MousseNetKeys(directory: directory),
            sandbox: directory.path,
            deviceName: name,
            webviewOrigin: "capacitor://localhost",
            events: Events()
        )
        let events = Events()
        made.setPlusListener(listener: events)
        made.setGroupsListener(listener: events)
        made.setHostedKeyStore(store: try MousseHostedKeys(root: directory))
        made.setLocalNetworkBrowser(browser: MousseNetLanBrowser.shared)
        engine = made
        deviceName = name
        return made
    }

    /// The device name the engine was made with (`current()` makes it first).
    private func madeName() -> String {
        lock.lock()
        defer { lock.unlock() }
        return deviceName
    }

    /// One engine call; start() reuses the pre-warmed start when there is one.
    func call(_ method: String, _ options: [String: Any]) async throws -> String? {
        if method == "start", let pending = takeWarm(), let started = try? await pending.value {
            return started
        }
        return try await invoke(method, options)
    }

    /// Runs a typed UniFFI control-plane call off the main actor, honouring Swift task cancellation.
    private func invoke(_ method: String, _ options: [String: Any]) async throws -> String? {
        let engine = try current()
        let deviceName = madeName()
        func text(_ key: String) -> String { options[key] as? String ?? "" }
        func optional(_ key: String) -> String? { options[key] as? String }
        let work = Task<String?, Error> {
            switch method {
            case "plusOpen":
                return Events.status(try engine.plusOpen(url: text("url")))
            case "plusStatus":
                return Events.status(engine.plusStatus())
            case "plusLinkStart":
                let link = try engine.plusLinkStart(url: optional("url"))
                return Events.encode(Events.link(link.userCode, link.verifyUrl, link.expiresAt, link.browserUrl))
            case "plusLinkCode":
                try engine.plusLinkCode(code: text("code"), url: optional("url"))
                return nil
            case "plusLinkReturned":
                try engine.plusLinkReturned(code: text("code"))
                return nil
            case "plusLinkCancel":
                try engine.plusLinkCancel(url: optional("url"))
                return nil
            case "plusUnlink":
                try engine.plusUnlink(url: optional("url"))
                return nil
            case "accountDevices":
                return Events.encode(["devices": engine.accountDevices().map {
                    ["identity": $0.identity, "endpoint": $0.endpoint, "kind": $0.kind, "platform": $0.platform]
                }])
            case "accountRefresh":
                try engine.accountRefresh()
                return nil
            case "accountConnect":
                try engine.accountConnect(identity: text("identity"), name: text("name"))
                return nil
            case "accountDisconnect":
                try engine.accountDisconnect(identity: text("identity"))
                return nil
            case "accountShortId":
                return Events.encode(["shortId": engine.accountShortId()])
            case "accountStatus":
                let account = engine.accountStatus()
                let fields: [String: Any?] = ["state": account.state, "why": account.why, "account": account.account,
                    "epoch": account.epoch, "sequence": account.sequence, "notAfter": account.notAfter]
                return Events.encode(fields.compactMapValues { $0 })
            case "hostedSession":
                return try engine.hostedSession()
            case "hostedRequest":
                return try engine.hostedRequest(sessionId: text("sessionId"), method: text("method"), inputJson: text("inputJson"))
            case "hostedWatch":
                let channels = (options["channelIds"] as? [String]) ?? []
                return try engine.hostedWatch(sessionId: text("sessionId"), groupId: text("groupId"), channelIds: channels)
            case "hostedUnwatch":
                engine.hostedUnwatch(sessionId: text("sessionId"), groupId: text("groupId"))
                return nil
            case "start":
                let res = try engine.start()
                return Events.encode([
                    "protocol": res.`protocol`,
                    "minor": Int(res.minor),
                    "bytePath": Events.bytePathDict(res.bytePath),
                    "deviceName": deviceName,
                ])
            case "stop":
                engine.stop()
                return nil
            case "engineProtocol":
                let res = engine.engineProtocol()
                return Events.encode(["protocol": res.`protocol`, "minor": Int(res.minor)])
            case "bytePathEndpoint":
                return Events.encode(Events.bytePathDict(try engine.bytePathEndpoint()))
            case "listComputers":
                return Events.encode(Events.computersDict(try engine.listComputers()))
            case "connectionInfo":
                let info = try engine.connectionInfo(identity: text("identity"))
                var d: [String: Any] = [
                    "identity": info.identity,
                    "kind": info.kind,
                    "directFailed": info.directFailed,
                ]
                if let v = info.path { d["path"] = v }
                if info.relayKind == .mousse { d["relayKind"] = "mousse" }
                if let v = info.connectMs { d["connectMs"] = Int(v) }
                if let v = info.directKind { d["directKind"] = v }
                if let v = info.changedAtMs { d["changedAtMs"] = Int(v) }
                if let v = info.change { d["change"] = v }
                if let v = info.directProblem { d["directProblem"] = v }
                return Events.encode(d)
            case "reaches":
                let list = try engine.reaches(identity: text("identity"))
                return Events.encode([
                    "reaches": list.map { ["kind": $0.kind, "host": $0.host, "last": $0.last] },
                ])
            case "forgetComputer":
                try engine.forgetComputer(identity: text("identity"))
                return nil
            case "proofContext":
                let context = try engine.proofContext(identity: text("identity"))
                return Events.encode(["endpoint": context.endpoint, "enrollment": context.enrollment])
            case "probeDirectNow":
                try engine.probeDirectNow(identity: text("identity"))
                return nil
            case "parsePairingInput":
                let p = engine.parsePairingInput(raw: text("raw"))
                var d: [String: Any] = ["kind": p.kind, "requiresCode": p.requiresCode]
                if let v = p.computerName { d["computerName"] = v }
                if let v = p.host { d["host"] = v }
                if let v = p.port { d["port"] = Int(v) }
                if let v = p.error { d["error"] = v }
                if let v = p.hostDevice { d["hostDevice"] = v }
                return Events.encode(d)
            case "startPairing":
                MousseNetLanBrowser.asked = true
                let scanned = (options["scanned"] as? Bool) ?? false
                let id = try engine.startPairing(
                    raw: text("raw"),
                    code: optional("code"),
                    deviceName: optional("deviceName"),
                    scanned: scanned,
                    confirmed: optional("confirmed")
                )
                return Events.encode(["attemptId": id])
            case "pairWithIp":
                MousseNetLanBrowser.asked = true
                let port = (options["port"] as? NSNumber).map { UInt16(truncating: $0) }
                let id = try engine.pairWithIp(
                    host: text("host"),
                    port: port,
                    code: text("code"),
                    deviceName: optional("deviceName")
                )
                return Events.encode(["attemptId": id])
            case "cancelPairing":
                engine.cancelPairing(attemptId: text("attemptId"))
                return nil
            case "onForeground":
                try engine.onForeground()
                return nil
            case "onBackground":
                try engine.onBackground()
                return nil
            case "onNetworkChange":
                engine.onNetworkChange()
                return nil
            case "perfSpans":
                let spans = engine.perfSpans()
                return Events.encode([
                    "spans": spans.map { s -> [String: Any] in
                        [
                            "name": s.name,
                            "subject": s.subject,
                            "startedAtMs": Int(s.startedAtMs),
                            "marks": s.marks.map { ["label": $0.label, "elapsedMs": Int($0.elapsedMs)] },
                            "calls": Int(s.calls),
                            "bytesIn": Int(s.bytesIn),
                            "bytesOut": Int(s.bytesOut),
                            "notes": s.notes,
                        ]
                    },
                ])
            default:
                throw NSError(domain: "MousseNet", code: 1, userInfo: [NSLocalizedDescriptionKey: "unknown method \(method)"])
            }
        }
        return try await withTaskCancellationHandler {
            try await work.value
        } onCancel: {
            work.cancel()
        }
    }
    #else
    static let available = false

    func call(_ method: String, _ options: [String: Any]) async throws -> String? {
        throw NSError(domain: "MousseNet", code: 2, userInfo: [NSLocalizedDescriptionKey: "The mousse-net engine is not bundled in this build"])
    }
    #endif

    private func takeWarm() -> Task<String?, Error>? {
        lock.lock()
        defer { lock.unlock() }
        let pending = warm
        warm = nil
        return pending
    }

    /// Starts the engine in the background; safe to call more than once and without the engine.
    func prewarm() {
        guard Self.available else { return }
        lock.lock()
        defer { lock.unlock() }
        guard warm == nil else { return }
        warm = Task.detached(priority: .userInitiated) {
            #if canImport(mousse_phone_netFFI)
            return try await MousseNetHost.shared.invoke("start", [:])
            #else
            return nil
            #endif
        }
    }
}
