"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("habitatPanel", {
  getState: () => ipcRenderer.invoke("habitat:get-state"),
  onState: (callback) => {
    if (typeof callback !== "function") return () => {};
    const subscription = (_event, state) => callback(state);
    ipcRenderer.on("habitat:state-update", subscription);
    return () => {
      ipcRenderer.removeListener("habitat:state-update", subscription);
    };
  },
  updatePref: (key, value) => ipcRenderer.invoke("habitat:update-pref", key, value),
  openRelease: () => ipcRenderer.invoke("habitat:open-release"),
  setDemoState: (demoState) => ipcRenderer.invoke("habitat:set-demo-state", demoState),
  triggerDemoPreset: (presetId) => ipcRenderer.invoke("habitat:trigger-demo-preset", presetId),
  stopDemo: () => ipcRenderer.invoke("habitat:stop-demo"),
  focusProvider: (providerOrTarget) => ipcRenderer.invoke("habitat:focus-provider", providerOrTarget),
  resumeSession: (req) => ipcRenderer.invoke("habitat:resume-session", req),
  refreshDiagnostics: () => ipcRenderer.invoke("habitat:refresh-diagnostics"),
  previewClaudeSources: () => ipcRenderer.invoke("habitat:preview-claude-sources"),
  pickClaudeSourceDir: () => ipcRenderer.invoke("habitat:pick-claude-source-dir"),
  addClaudeSource: (payload) => ipcRenderer.invoke("habitat:add-claude-source", payload),
  removeClaudeSource: (payload) => ipcRenderer.invoke("habitat:remove-claude-source", payload),
  renameClaudeSource: (payload) => ipcRenderer.invoke("habitat:rename-claude-source", payload),
  previewCodexSources: () => ipcRenderer.invoke("habitat:preview-codex-sources"),
  pickCodexSourceDir: () => ipcRenderer.invoke("habitat:pick-codex-source-dir"),
  addCodexSource: (payload) => ipcRenderer.invoke("habitat:add-codex-source", payload),
  removeCodexSource: (payload) => ipcRenderer.invoke("habitat:remove-codex-source", payload),
  renameCodexSource: (payload) => ipcRenderer.invoke("habitat:rename-codex-source", payload),
  previewAntigravitySources: () => ipcRenderer.invoke("habitat:preview-antigravity-sources"),
  pickAntigravitySourceDir: () => ipcRenderer.invoke("habitat:pick-antigravity-source-dir"),
  addAntigravitySource: (payload) => ipcRenderer.invoke("habitat:add-antigravity-source", payload),
  removeAntigravitySource: (payload) => ipcRenderer.invoke("habitat:remove-antigravity-source", payload),
  renameAntigravitySource: (payload) => ipcRenderer.invoke("habitat:rename-antigravity-source", payload),
  requestHookSync: (options) => ipcRenderer.invoke("habitat:request-hook-sync", options),
  uninstallHooks: () => ipcRenderer.invoke("habitat:uninstall-hooks"),
  close: () => ipcRenderer.invoke("habitat:close")
});
