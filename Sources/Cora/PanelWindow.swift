import AppKit
import Combine
import CoraKit
import SwiftUI
import WebKit

/// Where the window's browser points: the space on this Mac or one on a server.
enum PanelTarget: Hashable {
    case local
    case remote(URL)

    var origin: URL {
        switch self {
        case .local: LocalSpace.server
        case .remote(let server): server
        }
    }
}

/// Where links that open a new tab go: the page beside the panel, in the window, or the person's browser.
enum LinkOpening {
    static let key = "openLinksInApp"
    static var inApp: Bool {
        get { UserDefaults.standard.object(forKey: key) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }
    static let userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
}

/// Only the panel's own main frame can request an external sign-in. Side tabs share its configuration.
@MainActor
private final class AuthorizationBrowser: NSObject, WKScriptMessageHandler {
    weak var panel: WKWebView?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let panel, message.webView === panel, message.frameInfo.isMainFrame,
              let address = message.body as? String, let url = URL(string: address),
              PanelLink.browserDestination(url, from: panel.url) else { return }
        NSWorkspace.shared.open(url)
    }
}

/// The panel in a browser of the app's own: one web view, its history and its sign-in kept between launches.
@MainActor
final class PanelBrowser: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    /// The pages the panel opened in new tabs (an agent's desktop, a shared link, a site), as tabs beside it in the window.
    @Published private(set) var pages: [SideBrowser] = []
    @Published private(set) var current: SideBrowser?
    /// Whether the browser beside the panel is on screen: hiding it keeps its tabs.
    @Published private(set) var sideShown = true
    @Published private(set) var canGoBack = false
    @Published private(set) var canGoForward = false
    @Published private(set) var loading = false
    @Published private(set) var failure: String?
    let web: WKWebView
    /// `cora://` links the panel opens, such as connecting this Mac to the menu bar.
    var onCoraLink: (URL) -> Void = { _ in }
    private var observers: [NSKeyValueObservation] = []

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let authorization = AuthorizationBrowser()
        configuration.userContentController.add(authorization, name: "coraAuthorization")
        web = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        authorization.panel = web
        // Sign-in pages (Google among them) refuse browsers they do not recognize.
        web.customUserAgent = LinkOpening.userAgent
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.setAccessibilityIdentifier("panel")
        observers = [
            web.observe(\.canGoBack) { [weak self] web, _ in let value = web.canGoBack; Task { @MainActor in self?.canGoBack = value } },
            web.observe(\.canGoForward) { [weak self] web, _ in let value = web.canGoForward; Task { @MainActor in self?.canGoForward = value } },
            web.observe(\.isLoading) { [weak self] web, _ in let value = web.isLoading; Task { @MainActor in self?.loading = value } },
        ]
    }

    func open(_ url: URL, cookies: [HTTPCookie] = []) async {
        let jar = web.configuration.websiteDataStore.httpCookieStore
        for cookie in cookies { await jar.setCookie(cookie) }
        failure = nil
        web.load(URLRequest(url: url))
    }

    func back() { web.goBack() }
    func forward() { web.goForward() }
    func reload() { failure = nil; web.reload() }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return decisionHandler(.allow) }
        if scheme == "cora" { onCoraLink(url); return decisionHandler(.cancel) }
        if !["http", "https", "about", "blob", "data"].contains(scheme) { NSWorkspace.shared.open(url); return decisionHandler(.cancel) }
        decisionHandler(.allow)
    }

    /// Open sign-in links in the system browser and keep ordinary tabs in the chosen browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let url = action.request.url
        let scheme = url?.scheme?.lowercased() ?? "about"
        guard ["http", "https", "about"].contains(scheme), PanelLink.opensInApp(url, preference: LinkOpening.inApp) else {
            if let url, scheme != "about" { NSWorkspace.shared.open(url) }
            return nil
        }
        return add(SideBrowser(configuration: configuration)).web
    }

    /// A tab of its own, in the panel's session: blank, or on an address typed in its bar.
    func newTab(_ url: URL? = nil) {
        let page = add(SideBrowser(configuration: web.configuration))
        if let url { page.web.load(URLRequest(url: url)) }
    }

    @discardableResult
    private func add(_ page: SideBrowser) -> SideBrowser {
        page.onClose = { [weak self, weak page] in if let self, let page { self.close(page) } }
        page.onNewTab = { [weak self] url in self?.newTab(url) }
        pages.append(page)
        current = page
        sideShown = true
        PageBridge.shared.report()
        return page
    }

    func select(_ page: SideBrowser) { current = page; sideShown = true; PageBridge.shared.report() }

    /// The bar's browser button: a first tab when there is none, otherwise shows or hides the tabs beside the panel.
    func toggleSide() {
        if pages.isEmpty { newTab(); return }
        sideShown.toggle()
        PageBridge.shared.report()
    }

    var sideVisible: Bool { sideShown && current != nil }

    func close(_ page: SideBrowser) {
        guard let index = pages.firstIndex(where: { $0 === page }) else { return }
        page.stop()
        pages.remove(at: index)
        if current === page { current = pages.isEmpty ? nil : pages[min(index, pages.count - 1)] }
        PageBridge.shared.report()
    }

    func closeCurrent() { if let current { close(current) } }

    func closeAll() {
        for page in pages { page.stop() }
        pages = []
        current = nil
        PageBridge.shared.report()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { failure = nil }

    private func failed(_ error: Error) {
        let code = (error as NSError).code
        guard code != NSURLErrorCancelled, code != 102 else { return }
        failure = error.localizedDescription
    }
}

struct WebPanel: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ view: WKWebView, context: Context) {}
}

/// A clear layer above a page beside the panel, where an agent's cursor moves: clicks and scrolls go through it to the page.
final class CursorLayer: WKWebView {
    private var loaded = false
    private var watch: NSKeyValueObservation?

    init() {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addUserScript(WKUserScript(source: PageBridge.cursorScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        super.init(frame: .zero, configuration: configuration)
        setValue(false, forKey: "drawsBackground")
        underPageBackgroundColor = .clear
        setAccessibilityElement(false)
        watch = observe(\.isLoading) { [weak self] web, _ in let done = !web.isLoading; Task { @MainActor in if done { self?.loaded = true } } }
        loadHTMLString("<!doctype html><html><head><meta name=viewport content='width=device-width'><style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}</style></head><body></body></html>", baseURL: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override var acceptsFirstResponder: Bool { false }

    /// Waits for its page (at most two seconds) before the cursor moves on it.
    func ready() async {
        for _ in 0..<40 where !loaded { try? await Task.sleep(nanoseconds: 50_000_000) }
        for _ in 0..<20 {
            if (try? await callAsyncJavaScript("return Boolean(window.__cora)", arguments: [:], in: nil, contentWorld: .page)) as? Bool == true { return }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
    }
}

/// The page beside the panel: its own history, the panel's cookies, and the way out to the person's browser.
@MainActor
final class SideBrowser: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    @Published private(set) var canGoBack = false
    @Published private(set) var loading = false
    @Published private(set) var title = ""
    @Published private(set) var address = ""
    @Published private(set) var failure: String?
    /// The layer above the page where an agent's cursor moves, made the first time an agent acts here.
    @Published private(set) var cursor: CursorLayer?
    let web: WKWebView
    var onClose: () -> Void = {}
    var onNewTab: (URL) -> Void = { _ in }
    private var observers: [NSKeyValueObservation] = []

    init(configuration: WKWebViewConfiguration) {
        web = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        web.customUserAgent = LinkOpening.userAgent
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.setAccessibilityIdentifier("side-page")
        observers = [
            web.observe(\.canGoBack) { [weak self] web, _ in let value = web.canGoBack; Task { @MainActor in self?.canGoBack = value } },
            web.observe(\.isLoading) { [weak self] web, _ in let value = web.isLoading; Task { @MainActor in self?.loading = value } },
            web.observe(\.title) { [weak self] web, _ in let value = web.title ?? ""; Task { @MainActor in self?.title = value; PageBridge.shared.report() } },
            web.observe(\.url) { [weak self] web, _ in let value = SideBrowser.shown(web.url); Task { @MainActor in self?.address = value; PageBridge.shared.report() } },
        ]
    }

    /// An address as the bar shows it: host, port and path, without the scheme.
    nonisolated static func shown(_ url: URL?) -> String {
        guard let url, let host = url.host else { return url?.absoluteString ?? "" }
        let port = url.port.map { ":\($0)" } ?? ""
        let path = url.path == "/" ? "" : url.path
        return host + port + path
    }

    func cursorLayer() -> CursorLayer {
        if let cursor { return cursor }
        let layer = CursorLayer()
        cursor = layer
        return layer
    }

    func back() { web.goBack() }
    func reload() { failure = nil; web.reload() }

    private var waiting: [CheckedContinuation<Void, Never>] = []

    /// Waits until the page has loaded (or failed), at most `seconds`.
    func loaded(within seconds: Double) async {
        try? await Task.sleep(nanoseconds: 150_000_000)
        guard web.isLoading else { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            waiting.append(continuation)
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                self?.finishWaiting()
            }
        }
    }

    private func finishWaiting() {
        let done = waiting
        waiting = []
        for continuation in done { continuation.resume() }
    }

    func openOutside() { if let url = web.url { NSWorkspace.shared.open(url) } }

    /// What the person typed in the bar: an address (https unless it says otherwise; http for this Mac's own names) or words to search.
    func go(_ typed: String) {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        failure = nil
        web.load(URLRequest(url: SideBrowser.address(for: text)))
    }

    nonisolated static func address(for text: String) -> URL {
        if let url = URL(string: text), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host != nil { return url }
        if !text.contains(" "), text.contains(".") || text.hasPrefix("localhost") {
            let host = text.split(separator: "/").first.map(String.init)?.split(separator: ":").first.map(String.init)?.lowercased() ?? ""
            let local = ["localhost", "127.0.0.1"].contains(host) || host.hasSuffix(".local") || host.hasSuffix(".localhost")
            if let url = URL(string: (local ? "http://" : "https://") + text) { return url }
        }
        var search = URLComponents(string: "https://duckduckgo.com/")!
        search.queryItems = [URLQueryItem(name: "q", value: text)]
        return search.url!
    }

    /// Stops what the page keeps running (a desktop's connection, a video) before it goes.
    func stop() {
        web.stopLoading()
        web.loadHTMLString("", baseURL: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return decisionHandler(.allow) }
        if !["http", "https", "about", "blob", "data"].contains(scheme) { NSWorkspace.shared.open(url); return decisionHandler(.cancel) }
        decisionHandler(.allow)
    }

    /// A new tab from this page is a tab of its own beside it.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if PanelLink.opensInApp(url, preference: true) { onNewTab(url) }
            else { NSWorkspace.shared.open(url) }
        }
        return nil
    }

    func webViewDidClose(_ webView: WKWebView) { onClose() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { failure = nil; finishWaiting() }

    private func failed(_ error: Error) {
        finishWaiting()
        let code = (error as NSError).code
        guard code != NSURLErrorCancelled, code != 102 else { return }
        failure = error.localizedDescription
    }
}

/// What the window shows: the choice for a first space, the creation of the one on this Mac, the address of a
/// remote one, or the panel itself.
@MainActor
final class PanelModel: ObservableObject {
    enum Screen: Equatable { case welcome, createLocal, connectRemote, panel }

    @Published var screen: Screen = .welcome
    @Published private(set) var target: PanelTarget?
    let browser = PanelBrowser()
    let local: LocalSpaceController
    let spaces: Spaces
    private var watchers: [AnyCancellable] = []
    private var remotesBefore: Set<URL> = []

    init(spaces: Spaces, local: LocalSpaceController) {
        self.spaces = spaces
        self.local = local
        browser.onCoraLink = { [weak spaces] url in spaces?.handle(url) }
        watchers = [
            spaces.objectWillChange.sink { [weak self] _ in DispatchQueue.main.async { self?.spacesChanged() } },
            local.objectWillChange.sink { [weak self] _ in DispatchQueue.main.async { self?.objectWillChange.send() } },
        ]
        if let initial = preferredTarget() {
            target = initial
            screen = .panel
        }
    }

    func preferredTarget() -> PanelTarget? {
        switch PanelLink.initialChoice(selected: spaces.current.connection?.server, localExists: local.exists, remotes: remotes) {
        case .local: return .local
        case .remote(let url): return .remote(url)
        case .welcome: return nil
        }
    }

    /// The spaces on servers this Mac is connected to.
    var remotes: [URL] { spaces.stores.compactMap { $0.connection?.server }.filter { !Space.isLoopback($0) } }

    func name(_ target: PanelTarget) -> String {
        switch target {
        case .local: return String(localized: "This Mac")
        case .remote(let server):
            return spaces.stores.first { $0.connection?.server == server }?.title ?? server.host ?? server.absoluteString
        }
    }

    /// Opens the panel of a space; `page` is the panel's own route, e.g. `#/agent/<id>/chat`.
    func show(_ target: PanelTarget, page: String = "") {
        self.target = target
        screen = .panel
        Task {
            let address = URL(string: target.origin.absoluteString + "/" + page)!
            switch target {
            case .local:
                await local.ensureRunning()
                let cookies = (try? await local.signIn()) ?? []
                await browser.open(address, cookies: cookies)
            case .remote:
                await browser.open(address)
            }
        }
    }

    /// An agent the menu bar asked for, in the panel of the space the menu bar shows.
    func showAgent(_ id: String?) {
        let wanted: PanelTarget? = preferredTarget() ?? target
        guard let wanted else { return }
        let page = id.flatMap { $0.hasPrefix("#") ? nil : "#/agent/\($0)/chat" } ?? ""
        if page.isEmpty, wanted == target, browser.web.url != nil { screen = .panel; return }
        show(wanted, page: page)
    }

    func createLocal() {
        screen = .createLocal
        Task {
            guard await local.create() else { return }
            try? await Task.sleep(nanoseconds: 900_000_000)
            show(.local, page: "#/new")
        }
    }

    func beginRemote() {
        remotesBefore = Set(remotes)
        if !spaces.stores.isEmpty { spaces.beginAdding() }
        screen = .connectRemote
    }

    func cancelRemote() {
        spaces.cancelAdding()
        screen = target == nil ? .welcome : .panel
    }

    /// The store the address field writes into: the one being added, or the first one of this Mac.
    var connecting: SpaceStore { spaces.adding ?? spaces.current }

    private func spacesChanged() {
        objectWillChange.send()
        if screen == .connectRemote, let server = remotes.first(where: { !remotesBefore.contains($0) }) {
            show(.remote(server))
            return
        }
        if screen == .welcome, let preferred = preferredTarget() {
            target = preferred
            screen = .panel
            return
        }
        if screen == .panel, preferredTarget() == nil {
            target = nil
            screen = .welcome
        }
    }
}

struct PanelWindowView: View {
    @ObservedObject var model: PanelModel

    var body: some View {
        VStack(spacing: 0) {
            TopBar(model: model, browser: model.browser)
            Divider()
            switch model.screen {
            case .panel: PanelArea(browser: model.browser)
            case .welcome: Welcome(model: model)
            case .createLocal: CreateLocal(model: model, local: model.local)
            case .connectRemote: ConnectRemote(model: model, store: model.connecting)
            }
        }
        .frame(minWidth: 760, minHeight: 520)
        .ignoresSafeArea(.container, edges: .top)
    }
}

/// The panel, and beside it the page it opened in a new tab, with a divider to resize them.
struct PanelArea: View {
    @ObservedObject var browser: PanelBrowser

    var body: some View {
        HSplitView {
            ZStack {
                WebPanel(web: browser.web)
                if let failure = browser.failure { PanelProblem(message: failure, retry: browser.reload) }
            }
            .frame(minWidth: 380, maxWidth: .infinity)
            if browser.sideShown, let current = browser.current {
                VStack(spacing: 0) {
                    PageTabs(browser: browser)
                    SidePage(page: current, close: { browser.close(current) })
                        .id(ObjectIdentifier(current))
                }
                .frame(minWidth: 340, idealWidth: 620, maxWidth: .infinity)
            }
        }
    }
}

/// The tabs of the browser beside the panel: one capsule per page (title, close), the current one raised, then a new tab.
struct PageTabs: View {
    @ObservedObject var browser: PanelBrowser

    var body: some View {
        HStack(spacing: 4) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    ForEach(browser.pages, id: \.self) { page in
                        PageTab(page: page, selected: page === browser.current, select: { browser.select(page) }, close: { browser.close(page) })
                    }
                }
                .padding(.horizontal, 8)
            }
            Button { browser.newTab() } label: { Image(systemName: "plus").font(.system(size: 11, weight: .semibold)).frame(width: 24, height: 22) }
                .buttonStyle(.borderless).help(String(localized: "New Tab")).accessibilityLabel(String(localized: "New Tab"))
                .padding(.trailing, 8)
        }
        .frame(height: 32)
        .background(.bar)
        .accessibilityIdentifier("page-tabs")
    }
}

struct PageTab: View {
    @ObservedObject var page: SideBrowser
    let selected: Bool
    let select: () -> Void
    let close: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            if page.loading { ProgressView().controlSize(.mini).frame(width: 12, height: 12) }
            Text(verbatim: page.title.isEmpty ? (page.address.isEmpty ? String(localized: "New Tab") : page.address) : page.title)
                .font(.system(size: 11, weight: selected ? .semibold : .regular)).lineLimit(1).truncationMode(.tail)
                .frame(maxWidth: 160, alignment: .leading)
            Button(action: close) { Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).frame(width: 14, height: 14) }
                .buttonStyle(.borderless).help(String(localized: "Close the page")).accessibilityLabel(String(localized: "Close the page"))
        }
        .padding(.leading, 10).padding(.trailing, 4)
        .frame(height: 24)
        .background(Capsule().fill(Color.primary.opacity(selected ? 0.12 : 0.04)))
        .contentShape(Capsule())
        .onTapGesture(perform: select)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// The page beside the panel: a 32 pt bar (back, reload, the address to read or type, open in the browser, close) over it.
struct SidePage: View {
    @ObservedObject var page: SideBrowser
    let close: () -> Void
    @State private var typed = ""
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                bar("chevron.left", String(localized: "Back"), enabled: page.canGoBack, page.back)
                bar(page.loading ? "xmark" : "arrow.clockwise", page.loading ? String(localized: "Stop") : String(localized: "Reload"), enabled: true) {
                    if page.loading { page.web.stopLoading() } else { page.reload() }
                }
                TextField(String(localized: "Address or search"), text: $typed)
                    .textFieldStyle(.plain).font(.system(size: 11)).focused($typing)
                    .padding(.horizontal, 8).frame(height: 22)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Color.primary.opacity(0.06)))
                    .onSubmit { page.go(typed); typing = false }
                    .onAppear { typed = page.address; if page.web.url == nil { typing = true } }
                    .onChange(of: page.address) { _, value in if !typing { typed = value } }
                    .padding(.horizontal, 4)
                    .accessibilityIdentifier("side-address")
                bar("safari", String(localized: "Open the page in your browser"), enabled: page.web.url != nil, page.openOutside)
                bar("xmark.circle", String(localized: "Close the page"), enabled: true, close)
            }
            .padding(.horizontal, 8)
            .frame(height: 32)
            .background(.bar)
            Divider()
            ZStack {
                WebPanel(web: page.web)
                if let failure = page.failure { PanelProblem(message: failure, retry: page.reload) }
                if let cursor = page.cursor { WebPanel(web: cursor).allowsHitTesting(false).accessibilityHidden(true) }
            }
        }
        .accessibilityIdentifier("side-page-area")
    }

    func bar(_ symbol: String, _ help: String, enabled: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: symbol).font(.system(size: 12, weight: .medium)).frame(width: 26, height: 24) }
            .buttonStyle(.borderless).disabled(!enabled).help(help).accessibilityLabel(help)
    }
}

/// The window's bar, beside the traffic lights: which space, the browser's arrows, its address.
struct TopBar: View {
    @ObservedObject var model: PanelModel
    @ObservedObject var browser: PanelBrowser

    var body: some View {
        HStack(spacing: 10) {
            Color.clear.frame(width: 70, height: 1)
            spaceMenu
            if model.screen == .panel {
                HStack(spacing: 2) {
                    bar("chevron.left", String(localized: "Back"), enabled: browser.canGoBack, browser.back)
                    bar("chevron.right", String(localized: "Forward"), enabled: browser.canGoForward, browser.forward)
                    bar(browser.loading ? "xmark" : "arrow.clockwise", browser.loading ? String(localized: "Stop") : String(localized: "Reload"), enabled: true) {
                        if browser.loading { browser.web.stopLoading() } else { browser.reload() }
                    }
                }
            }
            Spacer(minLength: 8)
            UpdateChip(updater: Updater.shared)
            if model.screen == .panel, let target = model.target {
                Text(verbatim: address(target)).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                bar("safari", String(localized: "Open the panel in your browser"), enabled: browser.web.url != nil) {
                    if let url = browser.web.url { NSWorkspace.shared.open(url) }
                }
                BrowserToggle(browser: browser)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 40)
        .background(.bar)
    }

    func address(_ target: PanelTarget) -> String {
        let origin = target.origin
        return (origin.host ?? "") + (origin.port.map { ":\($0)" } ?? "")
    }

    var spaceMenu: some View {
        Menu {
            if model.local.exists {
                Button { model.show(.local) } label: { Label(String(localized: "This Mac"), systemImage: "laptopcomputer") }
            }
            ForEach(model.remotes, id: \.self) { server in
                Button { model.show(.remote(server)) } label: { Label(model.name(.remote(server)), systemImage: "globe") }
            }
            Divider()
            if !model.local.exists { Button(String(localized: "Create a space on this Mac…")) { model.screen = .createLocal } }
            Button(String(localized: "Connect a remote space…")) { model.beginRemote() }
        } label: {
            HStack(spacing: 6) {
                Circle().fill(dot).frame(width: 7, height: 7)
                Text(title).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 10).frame(height: 24)
            .background(Capsule().fill(Color.primary.opacity(0.07)))
            .contentShape(Capsule())
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityIdentifier("space-menu")
        .help(String(localized: "Choose the space"))
    }

    var title: String {
        switch model.screen {
        case .panel: return model.target.map(model.name) ?? "Cora"
        case .welcome: return "Cora"
        case .createLocal: return String(localized: "This Mac")
        case .connectRemote: return String(localized: "Remote space")
        }
    }

    var dot: Color {
        guard model.screen == .panel else { return Color.secondary.opacity(0.5) }
        if browser.failure != nil { return .orange }
        return browser.loading ? HeatPalette.amber : .green
    }

    func bar(_ symbol: String, _ help: String, enabled: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: symbol).font(.system(size: 12, weight: .medium)).frame(width: 26, height: 24) }
            .buttonStyle(.borderless).disabled(!enabled).help(help).accessibilityLabel(help)
    }
}

/// The bar's button for the browser beside the panel: opens a first tab, then shows or hides the tabs; raised while they are on screen.
struct BrowserToggle: View {
    @ObservedObject var browser: PanelBrowser

    var body: some View {
        let shown = browser.sideVisible
        let help = shown ? String(localized: "Hide the browser beside the panel") : String(localized: "Open the browser beside the panel")
        Button(action: browser.toggleSide) {
            HStack(spacing: 5) {
                Image(systemName: "sidebar.right").font(.system(size: 12, weight: .medium))
                Text("Browser").font(.system(size: 11, weight: .semibold))
                if !browser.pages.isEmpty {
                    Text(verbatim: "\(browser.pages.count)").font(.system(size: 10, weight: .semibold)).monospacedDigit().foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 9).frame(height: 24)
            .background(Capsule().fill(Color.primary.opacity(shown ? 0.12 : 0.05)))
            .contentShape(Capsule())
        }
        .buttonStyle(.borderless)
        .help(help).accessibilityLabel(help)
        .accessibilityIdentifier("browser-toggle")
        .accessibilityAddTraits(shown ? [.isButton, .isSelected] : .isButton)
    }
}

/// The first launch: where the space lives. Two real choices, side by side.
struct Welcome: View {
    @ObservedObject var model: PanelModel

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 76, height: 76)
            Text("Where should your space run?").font(.system(size: 24, weight: .semibold)).padding(.top, 14)
            Text("Agents live in a space: their chats, memory, plans and routines. Keep it on this Mac or connect one you already have.")
                .font(.system(size: 13)).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 460).padding(.top, 6)
            HStack(alignment: .top, spacing: 14) {
                ChoiceTile(symbol: "laptopcomputer", title: String(localized: "On this Mac"),
                           text: String(localized: "Cora installs here and starts with your Mac."),
                           note: String(localized: "Works while the Mac is awake"), identifier: "choice-local") { model.screen = .createLocal }
                ChoiceTile(symbol: "globe", title: String(localized: "Remote space"),
                           text: String(localized: "Open a space on usecora.space or on your own server, signed in as you are in the browser."),
                           note: String(localized: "Agents keep working when the Mac is off"), identifier: "choice-remote") { model.beginRemote() }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: 600).padding(.top, 26)
            Spacer(minLength: 24)
        }
        .padding(.horizontal, 32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ChoiceTile: View {
    let symbol: String
    let title: String
    let text: String
    let note: String
    let identifier: String
    let action: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 8) {
                Image(systemName: symbol).font(.system(size: 22, weight: .regular)).foregroundStyle(HeatPalette.amber).frame(height: 28)
                Text(title).font(.system(size: 15, weight: .semibold))
                Text(text).font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 6)
                Label(note, systemImage: "info.circle").font(.system(size: 11)).foregroundStyle(.tertiary)
            }
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: 176, alignment: .topLeading)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.primary.opacity(hover ? 0.07 : 0.04)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(hover ? HeatPalette.amber.opacity(0.9) : Color.primary.opacity(0.1), lineWidth: hover ? 1.5 : 1))
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .accessibilityIdentifier(identifier)
        .accessibilityLabel(title)
    }
}

/// The space on this Mac: installation and setup only, every step as it really happens; agents and their models are made afterwards in the panel.
struct CreateLocal: View {
    @ObservedObject var model: PanelModel
    @ObservedObject var local: LocalSpaceController

    var started: Bool { local.running || !local.states.isEmpty }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 14) {
                    Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 52, height: 52)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("A space on this Mac").font(.system(size: 22, weight: .semibold))
                        Text("Cora runs here, on 127.0.0.1, and only this Mac reaches it.").font(.system(size: 13)).foregroundStyle(.secondary)
                    }
                }
                if !local.exists || local.failure != nil, !local.finished {
                    form.padding(.top, 24)
                }
                if started { steps.padding(.top, 26) }
            }
            .frame(maxWidth: 560, alignment: .leading)
            .padding(.horizontal, 36).padding(.vertical, 30)
            .frame(maxWidth: .infinity)
        }
        .task { await local.lookForEngines() }
    }

    var form: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Cora installs the agents' engines this Mac lacks. Once the space is ready you create your agents in the panel and choose their model there.")
                .font(.system(size: 13)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            EngineList(local: local).disabled(local.running)
            Text("The first time takes a few minutes: Cora builds the agents' computer on this Mac.")
                .font(.system(size: 12)).foregroundStyle(.tertiary).fixedSize(horizontal: false, vertical: true)
            buttons.padding(.top, 4)
            .disabled(local.running)
        }
    }

    var buttons: some View {
        HStack(spacing: 10) {
            Button(action: create) {
                Text(local.failure == nil ? String(localized: "Create the space") : String(localized: "Try again")).frame(minWidth: 120)
            }
            .buttonStyle(.borderedProminent).tint(HeatPalette.amber).controlSize(.large)
            .keyboardShortcut(.defaultAction).disabled(local.running).accessibilityIdentifier("create-space")
            Button(String(localized: "Back")) { model.screen = model.target == nil ? .welcome : .panel }
                .controlSize(.large).disabled(local.running)
        }
    }

    func create() {
        guard !local.running else { return }
        model.createLocal()
    }

    var steps: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(LocalSpaceController.Step.allCases) { step in
                StepLine(step: step, state: local.state(step), detail: local.detail(step), activity: local.state(step) == .running ? local.activity : "",
                         last: step == LocalSpaceController.Step.allCases.last)
            }
            if local.finished {
                Label("The space is ready. Opening the panel…", systemImage: "checkmark.seal.fill")
                    .font(.system(size: 13, weight: .semibold)).foregroundStyle(.green).padding(.top, 14).padding(.leading, 2)
                    .accessibilityIdentifier("space-ready")
            }
        }
    }
}

/// The engines Cora runs agents with: the ones this Mac has, with where, and a tick to install each missing one.
struct EngineList: View {
    @ObservedObject var local: LocalSpaceController

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Agents' engines").font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
            if let engines = local.engines {
                VStack(spacing: 0) {
                    ForEach(Array(engines.enumerated()), id: \.element.id) { index, status in
                        if index > 0 { Divider().padding(.leading, 38) }
                        EngineRow(status: status, chosen: Binding(
                            get: { local.chosen.contains(status.id) },
                            set: { if $0 { local.chosen.insert(status.id) } else { local.chosen.remove(status.id) } }))
                    }
                }
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.04)))
            } else {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Looking for the engines on this Mac…").font(.system(size: 12)).foregroundStyle(.secondary)
                }
                .padding(.vertical, 6)
            }
        }
        .accessibilityIdentifier("engines")
    }
}

struct EngineRow: View {
    let status: LocalSpaceController.EngineStatus
    @Binding var chosen: Bool

    var body: some View {
        HStack(spacing: 10) {
            Group {
                if ProviderIcon.template(status.engine.id) != nil { ProviderMark(provider: status.engine.id, size: 16) }
                else { Image(systemName: "terminal").font(.system(size: 13)) }
            }
            .frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: status.engine.product).font(.system(size: 13, weight: .semibold))
                Text(verbatim: note).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            }
            Spacer(minLength: 8)
            if status.found != nil {
                Image(systemName: "checkmark.circle.fill").font(.system(size: 15)).foregroundStyle(.green)
                    .accessibilityLabel(Text("Already on this Mac"))
            } else {
                Toggle(String(localized: "Install"), isOn: $chosen).toggleStyle(.checkbox).font(.system(size: 12))
                    .accessibilityIdentifier("engine-\(status.engine.id)")
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
    }

    var note: String {
        if let found = status.found {
            return String(localized: "On this Mac: \(found.replacingOccurrences(of: NSHomeDirectory(), with: "~"))")
        }
        switch status.engine.source {
        case .npm(let package): return String(localized: "Not on this Mac: installs \(package) from npm")
        case .script: return String(localized: "Not on this Mac: installs with its official installer")
        }
    }
}

/// One step of the creation: a dot on a line, its title and what it does or what is happening now.
struct StepLine: View {
    let step: LocalSpaceController.Step
    let state: LocalSpaceController.State
    let detail: String
    let activity: String
    let last: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 0) {
                marker.frame(width: 22, height: 22)
                if !last { Rectangle().fill(state == .done ? Color.green.opacity(0.5) : Color.primary.opacity(0.12)).frame(width: 2).frame(minHeight: 18, maxHeight: .infinity) }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(step.title).font(.system(size: 13, weight: state == .running ? .semibold : .medium))
                    .foregroundStyle(state == .pending ? .secondary : .primary)
                switch state {
                case .failed(let message):
                    Text(message).font(.system(size: 12)).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                case .running where !activity.isEmpty:
                    Text(verbatim: activity).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                        .accessibilityIdentifier("space-activity")
                default:
                    Text(verbatim: detail).font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.top, 2).padding(.bottom, last ? 0 : 14)
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder var marker: some View {
        switch state {
        case .pending: Circle().strokeBorder(Color.primary.opacity(0.25), lineWidth: 1.5).frame(width: 14, height: 14)
        case .running: ProgressView().controlSize(.small)
        case .done: Image(systemName: "checkmark.circle.fill").font(.system(size: 17)).foregroundStyle(.green)
        case .failed: Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 15)).foregroundStyle(.orange)
        }
    }
}

/// A space on a server: its address, then the authorization in the panel, as the menu bar does.
struct ConnectRemote: View {
    @ObservedObject var model: PanelModel
    @ObservedObject var store: SpaceStore

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: "globe").font(.system(size: 30)).foregroundStyle(HeatPalette.amber)
            Text("Connect a remote space").font(.system(size: 22, weight: .semibold))
            Text("Type the space's address. Its panel opens in your browser: sign in and authorize this Mac, then Cora opens it here.")
                .font(.system(size: 13)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            TextField(String(localized: "Space address"), text: $store.spaceInput, prompt: Text(verbatim: "yourspace.usecora.space"))
                .textFieldStyle(.roundedBorder).controlSize(.large).onSubmit { store.authorize() }.accessibilityIdentifier("remote-address")
            HStack(spacing: 10) {
                Button(String(localized: "Connect")) { store.authorize() }.buttonStyle(.borderedProminent).tint(HeatPalette.amber).controlSize(.large)
                Button(String(localized: "Back")) { model.cancelRemote() }.controlSize(.large)
                switch store.phase {
                case .waitingForPanel(let host):
                    ProgressView().controlSize(.small)
                    Text("Authorize this Mac on \(host)…").font(.system(size: 12)).foregroundStyle(.secondary)
                case .connecting:
                    ProgressView().controlSize(.small)
                    Text("Connecting…").font(.system(size: 12)).foregroundStyle(.secondary)
                default: EmptyView()
                }
            }
            if case .failed(let message) = store.phase {
                Label(message, systemImage: "exclamationmark.triangle").font(.system(size: 12)).foregroundStyle(.orange)
            }
        }
        .frame(maxWidth: 480, alignment: .leading)
        .padding(36)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct PanelProblem: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "wifi.exclamationmark").font(.system(size: 28)).foregroundStyle(.orange)
            Text("The panel did not open").font(.system(size: 15, weight: .semibold))
            Text(verbatim: message).font(.system(size: 12)).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 380)
            Button(String(localized: "Reload"), action: retry).controlSize(.large)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .windowBackgroundColor))
    }
}
