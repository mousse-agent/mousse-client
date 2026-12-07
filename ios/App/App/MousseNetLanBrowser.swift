#if canImport(mousse_phone_netFFI)
import Foundation
import Network

/// Looks for Mousse computers (`_mousse._tcp`) on the Wi-Fi when the core asks: when it connects, after a network
/// change and on its direct-path probes, a few seconds at a time and never in the background. What it finds is only an
/// address; the core still checks that the computer there is the paired one.
///
/// The first browse makes iOS ask for Local Network access, so none runs before the person has been asked in context:
/// pairing on the same Wi-Fi, or the button on the Connection and speed screen. Until then the core hears `notAsked`.
final class MousseNetLanBrowser: LocalNetworkBrowser, @unchecked Sendable {
    static let shared = MousseNetLanBrowser()

    private static let askedKey = "com.ryspa.mousse.client.localNetworkAsked"

    /// Whether the person has been asked for Local Network access (or pairing already made iOS ask).
    static var asked: Bool {
        get { UserDefaults.standard.bool(forKey: askedKey) }
        set { UserDefaults.standard.set(newValue, forKey: askedKey) }
    }

    private let paths = NWPathMonitor()
    private let lock = NSLock()
    private var local = true
    private var running: [ObjectIdentifier: Browse] = [:]

    private init() {
        paths.pathUpdateHandler = { [weak self] path in
            let local = path.status == .satisfied
                && (path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet))
            guard let self else { return }
            self.lock.lock()
            self.local = local
            self.lock.unlock()
        }
        paths.start(queue: DispatchQueue(label: "com.ryspa.mousse.client.lan-paths"))
    }

    func browse(waitMs: UInt32, results: LocalNetworkBrowse) {
        lock.lock()
        let local = self.local
        lock.unlock()
        DispatchQueue.main.async { [self] in
            guard Self.asked else { return results.finish(outcome: .notAsked) }
            guard local else { return results.finish(outcome: .noLocalNetwork) }
            let browse = Browse(wait: Int(waitMs), results: results)
            let key = ObjectIdentifier(browse)
            running[key] = browse
            browse.start { [weak self] in self?.running.removeValue(forKey: key) }
        }
    }

    /// One browse on the main queue: discover, resolve each service, stop after the wait.
    private final class Browse: NSObject, NetServiceDelegate {
        private let browser = NWBrowser(for: .bonjour(type: "_mousse._tcp", domain: "local."), using: .tcp)
        private let wait: Int
        private let results: LocalNetworkBrowse
        private var services: [String: NetService] = [:]
        private var denied = false
        private var done = false
        private var ended: (() -> Void)?

        init(wait: Int, results: LocalNetworkBrowse) {
            self.wait = wait
            self.results = results
        }

        func start(ended: @escaping () -> Void) {
            self.ended = ended
            browser.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    denied = false
                case .waiting(.dns(let error)) where error == kDNSServiceErr_PolicyDenied:
                    // Also reported while the permission prompt is open: wait for the person until the deadline.
                    denied = true
                case .failed:
                    finish(.failed)
                default:
                    break
                }
            }
            browser.browseResultsChangedHandler = { [weak self] found, _ in
                guard let self, !done else { return }
                for result in found {
                    guard case let .service(name, type, domain, _) = result.endpoint,
                          services[name] == nil, services.count < 16 else { continue }
                    let service = NetService(domain: domain, type: type.hasSuffix(".") ? type : type + ".", name: name)
                    services[name] = service
                    service.delegate = self
                    service.resolve(withTimeout: 2)
                }
            }
            browser.start(queue: .main)
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(wait)) { [weak self] in
                guard let self else { return }
                finish(denied ? .denied : .done)
            }
        }

        func netServiceDidResolveAddress(_ sender: NetService) {
            guard !done else { return }
            let sockets = (sender.addresses ?? []).compactMap(MousseNetLanBrowser.socket)
            if !sockets.isEmpty { results.found(addresses: sockets) }
        }

        func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {}

        private func finish(_ outcome: LocalNetworkOutcome) {
            guard !done else { return }
            done = true
            browser.stateUpdateHandler = nil
            browser.browseResultsChangedHandler = nil
            browser.cancel()
            for service in services.values { service.stop() }
            services.removeAll()
            results.finish(outcome: outcome)
            ended?()
            ended = nil
        }
    }

    /// `ip:port` or `[ipv6]:port` of a resolved `sockaddr`.
    static func socket(_ data: Data) -> String? {
        guard data.count >= MemoryLayout<sockaddr>.size,
              data.count <= MemoryLayout<sockaddr_storage>.size else { return nil }
        return data.withUnsafeBytes { buffer -> String? in
            guard let baseAddress = buffer.baseAddress else { return nil }
            var storage = sockaddr_storage()
            withUnsafeMutableBytes(of: &storage) { destination in
                destination.baseAddress?.copyMemory(from: baseAddress, byteCount: data.count)
            }
            let family = Int32(storage.ss_family)
            guard family == AF_INET || family == AF_INET6 else { return nil }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            var port = [CChar](repeating: 0, count: Int(NI_MAXSERV))
            let result = withUnsafePointer(to: &storage) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    getnameinfo($0, socklen_t(data.count), &host, socklen_t(host.count),
                                &port, socklen_t(port.count), NI_NUMERICHOST | NI_NUMERICSERV)
                }
            }
            guard result == 0 else { return nil }
            let ip = String(cString: host).split(separator: "%").first.map(String.init) ?? ""
            let number = String(cString: port)
            return family == AF_INET6 ? "[\(ip)]:\(number)" : "\(ip):\(number)"
        }
    }
}
#endif
