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
        "start", "stop", "engineProtocol", "bytePathEndpoint", "listComputers", "connectionInfo",
        "reaches", "forgetComputer", "probeDirectNow", "parsePairingInput", "startPairing", "pairWithIp",
        "cancelPairing", "onForeground", "onBackground", "onNetworkChange", "perfSpans",
        "plusLinkStart", "plusLinkStatus", "plusLinkCancel", "plusUnlink", "plusAccount",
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
        let options = call.options as? [String: Any] ?? [:]
        let task = Task { [weak self] in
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
                call.reject(error.localizedDescription, String(describing: type(of: error)))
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
    @objc func stop(_ call: CAPPluginCall) { run(call, "stop") }
    @objc func engineProtocol(_ call: CAPPluginCall) { run(call, "engineProtocol") }
    @objc func bytePathEndpoint(_ call: CAPPluginCall) { run(call, "bytePathEndpoint") }
    @objc func listComputers(_ call: CAPPluginCall) { run(call, "listComputers") }
    @objc func connectionInfo(_ call: CAPPluginCall) { run(call, "connectionInfo", needs: ["identity"]) }
    @objc func reaches(_ call: CAPPluginCall) { run(call, "reaches", needs: ["identity"]) }
    @objc func forgetComputer(_ call: CAPPluginCall) { run(call, "forgetComputer", needs: ["identity"]) }
    @objc func probeDirectNow(_ call: CAPPluginCall) { run(call, "probeDirectNow", needs: ["identity"]) }
    @objc func parsePairingInput(_ call: CAPPluginCall) { run(call, "parsePairingInput", needs: ["raw"]) }
    @objc func startPairing(_ call: CAPPluginCall) { run(call, "startPairing", needs: ["raw"]) }
    @objc func pairWithIp(_ call: CAPPluginCall) { run(call, "pairWithIp", needs: ["host", "code"]) }
    @objc func cancelPairing(_ call: CAPPluginCall) { run(call, "cancelPairing", needs: ["attemptId"]) }
    @objc func onForeground(_ call: CAPPluginCall) { run(call, "onForeground") }
    @objc func onBackground(_ call: CAPPluginCall) { run(call, "onBackground") }
    @objc func onNetworkChange(_ call: CAPPluginCall) { run(call, "onNetworkChange") }
    @objc func perfSpans(_ call: CAPPluginCall) { run(call, "perfSpans") }
    // Mousse Plus sign-in (src/net/engine/contract.ts). The engine polls Plus; the app reads the status.
    @objc func plusLinkStart(_ call: CAPPluginCall) { run(call, "plusLinkStart") }
    @objc func plusLinkStatus(_ call: CAPPluginCall) { run(call, "plusLinkStatus") }
    @objc func plusLinkCancel(_ call: CAPPluginCall) { run(call, "plusLinkCancel") }
    @objc func plusUnlink(_ call: CAPPluginCall) { run(call, "plusUnlink") }
    @objc func plusAccount(_ call: CAPPluginCall) { run(call, "plusAccount") }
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
    /// Mousse Plus, opened on its first call; its key is made on the first link.
    private var plus: PhonePlus?

    private final class Events: PhoneNetEvents, @unchecked Sendable {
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
        let made = try PhoneNetEngine(
            signer: try MousseNetKeys(directory: directory),
            sandbox: directory.path,
            deviceName: UIDevice.current.name,
            webviewOrigin: "capacitor://localhost",
            events: Events()
        )
        made.setLocalNetworkBrowser(browser: MousseNetLanBrowser.shared)
        engine = made
        return made
    }

    private func currentPlus() throws -> PhonePlus {
        lock.lock()
        defer { lock.unlock() }
        if let plus { return plus }
        let directory = try mousseNetDirectory()
        let made = try PhonePlus(url: moussePlusURL(), sandbox: directory.path, key: MousseNetPlusKey(directory: directory))
        plus = made
        return made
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
        func text(_ key: String) -> String { options[key] as? String ?? "" }
        func optional(_ key: String) -> String? { options[key] as? String }
        let work = Task<String?, Error> {
            switch method {
            case "start":
                let res = try engine.start()
                return Events.encode([
                    "protocol": res.`protocol`,
                    "minor": Int(res.minor),
                    "bytePath": Events.bytePathDict(res.bytePath),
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
                return Events.encode(d)
            case "startPairing":
                MousseNetLanBrowser.asked = true
                let scanned = (options["scanned"] as? Bool) ?? false
                let id = try engine.startPairing(
                    raw: text("raw"),
                    code: optional("code"),
                    deviceName: optional("deviceName"),
                    scanned: scanned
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
            case "plusLinkStart":
                let link = try self.currentPlus().linkStart()
                return Events.encode([
                    "userCode": link.userCode,
                    "verifyUrl": link.verifyUrl,
                    "expiresAt": Int(link.expiresAt),
                    "pollMs": Int(link.pollMs),
                ])
            case "plusLinkStatus":
                let state = try self.currentPlus().linkStatus()
                var d: [String: Any] = ["linked": state.linked, "pending": state.pending]
                if let result = state.linkResult { d["linkResult"] = result }
                return Events.encode(d)
            case "plusLinkCancel":
                try self.currentPlus().linkCancel()
                return nil
            case "plusUnlink":
                try self.currentPlus().unlink()
                return nil
            case "plusAccount":
                return try self.currentPlus().account()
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
