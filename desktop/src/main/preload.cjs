const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("coraDesktop", {
  getState: () => ipcRenderer.invoke("cora:get-state"),
  onState: (listener) => {
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on("cora:state", wrapped);
    return () => ipcRenderer.removeListener("cora:state", wrapped);
  },
  setMode: (mode) => ipcRenderer.invoke("cora:set-mode", mode),
  reportLayoutBounds: (bounds) => ipcRenderer.send("cora:layout-bounds", bounds),
  selectSpace: (server) => ipcRenderer.invoke("cora:select-space", server),
  refreshSpace: (server) => ipcRenderer.invoke("cora:refresh-space", server),
  togglePin: (server, accountId) => ipcRenderer.invoke("cora:toggle-pin", { server, accountId }),
  startPairing: (address) => ipcRenderer.invoke("cora:start-pairing", address),
  cancelPairing: () => ipcRenderer.invoke("cora:cancel-pairing"),
  reopenPairing: () => ipcRenderer.invoke("cora:reopen-pairing"),
  handleConnectLink: (link) => ipcRenderer.invoke("cora:connect-link", link),
  confirmUnrequested: (accept) => ipcRenderer.invoke("cora:confirm-unrequested", accept),
  disconnectSpace: (server) => ipcRenderer.invoke("cora:disconnect-space", server),
  answerChoice: (server, choiceId, index) => ipcRenderer.invoke("cora:answer-choice", { server, choiceId, index }),
  dismissChoice: (server, choiceId) => ipcRenderer.invoke("cora:dismiss-choice", { server, choiceId }),
  closePlan: (server, plan) => ipcRenderer.invoke("cora:close-plan", { server, plan }),
  loadMorePlans: (server) => ipcRenderer.invoke("cora:load-more-plans", server),
  toggleBrowser: (open) => ipcRenderer.invoke("cora:browser-toggle", open),
  browserNewTab: (url) => ipcRenderer.invoke("cora:browser-new-tab", url),
  browserNavigate: (url) => ipcRenderer.invoke("cora:browser-navigate", url),
  browserSelectTab: (tabId) => ipcRenderer.invoke("cora:browser-select-tab", tabId),
  browserCloseTab: (tabId) => ipcRenderer.invoke("cora:browser-close-tab", tabId),
  browserBack: () => ipcRenderer.invoke("cora:browser-back"),
  browserReload: () => ipcRenderer.invoke("cora:browser-reload"),
  checkUpdate: () => ipcRenderer.invoke("cora:check-update"),
  installUpdate: () => ipcRenderer.invoke("cora:install-update"),
  dismissUpdate: () => ipcRenderer.invoke("cora:dismiss-update"),
  openExternal: (url) => ipcRenderer.invoke("cora:open-external", url),
  openMainWindow: (mode) => ipcRenderer.invoke("cora:open-main", mode),
  localSpaceStatus: () => ipcRenderer.invoke("cora:local-status"),
  localSpaceCreate: () => ipcRenderer.invoke("cora:local-create"),
  localSpaceStop: () => ipcRenderer.invoke("cora:local-stop"),
  localSpaceOpen: () => ipcRenderer.invoke("cora:local-open"),
  quitApp: () => ipcRenderer.invoke("cora:quit"),
});
