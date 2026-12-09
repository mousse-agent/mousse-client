import Capacitor
import UIKit

/// The app's bridge view controller: registers the plugins that live in the app itself.
class MainViewController: CAPBridgeViewController {
    override open func viewDidLoad() {
        // Start the mousse-net engine (Rust transport and its loopback byte path) while the WebView
        // is still loading. It runs in the background, and does nothing in builds without the engine.
        MousseNetPlugin.prewarm()
        super.viewDidLoad()
    }

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(MousseSpeechPlugin())
        bridge?.registerPluginInstance(MousseNetPlugin())
        bridge?.registerPluginInstance(MoussePrivacyPlugin())
    }
}
