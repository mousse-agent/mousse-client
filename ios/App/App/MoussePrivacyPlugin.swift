import Capacitor
import UIKit

/// While the page holds secrets (the /secform form), the app covers itself before iOS takes its app-switcher snapshot,
/// and uncovers when it is active again. The page turns it off once the form closes.
@objc(MoussePrivacyPlugin)
public class MoussePrivacyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MoussePrivacyPlugin"
    public let jsName = "MoussePrivacy"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setSecure", returnType: CAPPluginReturnPromise),
    ]

    private var secure = false
    private var cover: UIView?

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc func setSecure(_ call: CAPPluginCall) {
        let on = call.getBool("secure") ?? false
        DispatchQueue.main.async {
            self.secure = on
            if !on { self.uncover() }
            call.resolve()
        }
    }

    @objc private func willResignActive() {
        guard secure, cover == nil, let window = bridge?.viewController?.view.window else { return }
        // Opaque, not blurred: a blur can leave large text readable.
        let plain = UIView(frame: window.bounds)
        plain.backgroundColor = .systemBackground
        plain.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(plain)
        cover = plain
    }

    @objc private func didBecomeActive() {
        uncover()
    }

    private func uncover() {
        cover?.removeFromSuperview()
        cover = nil
    }
}
