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
    private var popups: [String: WKWebView] = [:]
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
        DispatchQueue.main.async {
            if self.views[id] != nil {
                call.resolve()
                return
            }
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .default()
            config.preferences.javaScriptCanOpenWindowsAutomatically = true
            config.allowsInlineMediaPlayback = true
            config.mediaTypesRequiringUserActionForPlayback = []
            config.userContentController.add(self, name: "polyMindBridge")
            if self.forceDesktopIds.contains(id) {
                // Desktop identita nesmí prozradit dotykové
                // zařízení (Microsoft mobil posílá do appstore).
                let touchScript = WKUserScript(
                    source: "try{Object.defineProperty("
                        + "Navigator.prototype,'maxTouchPoints',"
                        + "{get:function(){return 0;},"
                        + "configurable:true});}catch(e){}",
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: false)
                config.userContentController.addUserScript(touchScript)
            }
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
        DispatchQueue.main.async {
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
                view.layer.zPosition = front ? self.zFront : self.zBackground
                if visible && front {
                    view.superview?.bringSubviewToFront(view)
                }
            }
            if let popup = self.popups[id] {
                popup.frame = CGRect(x: x, y: y, width: width, height: height)
                popup.isHidden = !visible
                popup.layer.zPosition = front
                    ? self.zFrontPopup : self.zBackgroundPopup
                if visible && front {
                    popup.superview?.bringSubviewToFront(popup)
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
            if let popup = self.popups.removeValue(forKey: id) {
                popup.stopLoading()
                popup.removeFromSuperview()
            }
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
            if let view = self.views[id], view.canGoBack {
                view.goBack()
            }
            call.resolve()
        }
    }

    @objc func goForward(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            if let view = self.views[id], view.canGoForward {
                view.goForward()
            }
            call.resolve()
        }
    }

    @objc func focus(_ call: CAPPluginCall) {
        // Fokus vstupu uvnitř stránky řeší injekční skript; nativní
        // becomeFirstResponder by jen otevřel klávesnici navíc.
        call.resolve()
    }

    @objc func eval(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let script = call.getString("script") else {
            call.reject("missing id or script")
            return
        }
        let callId = UUID().uuidString
        pendingEvals[callId] = call
        DispatchQueue.main.asyncAfter(deadline: .now() + evalTimeout) { [weak self] in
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
                call.reject("panel not created: \(id)")
                return
            }
            view.evaluateJavaScript(wrapped, completionHandler: nil)
        }
    }

    @objc func setUserAgent(_ call: CAPPluginCall) {
        let userAgent = call.getString("userAgent")
        let desktopUserAgent = call.getString("desktopUserAgent")
        DispatchQueue.main.async {
            for (id, view) in self.views {
                let ua = self.forceDesktopIds.contains(id)
                    ? (desktopUserAgent ?? userAgent) : userAgent
                if let ua, !ua.isEmpty {
                    view.customUserAgent = ua
                }
                view.reload()
            }
            for (id, popup) in self.popups {
                let ua = self.forceDesktopIds.contains(id)
                    ? (desktopUserAgent ?? userAgent) : userAgent
                if let ua, !ua.isEmpty {
                    popup.customUserAgent = ua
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
        DispatchQueue.global(qos: .utility).async {
            let file = self.logFile()
            if let attrs = try? FileManager.default.attributesOfItem(atPath: file.path),
               let size = attrs[.size] as? Int, size > 1024 * 1024 {
                try? "".write(to: file, atomically: true, encoding: .utf8)
            }
            let formatter = DateFormatter()
            formatter.dateFormat = "yyyy-MM-dd HH:mm:ss"
            let line = "\(formatter.string(from: Date())) [\(level)] \(event) \(data)\n"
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
        DispatchQueue.global(qos: .utility).async {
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
        // iOS aplikaci programově neukončuje.
        call.resolve()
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
        let isPopup = popups.values.contains { $0 === webView }
        let panelId = id(of: webView)
            ?? popups.first(where: { $0.value === webView })?.key
        writeLogLine(level: "warn", event: "panel-store-blocked",
                     data: "\(panelId ?? "?") \(url.absoluteString) via=\(via)")
        webView.stopLoading()
        if isPopup {
            webView.removeFromSuperview()
            if let panelId { popups.removeValue(forKey: panelId) }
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
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        // Odkazy do nového okna otevřít v témže panelu.
        if navigationAction.targetFrame == nil {
            webView.load(navigationAction.request)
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

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!,
                        withError error: Error) {
        if let id = id(of: webView) {
            emitNavigation(id: id, type: "fail",
                           url: webView.url?.absoluteString)
        }
    }

    public func webView(_ webView: WKWebView,
                        didFailProvisionalNavigation navigation: WKNavigation!,
                        withError error: Error) {
        // Zrušená navigace (přesměrování, nové okno) není chyba panelu.
        if (error as NSError).code == NSURLErrorCancelled { return }
        if let id = id(of: webView) {
            emitNavigation(id: id, type: "fail",
                           url: webView.url?.absoluteString)
        }
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.removeFromSuperview()
        if let popupId = popups.first(
            where: { $0.value === webView })?.key {
            popups.removeValue(forKey: popupId)
            return
        }
        guard let id = id(of: webView) else { return }
        views.removeValue(forKey: id)
        urlObservations.removeValue(forKey: id)
        emitNavigation(id: id, type: "gone", url: nil)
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
                ?? popups.first(where: { $0.value === webView })?.key else {
            if navigationAction.targetFrame == nil {
                webView.load(navigationAction.request)
            }
            return nil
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
        if let previous = popups[panelId], previous !== child {
            previous.removeFromSuperview()
        }
        popups[panelId] = child
        webView.superview?.addSubview(child)
        // Dopředu jen popup aktivního panelu; popup panelu na
        // pozadí (např. dev panel po přepnutí na AI) musí zůstat
        // pod aktivním panelem.
        if panelId == frontId {
            child.layer.zPosition = zFrontPopup
            child.superview?.bringSubviewToFront(child)
        } else {
            child.layer.zPosition = zBackgroundPopup
        }
        return child
    }

    public func webViewDidClose(_ webView: WKWebView) {
        guard let panelId = popups.first(
            where: { $0.value === webView })?.key else { return }
        webView.removeFromSuperview()
        popups.removeValue(forKey: panelId)
        if let panel = views[panelId] {
            // Zavření popupu panelu na pozadí nesmí ten panel
            // vytáhnout přes aktivní panel.
            if panelId == frontId {
                panel.layer.zPosition = zFront
                panel.superview?.bringSubviewToFront(panel)
            } else {
                panel.layer.zPosition = zBackground
            }
            emitNavigation(id: panelId, type: "finish",
                           url: panel.url?.absoluteString)
        }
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
        decisionHandler(.grant)
    }
}
