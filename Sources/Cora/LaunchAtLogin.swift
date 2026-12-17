import Combine
import AppKit
import CoraKit
import Foundation

/// App-level observable state for macOS Login Items (`SMAppService.mainApp`), shared by the menu bar popover and MainMenu.
@MainActor
final class LaunchAtLogin: ObservableObject {
    static let shared = LaunchAtLogin()

    @Published private(set) var status: LaunchAtLoginStatus
    @Published private(set) var lastError: String?

    private let controller: LaunchAtLoginController

    init(controller: LaunchAtLoginController = LaunchAtLoginController()) {
        self.controller = controller
        self.status = controller.status()
    }

    var isEnabled: Bool { status.isEnabled }
    var needsApproval: Bool { status.needsApproval }
    var isSupported: Bool { status != .unsupported }

    func refresh() {
        status = controller.status()
    }

    @discardableResult
    func setEnabled(_ enabled: Bool, interactive: Bool = true) -> LaunchAtLoginStatus {
        lastError = nil
        do {
            let next = try controller.setEnabled(enabled)
            status = next
            if interactive && enabled && next == .requiresApproval {
                askForApproval()
            }
            return next
        } catch {
            status = controller.status()
            let message = error.localizedDescription
            lastError = message
            if interactive { showError(message) }
            return status
        }
    }

    func toggle(interactive: Bool = true) {
        refresh()
        if status == .requiresApproval {
            openSystemSettings()
            return
        }
        setEnabled(!status.isEnabled, interactive: interactive)
    }

    func openSystemSettings() {
        controller.openSystemSettings()
    }

    private func askForApproval() {
        let alert = NSAlert()
        alert.messageText = String(localized: "Allow Cora in Login Items")
        alert.informativeText = String(localized: "macOS needs your confirmation in System Settings → General → Login Items before Cora can start automatically at login.")
        alert.addButton(withTitle: String(localized: "Open System Settings"))
        alert.addButton(withTitle: String(localized: "Later"))
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn {
            openSystemSettings()
        }
    }

    private func showError(_ message: String) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = String(localized: "Could not change Start at Login")
        alert.informativeText = message
        alert.addButton(withTitle: String(localized: "OK"))
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }
}
