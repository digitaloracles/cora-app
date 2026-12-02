import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A version of the app as people read it, from the bundle (`0.3.6`) or a release tag (`v0.3.6`). Missing parts count
/// as zero, so `0.4` equals `0.4.0`; a suffix after `-` or `+` is ignored.
public struct AppVersion: Comparable, CustomStringConvertible, Sendable {
    public let parts: [Int]
    public let description: String

    public init?(_ text: String) {
        var core = Substring(text.trimmingCharacters(in: .whitespacesAndNewlines))
        if core.first == "v" || core.first == "V" { core = core.dropFirst() }
        core = core.prefix { $0 != "-" && $0 != "+" }
        let pieces = core.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...4).contains(pieces.count) else { return nil }
        var parts: [Int] = []
        for piece in pieces {
            guard !piece.isEmpty, piece.allSatisfy(\.isASCII), let number = Int(piece), number >= 0 else { return nil }
            parts.append(number)
        }
        self.parts = parts
        description = parts.map(String.init).joined(separator: ".")
    }

    private func padded(_ count: Int) -> [Int] { parts + Array(repeating: 0, count: max(0, count - parts.count)) }

    public static func == (a: AppVersion, b: AppVersion) -> Bool {
        let count = max(a.parts.count, b.parts.count)
        return a.padded(count) == b.padded(count)
    }

    public static func < (a: AppVersion, b: AppVersion) -> Bool {
        let count = max(a.parts.count, b.parts.count)
        return a.padded(count).lexicographicallyPrecedes(b.padded(count))
    }
}

/// A release of the app on GitHub, as `GET /repos/{repo}/releases/latest` describes it.
public struct AppRelease: Decodable, Equatable, Sendable {
    public struct Asset: Decodable, Equatable, Sendable {
        public var name: String
        public var url: URL
        public var size: Int

        enum CodingKeys: String, CodingKey { case name, url = "browser_download_url", size }

        public init(name: String, url: URL, size: Int = 0) { self.name = name; self.url = url; self.size = size }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = try c.decode(String.self, forKey: .name)
            url = try c.decode(URL.self, forKey: .url)
            size = (try? c.decode(Int.self, forKey: .size)) ?? 0
        }
    }

    public var tag: String
    public var page: URL
    public var publishedAt: Date?
    public var draft: Bool
    public var prerelease: Bool
    public var assets: [Asset]

    enum CodingKeys: String, CodingKey { case tag = "tag_name", page = "html_url", publishedAt = "published_at", draft, prerelease, assets }

    public init(tag: String, page: URL, publishedAt: Date? = nil, draft: Bool = false, prerelease: Bool = false, assets: [Asset]) {
        self.tag = tag; self.page = page; self.publishedAt = publishedAt; self.draft = draft; self.prerelease = prerelease; self.assets = assets
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tag = try c.decode(String.self, forKey: .tag)
        page = try c.decode(URL.self, forKey: .page)
        publishedAt = (try? c.decode(String.self, forKey: .publishedAt)).flatMap { ISO8601DateFormatter().date(from: $0) }
        draft = (try? c.decode(Bool.self, forKey: .draft)) ?? false
        prerelease = (try? c.decode(Bool.self, forKey: .prerelease)) ?? false
        assets = ((try? c.decode([Lenient<Asset>].self, forKey: .assets)) ?? []).compactMap(\.value)
    }

    public var version: AppVersion? { AppVersion(tag) }
    /// The signed app, zipped: what the app installs over itself.
    public var zip: Asset? { assets.first { $0.name == "Cora.zip" } }
    /// The disk image people download by hand.
    public var dmg: Asset? { assets.first { $0.name == "Cora.dmg" } }
    /// What a person downloads when the app cannot replace itself.
    public var download: URL { dmg?.url ?? page }
}

/// Where the app learns that a newer version exists: the latest release of its public repository.
public enum AppUpdates {
    public static let repository = "digitaloracles/cora-app"
    public static let latestAPI = URL(string: "https://api.github.com/repos/\(repository)/releases/latest")!
    public static let latestPage = URL(string: "https://github.com/\(repository)/releases/latest")!
    /// How often a running app looks again.
    public static let interval: TimeInterval = 6 * 3600
    /// What a downloaded app must be signed with before it replaces this one: Apple's chain, this bundle, this team.
    public static let requirement = #"anchor apple generic and identifier "space.usecora.app" and certificate leaf[subject.OU] = "89J2AG5K92""#

    public enum Problem: LocalizedError, Equatable {
        case noRelease, http(Int)
        public var errorDescription: String? {
            switch self {
            case .noRelease: return "No release of Cora was found on GitHub."
            case .http(let status): return "GitHub answered \(status)."
            }
        }
    }

    /// The release to offer, if any: a published release (not a draft or pre-release) of a newer version than the
    /// installed one, with the app to download.
    public static func offer(_ release: AppRelease, installed: String) -> AppRelease? {
        guard !release.draft, !release.prerelease, let latest = release.version, release.zip != nil || release.dmg != nil else { return nil }
        guard let current = AppVersion(installed) else { return release }
        return latest > current ? release : nil
    }

    public static func decode(_ data: Data) throws -> AppRelease { try JSONDecoder().decode(AppRelease.self, from: data) }

    /// The tag a `…/releases/latest` page redirects to (`…/releases/tag/v0.3.7`).
    public static func tag(fromRedirect url: URL) -> String? {
        let parts = url.pathComponents
        guard let index = parts.lastIndex(of: "tag"), index + 1 < parts.count else { return nil }
        return parts[index + 1]
    }

    /// The release built from a tag alone, with the assets every app release carries.
    public static func release(tag: String) -> AppRelease {
        let base = URL(string: "https://github.com/\(repository)/releases/download/\(tag)/")!
        return AppRelease(tag: tag, page: URL(string: "https://github.com/\(repository)/releases/tag/\(tag)")!,
                          assets: [.init(name: "Cora.dmg", url: base.appendingPathComponent("Cora.dmg")), .init(name: "Cora.zip", url: base.appendingPathComponent("Cora.zip"))])
    }

    /// The latest release. `CORA_UPDATE_FEED` points at another JSON (a file or a test server) for checks; without
    /// it the GitHub API is asked first and, when it refuses (rate limit), the release page's redirect gives the tag.
    public static func latest(installed: String, session: URLSession = .shared, environment: [String: String] = ProcessInfo.processInfo.environment) async throws -> AppRelease {
        if let feed = environment["CORA_UPDATE_FEED"].flatMap(URL.init(string:)), !feed.absoluteString.isEmpty {
            if feed.isFileURL { return try decode(Data(contentsOf: feed)) }
            let (data, response) = try await session.data(from: feed)
            if let status = (response as? HTTPURLResponse)?.statusCode, status != 200 { throw Problem.http(status) }
            return try decode(data)
        }
        var request = URLRequest(url: latestAPI, timeoutInterval: 20)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("Cora/\(installed) (macOS)", forHTTPHeaderField: "User-Agent")
        if let token = environment["CORA_UPDATE_GITHUB_TOKEN"], !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        do {
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 404 { throw Problem.noRelease }
            if status != 200 { throw Problem.http(status) }
            return try decode(data)
        } catch Problem.noRelease {
            throw Problem.noRelease
        } catch {
            var page = URLRequest(url: latestPage, timeoutInterval: 20)
            page.httpMethod = "HEAD"
            page.setValue("Cora/\(installed) (macOS)", forHTTPHeaderField: "User-Agent")
            guard let (_, response) = try? await session.data(for: page), let final = response.url, let tag = tag(fromRedirect: final), AppVersion(tag) != nil else { throw error }
            return release(tag: tag)
        }
    }
}
