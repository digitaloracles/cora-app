import Foundation

/// What a space says about itself in its snapshot: its version, the panel build it serves and the oldest app it works with.
/// Spaces released before the handshake leave it out.
public struct ServerInfo: Decodable, Equatable, Sendable {
    public var version: String
    public var build: String
    public var minAppVersion: String

    enum CodingKeys: String, CodingKey { case version, build, minAppVersion }

    public init(version: String, build: String = "", minAppVersion: String = "") {
        self.version = version; self.build = build; self.minAppVersion = minAppVersion
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = c.text(.version)
        build = c.text(.build)
        minAppVersion = c.text(.minAppVersion)
    }
}

/// Whether this app and a space work together: the app may be older than the space accepts, or the space older than the app needs.
public enum Compatibility: Equatable, Sendable {
    case compatible
    /// The space needs at least `minimum`; the person updates the app.
    case updateApp(minimum: String)
    /// The app needs a space of at least `minimum`, the space runs `current`; its owner updates the space.
    case updateSpace(current: String, minimum: String)

    /// The oldest space this app works with. Raise it when the app starts relying on something a space only has from that version.
    public static let minimumServer = "0.5.0"

    /// An unknown or unreadable version never asks for an update: only a known, older version does.
    public static func check(app: String, server: ServerInfo?, minimumServer: String = Compatibility.minimumServer) -> Compatibility {
        guard let server else { return .compatible }
        if let installed = AppVersion(app), let needed = AppVersion(server.minAppVersion), installed < needed {
            return .updateApp(minimum: needed.description)
        }
        if let current = AppVersion(server.version), let needed = AppVersion(minimumServer), current < needed {
            return .updateSpace(current: current.description, minimum: needed.description)
        }
        return .compatible
    }

    /// The version of the running app (`CFBundleShortVersionString`); empty for a bare binary.
    public static var appVersion: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "" }
}
