import Capacitor
import UIKit
import UserNotifications
import WebKit

// Nativní WKWebView panely pro PolyMind. Každá AI má vlastní
// WKWebView nad Capacitor UI; JS vrstva (renderer/mobile.js) mu
// nastavuje polohu podle zástupného prvku v panelu a spouští v něm
// stejné skripty jako desktopová verze v Electron webview.
@objc(PolyMindWebViewsPlugin)
public class PolyMindWebViewsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PolyMindWebViewsPlugin"
    public let jsName = "PolyMindWebViews"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "create", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "destroy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBounds", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "goBack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "goForward", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "eval", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "focus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setUserAgent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notify", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "log", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getLogPath", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVersion", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadAndInstall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "installDownloadedUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exitApp", returnType: CAPPluginReturnPromise),
    ]

    private var views: [String: WKWebView] = [:]
    // Zásobník popupů per panel: vnořený popup nezničí předchozí
    // bez návratu a každý má vlastní zavírací tlačítko pro
    // stránky bez window.close().
    private final class Popup {
        let container: UIView
        let webView: WKWebView
        init(container: UIView, webView: WKWebView) {
            self.container = container
            self.webView = webView
        }
    }
    private var popups: [String: [Popup]] = [:]
    private var desktopSiteIds: Set<String> = []
    private var lastPopupUrl: String?
    private var lastPopupAt: Date?
    // Sériová fronta zápisu logu: řádky se neprolínají a rotace
    // neběží souběžně se zápisem/čtením.
    private let logQueue = DispatchQueue(label: "cz.martin.polymind.log")
    private var evalOwners: [String: String] = [:]
    private var lastDownloadDestination: URL?
    // Přihlašovací vstup per panel (Copilot) + ochrana smyčky
    // při návratu z obchodu s aplikacemi.
    private var signInUrls: [String: String] = [:]
    private var forceDesktopIds: Set<String> = []
    private var storeRecoveries: [String: [Date]] = [:]
    // Panel, který má být nativně v popředí (poslední setBounds
    // s front=true). Popup smí dopředu jen tehdy, když patří
    // tomuhle panelu – jinak po přepnutí z dev panelu na AI
    // zůstával popup GitHub/Azure nad aktivní AI.
    private var frontId: String?
    // Explicitní zPosition místo spoléhání na pořadí subviews:
    // pozadí panel 1, jeho popup 2, aktivní panel 10, jeho
    // popup 11. HTML UI Capacitoru má zPosition 0.
    private let zBackground: CGFloat = 1
    private let zBackgroundPopup: CGFloat = 2
    private let zFront: CGFloat = 10
    private let zFrontPopup: CGFloat = 11
    private var urlObservations: [String: NSKeyValueObservation] = [:]
    private var pendingEvals: [String: CAPPluginCall] = [:]
    private let evalTimeout: TimeInterval = 45

    private func emitNavigation(id: String, type: String, url: String?) {
        let view = views[id]
        notifyListeners("navigation", data: [
            "id": id,
            "type": type,
            "url": url ?? view?.url?.absoluteString ?? "",
            "canGoBack": view?.canGoBack ?? false,
            "canGoForward": view?.canGoForward ?? false,
        ])
    }

    private func id(of webView: WKWebView) -> String? {
        views.first(where: { $0.value === webView })?.key
    }

    // Do logu nikdy celá URL (tokeny v query/fragmentu).
    private func safeUrl(_ url: URL?) -> String {
        guard let url, let scheme = url.scheme else { return "" }
        if let host = url.host { return "\(scheme)://\(host)" }
        return "\(scheme):"
    }

    // Kamera/mikrofon jen známým AI/auth originům.
    private static let mediaHostSuffixes = [
        "grok.com", "x.ai", "x.com", "twitter.com",
        "muse.ai", "cursor.com", "cursor.sh",
        "claude.ai", "anthropic.com",
        "chatgpt.com", "openai.com",
        "kimi.ai", "moonshot.cn", "deepseek.com",
        "gemini.google.com", "accounts.google.com",
        "copilot.com", "microsoft.com", "microsoftonline.com",
        "live.com", "github.com", "githubusercontent.com",
        "azure.com", "visualstudio.com",
        "apple.com", "facebook.com",
    ]

    private func isMediaOriginAllowed(_ origin: WKSecurityOrigin) -> Bool {
        guard origin.protocol == "https" else { return false }
        let host = origin.host.lowercased()
        return Self.mediaHostSuffixes.contains {
            host == $0 || host.hasSuffix("." + $0)
        }
    }

    private func topPopup(_ id: String) -> Popup? {
        popups[id]?.last
    }

    private func popupOwner(of webView: WKWebView) -> (String, Popup)? {
        for (panelId, stack) in popups {
            if let popup = stack.first(where: { $0.webView === webView }) {
                return (panelId, popup)
            }
        }
        return nil
    }

    // Zavřít popup a odhalit předchozí popup téhož panelu,
    // jinak panel (tlačítko, window.close, obchod, pád procesu).
    private func closePopup(id: String, popup: Popup, via: String) {
        popups[id]?.removeAll { $0 === popup }
        if popups[id]?.isEmpty == true { popups.removeValue(forKey: id) }
        popup.webView.stopLoading()
        popup.container.removeFromSuperview()
        writeLogLine(level: "info", event: "panel-popup-close",
                     data: "\(id) via=\(via)")
        if let next = topPopup(id) {
            if let panel = views[id] {
                next.container.frame = panel.frame
            }
            next.container.isHidden = false
            next.container.layer.zPosition = id == frontId
                ? zFrontPopup : zBackgroundPopup
            if id == frontId {
                next.container.superview?
                    .bringSubviewToFront(next.container)
            }
        } else if let panel = views[id] {
            if id == frontId {
                panel.layer.zPosition = zFront
                panel.superview?.bringSubviewToFront(panel)
            } else {
                panel.layer.zPosition = zBackground
            }
            emitNavigation(id: id, type: "finish",
                           url: panel.url?.absoluteString)
        }
    }

    // Kontejner popupu se zavíracím tlačítkem; vrací Popup
    // připravený k vložení do hierarchie.
    private func makePopup(id: String, child: WKWebView,
                           frame: CGRect) -> Popup {
        let container = UIView(frame: frame)
        container.backgroundColor = UIColor(red: 0.04, green: 0.05,
                                            blue: 0.09, alpha: 1)
        child.frame = container.bounds
        child.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(child)
        let close = UIButton(type: .system)
        close.setTitle("✕", for: .normal)
        close.setTitleColor(.white, for: .normal)
        close.backgroundColor = UIColor(red: 0.11, green: 0.13,
                                        blue: 0.20, alpha: 0.85)
        close.layer.cornerRadius = 8
        close.accessibilityLabel =
            Locale.current.language.languageCode?.identifier == "cs"
            ? "Zavřít" : "Close"
        close.frame = CGRect(x: frame.width - 56, y: 8,
                             width: 48, height: 48)
        close.autoresizingMask = [.flexibleLeftMargin, .flexibleBottomMargin]
        container.addSubview(close)
        let popup = Popup(container: container, webView: child)
        close.addAction(UIAction { [weak self] _ in
            self?.closePopup(id: id, popup: popup, via: "button")
        }, for: .touchUpInside)
        return popup
    }

    private func pushPopup(id: String, popup: Popup) {
        if let previous = topPopup(id) {
            previous.container.isHidden = true
        }
        popups[id, default: []].append(popup)
        views[id]?.superview?.addSubview(popup.container)
        if id == frontId {
            popup.container.layer.zPosition = zFrontPopup
            popup.container.superview?
                .bringSubviewToFront(popup.container)
        } else {
            popup.container.layer.zPosition = zBackgroundPopup
        }
        writeLogLine(level: "info", event: "panel-popup-open",
                     data: "\(id) depth=\(popups[id]?.count ?? 1)")
    }

    // Desktop identita nesmí prozradit dotyk (Microsoft mobil
    // posílá do appstore); mobilní vrací skutečný počet dotyků,
    // i po přepnutí zpět. Skript se při změně nahradí, ne hromadí.
    private func applyTouchIdentity(_ webView: WKWebView,
                                    desktop: Bool, touchPoints: Int) {
        let value = desktop ? 0 : max(1, touchPoints)
        let source = "try{Object.defineProperty(Navigator.prototype,"
            + "'maxTouchPoints',{get:function(){return \(value);},"
            + "configurable:true});}catch(e){}"
        let controller = webView.configuration.userContentController
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(
            source: source, injectionTime: .atDocumentStart,
            forMainFrameOnly: false))
        webView.evaluateJavaScript(source, completionHandler: nil)
    }

    private func rejectPendingEvals(id: String, reason: String) {
        let callIds = evalOwners.filter { $0.value == id }.map { $0.key }
        for callId in callIds {
            evalOwners.removeValue(forKey: callId)
            pendingEvals.removeValue(forKey: callId)?.reject(reason)
        }
    }

    @objc func create(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("missing id")
            return
        }
        let url = call.getString("url")
        let userAgent = call.getString("userAgent")
        if let signInUrl = call.getString("signInUrl"),
           !signInUrl.isEmpty {
            signInUrls[id] = signInUrl
        }
        if call.getBool("forceDesktopSite") == true {
            forceDesktopIds.insert(id)
        }
        let desktopSite = call.getBool("desktopSite")
            ?? forceDesktopIds.contains(id)
        if desktopSite {
            desktopSiteIds.insert(id)
        } else {
            desktopSiteIds.remove(id)
        }
        let touchPoints = call.getInt("touchPoints", 5)
        DispatchQueue.main.async {
            if let existing = self.views[id] {
                // Panel už existuje (reset race): doběhnout na
                // požadovanou URL, ne zůstat na staré.
                if let url, let parsed = URL(string: url),
                   existing.url != parsed {
                    existing.load(URLRequest(url: parsed))
                }
                call.resolve()
                return
            }
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .default()
            config.preferences.javaScriptCanOpenWindowsAutomatically = true
            config.allowsInlineMediaPlayback = true
            config.mediaTypesRequiringUserActionForPlayback = []
            config.userContentController.add(self, name: "polyMindBridge")
            // maxTouchPoints podle identity (desktop 0, mobilní
            // skutečný počet) – parita s Androidem pro všechny
            // panely, ne jen forceDesktop (Copilot).
            let touchValue = desktopSite ? 0 : max(1, touchPoints)
            config.userContentController.addUserScript(WKUserScript(
                source: "try{Object.defineProperty("
                    + "Navigator.prototype,'maxTouchPoints',"
                    + "{get:function(){return \(touchValue);},"
                    + "configurable:true});}catch(e){}",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: false))
            // Plná velikost hned při vytvoření, jinak se stránka
            // načtená do nulového viewportu nemusí překreslit.
            let initialFrame = bridge?.viewController?.view.bounds
                ?? UIScreen.main.bounds
            let view = WKWebView(frame: initialFrame, configuration: config)
            view.navigationDelegate = self
            view.uiDelegate = self
            view.allowsBackForwardNavigationGestures = true
            view.isHidden = true
            view.layer.zPosition = self.zBackground
            view.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.09, alpha: 1)
            if let userAgent, !userAgent.isEmpty {
                view.customUserAgent = userAgent
            }
            self.views[id] = view
            self.urlObservations[id] = view.observe(\.url, options: [.new]) { [weak self] webView, _ in
                guard let self, let panelId = self.id(of: webView) else { return }
                self.emitNavigation(id: panelId, type: "in-page",
                                    url: webView.url?.absoluteString)
            }
            if let host = self.bridge?.viewController?.view {
                host.addSubview(view)
            }
            if let url, let parsed = URL(string: url) {
                view.load(URLRequest(url: parsed))
            }
            call.resolve()
        }
    }

    @objc func setBounds(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else {
            call.reject("missing id")
            return
        }
        let x = call.getDouble("x") ?? 0
        let y = call.getDouble("y") ?? 0
        let width = call.getDouble("width") ?? 0
        let height = call.getDouble("height") ?? 0
        let visible = call.getBool("visible") ?? false
        let front = call.getBool("front") ?? false
        let behindUi = call.getBool("behindUi") ?? false
        DispatchQueue.main.async {
            guard self.views[id] != nil else {
                call.reject("panel not created: \(id)")
                return
            }
            // Z-order explicitně přes zPosition: aktivní panel
            // (front) vždy nad panely na pozadí i jejich popupy.
            // Dřív se popup pozadí panelu při každém setBounds
            // bezpodmínečně vytáhl dopředu, takže po přepnutí
            // z GitHub/Azure na AI zůstával dev tab (jeho
            // přihlašovací popup) nad aktivní AI.
            if visible && front {
                self.frontId = id
            } else if self.frontId == id {
                self.frontId = nil
            }
            if let view = self.views[id] {
                view.frame = CGRect(x: x, y: y, width: width, height: height)
                view.isHidden = !visible
                // behindUi: pozadí pod HTML UI, dokud aktivní
                // panel není vytvořený (placeholder/chyba vidět,
                // kliky nejdou do stránky na pozadí).
                view.layer.zPosition = behindUi ? -1
                    : (front ? self.zFront : self.zBackground)
                if visible && front {
                    view.superview?.bringSubviewToFront(view)
                }
            }
            if let popup = self.topPopup(id) {
                popup.container.frame = CGRect(x: x, y: y,
                                               width: width, height: height)
                popup.container.isHidden = !visible
                popup.container.layer.zPosition = behindUi ? -0.5
                    : (front ? self.zFrontPopup : self.zBackgroundPopup)
                if visible && front {
                    popup.container.superview?
                        .bringSubviewToFront(popup.container)
                }
            }
            call.resolve()
        }
    }

    // Reset zaseknutého panelu: WKWebView i popup se zničí,
    // JS vrstva panel vytvoří znovu od domovské stránky.
    // Website data (cookies/přihlášení) v default store zůstávají.
    @objc func destroy(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            if let stack = self.popups.removeValue(forKey: id) {
                for popup in stack {
                    popup.webView.stopLoading()
                    popup.container.removeFromSuperview()
                }
            }
            self.rejectPendingEvals(id: id,
                                    reason: "panel destroyed: \(id)")
            self.urlObservations.removeValue(forKey: id)?.invalidate()
            if let view = self.views.removeValue(forKey: id) {
                view.stopLoading()
                view.removeFromSuperview()
            }
            if self.frontId == id {
                self.frontId = nil
            }
            call.resolve()
        }
    }

    @objc func loadUrl(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let url = call.getString("url"),
              let parsed = URL(string: url) else {
            call.reject("missing id or url")
            return
        }
        guard ["http", "https", "about", "data", "blob"]
            .contains(parsed.scheme?.lowercased() ?? "") else {
            call.reject("blocked panel url scheme: \(parsed.scheme ?? "")")
            return
        }
        DispatchQueue.main.async {
            guard let view = self.views[id] else {
                // Tiše nic nedělat = zaseknutý panel; JS ho po
                // přiznané chybě vytvoří znovu.
                call.reject("panel not created: \(id)")
                return
            }
            view.load(URLRequest(url: parsed))
            call.resolve()
        }
    }

    @objc func reload(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            guard let view = self.views[id] else {
                call.reject("panel not created: \(id)")
                return
            }
            view.reload()
            call.resolve()
        }
    }

    @objc func goBack(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            guard let view = self.views[id] else {
                call.reject("panel not created: \(id)")
                return
            }
            let moved = view.canGoBack
            if moved { view.goBack() }
            call.resolve(["moved": moved])
        }
    }

    @objc func goForward(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            guard let view = self.views[id] else {
                call.reject("panel not created: \(id)")
                return
            }
            let moved = view.canGoForward
            if moved { view.goForward() }
            call.resolve(["moved": moved])
        }
    }

    @objc func focus(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            guard let view = self.views[id] else {
                call.reject("panel not created: \(id)")
                return
            }
            // Skutečný nativní fokus panelu; fokus vstupu uvnitř
            // stránky dál řeší injekční skript rendereru.
            let focused = view.becomeFirstResponder()
            call.resolve(["focused": focused])
        }
    }

    @objc func eval(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let script = call.getString("script") else {
            call.reject("missing id or script")
            return
        }
        let callId = UUID().uuidString
        pendingEvals[callId] = call
        evalOwners[callId] = id
        DispatchQueue.main.asyncAfter(deadline: .now() + evalTimeout) { [weak self] in
            self?.evalOwners.removeValue(forKey: callId)
            if let pending = self?.pendingEvals.removeValue(forKey: callId) {
                pending.reject("eval timeout")
            }
        }
        // Skripty rendereru jsou async; výsledek posílá stránka zpět
        // přes message handler.
        let wrapped = """
        (function(){var callId='\(callId)';
        function done(ok,value,error){try{window.webkit.messageHandlers
        .polyMindBridge.postMessage({callId:callId,ok:ok,value:value,error:error});}catch(e){}}
        try{Promise.resolve((\(script))).then(function(v){
        done(true,JSON.stringify(v===undefined?null:v),null);
        }).catch(function(e){done(false,null,String(e&&e.message||e));});}
        catch(e){done(false,null,String(e&&e.message||e));}})()
        """
        DispatchQueue.main.async {
            guard let view = self.views[id] else {
                self.pendingEvals.removeValue(forKey: callId)
                self.evalOwners.removeValue(forKey: callId)
                call.reject("panel not created: \(id)")
                return
            }
            view.evaluateJavaScript(wrapped, completionHandler: nil)
        }
    }

    @objc func setUserAgent(_ call: CAPPluginCall) {
        let userAgent = call.getString("userAgent")
        let desktopUserAgent = call.getString("desktopUserAgent")
        let touchPoints = call.getInt("touchPoints", 5)
        // ids = jen klidné panely (negenerují, bez rozepsaného
        // textu); bez ids všechny. Reload rušného panelu by
        // odpověď/rozepsaný text zabil.
        let onlyIds = call.getArray("ids", String.self).map(Set.init)
        DispatchQueue.main.async {
            for (id, view) in self.views {
                if let onlyIds, !onlyIds.contains(id) { continue }
                let desktop = self.forceDesktopIds.contains(id)
                    || (userAgent != nil && userAgent == desktopUserAgent)
                if desktop {
                    self.desktopSiteIds.insert(id)
                } else {
                    self.desktopSiteIds.remove(id)
                }
                let ua = self.forceDesktopIds.contains(id)
                    ? (desktopUserAgent ?? userAgent) : userAgent
                if let ua, !ua.isEmpty {
                    view.customUserAgent = ua
                }
                self.applyTouchIdentity(view, desktop: desktop,
                                        touchPoints: touchPoints)
                view.reload()
            }
            for (id, stack) in self.popups {
                if let onlyIds, !onlyIds.contains(id) { continue }
                let desktop = self.forceDesktopIds.contains(id)
                    || (userAgent != nil && userAgent == desktopUserAgent)
                let ua = self.forceDesktopIds.contains(id)
                    ? (desktopUserAgent ?? userAgent) : userAgent
                for popup in stack {
                    // Popup UA bez reloadu (OAuth uprostřed flow).
                    if let ua, !ua.isEmpty {
                        popup.webView.customUserAgent = ua
                    }
                    self.applyTouchIdentity(popup.webView,
                                            desktop: desktop,
                                            touchPoints: touchPoints)
                }
            }
            call.resolve()
        }
    }

    @objc func notify(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? "PolyMind"
        let body = call.getString("body") ?? ""
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            let request = UNNotificationRequest(
                identifier: UUID().uuidString, content: content, trigger: nil)
            center.add(request)
        }
        call.resolve()
    }

    private func logFile() -> URL {
        let docs = FileManager.default.urls(for: .documentDirectory,
                                            in: .userDomainMask)[0]
        return docs.appendingPathComponent("polymind.log")
    }

    func writeLogLine(level: String, event: String, data: String) {
        // Sériová fronta + neutralizace zalomení: řádky se
        // neprolínají ani nefalšují, rotace zachová druhou
        // polovinu místo vynulování celého logu.
        let safeEvent = event.replacingOccurrences(
            of: "[\r\n]+", with: " ", options: .regularExpression)
        let safeData = data.replacingOccurrences(
            of: "[\r\n]+", with: " ", options: .regularExpression)
        logQueue.async {
            let file = self.logFile()
            if let attrs = try? FileManager.default
                .attributesOfItem(atPath: file.path),
               let size = attrs[.size] as? Int, size > 1024 * 1024,
               let bytes = try? Data(contentsOf: file) {
                var from = bytes.count / 2
                while from < bytes.count && bytes[from] != 0x0A {
                    from += 1
                }
                if from < bytes.count { from += 1 }
                try? Data(bytes.suffix(from: from)).write(to: file)
            }
            let formatter = DateFormatter()
            formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
            let line = "\(formatter.string(from: Date())) "
                + "[\(level)] \(safeEvent) \(safeData)\n"
            if let handle = try? FileHandle(forWritingTo: file) {
                handle.seekToEndOfFile()
                handle.write(Data(line.utf8))
                try? handle.close()
            } else {
                try? line.write(to: file, atomically: true, encoding: .utf8)
            }
        }
    }

    @objc func log(_ call: CAPPluginCall) {
        writeLogLine(level: call.getString("level") ?? "info",
                     event: call.getString("event") ?? "",
                     data: call.getString("data") ?? "{}")
        call.resolve()
    }

    @objc func getLogPath(_ call: CAPPluginCall) {
        call.resolve(["path": logFile().path])
    }

    private func ensureLogFile() -> URL {
        let file = logFile()
        if !FileManager.default.fileExists(atPath: file.path) {
            try? "".write(to: file, atomically: true, encoding: .utf8)
        }
        return file
    }

    private func presentLogShareSheet(_ call: CAPPluginCall,
                                      viaShare: Bool) {
        DispatchQueue.main.async {
            let file = self.ensureLogFile()
            guard let host = self.bridge?.viewController else {
                call.reject("no view controller")
                return
            }
            let sheet = UIActivityViewController(
                activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = host.view
            sheet.popoverPresentationController?.sourceRect =
                CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY,
                       width: 0, height: 0)
            host.present(sheet, animated: true)
            if viaShare {
                // iOS nemá Stažené jako Android; export = share sheet,
                // kde je „Uložit do Souborů“. UI to uživateli řekne.
                call.resolve(["path": "", "viaShare": true])
            } else {
                call.resolve()
            }
        }
    }

    // Obsah logu pro prohlížeč v aplikaci (jen konec, 512 KB).
    @objc func readLog(_ call: CAPPluginCall) {
        logQueue.async {
            let file = self.ensureLogFile()
            do {
                let data = try Data(contentsOf: file)
                let limit = 512 * 1024
                let truncated = data.count > limit
                var content = String(
                    decoding: truncated ? data.suffix(limit) : data,
                    as: UTF8.self)
                if truncated, let nl = content.firstIndex(of: "\n") {
                    content = String(content[content.index(after: nl)...])
                }
                call.resolve([
                    "content": content,
                    "path": file.path,
                    "size": data.count,
                    "truncated": truncated,
                ])
            } catch {
                call.reject("read log failed: \(error.localizedDescription)")
            }
        }
    }

    @objc func shareLog(_ call: CAPPluginCall) {
        presentLogShareSheet(call, viaShare: false)
    }

    @objc func exportLog(_ call: CAPPluginCall) {
        presentLogShareSheet(call, viaShare: true)
    }

    @objc func openExternal(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), let parsed = URL(string: url) else {
            call.reject("missing url")
            return
        }
        guard ["https", "http", "mailto", "tel"]
            .contains(parsed.scheme?.lowercased() ?? "") else {
            call.reject("blocked external scheme: \(parsed.scheme ?? "")")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(parsed)
            call.resolve()
        }
    }

    @objc func getVersion(_ call: CAPPluginCall) {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"]
            as? String ?? ""
        call.resolve(["version": version])
    }

    @objc func downloadAndInstall(_ call: CAPPluginCall) {
        // IPA se z aplikace nainstalovat nedá; JS vrstva na iOS
        // místo toho otevře stránku releasu. Metoda tu musí být,
        // aby seznam metod seděl s Androidem a JS volání nespadlo
        // na „not implemented“.
        call.reject("downloadAndInstall is not available on iOS")
    }

    @objc func installDownloadedUpdate(_ call: CAPPluginCall) {
        call.reject("installDownloadedUpdate is not available on iOS")
    }

    @objc func exitApp(_ call: CAPPluginCall) {
        // iOS aplikaci programově neukončuje; poctivá chyba
        // místo tichého no-opu (JS volající ji zaloguje).
        call.reject("exitApp is not available on iOS")
    }
}

extension PolyMindWebViewsPlugin: WKScriptMessageHandler {
    public func userContentController(_ userContentController: WKUserContentController,
                                      didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let callId = body["callId"] as? String,
              let call = pendingEvals.removeValue(forKey: callId) else {
            return
        }
        evalOwners.removeValue(forKey: callId)
        if body["ok"] as? Bool == true {
            call.resolve(["value": body["value"] as? String ?? "null"])
        } else {
            call.reject(body["error"] as? String ?? "eval failed")
        }
    }
}

extension PolyMindWebViewsPlugin: WKNavigationDelegate {
    private func isStoreUrl(_ url: URL) -> Bool {
        let host = url.host?.lowercased() ?? ""
        let scheme = url.scheme?.lowercased() ?? ""
        return ["play.google.com", "apps.apple.com",
                "itunes.apple.com"].contains(host)
            || host.hasSuffix(".play.google.com")
            || ["market", "itms-apps", "itms"].contains(scheme)
            || (scheme == "intent"
                && (url.absoluteString.contains("market")
                    || url.absoluteString.contains("play.google.com")
                    || url.absoluteString.contains("com.android.vending")))
    }

    // Panel skončil v obchodě: zrušit a vrátit na přihlašovací
    // vstup služby (max 3x za 10 minut). Serverový redirect
    // decidePolicyFor navigationAction mine, proto se obchod
    // hlídá i v decidePolicyFor navigationResponse níže.
    private func recoverFromStore(_ webView: WKWebView, url: URL,
                                  via: String) {
        let owner = popupOwner(of: webView)
        let panelId = id(of: webView) ?? owner?.0
        writeLogLine(level: "warn", event: "panel-store-blocked",
                     data: "\(panelId ?? "?") \(safeUrl(url)) via=\(via)")
        webView.stopLoading()
        if let owner {
            closePopup(id: owner.0, popup: owner.1, via: "store")
        }
        guard let panelId, let signInUrl = signInUrls[panelId],
              let parsed = URL(string: signInUrl) else { return }
        let now = Date()
        var history = (storeRecoveries[panelId] ?? [])
            .filter { now.timeIntervalSince($0) < 600 }
        if history.count >= 3 {
            writeLogLine(level: "warn",
                         event: "panel-store-recovery-skipped",
                         data: "\(panelId) count=\(history.count)")
            storeRecoveries[panelId] = history
            return
        }
        history.append(now)
        storeRecoveries[panelId] = history
        writeLogLine(level: "info", event: "signin-redirect",
                     data: "\(panelId) reason=app-store via=\(via)")
        views[panelId]?.load(URLRequest(url: parsed))
    }

    public func webView(_ webView: WKWebView,
                        decidePolicyFor navigationAction: WKNavigationAction,
                        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        // Obchod s aplikacemi v panelu nikdy (Copilot
        // „Download the app“): zůstat na místě a zalogovat.
        // Platí i pro popupy, sdílejí navigationDelegate.
        if isStoreUrl(url) {
            recoverFromStore(webView, url: url, via: "action")
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if !["http", "https", "about", "data", "blob"].contains(scheme) {
            // Do jiných aplikací jen známá schémata a jen po
            // kliku uživatele, ne ze skriptu/redirectu.
            let known = ["mailto", "tel", "sms"].contains(scheme)
            if known && navigationAction.navigationType == .linkActivated {
                UIApplication.shared.open(url)
            } else {
                writeLogLine(level: "warn",
                             event: "external-scheme-blocked",
                             data: "scheme=\(scheme) type="
                                 + "\(navigationAction.navigationType.rawValue)")
            }
            decisionHandler(.cancel)
            return
        }
        if #available(iOS 15.0, *),
           navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        // Odkaz do nového okna (target=_blank): popup nad
        // panelem jako na Androidu, ne načtení do téhož panelu
        // (ztráta původní stránky/konverzace). Duplicitu
        // s createWebViewWith hlídá čas+URL.
        if navigationAction.targetFrame == nil,
           ["http", "https"].contains(scheme),
           let panelId = id(of: webView) ?? popupOwner(of: webView)?.0 {
            let duplicate = lastPopupUrl == url.absoluteString
                && lastPopupAt.map { Date().timeIntervalSince($0) < 1 }
                    == true
            if !duplicate {
                lastPopupUrl = url.absoluteString
                lastPopupAt = Date()
                if let config = webView.configuration.copy()
                    as? WKWebViewConfiguration {
                    config.preferences
                        .javaScriptCanOpenWindowsAutomatically = true
                    let child = WKWebView(frame: webView.frame,
                                          configuration: config)
                    child.navigationDelegate = self
                    child.uiDelegate = self
                    child.allowsBackForwardNavigationGestures = true
                    child.customUserAgent = webView.customUserAgent
                    child.backgroundColor = UIColor(
                        red: 0.04, green: 0.05, blue: 0.09, alpha: 1)
                    applyTouchIdentity(
                        child,
                        desktop: desktopSiteIds.contains(panelId),
                        touchPoints: 5)
                    let popup = makePopup(id: panelId, child: child,
                                          frame: webView.frame)
                    pushPopup(id: panelId, popup: popup)
                    child.load(navigationAction.request)
                    decisionHandler(.cancel)
                    return
                }
            }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    // Serverový 302 redirect na obchod decidePolicyFor
    // navigationAction mine – odpověď obchodu zrušit tady.
    public func webView(_ webView: WKWebView,
                        decidePolicyFor navigationResponse: WKNavigationResponse,
                        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame,
           let url = navigationResponse.response.url,
           isStoreUrl(url) {
            recoverFromStore(webView, url: url, via: "response")
            decisionHandler(.cancel)
            return
        }
        // Stahování: odpověď, kterou WebKit neumí zobrazit, nebo
        // příloha se uloží přes WKDownload a nabídne ke sdílení,
        // místo tichého selhání navigace.
        if #available(iOS 14.3, *) {
            let response = navigationResponse.response
            let disposition = (response as? HTTPURLResponse)?
                .value(forHTTPHeaderField: "Content-Disposition") ?? ""
            if !navigationResponse.canShowMIMEType
                || disposition.lowercased().contains("attachment") {
                writeLogLine(level: "info", event: "download",
                             data: safeUrl(response.url)
                                 + " mime=\(response.mimeType ?? "")")
                decisionHandler(.download)
                return
            }
        }
        decisionHandler(.allow)
    }

    public func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if let id = id(of: webView) {
            emitNavigation(id: id, type: "navigate",
                           url: webView.url?.absoluteString)
        }
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let id = id(of: webView) {
            emitNavigation(id: id, type: "finish",
                           url: webView.url?.absoluteString)
        }
    }

    // Viditelná chybová stránka s opakováním (parita Android):
    // bez ní zůstane prázdný/tmavý panel bez vysvětlení.
    private func showErrorPage(_ webView: WKWebView, error: Error) {
        let failed = webView.url
        guard let failed,
              ["http", "https"].contains(
                failed.scheme?.lowercased() ?? "") else { return }
        let cs = Locale.current.language.languageCode?.identifier == "cs"
        let escaped = failed.absoluteString
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&#39;")
        let html = "<html><body style='background:#0b0e17;color:#e8eaf0;"
            + "font-family:-apple-system,sans-serif;padding:24px'>"
            + "<h3>" + (cs ? "Stránku se nepodařilo načíst"
                    : "The page could not be loaded")
            + "</h3><p>" + safeUrl(failed) + "</p><p>"
            + (error as NSError).localizedDescription
            + "</p><p><a style='color:#7dd3fc' href='" + escaped + "'>"
            + (cs ? "Zkusit znovu" : "Try again")
            + "</a></p></body></html>"
        webView.loadHTMLString(html, baseURL: nil)
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!,
                        withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        writeLogLine(level: "warn", event: "panel-page-error",
                     data: "\(id(of: webView) ?? popupOwner(of: webView)?.0 ?? "?") "
                         + "\(safeUrl(webView.url)) "
                         + "code=\((error as NSError).code)")
        if let id = id(of: webView) {
            emitNavigation(id: id, type: "fail",
                           url: webView.url?.absoluteString)
        }
        showErrorPage(webView, error: error)
    }

    public func webView(_ webView: WKWebView,
                        didFailProvisionalNavigation navigation: WKNavigation!,
                        withError error: Error) {
        // Zrušená navigace (přesměrování, nové okno) není chyba panelu.
        if (error as NSError).code == NSURLErrorCancelled { return }
        writeLogLine(level: "warn", event: "panel-page-error",
                     data: "\(id(of: webView) ?? popupOwner(of: webView)?.0 ?? "?") "
                         + "\(safeUrl(webView.url)) "
                         + "code=\((error as NSError).code) provisional")
        if let id = id(of: webView) {
            emitNavigation(id: id, type: "fail",
                           url: webView.url?.absoluteString)
        }
        showErrorPage(webView, error: error)
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let owner = popupOwner(of: webView) {
            closePopup(id: owner.0, popup: owner.1, via: "render-gone")
            return
        }
        webView.removeFromSuperview()
        guard let id = id(of: webView) else { return }
        views.removeValue(forKey: id)
        urlObservations.removeValue(forKey: id)
        rejectPendingEvals(id: id, reason: "panel renderer gone: \(id)")
        emitNavigation(id: id, type: "gone", url: nil)
    }

    @available(iOS 14.3, *)
    public func webView(_ webView: WKWebView,
                        navigationAction: WKNavigationAction,
                        didBecome download: WKDownload) {
        download.delegate = self
    }

    @available(iOS 14.3, *)
    public func webView(_ webView: WKWebView,
                        navigationResponse: WKNavigationResponse,
                        didBecome download: WKDownload) {
        download.delegate = self
    }
}

@available(iOS 14.3, *)
extension PolyMindWebViewsPlugin: WKDownloadDelegate {
    public func download(_ download: WKDownload,
                         decideDestinationUsing response: URLResponse,
                         suggestedFilename: String,
                         completionHandler: @escaping (URL?) -> Void) {
        let docs = FileManager.default.urls(
            for: .documentDirectory, in: .userDomainMask)[0]
        var destination = docs.appendingPathComponent(suggestedFilename)
        var counter = 1
        while FileManager.default.fileExists(atPath: destination.path) {
            let ext = destination.pathExtension
            let base = destination.deletingPathExtension()
                .lastPathComponent
            destination = docs.appendingPathComponent(
                ext.isEmpty ? "\(base) (\(counter))"
                    : "\(base) (\(counter)).\(ext)")
            counter += 1
        }
        lastDownloadDestination = destination
        completionHandler(destination)
    }

    public func downloadDidFinish(_ download: WKDownload) {
        writeLogLine(level: "info", event: "download-finished", data: "")
        // Nabídnout uložený soubor ke sdílení/otevření; bez toho
        // by uživatel nevěděl, kam se stáhl.
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController,
                  let latest = self.lastDownloadDestination,
                  FileManager.default.fileExists(atPath: latest.path)
            else { return }
            let sheet = UIActivityViewController(
                activityItems: [latest], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = host.view
            sheet.popoverPresentationController?.sourceRect = CGRect(
                x: host.view.bounds.midX, y: host.view.bounds.midY,
                width: 0, height: 0)
            host.present(sheet, animated: true)
        }
    }

    public func download(_ download: WKDownload,
                         didFailWithError error: Error,
                         resumeData: Data?) {
        writeLogLine(level: "error", event: "download-failed",
                     data: error.localizedDescription)
        DispatchQueue.main.async {
            let cs = Locale.current.language.languageCode?.identifier
                == "cs"
            let alert = UIAlertController(
                title: cs ? "Stahování se nezdařilo"
                    : "Download failed",
                message: error.localizedDescription,
                preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            self.bridge?.viewController?.present(alert, animated: true)
        }
    }
}

extension PolyMindWebViewsPlugin: WKUIDelegate {
    public func webView(_ webView: WKWebView,
                        createWebViewWith configuration: WKWebViewConfiguration,
                        for navigationAction: WKNavigationAction,
                        windowFeatures: WKWindowFeatures) -> WKWebView? {
        // OAuth popup uvnitř aplikace jako dětské WKWebView nad
        // panelem. Konfiguraci předává WebKit (sdílené úložiště
        // cookies s panelem), takže session po přihlášení zůstane
        // v aplikaci; window.opener/postMessage i window.close()
        // fungují jako v prohlížeči. Dřív se popup adresa načetla
        // do téhož panelu a opener vazba se ztratila. UA dědí
        // Safari identitu panelu (customUserAgent z mobile.js),
        // jinak WKWebView vypadá jako vložený prohlížeč a Google
        // přihlášení blokuje.
        guard let panelId = id(of: webView)
                ?? popupOwner(of: webView)?.0 else {
            writeLogLine(level: "warn", event: "panel-popup-orphan",
                         data: safeUrl(navigationAction.request.url))
            return nil
        }
        // Dedupe s decidePolicyFor target=_blank cestou.
        if let url = navigationAction.request.url {
            lastPopupUrl = url.absoluteString
            lastPopupAt = Date()
        }
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        let child = WKWebView(frame: webView.frame,
                              configuration: configuration)
        child.navigationDelegate = self
        child.uiDelegate = self
        child.allowsBackForwardNavigationGestures = true
        child.customUserAgent = webView.customUserAgent
        child.backgroundColor = UIColor(red: 0.04, green: 0.05,
                                        blue: 0.09, alpha: 1)
        applyTouchIdentity(child,
                           desktop: desktopSiteIds.contains(panelId),
                           touchPoints: 5)
        // Zásobník + zavírací tlačítko; dopředu jen popup
        // aktivního panelu (pushPopup), vnořený popup předchozí
        // neničí, jen schová.
        let popup = makePopup(id: panelId, child: child,
                              frame: webView.frame)
        pushPopup(id: panelId, popup: popup)
        return child
    }

    public func webViewDidClose(_ webView: WKWebView) {
        guard let owner = popupOwner(of: webView) else { return }
        closePopup(id: owner.0, popup: owner.1, via: "window-close")
    }

    public func webView(_ webView: WKWebView,
                        runJavaScriptAlertPanelWithMessage message: String,
                        initiatedByFrame frame: WKFrameInfo,
                        completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message,
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler()
        })
        bridge?.viewController?.present(alert, animated: true)
    }

    public func webView(_ webView: WKWebView,
                        runJavaScriptConfirmPanelWithMessage message: String,
                        initiatedByFrame frame: WKFrameInfo,
                        completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message,
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler(true)
        })
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
            completionHandler(false)
        })
        bridge?.viewController?.present(alert, animated: true)
    }

    public func webView(_ webView: WKWebView,
                        runJavaScriptTextInputPanelWithPrompt prompt: String,
                        defaultText: String?,
                        initiatedByFrame frame: WKFrameInfo,
                        completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt,
                                      preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text)
        })
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
            completionHandler(nil)
        })
        bridge?.viewController?.present(alert, animated: true)
    }

    @available(iOS 15.0, *)
    public func webView(_ webView: WKWebView,
                        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                        initiatedByFrame frame: WKFrameInfo,
                        type: WKMediaCaptureType,
                        decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        // Kamera/mikrofon jen známým AI/auth originům; systémové
        // oprávnění si iOS vyžádá samo při grantu.
        if isMediaOriginAllowed(origin) {
            writeLogLine(level: "info", event: "media-permission",
                         data: "\(origin.protocol)://\(origin.host) grant")
            decisionHandler(.grant)
        } else {
            writeLogLine(level: "warn",
                         event: "media-permission-denied",
                         data: "\(origin.protocol)://\(origin.host)")
            decisionHandler(.deny)
        }
    }
}
