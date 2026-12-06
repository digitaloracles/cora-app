export function describeLocalSpaceView(ls, { platform = "linux", tr = (k) => k, error = "" } = {}) {
  const isWin = platform === "win32";
  const title = isWin ? tr("localWinTitle") : tr("localLinuxTitle");
  const subtitle = isWin ? tr("localWinSubtitle") : tr("localLinuxSubtitle");
  const previewBadge = isWin ? tr("localPreviewBadge") : "";
  const previewNotice = isWin ? tr("localWinPreviewNotice") : "";

  if (!ls) {
    return {
      state: "loading",
      canAct: false,
      title,
      subtitle,
      previewBadge,
      previewNotice,
      loadingLabel: tr("localChecking"),
      statusLabel: "",
      primaryLabel: "",
      cards: [],
      engines: [],
      showWslHint: false,
      error: error || "",
    };
  }

  const statusLabel = ls.running
    ? tr("localRunning", { port: ls.port })
    : (ls.exists ? tr("localConfiguredStopped") : tr("localNotCreated"));
  const primaryLabel = ls.running
    ? tr("openLocalPanel")
    : (ls.exists ? tr("startLocalSpace") : (isWin ? tr("setupLocalSpacePreview") : tr("setupLocalSpace")));

  let cards;
  if (isWin) {
    const winWslLabel = ls.wsl?.ready
      ? (ls.wsl.hasCoraDistro ? tr("localWslCoraReady") : tr("localWslAutoImport"))
      : tr("localWslRequired");

    const winNodeLabel = ls.wsl?.nodeReady
      ? tr("localWslNodeReady", { version: ls.wsl.nodeVersion })
      : (ls.wsl?.ready ? tr("localWslNodeAuto") : tr("localWslRequiresWsl"));

    const winDockerLabel = ls.wsl?.dockerReady
      ? `Docker ${ls.wsl.dockerVersion} · ${ls.wsl.brainRunning ? tr("localBrainRunning") : tr("localBrainStopped")}`
      : (ls.wsl?.ready
        ? ((!ls.wsl.targetDistro || ls.wsl.hasCoraDistro || ls.wsl.isRoot) ? tr("localWslDockerAuto") : tr("localWslDockerOptional"))
        : tr("localWslRequiresWsl"));

    cards = [
      { id: "local-status-value", label: tr("localStatusLabel"), value: statusLabel },
      { id: "local-wsl-status", label: "WSL2", value: winWslLabel },
      { id: "local-node-status", label: tr("localRuntimeLabel"), value: winNodeLabel },
      { id: "local-brain-status", label: tr("localDockerBrainLabel"), value: winDockerLabel },
      { id: "", label: tr("localServerLabel"), value: ls.serverBundled ? tr("localServerBundled") : tr("localServerDownload") },
      { id: "", label: tr("localFolderLabel"), value: ls.root || "", mono: true, span: 2 },
    ];
  } else {
    const systemdState = ls.systemd?.state || "";
    const linuxServiceLabel = ls.systemd?.active
      ? tr("localServiceSystemdActive")
      : (ls.running
        ? tr("localServiceDetached")
        : (systemdState === "failed"
          ? tr("localServiceSystemdFailed")
          : (ls.systemd?.installed
            ? (ls.systemd.available ? tr("localServiceSystemdInactive") : tr("localServiceNoBus"))
            : tr("localServiceNotInstalled"))));

    const linuxBrainLabel = ls.docker?.ready
      ? (ls.brain?.running ? tr("localBrainRunning") : tr("localBrainStopped"))
      : tr("localDockerRequired");

    const linuxBoxLabel = ls.docker?.ready
      ? (ls.box?.ready ? tr("localBoxReady") : tr("localBoxNotBuilt"))
      : tr("localDockerRequired");

    cards = [
      { id: "local-status-value", label: tr("localStatusLabel"), value: statusLabel },
      { id: "local-docker-status", label: "Docker", value: ls.docker?.ready ? `Docker ${ls.docker.version}` : tr("localDockerRequired") },
      { id: "", label: tr("localServerLabel"), value: ls.serverBundled ? tr("localServerBundled") : tr("localServerDownload") },
      { id: "local-unit-status", label: tr("localServiceLabel"), value: linuxServiceLabel },
      { id: "local-brain-status", label: tr("localBrainLabel"), value: linuxBrainLabel },
      { id: "local-box-status", label: tr("localBoxLabel"), value: linuxBoxLabel },
      { id: "", label: tr("localFolderLabel"), value: ls.root || "", mono: true, span: 2 },
    ];
  }

  return {
    state: "ready",
    canAct: true,
    title,
    subtitle,
    previewBadge,
    previewNotice,
    loadingLabel: "",
    statusLabel,
    primaryLabel,
    cards,
    engines: Object.entries(ls.engines || {}).map(([name, path]) => ({
      name,
      ready: Boolean(path),
      label: `${name}: ${path ? tr("localEngineReady") : tr("localEngineMissing")}`,
    })),
    showWslHint: Boolean(isWin && ls.wsl && !ls.wsl.ready),
    error: error || "",
  };
}
