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

    private final class Events: EngineEvents, @unchecked Sendable {
        func computersChanged(json: String) { MousseNetHost.shared.onEvent?("computersChanged", json) }
        func pairingUpdate(json: String) { MousseNetHost.shared.onEvent?("pairingUpdate", json) }
    }

    private func current() throws -> PhoneNetEngine {
        lock.lock()
        defer { lock.unlock() }
        if let engine { return engine }
        let directory = try mousseNetDirectory()
        let made = try PhoneNetEngine(
            signer: MousseNetKeys(directory: directory),
            browser: MousseNetLanBrowser.shared,
            dataDir: directory.path,
            webOrigin: "capacitor://localhost",
            events: Events()
        )
        engine = made
        return made
    }

    /// One engine call; start() reuses the pre-warmed start when there is one.
    func call(_ method: String, _ options: [String: Any]) async throws -> String? {
        if method == "start", let pending = takeWarm(), let started = try? await pending.value {
            return started
        }
        return try await invoke(method, options)
    }

    /// Cancelling the calling Swift task cancels the Rust future too.
    private func invoke(_ method: String, _ options: [String: Any]) async throws -> String? {
        let engine = try current()
        func text(_ key: String) -> String { options[key] as? String ?? "" }
        func optional(_ key: String) -> String? { options[key] as? String }
        let work = Task<String?, Error> {
            switch method {
            case "start": return try await engine.start()
            case "stop": try await engine.stop(); return nil
            case "engineProtocol": return try await engine.engineProtocol()
            case "bytePathEndpoint": return try await engine.bytePathEndpoint()
            case "listComputers": return try await engine.listComputers()
            case "connectionInfo": return try await engine.connectionInfo(identity: text("identity"))
            case "reaches": return try await engine.reaches(identity: text("identity"))
            case "forgetComputer": try await engine.forgetComputer(identity: text("identity")); return nil
            case "probeDirectNow": try await engine.probeDirectNow(identity: text("identity")); return nil
            case "parsePairingInput": return try await engine.parsePairingInput(raw: text("raw"))
            case "startPairing":
                // Pairing is the moment the person expects the Local Network prompt.
                MousseNetLanBrowser.asked = true
                return try await engine.startPairing(raw: text("raw"), code: optional("code"), deviceName: optional("deviceName"))
            case "pairWithIp":
                MousseNetLanBrowser.asked = true
                let port = (options["port"] as? NSNumber).map { UInt16(truncating: $0) }
                return try await engine.pairWithIp(host: text("host"), port: port, code: text("code"), deviceName: optional("deviceName"))
            case "cancelPairing": try await engine.cancelPairing(attemptId: text("attemptId")); return nil
            case "onForeground": try await engine.onForeground(); return nil
            case "onBackground": try await engine.onBackground(); return nil
            case "onNetworkChange": try await engine.onNetworkChange(); return nil
            case "perfSpans": return try await engine.perfSpans()
            default: throw NSError(domain: "MousseNet", code: 1, userInfo: [NSLocalizedDescriptionKey: "unknown method \(method)"])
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
