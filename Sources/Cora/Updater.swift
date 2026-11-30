import AppKit
import CoraKit
import Foundation
import Security

/// Whether a newer Cora is out, and installing it: the app reads the latest release of its repository at launch and
/// every six hours, offers a newer version in the popover, the window and the Cora menu, and on request downloads the
/// signed `Cora.zip`, checks it is Cora signed by the same team, puts it in place of this app and opens it again.
@MainActor
final class Updater: ObservableObject {
    enum Phase: Equatable {
        case idle, checking, upToDate, downloading, installing, failed(String)
    }

    static let shared = Updater()

    let installed: String
    @Published private(set) var available: AppRelease?
    @Published private(set) var phase: Phase = .idle
    @Published private(set) var checkedAt: Date?
    /// The version the person put off with Later: the popover stops offering it, the menu still does.
    @Published private(set) var postponed: String? = UserDefaults.standard.string(forKey: Updater.postponedKey)
    private var timer: Timer?
    private static let postponedKey = "CoraPostponedUpdate"

    init(installed: String = Updater.bundleVersion) {
        self.installed = installed
    }

    /// For previews: an update already found.
    init(preview release: AppRelease?, installed: String, phase: Phase = .idle) {
        self.installed = installed
        available = release
        self.phase = phase
        postponed = nil
    }

    nonisolated static var bundleVersion: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev" }

    var newVersion: String? { available?.version?.description }
    /// What the popover and the window show: an update not put off.
    var offered: AppRelease? { available.flatMap { $0.tag == postponed ? nil : $0 } }
    var busy: Bool { phase == .checking || phase == .downloading || phase == .installing }

    func start() {
        Task { await check() }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: AppUpdates.interval, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.check() }
        }
    }

    /// Asks GitHub; a failed automatic check stays quiet, a failed check the person asked for says why.
    @discardableResult
    func check() async -> Phase {
        guard !busy else { return phase }
        phase = .checking
        do {
            let release = try await AppUpdates.latest(installed: installed)
            available = AppUpdates.offer(release, installed: installed)
            checkedAt = Date()
            phase = available == nil ? .upToDate : .idle
        } catch {
            phase = .failed(error.localizedDescription)
        }
        return phase
    }

    func postpone() {
        postponed = available?.tag
        UserDefaults.standard.set(postponed, forKey: Self.postponedKey)
    }

    /// Downloads and installs the update over this app, then opens the new one. When this copy cannot be replaced
    /// (read-only folder, run from the disk image) the disk image opens in the browser instead.
    func install() async {
        guard let release = available, !busy else { return }
        let target = Bundle.main.bundleURL
        guard Self.replaceable(target) else { NSWorkspace.shared.open(release.download); return }
        phase = .downloading
        do {
            let installed = try await Self.install(release, into: target) { [weak self] step in
                Task { @MainActor in self?.phase = step }
            }
            Self.relaunch(installed)
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    /// The menu item and the alert the Cora menu shows.
    func checkFromMenu() {
        if available != nil { confirm(); return }
        Task {
            let result = await check()
            switch result {
            case .upToDate:
                alert(String(localized: "Cora is up to date"), String(format: String(localized: "%@ is the latest version."), installed), buttons: [String(localized: "OK")])
            case .failed(let reason):
                alert(String(localized: "Could not check for updates"), reason, buttons: [String(localized: "OK")])
            default:
                if available != nil { confirm() }
            }
        }
    }

    private func confirm() {
        guard let version = newVersion else { return }
        let answer = alert(String(format: String(localized: "Cora %@ is available"), version),
                           String(format: String(localized: "You have %@. Cora downloads the new version, replaces this one and opens again; a space on this Mac keeps its data."), installed),
                           buttons: [String(localized: "Update"), String(localized: "Later"), String(localized: "What's new")])
        switch answer {
        case .alertFirstButtonReturn: Task { await install() }
        case .alertSecondButtonReturn: postpone()
        default: if let page = available?.page { NSWorkspace.shared.open(page) }
        }
    }

    @discardableResult
    private func alert(_ title: String, _ text: String, buttons: [String]) -> NSApplication.ModalResponse {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.icon = NSApp.applicationIconImage
        for button in buttons { alert.addButton(withTitle: button) }
        NSApp.activate(ignoringOtherApps: true)
        return alert.runModal()
    }

    // MARK: Installing

    enum Problem: LocalizedError {
        case noArchive, unpack(String), notCora, wrongVersion(String), signature(OSStatus)
        var errorDescription: String? {
            switch self {
            case .noArchive: return String(localized: "This release has no app to install.")
            case .unpack(let reason): return String(format: String(localized: "The download could not be opened: %@"), reason)
            case .notCora: return String(localized: "The download is not Cora.")
            case .wrongVersion(let found): return String(format: String(localized: "The download is version %@, not the one announced."), found)
            case .signature(let status): return String(format: String(localized: "The download is not signed by Cora's developer (error %d)."), Int(status))
            }
        }
    }

    /// An app that can be swapped in place: its folder is writable and it is not running from a disk image or a
    /// translocated copy.
    nonisolated static func replaceable(_ app: URL) -> Bool {
        let path = app.path
        guard !path.contains("/AppTranslocation/"), !path.hasPrefix("/Volumes/") else { return false }
        return FileManager.default.isWritableFile(atPath: app.deletingLastPathComponent().path)
    }

    /// Downloads the release's `Cora.zip`, unpacks it next to `target`, checks it is Cora of the announced version
    /// signed by the team, and swaps it in. Returns the installed app.
    nonisolated static func install(_ release: AppRelease, into target: URL, progress: @escaping @Sendable (Phase) -> Void = { _ in }) async throws -> URL {
        guard let archive = release.zip else { throw Problem.noArchive }
        let files = FileManager.default
        let folder = try files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: target, create: true)
        defer { try? files.removeItem(at: folder) }
        progress(.downloading)
        var request = URLRequest(url: archive.url, timeoutInterval: 600)
        request.setValue("Cora/\(bundleVersion) (macOS)", forHTTPHeaderField: "User-Agent")
        let (download, response) = try await URLSession.shared.download(for: request)
        if let status = (response as? HTTPURLResponse)?.statusCode, status != 200 { throw AppUpdates.Problem.http(status) }
        let zip = folder.appendingPathComponent("Cora.zip")
        try files.moveItem(at: download, to: zip)
        progress(.installing)
        let unpacked = folder.appendingPathComponent("unpacked", isDirectory: true)
        try run("/usr/bin/ditto", ["-x", "-k", zip.path, unpacked.path])
        let app = unpacked.appendingPathComponent("Cora.app", isDirectory: true)
        let info = Bundle(url: app)?.infoDictionary ?? [:]
        guard info["CFBundleIdentifier"] as? String == "space.usecora.app" else { throw Problem.notCora }
        let found = info["CFBundleShortVersionString"] as? String ?? "?"
        guard let version = AppVersion(found), version == release.version else { throw Problem.wrongVersion(found) }
        try verify(app)
        try? run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", app.path])
        _ = try files.replaceItemAt(target, withItemAt: app, backupItemName: nil, options: [])
        return target
    }

    /// The download must satisfy `AppUpdates.requirement`, nested code and every architecture included.
    nonisolated static func verify(_ app: URL) throws {
        var code: SecStaticCode?
        var status = SecStaticCodeCreateWithPath(app as CFURL, [], &code)
        guard status == errSecSuccess, let code else { throw Problem.signature(status) }
        var requirement: SecRequirement?
        status = SecRequirementCreateWithString(AppUpdates.requirement as CFString, [], &requirement)
        guard status == errSecSuccess, let requirement else { throw Problem.signature(status) }
        let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate)
        status = SecStaticCodeCheckValidity(code, flags, requirement)
        guard status == errSecSuccess else { throw Problem.signature(status) }
    }

    nonisolated private static func run(_ tool: String, _ arguments: [String]) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = arguments
        let errors = Pipe()
        process.standardError = errors
        process.standardOutput = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            let message = String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            throw Problem.unpack(message.isEmpty ? "\(tool) \(process.terminationStatus)" : message)
        }
    }

    /// Quits and opens the installed app once this process is gone; the space on this Mac restarts its server with
    /// the new build at launch.
    static func relaunch(_ app: URL) {
        let pid = ProcessInfo.processInfo.processIdentifier
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", "while /bin/kill -0 \(pid) 2>/dev/null; do /bin/sleep 0.2; done; /usr/bin/open \"$0\"", app.path]
        try? process.run()
        NSApp.terminate(nil)
    }
}
