import Foundation

/// New panels mark sign-ins at their source. Older panels may only supply the provider URL.
public enum PanelLink {
    public static func browserDestination(_ url: URL, from panel: URL?) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.host?.isEmpty == false, parts.user == nil, parts.password == nil else { return false }
        if parts.scheme?.lowercased() == "https" { return true }
        return parts.scheme == "http" && panel?.scheme == "http" && url.host == panel?.host
            && url.port == panel?.port && ["127.0.0.1", "localhost", "[::1]"].contains(url.host ?? "")
            && parts.path == "/" && parts.fragment?.hasPrefix("/authorize-browser/") == true
    }

    public static func opensInApp(_ url: URL?, preference: Bool) -> Bool {
        guard preference else { return false }
        guard let url, browserDestination(url, from: nil),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.port == nil || parts.port == 443 else { return true }
        let path = parts.percentEncodedPath.lowercased().split(separator: "/")
        let host = parts.host?.lowercased() ?? ""
        let fields = Set((parts.queryItems ?? []).map { $0.name.lowercased() })
        if fields.contains("client_id") && (fields.contains("response_type") || fields.contains("code_challenge")) { return false }
        if fields.contains("user_code") || fields.contains("device_code") { return false }
        if let end = path.last, ["authorize", "oauth_authorize", "authorize_device", "auth", "device"].contains(end),
           path.contains(where: { ["oauth", "oauth2", "oauth2.0", "oauth_authorize"].contains($0) }) { return false }
        switch host {
        case "auth.openai.com", "chatgpt.com": return !["device", "activate"].contains(String(path.last ?? ""))
        case "console.mistral.ai": return !fields.contains("complete_token")
        case "ollama.com": return path.first != "connect"
        case "login.tailscale.com": return path.first != "a"
        case "github.com": return !path.contains("installations")
        default: return true
        }
    }
}

/// Where the macOS main window should land on launch or once saved spaces finish loading.
public enum InitialPanelChoice: Equatable, Sendable {
    case local
    case remote(URL)
    case welcome
}

public extension PanelLink {
    static func initialChoice(selected: URL?, localExists: Bool, remotes: [URL]) -> InitialPanelChoice {
        if let selected {
            return Space.isLoopback(selected) ? .local : .remote(selected)
        }
        if localExists { return .local }
        if let first = remotes.first { return .remote(first) }
        return .welcome
    }
}
