# Cora bar widget for Omarchy

Native Quickshell top-bar widget shipped with Cora Desktop for Linux (`digitaloracles/cora-app`).

- Shows the Cora mark (with active working count) and live subscription quotas in the Omarchy bar, stacking two-window limits (`5h` above `7d`) to match macOS Cora.
- Reads the secret-free runtime snapshot written atomically by Cora Desktop at `$XDG_RUNTIME_DIR/cora/bar-state.json` (fallback `$HOME/.cache/cora/bar-state.json`) via Omarchy's `WatchedFile`.
- Clicking opens a native Omarchy popup with per-subscription quota bars, reset countdowns, pin toggles, agent status, and quick launch/focus of Cora.

Cora Desktop installs and updates this plugin automatically into `~/.config/omarchy/plugins/cora.bar` on Omarchy systems.
