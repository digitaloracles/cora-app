import CoraKit
import SwiftUI

/// Under the popover's header while a newer Cora is out: the version, what is installed, Update and Later. While it
/// downloads and installs, a spinner says which; a failure says why and offers the disk image instead.
struct UpdateBanner: View {
    @ObservedObject var updater: Updater

    var body: some View {
        if let release = updater.offered ?? (updater.busy && updater.phase != .checking ? updater.available : nil) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "arrow.down.circle.fill").font(.system(size: 18)).foregroundStyle(Color.accentColor)
                VStack(alignment: .leading, spacing: 6) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(String(format: String(localized: "Cora %@ is available"), release.version?.description ?? release.tag))
                            .font(.system(size: 12, weight: .semibold))
                        Text(line).font(.system(size: 11)).foregroundStyle(failure == nil ? Color.secondary : Color.orange)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    HStack(spacing: 8) {
                        switch updater.phase {
                        case .downloading, .installing:
                            ProgressView().controlSize(.small)
                        case .failed:
                            Button(String(localized: "Download")) { NSWorkspace.shared.open(release.download) }
                                .buttonStyle(.borderedProminent).controlSize(.small)
                            Button(String(localized: "Try again")) { Task { await updater.install() } }.buttonStyle(.link).font(.system(size: 11))
                        default:
                            Button(String(localized: "Update")) { Task { await updater.install() } }
                                .buttonStyle(.borderedProminent).controlSize(.small).accessibilityIdentifier("update-now")
                            Button(String(localized: "Later")) { updater.postpone() }.buttonStyle(.link).font(.system(size: 11))
                            Button(String(localized: "What's new")) { NSWorkspace.shared.open(release.page) }.buttonStyle(.link).font(.system(size: 11))
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(10)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.accentColor.opacity(0.1)))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.accentColor.opacity(0.25), lineWidth: 1))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("update-banner")
        }
    }

    var failure: String? { if case .failed(let reason) = updater.phase { return reason } else { return nil } }

    var line: String {
        switch updater.phase {
        case .downloading: return String(localized: "Downloading…")
        case .installing: return String(localized: "Checking the signature and installing…")
        case .failed(let reason): return reason
        default: return String(format: String(localized: "You have %@."), updater.installed)
        }
    }
}

/// In the window's bar, on the right, while a newer Cora is out: one click asks to update.
struct UpdateChip: View {
    @ObservedObject var updater: Updater

    var body: some View {
        if let version = updater.newVersion {
            Button { updater.checkFromMenu() } label: {
                HStack(spacing: 5) {
                    if updater.busy { ProgressView().controlSize(.mini) } else { Image(systemName: "arrow.down.circle.fill").font(.system(size: 11)) }
                    Text(String(format: String(localized: "Update to %@"), version)).font(.system(size: 11, weight: .semibold))
                }
                .foregroundStyle(Color.accentColor)
                .padding(.horizontal, 9).frame(height: 22)
                .background(Capsule().fill(Color.accentColor.opacity(0.12)))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain).disabled(updater.busy)
            .help(String(format: String(localized: "Cora %@ is available"), version))
            .accessibilityIdentifier("update-chip")
        }
    }
}
