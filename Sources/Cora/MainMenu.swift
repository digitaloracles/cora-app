import AppKit

/// The menu bar of the app while its window is open: Cora, Edit, View, Window and Help, so the window has the
/// standard commands (copy and paste in the panel, reload, zoom, close, quit) and macOS shows Cora's menus, not the
/// previous app's.
@MainActor
final class MainMenu: NSObject, NSMenuItemValidation {
    private let browser: PanelBrowser
    private let help = URL(string: "https://usecora.space/docs")!

    init(browser: PanelBrowser) {
        self.browser = browser
    }

    func install() {
        let menu = NSMenu()
        menu.addItem(submenu(appMenu()))
        menu.addItem(submenu(editMenu()))
        menu.addItem(submenu(viewMenu()))
        let window = windowMenu()
        menu.addItem(submenu(window))
        let helpMenu = self.helpMenu()
        menu.addItem(submenu(helpMenu))
        NSApp.mainMenu = menu
        NSApp.windowsMenu = window
        NSApp.helpMenu = helpMenu
    }

    private func submenu(_ menu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
        item.submenu = menu
        return item
    }

    private func item(_ title: String, _ action: Selector, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        item.target = target
        return item
    }

    private func appMenu() -> NSMenu {
        let menu = NSMenu(title: "Cora")
        menu.addItem(item(String(localized: "About Cora"), #selector(NSApplication.orderFrontStandardAboutPanel(_:)), target: NSApp))
        menu.addItem(item(String(localized: "Check for Updates…"), #selector(checkForUpdates), target: self))
        menu.addItem(item(String(localized: "Start at Login"), #selector(toggleLaunchAtLogin), target: self))
        menu.addItem(.separator())
        let services = NSMenuItem(title: String(localized: "Services"), action: nil, keyEquivalent: "")
        services.submenu = NSMenu(title: services.title)
        NSApp.servicesMenu = services.submenu
        menu.addItem(services)
        menu.addItem(.separator())
        menu.addItem(item(String(localized: "Hide Cora"), #selector(NSApplication.hide(_:)), "h", target: NSApp))
        menu.addItem(item(String(localized: "Hide Others"), #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option], target: NSApp))
        menu.addItem(item(String(localized: "Show All"), #selector(NSApplication.unhideAllApplications(_:)), target: NSApp))
        menu.addItem(.separator())
        menu.addItem(item(String(localized: "Quit Cora"), #selector(NSApplication.terminate(_:)), "q", target: NSApp))
        return menu
    }

    private func editMenu() -> NSMenu {
        let menu = NSMenu(title: String(localized: "Edit"))
        menu.addItem(item(String(localized: "Undo"), Selector(("undo:")), "z"))
        menu.addItem(item(String(localized: "Redo"), Selector(("redo:")), "z", [.command, .shift]))
        menu.addItem(.separator())
        menu.addItem(item(String(localized: "Cut"), #selector(NSText.cut(_:)), "x"))
        menu.addItem(item(String(localized: "Copy"), #selector(NSText.copy(_:)), "c"))
        menu.addItem(item(String(localized: "Paste"), #selector(NSText.paste(_:)), "v"))
        menu.addItem(item(String(localized: "Select All"), #selector(NSText.selectAll(_:)), "a"))
        return menu
    }

    private func viewMenu() -> NSMenu {
        let menu = NSMenu(title: String(localized: "View"))
        menu.addItem(item(String(localized: "Reload"), #selector(reload), "r", target: self))
        menu.addItem(item(String(localized: "Back"), #selector(back), "[", target: self))
        menu.addItem(item(String(localized: "Forward"), #selector(forward), "]", target: self))
        menu.addItem(.separator())
        menu.addItem(item(String(localized: "Actual Size"), #selector(actualSize), "0", target: self))
        menu.addItem(item(String(localized: "Zoom In"), #selector(zoomIn), "+", target: self))
        menu.addItem(item(String(localized: "Zoom Out"), #selector(zoomOut), "-", target: self))
        menu.addItem(.separator())
        menu.addItem(item(String(localized: "Open Links in Cora"), #selector(toggleLinksInApp), target: self))
        menu.addItem(item(String(localized: "Browser Beside the Panel"), #selector(toggleSide), "b", [.command, .shift], target: self))
        menu.addItem(item(String(localized: "New Tab"), #selector(newTab), "t", target: self))
        menu.addItem(item(String(localized: "Close the Page Beside"), #selector(closeSide), "w", [.command, .shift], target: self))
        menu.addItem(.separator())
        menu.addItem(item(String(localized: "Enter Full Screen"), #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
        return menu
    }

    private func windowMenu() -> NSMenu {
        let menu = NSMenu(title: String(localized: "Window"))
        menu.addItem(item(String(localized: "Minimize"), #selector(NSWindow.performMiniaturize(_:)), "m"))
        menu.addItem(item(String(localized: "Zoom"), #selector(NSWindow.performZoom(_:))))
        menu.addItem(item(String(localized: "Close"), #selector(NSWindow.performClose(_:)), "w"))
        menu.addItem(.separator())
        menu.addItem(item(String(localized: "Bring All to Front"), #selector(NSApplication.arrangeInFront(_:)), target: NSApp))
        return menu
    }

    private func helpMenu() -> NSMenu {
        let menu = NSMenu(title: String(localized: "Help"))
        menu.addItem(item(String(localized: "Cora Guide"), #selector(openHelp), "?", target: self))
        return menu
    }

    @objc private func reload() { browser.reload() }
    @objc private func back() { browser.back() }
    @objc private func forward() { browser.forward() }
    @objc private func actualSize() { browser.web.pageZoom = 1 }
    @objc private func zoomIn() { browser.web.pageZoom = min(3, browser.web.pageZoom + 0.1) }
    @objc private func zoomOut() { browser.web.pageZoom = max(0.5, browser.web.pageZoom - 0.1) }
    @objc private func openHelp() { NSWorkspace.shared.open(help) }
    @objc private func toggleLinksInApp() { LinkOpening.inApp.toggle() }
    @objc private func closeSide() { browser.closeCurrent() }
    @objc private func newTab() { browser.newTab() }
    @objc private func toggleSide() { browser.toggleSide() }
    @objc private func checkForUpdates() { Updater.shared.checkFromMenu() }
    @objc private func toggleLaunchAtLogin() { LaunchAtLogin.shared.toggle() }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        switch menuItem.action {
        case #selector(checkForUpdates):
            let updater = Updater.shared
            menuItem.title = updater.newVersion.map { String(format: String(localized: "Update to Cora %@…"), $0) } ?? String(localized: "Check for Updates…")
            return !updater.busy
        case #selector(toggleLaunchAtLogin):
            let login = LaunchAtLogin.shared
            login.refresh()
            menuItem.state = login.isEnabled ? .on : (login.needsApproval ? .mixed : .off)
            menuItem.title = login.needsApproval
                ? String(localized: "Start at Login (Needs Approval)…")
                : String(localized: "Start at Login")
            return login.isSupported
        case #selector(toggleLinksInApp):
            menuItem.state = LinkOpening.inApp ? .on : .off
            return true
        case #selector(toggleSide):
            menuItem.state = browser.sideVisible ? .on : .off
            return true
        case #selector(closeSide): return browser.current != nil
        case #selector(back): return browser.canGoBack
        case #selector(forward): return browser.canGoForward
        case #selector(reload), #selector(actualSize), #selector(zoomIn), #selector(zoomOut): return browser.web.url != nil
        default: return true
        }
    }
}
