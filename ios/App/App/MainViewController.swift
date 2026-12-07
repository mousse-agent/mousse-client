import Capacitor
import UIKit

/// The app's bridge view controller: registers the plugins that live in the app itself.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(MousseSpeechPlugin())
    }
}
