const ENGINE_META = {
  claude: { product: "Claude Code", provider: "claude" },
  codex: { product: "Codex", provider: "codex" },
  grok: { product: "Grok", provider: "grok" },
  dsh: { product: "DeepSeek Harness", provider: "deepseek" },
  hermes: { product: "Hermes", provider: "" },
  gemini: { product: "Gemini CLI", provider: "gemini" },
  kimi: { product: "Kimi", provider: "kimi" },
  vibe: { product: "Mistral Vibe", provider: "mistral" },
  muse: { product: "Muse", provider: "muse" },
};

export function wizardStepTemplates(platform = "linux", tr = (k) => k) {
  const isWin = platform === "win32";
  if (isWin) {
    return [
      { id: "folder", title: tr("wizardFolderTitle"), detail: tr("wizardFolderDetail") },
      { id: "wsl", title: tr("wizardWslTitle"), detail: tr("wizardWslDetail") },
      { id: "server", title: tr("wizardServerTitle"), detail: tr("wizardServerDetail") },
      { id: "signin", title: tr("wizardSignInTitle"), detail: tr("wizardSignInDetail") },
      { id: "connect", title: tr("wizardConnectTitle"), detail: tr("wizardConnectDetail") },
    ];
  }
  return [
    { id: "folder", title: tr("wizardFolderTitle"), detail: tr("wizardFolderDetail") },
    { id: "engines", title: tr("wizardEnginesTitle"), detail: tr("wizardEnginesDetail") },
    { id: "brain", title: tr("wizardBrainTitle"), detail: tr("wizardBrainDetail") },
    { id: "box", title: tr("wizardBoxTitle"), detail: tr("wizardBoxDetail") },
    { id: "server", title: tr("wizardServerTitle"), detail: tr("wizardServerDetail") },
    { id: "signin", title: tr("wizardSignInTitle"), detail: tr("wizardSignInDetail") },
    { id: "connect", title: tr("wizardConnectTitle"), detail: tr("wizardConnectDetail") },
  ];
}

export function describeLocalSpaceView(ls, { platform = "linux", tr = (k) => k, error = "", wizard = null } = {}) {
  const isWin = platform === "win32";
  const title = isWin ? tr("localWinTitle") : tr("localLinuxTitle");
  const subtitle = isWin ? tr("localWinSubtitle") : tr("localLinuxSubtitle");

  const wizardActive = Boolean(wizard?.active);
  const wizardFinished = Boolean(wizard?.finished);
  const wizardFailed = Boolean(wizard?.failed);
  const wizardStarted = wizardActive || wizardFinished || wizardFailed;
  const templates = wizardStepTemplates(platform, tr);
  const rawSteps = wizard?.steps || {};
  const steps = templates.map((tpl) => {
    const live = rawSteps[tpl.id] || {};
    return {
      id: tpl.id,
      title: tpl.title,
      detail: tpl.detail,
      status: live.status || "pending",
      activity: live.activity || "",
      note: live.note || "",
      error: live.error || "",
    };
  });

  if (!ls && !wizardStarted) {
    return {
      state: "loading",
      viewMode: "loading",
      canAct: false,
      title,
      subtitle,
      loadingLabel: tr("localChecking"),
      statusLabel: "",
      primaryLabel: "",
      cards: [],
      engines: [],
      steps,
      wizardStarted: false,
      wizardActive: false,
      wizardFinished: false,
      wizardFailed: false,
      showCreateButton: false,
      showWslHint: false,
      showDockerNote: false,
      error: error || "",
    };
  }

  const effective = ls || { exists: false, running: false, port: 4370, root: "", engines: {} };
  const statusLabel = effective.running
    ? tr("localRunning", { port: effective.port })
    : (effective.exists ? tr("localConfiguredStopped") : tr("localNotCreated"));
  const primaryLabel = effective.running
    ? tr("openInAppPanel")
    : (effective.exists ? tr("startLocalSpace") : tr("setupLocalSpace"));

  let cards;
  if (isWin) {
    const winWslLabel = effective.wsl?.ready
      ? (effective.wsl.hasCoraDistro ? tr("localWslCoraReady") : tr("localWslAutoImport"))
      : tr("localWslRequired");

    const winNodeLabel = effective.wsl?.nodeReady
      ? tr("localWslNodeReady", { version: effective.wsl.nodeVersion })
      : (effective.wsl?.ready ? tr("localWslNodeAuto") : tr("localWslRequiresWsl"));

    const winDockerLabel = effective.wsl?.dockerReady
      ? `Docker ${effective.wsl.dockerVersion} · ${effective.wsl.brainRunning ? tr("localBrainRunning") : tr("localBrainStopped")}`
      : (effective.wsl?.ready
        ? ((!effective.wsl.targetDistro || effective.wsl.hasCoraDistro || effective.wsl.isRoot) ? tr("localWslDockerAuto") : tr("localWslDockerOptional"))
        : tr("localWslRequiresWsl"));

    cards = [
      { id: "local-status-value", icon: "activity", label: tr("localStatusLabel"), value: statusLabel },
      { id: "local-wsl-status", icon: "terminal", label: "WSL2", value: winWslLabel },
      { id: "local-node-status", icon: "cpu", label: tr("localRuntimeLabel"), value: winNodeLabel },
      { id: "local-brain-status", icon: "database", label: tr("localDockerBrainLabel"), value: winDockerLabel },
      { id: "", icon: "server", label: tr("localServerLabel"), value: effective.serverBundled ? tr("localServerBundled") : tr("localServerDownload") },
      { id: "", icon: "folder", label: tr("localFolderLabel"), value: effective.root || "", mono: true, span: 2 },
    ];
  } else {
    const systemdState = effective.systemd?.state || "";
    const linuxServiceLabel = effective.systemd?.active
      ? tr("localServiceSystemdActive")
      : (effective.running
        ? tr("localServiceDetached")
        : (systemdState === "failed"
          ? tr("localServiceSystemdFailed")
          : (effective.systemd?.installed
            ? (effective.systemd.available ? tr("localServiceSystemdInactive") : tr("localServiceNoBus"))
            : tr("localServiceNotInstalled"))));

    const linuxBrainLabel = effective.docker?.ready
      ? (effective.brain?.running ? tr("localBrainRunning") : tr("localBrainStopped"))
      : tr("localDockerRequired");

    const linuxBoxLabel = effective.docker?.ready
      ? (effective.box?.ready ? tr("localBoxReady") : tr("localBoxNotBuilt"))
      : tr("localDockerRequired");

    cards = [
      { id: "local-status-value", icon: "activity", label: tr("localStatusLabel"), value: statusLabel },
      { id: "local-docker-status", icon: "box", label: "Docker", value: effective.docker?.ready ? `Docker ${effective.docker.version}` : tr("localDockerRequired") },
      { id: "", icon: "server", label: tr("localServerLabel"), value: effective.serverBundled ? tr("localServerBundled") : tr("localServerDownload") },
      { id: "local-unit-status", icon: "cpu", label: tr("localServiceLabel"), value: linuxServiceLabel },
      { id: "local-brain-status", icon: "database", label: tr("localBrainLabel"), value: linuxBrainLabel },
      { id: "local-box-status", icon: "box", label: tr("localBoxLabel"), value: linuxBoxLabel },
      { id: "", icon: "folder", label: tr("localFolderLabel"), value: effective.root || "", mono: true, span: 2 },
    ];
  }

  const viewMode = wizardStarted ? "wizard" : (effective.exists ? "manage" : "pre-create");
  const showCreateButton = viewMode === "pre-create";

  return {
    state: "ready",
    viewMode,
    canAct: !wizardActive,
    title,
    subtitle,
    loadingLabel: "",
    statusLabel,
    primaryLabel,
    cards,
    engines: Object.entries(effective.engines || {}).map(([name, foundPath]) => {
      const meta = ENGINE_META[name] || { product: name, provider: name };
      return {
        id: name,
        name,
        product: meta.product,
        provider: meta.provider,
        path: foundPath || "",
        ready: Boolean(foundPath),
        label: `${name}: ${foundPath ? tr("localEngineReady") : tr("localEngineMissing")}`,
      };
    }),
    steps,
    wizardStarted,
    wizardActive,
    wizardFinished,
    wizardFailed,
    showCreateButton,
    showWslHint: Boolean(isWin && effective.wsl && !effective.wsl.ready),
    showDockerNote: Boolean(!isWin && effective.docker && !effective.docker.ready),
    error: error || "",
  };
}
