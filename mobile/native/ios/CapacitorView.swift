import SwiftUI
import Capacitor

// Registrace lokálního pluginu PolyMindWebViews. Capacitor si
// packageClassList plní jen z npm pluginů, proto se lokální plugin
// registruje ručně tady (prepare-native.mjs ho navíc dopíše do
// capacitor.config.json jako druhou pojistku).
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PolyMindWebViewsPlugin())
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
