import Network
import XCTest

/// Not a test of anything. One long call that takes commands over HTTP on the simulator's loopback (which is the Mac's)
/// and carries them out with XCUITest on an app that is already installed, found by its bundle ID. It reads what the
/// app shows through the accessibility tree, WKWebView's included, and taps, types and presses where it is told.
///
/// It belongs to the joint check only (scripts/joint-check/ios/phone.mjs). It is no target of the app's own project, and
/// it changes nothing in the app. It decides nothing either: which element to tap is chosen by the caller from `/tree`.
///
/// Commands (POST, JSON body, JSON answer):
/// - `/status` → `{ ok }`
/// - `/tree { bundleId }` → `{ state, tree }`, the whole snapshot of the app
/// - `/tap { bundleId, x, y }` taps at screen points
/// - `/type { bundleId, text }` types into the field that has focus; `no_focus` when none has
/// - `/activate`, `/launch`, `/terminate { bundleId }`
/// - `/home` presses the Home button
/// - `/alert { button }` taps a button of a system alert (on SpringBoard); `no_alert` when there is none
/// - `/stop` ends the call
final class Driver: XCTestCase {
    private var stopped = false

    func testServe() throws {
        continueAfterFailure = true
        let port = UInt16(ProcessInfo.processInfo.environment["XCUI_DRIVER_PORT"] ?? "") ?? 22087
        let server = try Server(port: port) { [unowned self] path, body in self.run(path, body) }
        server.start()
        NSLog("XcuiDriver listening on 127.0.0.1:%d", Int(port))
        // XCUITest wants the main thread. Commands arrive there through the main queue while this runs.
        while !stopped {
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        server.stop()
    }

    /// On the main thread. Answers `(status, json)`.
    private func run(_ path: String, _ body: [String: Any]) -> (Int, [String: Any]) {
        let bundleId = body["bundleId"] as? String
        let target = bundleId.map { XCUIApplication(bundleIdentifier: $0) }
        switch path {
        case "/status":
            return (200, ["ok": true])
        case "/stop":
            stopped = true
            return (200, ["ok": true])
        case "/home":
            XCUIDevice.shared.press(.home)
            return (200, ["ok": true])
        case "/alert":
            guard let title = body["button"] as? String else { return (400, ["error": "bad_request"]) }
            let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            let button = springboard.alerts.firstMatch.buttons[title]
            guard button.exists else { return (404, ["error": "no_alert"]) }
            button.tap()
            return (200, ["ok": true])
        default:
            break
        }
        guard let app = target else { return (400, ["error": "bad_request"]) }
        switch path {
        case "/activate":
            app.activate()
            return (200, ["ok": true, "state": name(app.state)])
        case "/launch":
            app.launch()
            return (200, ["ok": true, "state": name(app.state)])
        case "/terminate":
            app.terminate()
            return (200, ["ok": true, "state": name(app.state)])
        case "/tree":
            guard app.state == .runningForeground else { return (409, ["error": "not_in_front", "state": name(app.state)]) }
            do {
                return (200, ["state": name(app.state), "tree": node(try app.snapshot())])
            } catch {
                return (500, ["error": "snapshot_failed", "detail": "\(error)"])
            }
        case "/tap":
            guard let x = number(body["x"]), let y = number(body["y"]) else { return (400, ["error": "bad_request"]) }
            guard app.state == .runningForeground else { return (409, ["error": "not_in_front", "state": name(app.state)]) }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: x, dy: y)).tap()
            return (200, ["ok": true])
        case "/type":
            guard let text = body["text"] as? String else { return (400, ["error": "bad_request"]) }
            guard app.state == .runningForeground else { return (409, ["error": "not_in_front", "state": name(app.state)]) }
            // typeText with nothing focused is a test failure that would end this call: ask first.
            guard (try? app.snapshot()).map(focused) == true else { return (409, ["error": "no_focus"]) }
            app.typeText(text)
            return (200, ["ok": true])
        default:
            return (404, ["error": "unknown_command"])
        }
    }

    private func number(_ value: Any?) -> Double? {
        (value as? NSNumber)?.doubleValue
    }

    private func focused(_ snapshot: XCUIElementSnapshot) -> Bool {
        snapshot.hasFocus || snapshot.children.contains(where: focused)
    }

    private func node(_ snapshot: XCUIElementSnapshot) -> [String: Any] {
        var out: [String: Any] = [
            "type": name(snapshot.elementType),
            "frame": [snapshot.frame.origin.x, snapshot.frame.origin.y, snapshot.frame.size.width, snapshot.frame.size.height],
        ]
        if !snapshot.identifier.isEmpty { out["identifier"] = snapshot.identifier }
        if !snapshot.label.isEmpty { out["label"] = snapshot.label }
        if !snapshot.title.isEmpty { out["title"] = snapshot.title }
        if let value = snapshot.value { out["value"] = "\(value)" }
        if let placeholder = snapshot.placeholderValue, !placeholder.isEmpty { out["placeholder"] = placeholder }
        if !snapshot.isEnabled { out["enabled"] = false }
        if snapshot.isSelected { out["selected"] = true }
        if snapshot.hasFocus { out["focus"] = true }
        if !snapshot.children.isEmpty { out["children"] = snapshot.children.map(node) }
        return out
    }

    private func name(_ state: XCUIApplication.State) -> String {
        switch state {
        case .unknown: return "unknown"
        case .notRunning: return "notRunning"
        case .runningBackgroundSuspended: return "suspended"
        case .runningBackground: return "background"
        case .runningForeground: return "foreground"
        @unknown default: return "unknown"
        }
    }

    private func name(_ type: XCUIElement.ElementType) -> String {
        switch type {
        case .application: return "application"
        case .window: return "window"
        case .other: return "other"
        case .group: return "group"
        case .alert: return "alert"
        case .sheet: return "sheet"
        case .button: return "button"
        case .link: return "link"
        case .staticText: return "text"
        case .textField: return "textField"
        case .secureTextField: return "secureTextField"
        case .textView: return "textView"
        case .searchField: return "searchField"
        case .image: return "image"
        case .`switch`: return "switch"
        case .checkBox: return "checkBox"
        case .radioButton: return "radioButton"
        case .cell: return "cell"
        case .table: return "table"
        case .scrollView: return "scrollView"
        case .webView: return "webView"
        case .keyboard: return "keyboard"
        case .key: return "key"
        case .navigationBar: return "navigationBar"
        default: return "type\(type.rawValue)"
        }
    }
}

/// A small HTTP/1.1 server on the loopback interface: one request per connection.
final class Server {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "xcui-driver.server")
    private let handle: (String, [String: Any]) -> (Int, [String: Any])

    init(port: UInt16, handle: @escaping (String, [String: Any]) -> (Int, [String: Any])) throws {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        parameters.allowLocalEndpointReuse = true
        guard let port = NWEndpoint.Port(rawValue: port) else { throw NSError(domain: "XcuiDriver", code: 1) }
        listener = try NWListener(using: parameters, on: port)
        self.handle = handle
    }

    func start() {
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        listener.start(queue: queue)
    }

    func stop() { listener.cancel() }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        receive(connection, Data())
    }

    private func receive(_ connection: NWConnection, _ buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, done, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }
            if let request = Request(buffer) {
                return self.answer(connection, request)
            }
            if done || error != nil || buffer.count > 8 << 20 { return connection.cancel() }
            self.receive(connection, buffer)
        }
    }

    private func answer(_ connection: NWConnection, _ request: Request) {
        let body = (try? JSONSerialization.jsonObject(with: request.body)) as? [String: Any] ?? [:]
        var result: (Int, [String: Any]) = (500, ["error": "no_answer"])
        // XCUITest only on the main thread, which spins its run loop in testServe.
        let done = DispatchSemaphore(value: 0)
        DispatchQueue.main.async {
            result = request.method == "POST" ? self.handle(request.path, body) : (405, ["error": "method_not_allowed"])
            done.signal()
        }
        done.wait()
        let json = (try? JSONSerialization.data(withJSONObject: result.1)) ?? Data("{}".utf8)
        var head = "HTTP/1.1 \(result.0) \(result.0 < 300 ? "OK" : "Error")\r\n"
        head += "Content-Type: application/json\r\nContent-Length: \(json.count)\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(head.utf8) + json, completion: .contentProcessed { _ in connection.cancel() })
    }
}

/// A whole request: the head, and as much body as `Content-Length` says. Nil while some is still to come.
struct Request {
    let method: String
    let path: String
    let body: Data

    init?(_ data: Data) {
        guard let end = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let head = String(decoding: data[data.startIndex..<end.lowerBound], as: UTF8.self)
        let lines = head.components(separatedBy: "\r\n")
        let first = lines.first?.split(separator: " ") ?? []
        guard first.count >= 2 else { return nil }
        var length = 0
        for line in lines.dropFirst() {
            let parts = line.split(separator: ":", maxSplits: 1)
            if parts.count == 2, parts[0].trimmingCharacters(in: .whitespaces).lowercased() == "content-length" {
                length = Int(parts[1].trimmingCharacters(in: .whitespaces)) ?? 0
            }
        }
        let start = end.upperBound
        guard data.count - (start - data.startIndex) >= length else { return nil }
        method = String(first[0])
        path = String(first[1])
        body = data[start..<(start + length)]
    }
}
