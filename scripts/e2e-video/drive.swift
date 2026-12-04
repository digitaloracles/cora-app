// Drives the real Cora.app on a clean Mac as a person would, with the mouse and the keyboard, and checks each step.
// Usage: swiftc -O drive.swift -o drive && E2E_KEY=… ./drive <out dir>
import AppKit
import ApplicationServices
import Foundation

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "out"
let started = Date()
setvbuf(stdout, nil, _IOLBF, 0)
DispatchQueue.global().asyncAfter(deadline: .now() + 4500) {
    print("FAIL: the journey took more than 75 minutes")
    exit(3)
}

func log(_ text: String) { print(String(format: "[%6.1fs] ", Date().timeIntervalSince(started)) + text) }
func pause(_ seconds: Double) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

@discardableResult
func run(_ path: String, _ arguments: [String]) -> (Int32, String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = arguments
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    try? process.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return (process.terminationStatus, String(decoding: data, as: UTF8.self))
}

var shots = 0
func shot(_ name: String) {
    shots += 1
    run("/usr/sbin/screencapture", ["-x", "-C", "\(out)/\(String(format: "%02d", shots))-\(name).png"])
}

var diagnose: (() -> Void)?

func fail(_ text: String) -> Never {
    log("FAIL: \(text)")
    diagnose?()
    shot("failure")
    exit(1)
}

func wait<T>(_ what: String, timeout: Double, every: Double = 0.5, _ probe: () -> T?) -> T {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if let value = probe() { return value }
        pause(every)
    }
    fail("timed out after \(Int(timeout))s waiting for \(what)")
}

// MARK: Accessibility

func application(_ bundle: String) -> AXUIElement? {
    NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first.map { AXUIElementCreateApplication($0.processIdentifier) }
}

func value(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var result: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success ? result : nil
}

func string(_ element: AXUIElement, _ name: String) -> String { value(element, name) as? String ?? "" }

func children(_ element: AXUIElement) -> [AXUIElement] { value(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] }

func find(_ root: AXUIElement, limit: Int = 6000, _ match: (AXUIElement) -> Bool) -> AXUIElement? {
    var queue = [root]
    var seen = 0
    while !queue.isEmpty && seen < limit {
        let element = queue.removeFirst()
        seen += 1
        if match(element) { return element }
        queue.append(contentsOf: children(element))
    }
    return nil
}

func frame(_ element: AXUIElement) -> CGRect? {
    guard let position = value(element, kAXPositionAttribute), let size = value(element, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero, extent = CGSize.zero
    AXValueGetValue(position as! AXValue, .cgPoint, &point)
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
    return CGRect(origin: point, size: extent)
}

func identified(_ id: String) -> (AXUIElement) -> Bool { { string($0, "AXIdentifier") == id } }

/// The smallest element titled one of `names`, windows aside: a Finder icon rather than the window it is in.
func icon(_ root: AXUIElement, _ names: [String]) -> AXUIElement? {
    var best: (AXUIElement, CGFloat)?
    var queue = [root]
    var seen = 0
    while !queue.isEmpty && seen < 4000 {
        let element = queue.removeFirst()
        seen += 1
        queue.append(contentsOf: children(element))
        let titles = [string(element, kAXTitleAttribute), string(element, kAXDescriptionAttribute), string(element, kAXFilenameAttribute)]
        guard titles.contains(where: names.contains), !["AXWindow", "AXStaticText", "AXMenuItem", "AXMenuBarItem"].contains(string(element, kAXRoleAttribute)),
              let rect = frame(element), rect.width > 8, rect.width < 220 else { continue }
        let area = rect.width * rect.height
        if best == nil || area < best!.1 { best = (element, area) }
    }
    return best?.0
}

/// Starts a program without waiting: `open` waits while macOS asks about an app from the internet.
func launch(_ path: String, _ arguments: [String]) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try? process.run()
}

/// The agent that asks about apps from the internet (its bundle id has changed across macOS versions).
func gatekeeperAgent() -> AXUIElement? {
    NSWorkspace.shared.runningApplications.first {
        $0.localizedName == "CoreServicesUIAgent" || ($0.bundleIdentifier ?? "").lowercased().contains("coreservices.uiagent") || ($0.bundleIdentifier ?? "") == "com.apple.CoreServicesUIAgent"
    }.map { AXUIElementCreateApplication($0.processIdentifier) }
}

// MARK: Mouse and keyboard

var cursor = CGEvent(source: nil)?.location ?? CGPoint(x: 512, y: 384)

func move(to target: CGPoint, seconds: Double = 0.55) {
    let steps = max(8, Int(seconds * 60))
    let from = cursor
    for index in 1...steps {
        let t = Double(index) / Double(steps)
        let eased = t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2
        let point = CGPoint(x: from.x + (target.x - from.x) * eased, y: from.y + (target.y - from.y) * eased)
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(useconds_t(seconds / Double(steps) * 1_000_000))
    }
    cursor = target
}

func click(_ point: CGPoint) {
    move(to: point)
    pause(0.15)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(70_000)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
    pause(0.25)
}

func click(_ element: AXUIElement, _ name: String) {
    guard let rect = frame(element), rect.width > 0 else { fail("\(name) has no frame") }
    log("click \(name) at \(Int(rect.midX)),\(Int(rect.midY))")
    click(CGPoint(x: rect.midX, y: rect.midY))
}

func drag(from: CGPoint, to: CGPoint) {
    move(to: from)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: from, mouseButton: .left)?.post(tap: .cghidEventTap)
    pause(0.3)
    let steps = 50
    for index in 1...steps {
        let t = Double(index) / Double(steps)
        let point = CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
        CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(16_000)
    }
    cursor = to
    pause(0.4)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: to, mouseButton: .left)?.post(tap: .cghidEventTap)
    pause(0.5)
}

func type(_ text: String, every: useconds_t = 45_000) {
    for character in text {
        let units = Array(String(character).utf16)
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            event?.post(tap: .cghidEventTap)
        }
        usleep(every)
    }
}

func press(_ key: CGKeyCode, flags: CGEventFlags = []) {
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
    }
    pause(0.2)
}

// MARK: The panel, a web page in the window

/// What a web element says: its title, description, value and the text inside it.
func label(_ element: AXUIElement, depth: Int = 2) -> String {
    var parts = [string(element, kAXTitleAttribute), string(element, kAXDescriptionAttribute), string(element, kAXValueAttribute)]
    if depth > 0 { parts += children(element).map { label($0, depth: depth - 1) } }
    return parts.filter { !$0.isEmpty }.joined(separator: " ")
}

/// Scrolls the panel until the element is on screen, then clicks it like a person. Scrolled into view it can land in
/// the window's bottom-right corner, under the panel's floating chat button: there it is pressed as an accessibility action.
func reveal(_ element: AXUIElement, _ name: String) {
    AXUIElementPerformAction(element, "AXScrollToVisible" as CFString)
    pause(0.8)
    if let rect = frame(element), let window = value(element, kAXWindowAttribute).map({ $0 as! AXUIElement }), let bounds = frame(window),
       rect.maxY > bounds.maxY - 90, rect.maxX > bounds.maxX - 300 {
        log("press \(name) (under the chat button at \(Int(rect.midX)),\(Int(rect.midY)))")
        AXUIElementPerformAction(element, kAXPressAction as CFString)
        return
    }
    click(element, name)
}

// MARK: The journey

let bundle = "space.usecora.app"
let appPath = "/Applications/Cora.app"
guard let key = ProcessInfo.processInfo.environment["E2E_KEY"], !key.isEmpty else { fail("E2E_KEY is not set") }
let marker = "dal-mac-\(Int(Date().timeIntervalSince1970))"
let question = ProcessInfo.processInfo.environment["E2E_QUESTION"] ?? "Ciao Lia! Usa la tua shell: esegui uname -a e cat /etc/debian_version, poi scrivi \(marker) nel file ~/work/\(marker).txt. Poi apri https://example.com nel browser del tuo desktop e leggi il titolo della pagina. Dimmi in tre frasi cosa hai visto, il titolo e su quale modello giri."
log("AX trusted: \(AXIsProcessTrusted())")

// 1. The DMG, as it opens from Downloads: drag Cora into Applications.
let volume = "/Volumes/Cora"
run("/usr/bin/open", [volume])
pause(3)
shot("dmg")
if let finder = application("com.apple.finder") {
    let source = icon(finder, ["Cora", "Cora.app"])
    let target = icon(finder, ["Applications", "Applicazioni"])
    if let source, let target, let a = frame(source), let b = frame(target) {
        log("drag Cora.app (\(Int(a.midX)),\(Int(a.midY)) \(string(source, kAXRoleAttribute))) onto Applications (\(Int(b.midX)),\(Int(b.midY)) \(string(target, kAXRoleAttribute)))")
        drag(from: CGPoint(x: a.midX, y: a.midY), to: CGPoint(x: b.midX, y: b.midY))
    } else {
        log("Finder icons not found by accessibility: copying with ditto")
    }
}
let copied = Date().addingTimeInterval(40)
while Date() < copied && !FileManager.default.fileExists(atPath: appPath + "/Contents/MacOS/Cora") { pause(1) }
pause(4)
if FileManager.default.fileExists(atPath: appPath + "/Contents/MacOS/Cora") {
    log("Cora.app is in Applications, copied by Finder")
} else {
    log("Finder did not copy it: ditto")
    run("/usr/bin/ditto", ["\(volume)/Cora.app", appPath])
}
shot("installed")
let (gk, gatekeeper) = run("/usr/sbin/spctl", ["-a", "-vvv", "-t", "exec", appPath])
log("Gatekeeper (\(gk)): \(gatekeeper.replacingOccurrences(of: "\n", with: " | "))")
if let finder = application("com.apple.finder"), let window = find(finder, { string($0, kAXRoleAttribute) == "AXWindow" }),
   let close = value(window, kAXCloseButtonAttribute) {
    click(close as! AXUIElement, "close the DMG window")
}

// 2. First launch: macOS asks about an app from the internet, then Cora asks where the space runs.
launch("/usr/bin/open", [appPath])
log("opened Cora from Applications")
let opened = Date().addingTimeInterval(60)
while Date() < opened {
    if let agent = gatekeeperAgent(),
       let button = find(agent, { string($0, kAXRoleAttribute) == "AXButton" && ["Apri", "Open"].contains(string($0, kAXTitleAttribute)) }) {
        pause(2)
        shot("gatekeeper")
        click(button, "Open in the Gatekeeper dialog")
        break
    }
    if let cora = application(bundle), find(cora, identified("choice-local")) != nil { break }
    pause(0.5)
}
let cora = wait("Cora to launch", timeout: 30) { application(bundle) }
let local = wait("the choice of where the space runs", timeout: 30) { find(cora, identified("choice-local")) }
pause(1.5)
shot("welcome")
click(local, "On this Mac")
pause(1)

// 3. The engines this Mac lacks come ticked; the app installs them and prepares the space.
let listing = Date().addingTimeInterval(20)
var ticked: [String] = []
while Date() < listing {
    ticked = ["claude", "codex", "grok", "deepseek", "hermes"].filter { find(cora, identified("engine-\($0)")) != nil }
    if !ticked.isEmpty { break }
    pause(0.5)
}
log("engines to install, ticked in the wizard: \(ticked.isEmpty ? "none found by accessibility" : ticked.joined(separator: ", "))")
pause(1)
shot("install")
let create = wait("Create the space", timeout: 10) { find(cora, identified("create-space")) }
click(create, "Create the space")
log("creating the space")
diagnose = {
    log("wizard.log:\n" + run("/bin/sh", ["-c", "cat \"$HOME/Library/Application Support/Cora/Local/wizard.log\" 2>/dev/null"]).1)
}
var lastStep = ""
var lastActivity = ""
let ready = Date().addingTimeInterval(3300)
var spaceReady = false
while Date() < ready {
    if find(cora, identified("space-ready")) != nil { shot("created"); spaceReady = true; break }
    if find(cora, { string($0, kAXRoleAttribute) == "AXWebArea" }) != nil { spaceReady = true; break }
    if let again = find(cora, identified("create-space")), [string(again, kAXTitleAttribute), string(again, kAXDescriptionAttribute)].contains(where: { $0 == "Riprova" || $0 == "Try again" }) {
        fail("a step of the creation failed")
    }
    let texts = run("/bin/sh", ["-c", "tail -n 1 \"$HOME/Library/Application Support/Cora/Local/cora.log\" 2>/dev/null"]).1.trimmingCharacters(in: .whitespacesAndNewlines)
    if texts != lastStep, !texts.isEmpty { lastStep = texts; log("server: \(texts.prefix(140))") }
    let step = (find(cora, { string($0, kAXRoleAttribute) == "AXStaticText" && string($0, "AXIdentifier") == "space-activity" }).map { string($0, kAXValueAttribute) }) ?? ""
    if !step.isEmpty, step != lastActivity { lastActivity = step; log("wizard: \(step.prefix(140))") }
    pause(0.3)
}
// Seen once is enough: the window swaps the wizard for the panel right then, and a second look can fall in between.
guard spaceReady else { fail("the space was not ready within 55 minutes") }
log("space ready")
log("wizard.log:\n" + run("/bin/sh", ["-c", "cat \"$HOME/Library/Application Support/Cora/Local/wizard.log\" 2>/dev/null"]).1)

// Every engine is now where the server looks: the space's own npm prefix, ~/.local/bin (Hermes) or the login PATH.
let spaceFolder = NSHomeDirectory() + "/Library/Application Support/Cora/Local"
let loginDirs = run("/bin/zsh", ["-ilc", "printf '%s' \"$PATH\""]).1.split(separator: ":").map(String.init)
let engineDirs = [spaceFolder + "/harness/bin", NSHomeDirectory() + "/.local/bin"] + loginDirs
for command in ["claude", "codex", "grok", "dsh", "hermes"] {
    var isDir: ObjCBool = false
    guard let found = engineDirs.map({ $0 + "/" + command }).first(where: { FileManager.default.isExecutableFile(atPath: $0) && FileManager.default.fileExists(atPath: $0, isDirectory: &isDir) && !isDir.boolValue }) else {
        fail("\(command) is not installed after the wizard")
    }
    let version = run(found, ["--version"]).1.split(separator: "\n").first.map(String.init) ?? ""
    log("engine \(command): \(found.replacingOccurrences(of: NSHomeDirectory(), with: "~")) \(version.prefix(80))")
}

// 3b. The company brain, complete as on a Linux server: Postgres with pgvector in its own container in the VM,
// published on this Mac's loopback only, and its URL in the space's settings (never printed).
let docker = appPath + "/Contents/Resources/cora-vm/bin/docker"
let env = (try? String(contentsOfFile: spaceFolder + "/env", encoding: .utf8)) ?? ""
let host = env.split(separator: "\n").first { $0.hasPrefix("DOCKER_HOST=") }.map { String($0.dropFirst(12)).trimmingCharacters(in: CharacterSet(charactersIn: "'")) } ?? ""
setenv("DOCKER_HOST", host, 1)
setenv("DOCKER_CONFIG", NSHomeDirectory() + "/.cora-local/docker", 1)
let (brainCode, brainState) = run(docker, ["inspect", "--format", "{{.State.Running}} {{.Config.Image}}", "cora-brain-db"])
log("brain's database (\(brainCode)): \(brainState.trimmingCharacters(in: .whitespacesAndNewlines))")
guard brainCode == 0, brainState.hasPrefix("true pgvector/pgvector:") else { fail("the brain's database is not running in the VM") }
let (_, brainPublished) = run(docker, ["port", "cora-brain-db", "5432"])
log("brain's database published on \(brainPublished.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: " | "))")
guard brainPublished.split(separator: "\n").allSatisfy({ $0.hasPrefix("127.0.0.1:") }), !brainPublished.isEmpty else { fail("the brain's database is not on the loopback only") }
guard env.split(separator: "\n").contains(where: { $0.hasPrefix("BRAIN_DATABASE_URL='postgres://cora:") }) else { fail("the space's settings have no BRAIN_DATABASE_URL") }
guard env.split(separator: "\n").contains(where: { $0.hasPrefix("VAPID_KEY='") }) else { fail("the space's settings have no VAPID_KEY") }
log("the space's settings carry BRAIN_DATABASE_URL and VAPID_KEY (values not shown)")

// 4. The panel opens in the window, signed in: a new agent, then a real question to it.
func webArea() -> AXUIElement? { find(cora, { string($0, kAXRoleAttribute) == "AXWebArea" }) }
func composer(_ web: AXUIElement) -> AXUIElement? {
    find(web, limit: 20000) { element in
        let role = string(element, kAXRoleAttribute)
        guard ["AXTextArea", "AXTextField"].contains(role), (frame(element)?.width ?? 0) > 100 else { return false }
        let hint = [string(element, "AXPlaceholderValue"), string(element, kAXDescriptionAttribute), string(element, kAXTitleAttribute)].joined(separator: " ")
        return role == "AXTextArea" || hint.contains("Scrivi")
    }
}
_ = wait("the panel in the window", timeout: 60) { webArea() }
pause(3)

/// A link of the panel, by the page it leads to.
func link(_ hash: String, _ what: String) -> AXUIElement {
    wait(what, timeout: 30) { () -> AXUIElement? in
        guard let web = webArea() else { return nil }
        return find(web, limit: 20000) { element in
            guard string(element, kAXRoleAttribute) == "AXLink" else { return false }
            let url = (value(element, "AXURL") as? URL)?.absoluteString ?? (value(element, "AXURL") as? String) ?? ""
            return url.hasSuffix(hash)
        }
    }
}
func agentNameField() -> AXUIElement? {
    guard let web = webArea() else { return nil }
    return find(web, limit: 20000) { string($0, kAXRoleAttribute) == "AXTextField" && string($0, "AXPlaceholderValue").contains("Marta") }
}

// The panel opens on its New agent page, signed in.
_ = wait("the New agent page's name field", timeout: 40) { agentNameField() }
shot("new-agent")

// 3c. The panel's Brain page, the one a space made by the 0.3.7 app opened on «Il brain non è collegato».
reveal(link("#/brain", "the panel's Brain link"), "Brain")
_ = wait("the Brain page connected", timeout: 40) { () -> AXUIElement? in
    guard let web = webArea() else { return nil }
    // The panel's own words for a space without its database; «Ollama Cloud non è collegato» elsewhere is not about the brain.
    if find(web, limit: 20000, { element in
        let said = string(element, kAXValueAttribute)
        return string(element, kAXRoleAttribute) == "AXStaticText" && (said.contains("Il brain non è collegato") || said.contains("non ha ancora il suo database del brain"))
    }) != nil {
        fail("the panel says the brain is not connected")
    }
    return find(web, limit: 20000) { string($0, kAXRoleAttribute) == "AXStaticText" && string($0, kAXValueAttribute).contains("messaggi cercabili") }
}
log("the panel's Brain page is connected")
pause(2)
shot("company-brain")

// The agent is made on the New agent page, as in any Cora space: Agenti, then Nuovo agente.
reveal(link("#/agenti", "the panel's Agenti link"), "Agenti")
pause(1.5)
reveal(link("#/new", "the New agent link"), "Nuovo agente")
let nameField = wait("the New agent page's name field", timeout: 40) { agentNameField() }
click(nameField, "the agent's name")
type("Lia")
pause(0.8)
press(36)
log("created the agent Lia from the panel's New agent page")
/// An agent's tab is a link to #/agent/<id>/<tab>, with a place on the screen.
func tab(_ key: String) -> AXUIElement {
    wait("the agent's \(key) tab", timeout: 30) { () -> AXUIElement? in
        guard let web = webArea() else { return nil }
        return find(web, limit: 20000) { element in
            guard string(element, kAXRoleAttribute) == "AXLink" else { return false }
            let url = (value(element, "AXURL") as? URL)?.absoluteString ?? (value(element, "AXURL") as? String) ?? ""
            return url.contains("#/agent/") && url.hasSuffix("/\(key)") && (frame(element)?.width ?? 0) > 0
        }
    }
}

/// The page redraws after Salva and a tab found a moment before can lose its frame: it is found again until it keeps one.
func revealTab(_ key: String, _ name: String) {
    for attempt in 1...4 {
        let element = tab(key)
        AXUIElementPerformAction(element, "AXScrollToVisible" as CFString)
        pause(0.8)
        if (frame(element)?.width ?? 0) > 0 { reveal(element, name); return }
        log("\(name) lost its frame while the page redrew (attempt \(attempt))")
        pause(1.5)
    }
    fail("\(name) has no frame")
}
pause(1.5)
shot("agent-created")

// The model and its key go where a person puts them: the agent's Brain tab, the first link of its chain of models.
// There a person picks the DeepSeek Harness card, then «Aggiungi la tua chiave» at the end of the Account list.
func lookFor(_ match: (AXUIElement) -> Bool) -> AXUIElement? {
    guard let web = webArea() else { return nil }
    return find(web, limit: 20000, match)
}
func webButton(_ text: String) -> AXUIElement {
    wait("the button \(text)", timeout: 20) { lookFor { string($0, kAXRoleAttribute) == "AXButton" && label($0, depth: 4).contains(text) } }
}
let deepseekCard: (AXUIElement) -> Bool = {
    string($0, kAXRoleAttribute) == "AXRadioButton" && string($0, kAXSubroleAttribute) != "AXTabButton" && label($0, depth: 3).contains("DeepSeek Harness")
}
revealTab("cervello", "Cervello")
pause(2.5)
// A narrow window lists the Brain's sections first; a chain whose model is already chosen opens its first link on a click.
if lookFor(deepseekCard) == nil, let section = lookFor({ string($0, kAXSubroleAttribute) == "AXTabButton" && label($0, depth: 3).contains("Modello e account") }) {
    reveal(section, "Modello e account")
    pause(1.5)
}
if lookFor(deepseekCard) == nil, let head = lookFor({ string($0, kAXRoleAttribute) == "AXButton" && (value($0, "AXExpanded") as? Bool) == false && label($0, depth: 4).contains("Principale") }) {
    reveal(head, "the main model")
    pause(1.5)
}
let deepseek = wait("the DeepSeek Harness card", timeout: 30) { lookFor(deepseekCard) }
shot("brain")
reveal(deepseek, "DeepSeek Harness")
pause(2)

/// The same element found twice a second apart: the chain redraws a link once what it reads for it arrives,
/// and an element found before that answers no more.
func settled(_ what: String, timeout: Double = 20, _ match: @escaping (AXUIElement) -> Bool) -> AXUIElement {
    var last: AXUIElement?
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if let now = lookFor(match) {
            if let last, CFEqual(now, last) { return now }
            last = now
        }
        pause(1)
    }
    if let last { return last }
    fail("timed out after \(Int(timeout))s waiting for \(what)")
}
/// What of the panel is on screen: the web area inside the window.
func visibleArea() -> CGRect? {
    guard let web = webArea(), let area = frame(web) else { return nil }
    guard let window = value(web, kAXWindowAttribute).map({ $0 as! AXUIElement }), let bounds = frame(window) else { return area }
    return area.intersection(bounds)
}
/// Clear of the window's edges and of the floating «Chat con …» button in its bottom right corner, with `room` below it.
func clear(_ rect: CGRect, in area: CGRect, room: CGFloat = 130) -> Bool { rect.minY >= area.minY + 30 && rect.maxY <= area.maxY - room }
/// Scrolls the panel with the mouse wheel, as a person does, until the element is clear; found again after each turn.
/// Answers the element and whether it came clear.
func inView(_ what: String, room: CGFloat = 130, _ match: @escaping (AXUIElement) -> Bool) -> (AXUIElement, Bool) {
    var element = settled(what, match)
    var direction: Int32 = 1
    var still = 0
    for _ in 0..<30 {
        guard let area = visibleArea(), let rect = frame(element), rect.height > 0 else { break }
        if clear(rect, in: area, room: room) { return (element, true) }
        let below = rect.maxY > area.maxY - room
        let point = CGPoint(x: min(max(rect.midX, area.minX + 60), area.maxX - 60), y: area.midY)
        if abs(cursor.x - point.x) + abs(cursor.y - point.y) > 4 { move(to: point, seconds: 0.35) }
        // Negative lines move the page down; this Mac's scrolling setting may turn them, and the first turn tells.
        CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: (below ? -3 : 3) * direction, wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap)
        pause(0.6)
        element = lookFor(match) ?? element
        guard let after = frame(element) else { continue }
        if abs(after.midY - rect.midY) < 1 { still += 1; if still >= 3 { break } ; continue }
        still = 0
        if (below && after.midY > rect.midY) || (!below && after.midY < rect.midY) { direction = -direction }
    }
    // The page may end before `room` is free under it: clear of the edges and of the chat button is enough to click.
    if let area = visibleArea(), let rect = frame(element), rect.height > 0, clear(rect, in: area) { return (element, true) }
    log("\(what) is not clear of the window's edges after scrolling: \(frame(element).map { "\($0)" } ?? "no frame") in \(visibleArea().map { "\($0)" } ?? "no area")")
    return (element, false)
}
/// Brings the element into view and clicks it; one the page cannot bring clear is pressed as an accessibility action.
func reach(_ what: String, room: CGFloat = 130, _ match: @escaping (AXUIElement) -> Bool) {
    let (element, shown) = inView(what, room: room, match)
    if shown { click(element, what); return }
    log("press \(what)")
    let pressed = AXUIElementPerformAction(element, kAXPressAction as CFString)
    if pressed != .success { log("\(what): accessibility press answered \(pressed.rawValue)") }
}
/// Polls for up to `seconds` without failing.
func within(_ seconds: Double, _ probe: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    repeat { if probe() { return true }; pause(0.4) } while Date() < deadline
    return false
}

// The Account list: a button that opens a list with a search field, the space's key first and «Aggiungi la tua chiave» last.
let accountMatch: (AXUIElement) -> Bool = {
    ["AXPopUpButton", "AXButton", "AXMenuButton", "AXComboBox"].contains(string($0, kAXRoleAttribute)) && label($0, depth: 1).contains("Account del modello principale")
}
let accountSearch: (AXUIElement) -> Bool = { string($0, "AXPlaceholderValue") == "Cerca un account" && (frame($0)?.height ?? 0) > 0 }
func accountOpen() -> Bool {
    if let button = lookFor(accountMatch), (value(button, "AXExpanded") as? Bool) == true { return true }
    return lookFor(accountSearch) != nil
}
var listOpened = false
for attempt in 1...3 where !listOpened {
    switch attempt {
    case 1:
        reach("Account", room: 330, accountMatch)
    case 2:
        let (account, _) = inView("the main model's Account list", room: 330, accountMatch)
        log("the Account list did not open on a click: its button takes the focus, then the down arrow")
        AXUIElementSetAttributeValue(account, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        pause(0.4)
        press(125)
    default:
        log("the Account list did not open with the keyboard: accessibility press")
        let (account, _) = inView("the main model's Account list", room: 330, accountMatch)
        let pressed = AXUIElementPerformAction(account, kAXPressAction as CFString)
        if pressed != .success { log("accessibility press answered \(pressed.rawValue)") }
    }
    listOpened = within(5) { accountOpen() }
}
guard listOpened else {
    let button = lookFor(accountMatch)
    fail("the Account list does not open: \(button.map { "\(string($0, kAXRoleAttribute)) expanded \(String(describing: value($0, "AXExpanded"))) at \(frame($0).map { "\($0)" } ?? "?")" } ?? "its button is gone")")
}
pause(0.8)
shot("brain-account")
// «Aggiungi la tua chiave» ends the list: clicked when it shows, otherwise the search field has the focus and
// the up arrow from the first account reaches the last row, then Return.
let keyMatch: (AXUIElement) -> Bool = {
    ["AXTextField", "AXSecureTextField"].contains(string($0, kAXRoleAttribute)) && string($0, "AXPlaceholderValue").contains("chiave API")
}
let search = lookFor(accountSearch)
let row = lookFor { element in
    guard !["AXButton", "AXLink", "AXWebArea", "AXList"].contains(string(element, kAXRoleAttribute)), let rect = frame(element), rect.height > 0, rect.height < 80 else { return false }
    guard let search, let field = frame(search), rect.minY > field.maxY else { return false }
    return label(element, depth: 2).contains("Aggiungi la tua chiave")
}
if let row, let rect = frame(row), let area = visibleArea(), clear(rect, in: area) {
    click(row, "Aggiungi la tua chiave")
} else {
    log("«Aggiungi la tua chiave» is not on screen in the list: the up arrow and Return")
    press(126)
    press(36)
}
if !within(10, { lookFor(keyMatch) != nil }) {
    log("no key field yet: the up arrow and Return in the list, if it is still open")
    if accountOpen() { press(126); press(36) }
}
let (keyField, keyShown) = inView("the API key field", keyMatch)
if keyShown { click(keyField, "DeepSeek Platform key") } else { AXUIElementSetAttributeValue(keyField, kAXFocusedAttribute as CFString, kCFBooleanTrue); pause(0.4) }
type(key, every: 12_000)
pause(0.6)
shot("brain-key")
reach("the button Aggiungi la tua chiave") { string($0, kAXRoleAttribute) == "AXButton" && label($0, depth: 4).contains("Aggiungi la tua chiave") }
// The server tries the key with DeepSeek: a key it takes closes the field and becomes the main model's account.
_ = wait("DeepSeek to take the key", timeout: 90, every: 1) { () -> Bool? in
    guard webArea() != nil else { return nil }
    if lookFor({ string($0, "AXPlaceholderValue").contains("Incolla la chiave API") }) == nil { return true }
    if let alert = lookFor({ element in
        guard string(element, kAXSubroleAttribute) == "AXApplicationAlert" else { return false }
        let said = label(element, depth: 3)
        return said.contains("chiave") || said.contains("DeepSeek")
    }) {
        fail("the key was not taken: \(label(alert, depth: 3))")
    }
    return nil
}
log("DeepSeek took the key: it is the main model's account")
pause(1)
if lookFor({ string($0, kAXRoleAttribute) == "AXButton" && label($0, depth: 2).contains("Fatto") }) != nil {
    reach("Fatto") { string($0, kAXRoleAttribute) == "AXButton" && label($0, depth: 2).contains("Fatto") }
    pause(1)
}
// The panel's floating "Chat con Lia" button can sit over the save bar: Save is pressed as an accessibility action,
// found again right before, and pressed again while the agent's record has not changed.
let agentsQuery = "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});process.stdout.write(JSON.stringify(db.prepare(\"select json_extract(data,'$.name') name, json_extract(data,'$.model') model, json_extract(data,'$.credentialId') credential from agents\").all()))"
var agentModel = ""
for attempt in 1...3 where !agentModel.contains("deepseek") {
    let save = settled("the button Salva") { string($0, kAXRoleAttribute) == "AXButton" && label($0, depth: 4).contains("Salva") }
    AXUIElementPerformAction(save, "AXScrollToVisible" as CFString)
    pause(0.8)
    log(attempt == 1 ? "press Salva" : "press Salva again")
    let pressed = AXUIElementPerformAction(save, kAXPressAction as CFString)
    if pressed != .success { log("Salva: accessibility press answered \(pressed.rawValue)") }
    pause(2.5)
    if attempt == 1 { shot("brain-saved") }
    for _ in 0..<10 {
        agentModel = run("/Applications/Cora.app/Contents/MacOS/cora-node", ["--no-warnings", "-e", agentsQuery, NSHomeDirectory() + "/Library/Application Support/Cora/Local/home/cora.db"]).1
        if agentModel.contains("deepseek") { break }
        pause(1)
    }
}
log("agents in the space's database: \(agentModel)")
guard agentModel.contains("deepseek"), !agentModel.contains("\"credential\":null"), !agentModel.contains("\"credential\":\"\"") else { fail("the agent did not take DeepSeek and its key from its Brain tab") }

revealTab("chat", "Chat")
pause(2)
var box: AXUIElement?
let looking = Date().addingTimeInterval(30)
while Date() < looking, box == nil {
    if let web = webArea() { box = composer(web) }
    if box == nil { pause(1) }
}
shot("panel")
if let box {
    click(box, "chat box")
} else if let web = webArea(), let rect = frame(web) {
    var roles: [String: Int] = [:]
    var queue = [web], seen = 0
    while !queue.isEmpty && seen < 3000 { let e = queue.removeFirst(); seen += 1; roles[string(e, kAXRoleAttribute), default: 0] += 1; queue.append(contentsOf: children(e)) }
    log("composer not found by accessibility; web area \(rect) roles \(roles)")
    click(CGPoint(x: rect.maxX - rect.width * 0.35, y: rect.maxY - 22))
} else {
    fail("no panel in the window")
}
let isoFormat = ISO8601DateFormatter()
isoFormat.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
let askedAt = isoFormat.string(from: Date())
type(question)
pause(0.5)
press(36)
log("asked: \(question)")
let db = NSHomeDirectory() + "/Library/Application Support/Cora/Local/home/cora.db"
let node = appPath + "/Contents/MacOS/cora-node"
let reader = "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});const r=db.prepare(\"select author_name a, content c from messages where kind='agent' order by id desc limit 1\").get();process.stdout.write(r?JSON.stringify(r):'')"
let recent = "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});process.stdout.write(JSON.stringify(db.prepare(\"select channel_id ch, kind, author_name a, substr(content,1,160) c, at from messages order by at desc limit 6\").all()))"
diagnose = {
    log("last messages: " + run(node, ["--no-warnings", "-e", recent, db]).1)
    log("cora.log tail:\n" + run("/bin/sh", ["-c", "grep -v 'Time sync' \"$HOME/Library/Application Support/Cora/Local/cora.log\" | grep -iE 'turn|harness|deepseek|dsh|error|warn|lia' | grep -viE 'token|key|secret|password' | tail -n 40"]).1)
}
pause(15)
log("after 15s, last messages: " + run(node, ["--no-warnings", "-e", recent, db]).1)
// The agent may first say it is on it: its reply is the last message once its turns in the chat have ended,
// and stay ended for a while (a turn can be followed by another).
let turns = "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});const r=db.prepare(\"select count(*) n, coalesce(sum(status='running'),0) running, max(ended_at) ended from traces where started_at>=? and channel_id like 'web-%'\").get(process.argv[2]);process.stdout.write(JSON.stringify(r))"
func turnsEnded() -> String? {
    let text = run(node, ["--no-warnings", "-e", turns, db, askedAt]).1
    return text.contains("\"running\":0") && !text.contains("\"n\":0") ? text : nil
}
var turnState = wait("the end of the agent's turn", timeout: 600, every: 3, turnsEnded)
pause(15)
turnState = wait("the end of the agent's turn", timeout: 600, every: 3, turnsEnded)
log("the agent's turns in the chat: \(turnState)")
let reply = wait("the agent's reply", timeout: 480, every: 2) { () -> String? in
    let text = run(node, ["--no-warnings", "-e", reader, db]).1.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.hasPrefix("{") ? text : nil
}
log("reply in the space's database: \(reply)")
pause(5)
shot("reply")

// 4b. The agent's computer: its own cora-box container in the VM, where its shell really ran.
let agentId = run(node, ["--no-warnings", "-e", "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});process.stdout.write(db.prepare(\"select id from agents order by position limit 1\").get().id)", db]).1
let (ps, containers) = run(docker, ["ps", "--format", "{{.Names}} {{.Image}} {{.Status}}"])
log("containers in the VM (\(ps)): \(containers.replacingOccurrences(of: "\n", with: " | "))")
guard containers.contains("cora-box-\(agentId)") else { fail("no cora-box container for agent \(agentId)") }
let (catCode, written) = run(docker, ["exec", "-u", "agent", "cora-box-\(agentId)", "sh", "-c", "cat ~/work/\(marker).txt; echo; uname -m; cat /etc/debian_version"])
log("inside cora-box-\(agentId) (\(catCode)): \(written.replacingOccurrences(of: "\n", with: " | "))")
guard catCode == 0, written.contains(marker) else { fail("the file the agent wrote with its shell is not in its container") }
let steps = run(node, ["--no-warnings", "-e", "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});const r=db.prepare(\"select model, status, steps from traces where agent_id=? and started_at>=? and channel_id like 'web-%' order by started_at desc limit 1\").get(process.argv[2],process.argv[3]);if(r){const s=JSON.parse(r.steps);process.stdout.write(JSON.stringify({model:r.model,status:r.status,tools:s.filter(x=>x.type==='tool').map(x=>x.name),web:s.filter(x=>x.type==='tool'&&(x.name==='open_url'||x.name==='browser')).map(x=>({name:x.name,args:x.args,ok:x.ok,result:String(x.result||'').slice(0,160)}))}))}", db, agentId, askedAt]).1
log("the turn's trace: \(steps)")
guard steps.contains("\"name\":\"open_url\"") || steps.contains("\"name\":\"browser\"") else { fail("the agent did not use its browser") }

// 4c. Its desktop: Xvfb, the window manager, VNC and noVNC running in the container, Chromium on example.com,
// and the panel's Desktop tab showing it through the port Lima forwards from the VM.
let (svCode, services) = run(docker, ["exec", "cora-box-\(agentId)", "sh", "-c", "for p in '[X]vfb' '[x]fce4-session' '[x]11vnc' '[w]ebsockify'; do printf '%s ' \"$p\"; pgrep -c -f \"$p\" || true; done"])
log("desktop in cora-box-\(agentId) (\(svCode)): \(services.replacingOccurrences(of: "\n", with: " | "))")
for line in services.split(separator: "\n") {
    let parts = line.split(separator: " ")
    guard parts.count == 2, (Int(parts[1]) ?? 0) > 0 else { fail("\(parts.first ?? "") is not running on the agent's desktop") }
}
// Cora closes the turn's temporary tabs when it ends, and Chromium can leave with its last window: the desktop's
// Chromium opens example.com again through the helper the agent's open_url uses, and must read its title.
// A cold Chromium on this slow VM can answer later than the helper waits: every attempt is logged.
let desktopHelper = appPath + "/Contents/Resources/cora-server/box/cdp.mjs"
let viaHelper = "\"$0\" exec -i -u agent -w /home/agent -e HOME=/home/agent -e DISPLAY=:1 \"$1\" node --input-type=module - \"$2\" \"$3\" < \"$4\""
var tabCode: Int32 = 1
var tabAnswer = ""
let tabDeadline = Date().addingTimeInterval(120)
repeat {
    (tabCode, tabAnswer) = run("/bin/sh", ["-c", viaHelper, docker, "cora-box-\(agentId)", "open", "https://example.com", desktopHelper])
    log("the desktop's Chromium opens example.com (\(tabCode)): \(tabAnswer.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))")
    if tabCode != 0 { pause(5) }
} while tabCode != 0 && Date() < tabDeadline
guard tabCode == 0 else { fail("the desktop's Chromium does not open a page") }
let browserTitle = wait("example.com's title in the desktop's Chromium", timeout: 30, every: 2) { () -> String? in
    let (_, answer) = run("/bin/sh", ["-c", viaHelper, docker, "cora-box-\(agentId)", "targets", "", desktopHelper])
    return answer.contains("\"title\":\"Example Domain\"") ? answer : nil
}
log("the desktop's Chromium reads: \(browserTitle.trimmingCharacters(in: .whitespacesAndNewlines).prefix(160))")
let (_, chromeCount) = run(docker, ["exec", "cora-box-\(agentId)", "sh", "-c", "pgrep -c -f '[c]hrom' || true"])
log("Chromium processes on the agent's desktop: \(chromeCount.trimmingCharacters(in: .whitespacesAndNewlines))")
guard (Int(chromeCount.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0) > 0 else { fail("Chromium is not running on the agent's desktop") }
let (_, published) = run(docker, ["port", "cora-box-\(agentId)", "6080"])
log("noVNC published on \(published.trimmingCharacters(in: .whitespacesAndNewlines))")
if let hostPort = published.split(separator: "\n").first?.split(separator: ":").last {
    let (vncCode, vncPage) = run("/usr/bin/curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "http://127.0.0.1:\(hostPort)/vnc.html"])
    log("noVNC from the Mac: \(vncCode) \(vncPage)")
    guard vncPage == "200" else { fail("the desktop is not reachable from the Mac") }
} else {
    fail("the desktop's port is not published")
}
revealTab("desktop", "Desktop")
pause(12)
shot("desktop")

// 5. The menu bar, untouched: the same popover, now on the space of this Mac.
if let bar = value(cora, "AXExtrasMenuBar"), let item = children(bar as! AXUIElement).first {
    click(item, "Cora in the menu bar")
    pause(3)
    shot("menubar")
    press(53)
} else {
    log("menu bar item not found by accessibility")
}
pause(2)
shot("end")
log("done")
