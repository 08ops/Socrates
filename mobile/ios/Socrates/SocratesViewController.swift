import UIKit
import WebKit

/// Socrates on an iPhone: the Socrates app on your computer, over Wi-Fi. The library, notes and AI stay on the
/// computer; this shows them. The first time, it finds the computer (or you type its address) and you pair it with
/// the code the computer shows. It does what the Android app (mobile/android) does, with the same connect page.
final class SocratesViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    static let paper = UIColor(red: 0xF5 / 255.0, green: 0xF1 / 255.0, blue: 0xE8 / 255.0, alpha: 1)
    private static let saveFilePrompt = "socrates:saveFile"

    /// What the connect page (and Socrates itself) can ask of the app: the Android app's window.SocratesApp.
    private static let bridge = """
    (() => {
      const post = (message) => window.webkit.messageHandlers.socrates.postMessage(message)
      window.SocratesApp = {
        connect: (address) => post({ op: 'connect', address: String(address) }),
        forget: () => post({ op: 'forget' }),
        discover: () => post({ op: 'discover' }),
        // Answers straight away like Android's: the app answers this prompt itself.
        saveFile: (name, data) => prompt('\(SocratesViewController.saveFilePrompt)', JSON.stringify({ name: String(name), data: String(data) })) || null,
        // Straight from the computer (a book's PDF); the page hears where through socratesAppDone(id).
        download: (id, path, name) => post({ op: 'download', id: String(id), path: String(path), name: String(name) }),
      }
    })()
    """

    private var web: WKWebView!
    private let defaults = UserDefaults.standard
    private var showingConnect = false
    private var foundNone = false

    private var server: String { defaults.string(forKey: "server") ?? "" }

    override var preferredStatusBarStyle: UIStatusBarStyle { .darkContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.paper

        let content = WKUserContentController()
        content.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.add(WeakHandler(self), name: "socrates")
        let config = WKWebViewConfiguration()
        config.userContentController = content
        config.websiteDataStore = .default()  // keeps the pairing
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        // The computer lists paired phones by the kind of device it finds here.
        config.applicationNameForUserAgent = "Mobile/15E148 Socrates (\(UIDevice.current.model))"

        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        web.backgroundColor = Self.paper
        web.scrollView.backgroundColor = Self.paper
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: safe.topAnchor),
            web.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
        ])
        open()
    }

    /// The computer if one is set, otherwise the page that finds one.
    private func open() {
        if server.isEmpty { showConnect("") } else { load(server) }
    }

    private func load(_ server: String) {
        guard let url = URL(string: "http://\(server)/") else { return showConnect("unreachable") }
        showingConnect = false
        web.load(URLRequest(url: url))
    }

    private func showConnect(_ problem: String) {
        guard let page = Bundle.main.url(forResource: "connect", withExtension: "html"),
              var parts = URLComponents(url: page, resolvingAgainstBaseURL: false) else { return }
        parts.queryItems = [URLQueryItem(name: "server", value: server), URLQueryItem(name: "problem", value: problem)]
        showingConnect = true
        web.loadFileURL(parts.url ?? page, allowingReadAccessTo: page.deletingLastPathComponent())
    }

    /// Back in the app. The first search is made while iOS asks whether Socrates may use the local network, so
    /// it finds nothing: look again once that's answered.
    func becameActive() {
        if showingConnect && foundNone {
            foundNone = false
            discover()
        }
    }

    private func authority(_ url: URL) -> String {
        "\(url.host ?? ""):\(url.port ?? 80)"
    }

    /// The connect page, or a page from the computer.
    private func ours(_ url: URL?) -> Bool {
        guard let url = url else { return false }
        return url.isFileURL || (!server.isEmpty && authority(url) == server)
    }

    // MARK: - the bridge

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard ours(message.frameInfo.request.url), let body = message.body as? [String: Any], let op = body["op"] as? String else { return }
        switch op {
        case "connect": connect(body["address"] as? String ?? "")
        case "forget": forget()
        case "discover": discover()
        case "download": download(id: body["id"] as? String ?? "", path: body["path"] as? String ?? "", name: body["name"] as? String ?? "")
        default: break
        }
    }

    /// Use this computer ("192.168.1.20:48766") from now on and open it.
    private func connect(_ address: String) {
        var s = address.trimmingCharacters(in: .whitespacesAndNewlines)
        s = s.replacingOccurrences(of: "^https?://", with: "", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        guard !s.isEmpty else { return }
        if !s.contains(":") { s += ":48766" }
        defaults.set(s, forKey: "server")
        load(s)
    }

    /// Forget the computer and the pairing: the connect page again.
    private func forget() {
        defaults.removeObject(forKey: "server")
        WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) { [weak self] in
            self?.showConnect("")
        }
    }

    /// Look for Socrates on this Wi-Fi; the page's found([...]) gets what answered.
    private func discover() {
        DispatchQueue.global(qos: .userInitiated).async {
            let computers = Discovery.find()
            let list = computers.map { ["address": $0.address, "name": $0.name] }
            let json = (try? JSONSerialization.data(withJSONObject: list)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.foundNone = computers.isEmpty
                if self.showingConnect { self.web.evaluateJavaScript("window.found && window.found(\(json))") }
            }
        }
    }

    /// Save a file Socrates made (an exported note) where Files shows it, then offer to send it on.
    /// Returns where, or nil if it couldn't.
    private func saveFile(_ request: String?) -> String? {
        guard let json = request?.data(using: .utf8),
              let fields = (try? JSONSerialization.jsonObject(with: json)) as? [String: String],
              let data = fields["data"].flatMap({ Data(base64Encoded: $0) }),
              let file = Self.destination(fields["name"] ?? "") else { return nil }
        do {
            try data.write(to: file, options: .atomic)
        } catch {
            return nil
        }
        DispatchQueue.main.async { [weak self] in self?.share(file) }
        return shownAs(file)
    }

    /// Save the file at this path on the computer (a book's PDF) where Files shows it, straight from the computer,
    /// then offer to send it on. The page hears where, or null, through socratesAppDone(id).
    private func download(id: String, path: String, name: String) {
        guard let url = URL(string: "http://\(server)\(path)"), let file = Self.destination(name) else { return reply(id, nil) }
        web.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            var request = URLRequest(url: url)
            let host = url.host ?? ""
            for (field, value) in HTTPCookie.requestHeaderFields(with: cookies.filter { $0.domain == host || $0.domain == "." + host }) {
                request.setValue(value, forHTTPHeaderField: field)
            }
            URLSession.shared.downloadTask(with: request) { temp, response, _ in
                // The downloaded file is deleted once this returns: moved now.
                var saved = false
                if let temp = temp, (response as? HTTPURLResponse)?.statusCode == 200 {
                    try? FileManager.default.removeItem(at: file)
                    saved = (try? FileManager.default.moveItem(at: temp, to: file)) != nil
                }
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if saved { self.share(file) }
                    self.reply(id, saved ? self.shownAs(file) : nil)
                }
            }.resume()
        }
    }

    /// Where Files shows Socrates's files ("On My iPhone > Socrates"), under a name that can be saved.
    private static func destination(_ name: String) -> URL? {
        guard let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return nil }
        var safe = name.components(separatedBy: CharacterSet(charactersIn: "\\/:*?\"<>|")).joined(separator: "_")
        if safe.isEmpty || safe.hasPrefix(".") { safe = "Socrates" + safe }
        return folder.appendingPathComponent(safe)
    }

    private func shownAs(_ file: URL) -> String {
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        return "On My \(device)/Socrates/\(file.lastPathComponent)"
    }

    /// Answer the page's call `id` (socratesAppDone in frontend/src/lib/offline.ts).
    private func reply(_ id: String, _ result: String?) {
        guard let data = try? JSONSerialization.data(withJSONObject: [id, result ?? "null"]),
              let args = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.socratesAppDone && window.socratesAppDone(...\(args))")
    }

    private func share(_ file: URL) {
        guard presentedViewController == nil, view.window != nil else { return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 1, height: 1)
        present(sheet, animated: true)
    }

    // MARK: - navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        let mainFrame = action.targetFrame?.isMainFrame ?? false
        if !mainFrame || ours(url) || ["about", "blob", "data"].contains(url.scheme ?? "") {
            return decisionHandler(.allow)
        }
        // Links out of Socrates (a source, a help page) open in Safari.
        if ["http", "https", "mailto", "tel"].contains(url.scheme ?? "") { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    private func failed(_ error: Error) {
        let e = error as NSError
        // A load replaced by another, or a link sent to Safari, isn't a problem.
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if !showingConnect && e.domain == NSURLErrorDomain { showConnect("unreachable") }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView.url == nil { open() } else { webView.reload() }
    }

    // MARK: - windows and dialogs the page opens

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if ours(url) && !url.isFileURL {
                webView.load(action.request)
            } else if ["http", "https"].contains(url.scheme ?? "") {
                UIApplication.shared.open(url)
            }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        show(alert, otherwise: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        show(alert) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        if prompt == Self.saveFilePrompt {
            return completionHandler(ours(frame.request.url) ? saveFile(defaultText) : nil)
        }
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in completionHandler(alert?.textFields?.first?.text ?? "") })
        show(alert) { completionHandler(nil) }
    }

    /// WebKit waits for every dialog's answer: if one can't be shown, answer at once.
    private func show(_ alert: UIAlertController, otherwise: () -> Void) {
        guard presentedViewController == nil, view.window != nil else { return otherwise() }
        present(alert, animated: true)
    }
}

/// Passes the page's messages on without WebKit keeping the view controller alive.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}
