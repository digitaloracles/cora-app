import CoraKit
import SwiftUI

/// Over the tabs, while this app and the space on screen do not fit: the app is older than the space accepts,
/// or the space is older than the app needs. Nothing otherwise, and nothing for spaces released before the handshake.
struct CompatibilityBanner: View {
    @ObservedObject var store: SpaceStore
    let openSpace: () -> Void
    @Environment(\.openURL) private var openURL

    var body: some View {
        switch Compatibility.check(app: Compatibility.appVersion, server: store.snapshot?.server) {
        case .compatible:
            EmptyView()
        case .updateApp(let minimum):
            card(glyph: "arrow.down.circle.fill",
                 title: String(localized: "Update the Cora app"),
                 detail: String(localized: "\(store.title) needs version \(minimum) or later. You have \(Compatibility.appVersion)."),
                 action: Self.fromTestFlight ? (String(localized: "Open TestFlight"), { openURL(URL(string: "itms-beta://")!) }) : nil)
                .accessibilityIdentifier("update-app")
        case .updateSpace(let current, let minimum):
            card(glyph: "arrow.triangle.2.circlepath.circle.fill",
                 title: String(localized: "Update the space"),
                 detail: store.snapshot?.user.role == "owner"
                    ? String(localized: "\(store.title) runs \(current); this app needs \(minimum). Update it from Settings in the panel.")
                    : String(localized: "\(store.title) runs \(current); this app needs \(minimum). Ask the owner of the space to update it."),
                 action: store.snapshot?.user.role == "owner" ? (String(localized: "Open the panel"), openSpace) : nil)
                .accessibilityIdentifier("update-space")
        }
    }

    /// TestFlight installs carry a sandbox receipt; App Store and development builds do not.
    static var fromTestFlight: Bool { Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" }

    private func card(glyph: String, title: String, detail: String, action: (String, () -> Void)?) -> some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: glyph).font(.title3).foregroundStyle(.tint)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            if let action {
                Button(action.0, action: action.1).buttonStyle(.borderedProminent).controlSize(.small)
            }
        }
        .padding(12)
        .background(Color.accentColor.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.accentColor.opacity(0.25), lineWidth: 1))
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}
