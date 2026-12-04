"use strict";

const path = require("path");
const fs = require("fs");
const { loadAndValidateHabitatManifest } = require("./manifest-validator");
const { createHabitatRuntime } = require("./habitat-runtime");
const { createHabitatSceneMachine } = require("./scene-machine");
const { loadHabitatPrefs, saveHabitatPrefs } = require("./habitat-prefs");
const { checkForUpdate, compareSemver, releaseUrl } = require("./habitat-update-notice");
const { resolveGardenState } = require("./habitat-garden");
const { launchCodexResume, tryLaunchSemWt } = require("./habitat-codex-launch");
const { OPTIONS: residentOptions, PROVIDERS: residentProviders, normalizeResidents, applyResidents } = require("./habitat-residents");
const { loadTheme, listThemes } = require("./habitat-themes");
const { computeHabitatHitRects, classifyHabitatHitPoint } = require("./habitat-hit-geometry");
const { createHitWindowActivationRuntime } = require("../win-hit-window-activation");
const { resolveTargetDisplayWorkArea, computeSafeStageBounds, computeSafePanelBounds } = require("./habitat-display-layout");
const initServer = require("../server");
const {
  HABITAT_SERVER_PORTS,
  defaultHabitatRuntimeConfigPath,
  shouldSyncHooksOnStartup
} = require("../habitat-identity");
const {
  CLAUDE_EVENTS,
  CODEX_EVENTS,
  ANTIGRAVITY_EVENTS,
  installHabitatHooks,
  uninstallHabitatHooks,
  planHabitatHookSync
} = require("./habitat-hook-sync");
const {
  listEffectiveClaudeSources,
  addClaudeSourceEntry,
  removeClaudeSourceEntry,
  renameClaudeSourceEntry,
  buildClaudeSyncPreview,
  computeClaudeSourcesDiagnostics
} = require("./claude-sources");
const {
  listEffectiveCodexSources,
  addCodexSourceEntry,
  removeCodexSourceEntry,
  renameCodexSourceEntry,
  buildCodexSyncPreview,
  computeCodexSourcesDiagnostics,
  buildCodexSurfacesDiagnostics
} = require("./codex-sources");
const {
  listEffectiveAntigravitySources,
  addAntigravitySourceEntry,
  removeAntigravitySourceEntry,
  renameAntigravitySourceEntry,
  buildAntigravitySyncPreview,
  computeAntigravitySourcesDiagnostics,
  buildAntigravitySurfacesDiagnostics
} = require("./antigravity-sources");
const { createHabitatFocusController } = require("./habitat-focus");
const { createHabitatCardManager } = require("./habitat-cards");
const { DONE_SIGN_ART, createDoneSignTracker, doneSignFrame, doneSignHitRects, hitDoneSign } = require("./habitat-done-signs");
const { pathToFileURL } = require("url");
const { createForegroundFullscreenProbe } = require("../win-fullscreen-detect");

const { readHabitatQuota } = require("./habitat-quota-reader");
const { createUsageCounter } = require("./habitat-usage-counter");
const { createHistoryStore, buildHistoryView, resumeHistorySession } = require("./habitat-history");
const { probeTranscript } = require("../session-history-loader");
const { launchClaudeSession } = require("../launch-claude");

function resolveHabitatAppPaths(baseDir = __dirname) {
  const repoRoot = path.join(baseDir, "../..");
  return {
    repoRoot,
    manifestPath: path.join(repoRoot, "assets/habitat/cozy-cottage/habitat-manifest.json"),
    trayIconPath: path.join(repoRoot, "assets/icon.png"),
    stageHtml: path.join(baseDir, "habitat-stage.html"),
    stagePreload: path.join(baseDir, "habitat-stage-preload.js"),
    hitHtml: path.join(baseDir, "habitat-hit.html"),
    hitPreload: path.join(baseDir, "habitat-hit-preload.js"),
    cardHtml: path.join(baseDir, "habitat-card.html"),
    cardPreload: path.join(baseDir, "habitat-card-preload.js"),
    panelHtml: path.join(baseDir, "habitat-panel.html"),
    panelPreload: path.join(baseDir, "habitat-panel-preload.js")
  };
}

function buildHabitatServerContext({ runtimeConfigPath, habitatRuntime, syncIntegrationsOnStartup } = {}) {
  return {
    runtimeConfigPath: runtimeConfigPath || defaultHabitatRuntimeConfigPath(),
    getPortCandidates: () => HABITAT_SERVER_PORTS,
    staticServerPorts: HABITAT_SERVER_PORTS,
    habitatRuntime,
    syncIntegrationsOnStartup: typeof syncIntegrationsOnStartup === "boolean"
      ? syncIntegrationsOnStartup
      : shouldSyncHooksOnStartup()
  };
}

function extractSceneSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return { residents: {} };
  return snapshot.scene && typeof snapshot.scene === "object" ? snapshot.scene : snapshot;
}

function createAdaptiveStageLoop({
  isIdle000,
  onTick,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  intervalMs = 33,
  reconcileMs = 5000,
  hasTrackedSessions,
  onReconcile
} = {}) {
  let tickTimer = null;
  let reconcileTimer = null;
  let running = false;

  function syncReconcileTimer() {
    const hasSess = typeof hasTrackedSessions === "function" ? hasTrackedSessions() : false;
    if (hasSess) {
      if (!reconcileTimer) {
        reconcileTimer = setIntervalFn(() => {
          try {
            if (typeof onReconcile === "function") {
              onReconcile();
            }
          } catch {}
        }, reconcileMs);
      }
    } else {
      if (reconcileTimer) {
        clearIntervalFn(reconcileTimer);
        reconcileTimer = null;
      }
    }
  }

  function tickCheck() {
    try {
      const idle = typeof isIdle000 === "function" ? isIdle000() : false;
      if (idle) {
        // Stop tick when stable 000 inside cottage with door closed (T23)
        if (tickTimer) {
          clearIntervalFn(tickTimer);
          tickTimer = null;
        }
      } else {
        if (typeof onTick === "function") {
          onTick();
        }
      }
      syncReconcileTimer();
    } catch {}
  }

  function start() {
    running = true;
    wake();
  }

  function wake() {
    if (!running) return;
    const idle = typeof isIdle000 === "function" ? isIdle000() : false;
    if (!idle) {
      if (!tickTimer) {
        tickTimer = setIntervalFn(tickCheck, intervalMs);
      }
    }
    syncReconcileTimer();
  }

  function getState() {
    return {
      tickRunning: Boolean(tickTimer),
      reconcileRunning: Boolean(reconcileTimer)
    };
  }

  function dispose() {
    running = false;
    if (tickTimer) {
      clearIntervalFn(tickTimer);
      tickTimer = null;
    }
    if (reconcileTimer) {
      clearIntervalFn(reconcileTimer);
      reconcileTimer = null;
    }
  }

  return {
    start,
    wake,
    syncReconcileTimer,
    getState,
    dispose
  };
}

function isSceneIdle000(sceneSnap, isDemoMode = false) {
  if (isDemoMode || !sceneSnap || typeof sceneSnap !== "object") return false;
  const resMap = sceneSnap.residents || {};
  for (const p of ["claude", "codex", "antigravity"]) {
    const r = resMap[p];
    if (r && ((r.logicalState || r.state || "offline") !== "offline" || r.presence !== "inside")) {
      return false;
    }
  }
  const doorState = (sceneSnap.cottage && sceneSnap.cottage.door) || sceneSnap.doorState || (sceneSnap.door && sceneSnap.door.state) || "closed";
  return doorState === "closed";
}

function clampStageBoundsToWorkArea(bounds, workArea) {
  const x = Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - bounds.width));
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - bounds.height));
  return { x, y, width: bounds.width, height: bounds.height };
}

function buildTrayTemplateModel({ prefs, demoMode }) {
  return [
    { label: "Abrir painel", id: "open-panel" },
    { type: "separator" },
    { label: demoMode ? "Sair do Modo Demonstração" : "Modo Demonstração", id: "toggle-demo" },
    { label: "Presets: 000 / 100 / 010 / 001 / 111", id: "demo-presets" },
    { type: "separator" },
    { label: prefs.clickThrough ? "Desativar clique através" : "Permitir clique através da cabana", id: "toggle-click-through" },
    { label: prefs.alwaysOnTop ? "Desativar sempre no topo" : "Manter sempre no topo", id: "toggle-always-on-top" },
    { label: prefs.fullscreenAutoHide ? "Desativar ocultar em tela cheia" : "Ocultar em tela cheia", id: "toggle-fullscreen-auto-hide" },
    { label: prefs.reducedMotion ? "Movimento Normal" : "Reduzir movimento", id: "toggle-reduced-motion" },
    { label: `Escala Atual (${String(prefs.scale || 1.5).replace(".", ",")}x)`, id: "select-scale" },
    { label: "Trazer para tela principal", id: "bring-to-primary" },
    { label: prefs.openAtLogin ? "Desativar iniciar com o Windows" : "Iniciar com o Windows", id: "toggle-open-at-login" },
    { type: "separator" },
    { label: "Sair do Agent Habitat", id: "quit" }
  ];
}

function resolveDemoPresetStates(presetName) {
  const p = typeof presetName === "string" ? presetName.trim() : "000";
  return {
    claude: p[0] === "1" ? "busy" : "offline",
    codex: p[1] === "1" ? "busy" : "offline",
    antigravity: p[2] === "1" ? "busy" : "offline"
  };
}

function computeHabitatDiagnostics(runtime, { inspectLiveProcesses = false, prefs = null, claudeSources = null, codexSources = null, antigravitySources = null, planOptions = {} } = {}) {
  let surfaces = {};
  if (runtime && typeof runtime.inspectSurfaces === "function") {
    try {
      surfaces = runtime.inspectSurfaces({ inspectLiveProcesses }) || {};
    } catch {}
  }
  const effectiveSources = claudeSources || listEffectiveClaudeSources(prefs && prefs.claudeSources);
  const claudeSettingsPaths = effectiveSources
    .filter((s) => typeof s.settingsPath === "string" && s.settingsPath)
    .map((s) => ({
      filePath: s.settingsPath,
      sourceId: s.id,
      label: s.label,
      primary: s.primary,
    }));
  const effectiveCodexSources = codexSources || listEffectiveCodexSources(prefs && prefs.codexSources);
  const codexHooksPaths = effectiveCodexSources
    .filter((s) => typeof (s.hooksPath || s.targetPath) === "string" && (s.hooksPath || s.targetPath))
    .map((s) => ({
      filePath: s.hooksPath || s.targetPath,
      sourceId: s.id,
      label: s.label,
      primary: s.primary,
    }));
  const effectiveAntigravitySources = antigravitySources || listEffectiveAntigravitySources(prefs && prefs.antigravitySources);
  const antigravityHooksPaths = effectiveAntigravitySources
    .filter((s) => typeof (s.hooksPath || s.targetPath) === "string" && (s.hooksPath || s.targetPath))
    .map((s) => ({
      filePath: s.hooksPath || s.targetPath,
      sourceId: s.id,
      label: s.label,
      primary: s.primary,
    }));
  let plan = null;
  let targets = {};
  try {
    plan = planHabitatHookSync({
      ...planOptions,
      claudeSettingsPaths,
      codexHooksPaths,
      ...(planOptions && planOptions.antigravityHooksPath ? {} : { antigravityHooksPaths }),
    });
    targets = (plan && plan.targets) || {};
  } catch {}
  const claudeSourcesDiag = computeClaudeSourcesDiagnostics({
    sources: effectiveSources,
    runtime,
    plan,
  });
  const codexSourcesDiag = computeCodexSourcesDiagnostics({
    sources: effectiveCodexSources,
    runtime,
    plan,
  });
  const codexSurfaces = buildCodexSurfacesDiagnostics({
    surfaces,
    codexSourcesDiag,
  });
  const antigravitySourcesDiag = computeAntigravitySourcesDiagnostics({
    sources: effectiveAntigravitySources,
    runtime,
    plan,
  });
  const antigravitySurfaces = buildAntigravitySurfacesDiagnostics({
    surfaces,
    antigravitySourcesDiag,
  });
  const anyClaudeInstalled = claudeSourcesDiag.some((s) => s.hookStatus === "installed")
    || Boolean(targets.claude && targets.claude.hasMarker);
  const anyClaudeDetected = Boolean(surfaces.claudeCli)
    || claudeSourcesDiag.some((s) => s.dirExists);
  const anyCodexInstalled = codexSourcesDiag.some((s) => s.hookStatus === "installed")
    || Boolean(targets.codex && targets.codex.hasMarker);
  const anyCodexDetected = Boolean(surfaces.codexCli)
    || codexSourcesDiag.some((s) => s.dirExists);
  const unidentifiedClaudeEvents = runtime && typeof runtime.getUnidentifiedEventCount === "function"
    ? runtime.getUnidentifiedEventCount("claude")
    : 0;
  const unidentifiedCodexEvents = runtime && typeof runtime.getUnidentifiedEventCount === "function"
    ? runtime.getUnidentifiedEventCount("codex")
    : 0;
  const unidentifiedAntigravityEvents = runtime && typeof runtime.getUnidentifiedEventCount === "function"
    ? runtime.getUnidentifiedEventCount("antigravity")
    : 0;
  return {
    claudeHook: {
      detected: anyClaudeDetected,
      installed: anyClaudeInstalled
    },
    claudeDesktop: Boolean(surfaces.claudeDesktop),
    claudeSources: claudeSourcesDiag,
    unidentifiedClaudeEvents,
    codexHook: {
      detected: anyCodexDetected,
      installed: anyCodexInstalled,
      supported: true,
      enabled: true,
    },
    codexRollout: codexSurfaces.codexDesktop,
    codexSurfaces,
    codexSources: codexSourcesDiag,
    unidentifiedCodexEvents,
    antigravityHook: {
      detected: Boolean(surfaces.antigravityCli) || antigravitySourcesDiag.some((s) => s.dirExists),
      installed: antigravitySourcesDiag.some((s) => s.hookStatus === "installed")
        || Boolean(targets.antigravity && targets.antigravity.hasMarker)
    },
    antigravityExtension: Boolean(surfaces.antigravityIde),
    antigravitySurfaces,
    antigravitySources: antigravitySourcesDiag,
    unidentifiedAntigravityEvents
  };
}

function resolveAggregatorSession(runtime, fullSnap, providerId) {
  if (runtime && typeof runtime.getSessionForFocus === "function") {
    const sess = runtime.getSessionForFocus(providerId);
    if (sess) return sess;
  }
  const agg = fullSnap && fullSnap.aggregator;
  if (!agg) return null;
  if (agg.sessions && agg.sessions[providerId]) {
    const entry = agg.sessions[providerId];
    if (Array.isArray(entry)) return entry[0] || null;
    if (typeof entry === "object") {
      if (entry.sessionId || entry.cwdName || entry.surface) return entry;
      const vals = Object.values(entry);
      return vals[0] || null;
    }
  }
  const aggRes = agg.residents && agg.residents[providerId];
  if (aggRes && Array.isArray(aggRes.sessions) && aggRes.sessions.length > 0) {
    const sorted = [...aggRes.sessions].sort((a, b) => (b.lastEventAt || 0) - (a.lastEventAt || 0));
    return sorted[0] || null;
  }
  return null;
}

function buildHabitatPanelState({ prefs, demoMode, runtime, demoSceneMachine, diagnostics, quota, usage, history, themes, updateNotice, completedToday, claudeSources, codexSources, antigravitySources } = {}) {
  const now = Date.now();
  const fullSnap = runtime && typeof runtime.getSnapshot === "function" ? runtime.getSnapshot(now) : null;
  const demoSnap = demoMode && demoSceneMachine && typeof demoSceneMachine.getSnapshot === "function"
    ? demoSceneMachine.getSnapshot(now)
    : null;
  const sceneSnap = demoSnap || extractSceneSnapshot(fullSnap);
  const residentsSnap = sceneSnap.residents || {};
  const effectiveSources = claudeSources || listEffectiveClaudeSources(prefs && prefs.claudeSources);
  const effectiveCodexSources = codexSources || listEffectiveCodexSources(prefs && prefs.codexSources);
  const effectiveAntigravitySources = antigravitySources || listEffectiveAntigravitySources(prefs && prefs.antigravitySources);
  const sourceLabelById = new Map([
    ...effectiveSources.map((s) => [s.id, s.label]),
    ...effectiveCodexSources.map((s) => [s.id, s.label]),
    ...effectiveAntigravitySources.map((s) => [s.id, s.label]),
  ]);

  const residentDefs = [
    { id: "claude", name: "Claude Code", defaultSurface: "Conector local do Claude" },
    { id: "codex", name: "Codex", defaultSurface: "Conector local do Codex" },
    { id: "antigravity", name: "Antigravity", defaultSurface: "Conector local do Antigravity" }
  ];

  const residentList = residentDefs.map(({ id, name, defaultSurface }) => {
    const sceneRes = residentsSnap[id] || {};
    const aggRes = fullSnap && fullSnap.aggregator && fullSnap.aggregator.residents
      ? fullSnap.aggregator.residents[id]
      : null;
    const rawSessions = aggRes && Array.isArray(aggRes.sessions) ? aggRes.sessions : [];
    const session = resolveAggregatorSession(runtime, fullSnap, id);
    const sessions = rawSessions.map((s) => ({
      sessionKey: s.sessionKey || s.sessionId,
      sessionId: s.sessionId,
      sourceId: s.sourceId || null,
      sourceLabel: (s.sourceId && sourceLabelById.get(s.sourceId))
        || (s.identityStatus === "unidentified" ? "Não identificada" : "Padrão"),
      identityStatus: s.identityStatus || "confirmed",
      state: s.state || "idle",
      project: s.cwdName || "Nenhum",
      surface: s.surface || defaultSurface,
      lastEventAt: s.lastEventAt || 0,
    }));
    const distinctSourceIds = new Set(sessions.map((s) => s.sourceId).filter(Boolean));
    return {
      id,
      name,
      state: sceneRes.logicalState || sceneRes.state || "offline",
      project: (session && session.cwdName) || sceneRes.cwdName || "Nenhum",
      surface: (session && session.surface) || sceneRes.surface || defaultSurface,
      activeSessionCount: aggRes && Number.isFinite(aggRes.activeSessionCount) ? aggRes.activeSessionCount : 0,
      totalSessionCount: aggRes && Number.isFinite(aggRes.totalSessionCount) ? aggRes.totalSessionCount : sessions.length,
      sourceCount: distinctSourceIds.size,
      sessions,
    };
  });

  const { claudeSources: _omittedPaths, codexSources: _omittedCodexPaths, antigravitySources: _omittedAgyPaths, ...safePrefs } = prefs || {};

  return {
    scale: (prefs && prefs.scale) || 1.5,
    prefs: safePrefs,
    demoMode: !!demoMode,
    residents: residentList,
    metrics: { quota: quota || null, usage: usage || null },
    history: history || [],
    completedToday: demoMode ? [] : completedToday || [],
    themes: themes || [],
    residentOptions,
    updateNotice: updateNotice || null,
    diagnostics: diagnostics || computeHabitatDiagnostics(runtime, { inspectLiveProcesses: false, prefs, claudeSources: effectiveSources, codexSources: effectiveCodexSources, antigravitySources: effectiveAntigravitySources })
  };
}

function runHabitatAppMode(electron) {
  const { app, BrowserWindow, Tray, Menu, screen, ipcMain, nativeImage, shell, dialog } = electron;

  const gotSingleInstanceLock = app.requestSingleInstanceLock();
  if (!gotSingleInstanceLock) {
    app.quit();
    return;
  }

  const appPaths = resolveHabitatAppPaths(__dirname);
  const { repoRoot, manifestPath } = appPaths;
  const validation = loadAndValidateHabitatManifest({ manifestPath, repoRoot, checkFiles: true });
  if (!validation.ok) {
    console.error("Habitat manifest validation failed:", validation.errors);
  }

  const manifestData = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const manifestDir = path.dirname(manifestPath);
  const manifestDirUrl = `file://${path.resolve(manifestDir).replace(/\\/g, "/")}/`;

  // P2.1: a geometria vem da Cozy Cottage; o tema escolhido troca só a arte enviada ao Stage.
  const currentTheme = () => loadTheme({ repoRoot, theme: prefs.theme });

  const atomMetaMap = {};
  const atomDir = path.join(manifestDir, "../actors/atom");
  if (fs.existsSync(atomDir)) {
    try {
      const files = fs.readdirSync(atomDir);
      for (const f of files) {
        if (f.endsWith(".json")) {
          atomMetaMap[f] = JSON.parse(fs.readFileSync(path.join(atomDir, f), "utf8"));
        }
      }
    } catch {}
  }

  const prefsPath = path.join(path.dirname(defaultHabitatRuntimeConfigPath()), "prefs.json");
  let prefs = loadHabitatPrefs(prefsPath);
  const usageCounter = createUsageCounter({ filePath: path.join(path.dirname(prefsPath), "usage.json") });
  const historyStore = createHistoryStore({ filePath: path.join(path.dirname(prefsPath), "history.json") });
  const historyDeps = () => ({
    now: Date.now(),
    probe: probeTranscript,
    dirExists: (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } },
    resolveClaudeProfile: (sourceId) => {
      if (!sourceId) return { kind: "default", configDir: null };
      const match = listEffectiveClaudeSources(prefs.claudeSources).find((s) => s.id === sourceId);
      if (match && !match.primary) return { kind: "custom", configDir: match.dir };
      return { kind: "default", configDir: null };
    },
    resolveCodexProfile: (sourceId) => {
      if (!sourceId) return { kind: "default", codexHome: null };
      const match = listEffectiveCodexSources(prefs.codexSources).find((s) => s.id === sourceId);
      if (match && !match.primary) return { kind: "custom", codexHome: match.dir };
      return { kind: "default", codexHome: null };
    },
    launch: (mode, cwd, sessionId, profile = null) => (
      mode === "codex-resume"
        ? launchCodexResume(cwd, sessionId, {}, profile)
        : launchClaudeSession(mode, cwd, sessionId, { tryLaunch: tryLaunchSemWt }, profile)
    )
  });

  let renderWin = null;
  let hitWin = null;
  let hitActivationRuntime = null;
  let stageLoop = null;
  let panelWin = null;
  let tray = null;
  let demoMode = false;
  let serverCtl = null;
  let tickInterval = null;
  let fullscreenProbe = null;
  let fullscreenCheckInterval = null;
  let isFullscreenHidden = false;
  let hitActivationCtrl = null;
  let lastDiagnostics = null;
  let lastRenderSceneKey = "";
  let lastHitRectsHash = "";

  const demoSceneMachine = createHabitatSceneMachine({
    manifest: manifestData,
    mode: "demo",
    reducedMotion: !!prefs.reducedMotion
  });

  const focusController = createHabitatFocusController();

  let runtime = null;

  async function focusProviderSession(provider, targetSessionKey = null) {
    let session = null;
    if (runtime && typeof runtime.getFocusDecision === "function") {
      const decision = runtime.getFocusDecision(provider, { sessionKey: targetSessionKey });
      if (decision && decision.ambiguous) {
        togglePanel();
        return { ok: false, ambiguous: true, reason: "multiple-sessions" };
      }
      session = decision ? decision.session : null;
    } else if (runtime && typeof runtime.getSessionForFocus === "function") {
      session = runtime.getSessionForFocus(provider, { sessionKey: targetSessionKey });
    }
    const res = await focusController.focusSession({
      provider,
      sourcePid: session ? session.pid : undefined,
      pid: session ? session.pid : undefined,
      ppid: session ? session.ppid : undefined,
      surface: session ? session.surface : undefined,
      cwd: session ? session.cwdName : undefined
    });
    if (!res || !res.ok) {
      togglePanel();
    }
    return res || { ok: false };
  }

  const cardManager = createHabitatCardManager({
    BrowserWindow,
    cardHtmlPath: appPaths.cardHtml,
    preloadPath: appPaths.cardPreload,
    cardsEnabled: !!prefs.cardsEnabled,
    onFocusProvider: async (provider) => {
      await focusProviderSession(provider);
    }
  });

  cardManager.attachIpc(ipcMain);

  // P3.7.5: aviso de conclusão dentro da ilha (no lugar do card de conclusão em janela própria).
  const doneSigns = createDoneSignTracker();
  const doneSignArt = {
    sheetUrl: pathToFileURL(path.join(repoRoot, "assets", "habitat", DONE_SIGN_ART.sheet)).href,
    iconsUrl: pathToFileURL(path.join(repoRoot, "assets", "habitat", DONE_SIGN_ART.icons)).href,
    frame: DONE_SIGN_ART.frame,
    plaque: DONE_SIGN_ART.plaque,
    iconSize: DONE_SIGN_ART.iconSize,
    iconOrder: DONE_SIGN_ART.iconOrder,
  };
  function activeDoneSigns(now = Date.now()) {
    return doneSigns.list(currentTheme().manifest, now).map(({ startMs, ...g }) => ({ ...g, frame: doneSignFrame(now - startMs, !!prefs.reducedMotion) }));
  }

  let deviceRuntime = null;
  runtime = createHabitatRuntime({
    repoRoot,
    manifestPath,
    reducedMotion: !!prefs.reducedMotion,
    onActivity: () => { if (stageLoop) stageLoop.wake(); },
    onAcceptedEvent: (evt, nowMs) => { usageCounter.record(evt, nowMs); historyStore.record(evt, nowMs); },
    onPermissionRequest: async (payload) => {
      if (!prefs.cardsEnabled || demoMode) return "ask";
      if (!renderWin || renderWin.isDestroyed()) return "ask";
      const stageBounds = renderWin.getBounds();
      const workArea = resolveTargetDisplayWorkArea({ bounds: stageBounds, ...getDisplaysSnapshot() });
      const decisionResult = await cardManager.requestPermission({
        id: payload.id || `perm-${Date.now()}`,
        provider: payload.provider,
        cwdName: payload.cwdName || "projeto",
        summary: payload.summary || payload.tool || "Aprovação de ferramenta",
        stageBounds,
        workArea
      });
      return decisionResult.decision || "ask";
    },
    onStateTransition: ({ provider, state, resident }) => {
      if (!demoMode && state === "done") {
        historyStore.recordCompletion({ provider, project: resident?.cwdName });
      }
      cardManager.dismissQuestionCardsForProvider(provider);
      if (demoMode || !prefs.cardsEnabled || !renderWin || renderWin.isDestroyed()) return;
      const stageBounds = renderWin.getBounds();
      const workArea = resolveTargetDisplayWorkArea({ bounds: stageBounds, ...getDisplaysSnapshot() });
      const cardOpts = {
        id: `${provider}-${Date.now()}`,
        provider,
        cwdName: (resident && resident.cwdName) || "projeto",
        summary: (resident && resident.summary) || (state === "needs_approval"
          ? "O morador aguarda aprovação."
          : "O morador aguarda sua resposta."),
        stageBounds,
        workArea
      };
      if (state === "done") {
        if (doneSigns.show(provider, Date.now()) && stageLoop) stageLoop.wake();
      } else if (state === "waiting_input" || state === "needs_approval") {
        const { canvas, stations } = currentTheme().manifest;
        const anchor = stations[provider]?.anchor;
        cardManager.showQuestionCard({
          ...cardOpts,
          style: prefs.questionCardStyle,
          residentAnchor: anchor && [anchor.x / canvas.width, (anchor.y - 34) / canvas.height],
        });
      }
    }
  });

  function getActiveSceneSnapshot(now = Date.now()) {
    return demoMode
      ? demoSceneMachine.getSnapshot(now)
      : extractSceneSnapshot(runtime.getSnapshot(now));
  }

  function getPanelState() {
    if (!lastDiagnostics) {
      lastDiagnostics = computeHabitatDiagnostics(runtime, { inspectLiveProcesses: false, prefs });
    }
    return buildHabitatPanelState({
      prefs,
      demoMode,
      runtime,
      demoSceneMachine,
      diagnostics: lastDiagnostics,
      quota: readHabitatQuota(),
      usage: { today: usageCounter.getUsage("today"), week: usageCounter.getUsage("7d") },
      history: buildHistoryView(historyStore, historyDeps()),
      completedToday: historyStore.completedToday(),
      themes: listThemes({ repoRoot }),
      updateNotice: currentUpdateNotice()
    });
  }

  // P3.4: aviso opcional de nova versão. Só mostra algo com a preferência ligada e uma versão maior que a instalada.
  function currentUpdateNotice() {
    const seen = prefs.updateSeenVersion;
    if (prefs.updateNotice !== true || !seen || compareSemver(seen, app.getVersion()) <= 0) return null;
    return { version: seen, url: releaseUrl(seen) };
  }

  async function runUpdateCheck() {
    try {
      const r = await checkForUpdate({
        enabled: prefs.updateNotice === true,
        nowMs: Date.now(),
        lastCheckMs: prefs.lastUpdateCheckMs,
        currentVersion: app.getVersion(),
        fetchFn: (url, opts) => fetch(url, opts)
      });
      if (!r.checked) return;
      const patch = { lastUpdateCheckMs: r.lastCheckMs };
      if (r.ok) patch.updateSeenVersion = r.available || null;
      prefs = saveHabitatPrefs({ filePath: prefsPath, patch });
      pushPanelState();
    } catch {}
  }

  function pushPanelState(stateOverride) {
    if (panelWin && !panelWin.isDestroyed()) {
      panelWin.webContents.send("habitat:state-update", stateOverride || getPanelState());
    }
  }

  function updateHitShapes(currentSceneSnap, scaleVal, signs = []) {
    if (!hitWin || hitWin.isDestroyed()) return;
    try {
      const hit = computeHabitatHitRects({ manifest: { ...manifestData, cottageHitBox: currentTheme().manifest.cottageHitBox }, snapshot: currentSceneSnap, scale: scaleVal });
      if (hit && Array.isArray(hit.rects)) {
        const mappedRects = [...hit.rects, ...doneSignHitRects(signs, scaleVal)].map(r => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
        const hash = JSON.stringify(mappedRects);
        if (hash !== lastHitRectsHash) {
          lastHitRectsHash = hash;
          if (typeof hitWin.setShape === "function") {
            hitWin.setShape(mappedRects);
          }
        }
      }
    } catch {}
  }

  function pushStageFrame({ force = false, now = Date.now() } = {}) {
    if (!renderWin || renderWin.isDestroyed()) return;
    const sceneSnap = getActiveSceneSnapshot(now);
    const scaleVal = prefs.scale || 1.5;
    const signs = demoMode ? [] : activeDoneSigns(now);
    const idle000 = isSceneIdle000(sceneSnap, demoMode) && signs.length === 0;
    const garden = resolveGardenState(prefs, new Date(now));
    const theme = currentTheme();
    const sceneKey = JSON.stringify({
      ...sceneSnap,
      garden,
      doneSigns: signs,
      theme: theme.id,
      residents: prefs.residents,
      nowMs: 0,
      scale: scaleVal,
      reducedMotion: !!prefs.reducedMotion
    });

    if (force || !idle000 || sceneKey !== lastRenderSceneKey) {
      lastRenderSceneKey = sceneKey;
      renderWin.webContents.send("habitat-stage:render", {
        manifest: applyResidents(theme.manifest, prefs.residents),
        rendererKey: JSON.stringify([theme.id, prefs.residents]),
        manifestDirUrl: theme.dirUrl,
        atomMetaMap,
        scale: scaleVal,
        reducedMotion: !!prefs.reducedMotion,
        snapshot: { ...sceneSnap, garden, doneSigns: signs, doneSignArt }
      });
      updateHitShapes(sceneSnap, scaleVal, signs);
    }
  }

  function syncFullscreenWatcher() {
    if (prefs.fullscreenAutoHide) {
      if (!fullscreenCheckInterval) {
        fullscreenCheckInterval = setInterval(() => {
          if (!renderWin || renderWin.isDestroyed() || !fullscreenProbe) return;
          const isFull = Boolean(fullscreenProbe());
          if (isFull && !isFullscreenHidden) {
            isFullscreenHidden = true;
            if (renderWin && !renderWin.isDestroyed()) renderWin.hide();
            if (hitWin && !hitWin.isDestroyed()) hitWin.hide();
          } else if (!isFull && isFullscreenHidden) {
            isFullscreenHidden = false;
            if (renderWin && !renderWin.isDestroyed()) {
              renderWin.showInactive();
              if (!prefs.clickThrough && hitWin && !hitWin.isDestroyed()) hitWin.showInactive();
            }
          }
        }, 1500);
      }
    } else {
      if (fullscreenCheckInterval) {
        clearInterval(fullscreenCheckInterval);
        fullscreenCheckInterval = null;
      }
      if (isFullscreenHidden) {
        isFullscreenHidden = false;
        if (renderWin && !renderWin.isDestroyed()) renderWin.showInactive();
        if (!prefs.clickThrough && hitWin && !hitWin.isDestroyed()) hitWin.showInactive();
      }
    }
  }

  // Fora do whenReady: togglePanel, cards, before-quit e applyPrefsChanges também as usam (só após o app pronto).
  function getDisplaysSnapshot() {
    return {
      displays: screen.getAllDisplays(),
      primaryDisplay: screen.getPrimaryDisplay(),
      getDisplayMatching: (b) => screen.getDisplayMatching(b)
    };
  }

  function relayoutWindows() {
    if (!renderWin || renderWin.isDestroyed()) return;
    const scale = prefs.scale || 1.5;
    const savedPos = renderWin.getBounds();
    const safeBounds = computeSafeStageBounds({
      manifest: manifestData,
      scale,
      savedPosition: savedPos,
      ...getDisplaysSnapshot()
    });
    renderWin.setBounds(safeBounds);
    if (hitWin && !hitWin.isDestroyed()) {
      hitWin.setBounds(safeBounds);
    }
    prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { windowPosition: { x: safeBounds.x, y: safeBounds.y } } });
    if (panelWin && !panelWin.isDestroyed()) {
      const workArea = resolveTargetDisplayWorkArea({ bounds: safeBounds, ...getDisplaysSnapshot() });
      const panelBounds = computeSafePanelBounds({ stageBounds: safeBounds, panelWidth: 480, panelHeight: 640, workArea });
      panelWin.setBounds(panelBounds);
    }
  }

  app.whenReady().then(async () => {
    const runtimeConfigPath = defaultHabitatRuntimeConfigPath();
    const serverCtx = buildHabitatServerContext({
      runtimeConfigPath,
      habitatRuntime: runtime,
      syncIntegrationsOnStartup: shouldSyncHooksOnStartup()
    });
    // P3.3: leitura local opcional para o Lumen; só responde com a preferência ligada.
    serverCtx.habitatLumen = {
      enabled: () => prefs.lumenBridge === true,
      getSnapshot: () => runtime.getSnapshot(Date.now())
    };

    serverCtl = initServer(serverCtx);
    // P3.4: checagem opcional no início e a cada 6 h (a própria função limita a 1 consulta por 24 h).
    runUpdateCheck();
    const updateTimer = setInterval(runUpdateCheck, 6 * 60 * 60 * 1000);
    if (updateTimer && typeof updateTimer.unref === "function") updateTimer.unref();
    if (serverCtl && typeof serverCtl.startHttpServer === "function") {
      try {
        await serverCtl.startHttpServer();
      } catch (err) {
        console.error("Failed to start HTTP server:", err);
      }
    }

    // Acesso só leitura da placa ESP32 (desligado por padrão; ver docs/guides/habitat-device-service.md).
    try {
      deviceRuntime = require("./habitat-device-runtime").createDeviceRuntime({
        getSnapshot: async () => runtime.getSnapshot(),
        log: (m) => {
          try {
            require("node:fs").appendFileSync(
              require("node:path").join(require("node:os").homedir(), ".agent-habitat", "device-service.log"),
              `${new Date().toISOString()} ${m}
`
            );
          } catch {}
        },
      });
      deviceRuntime.start();
    } catch (err) {
      console.warn("Habitat device service init failed:", err && err.message);
    }

    fullscreenProbe = createForegroundFullscreenProbe({ isWin: process.platform === "win32" });
    syncFullscreenWatcher();

    const scale = prefs.scale || 1.5;
    const canvasWidth = manifestData.canvas.width;
    const canvasHeight = manifestData.canvas.height;

    const initialBounds = computeSafeStageBounds({
      manifest: manifestData,
      scale,
      savedPosition: prefs.windowPosition,
      ...getDisplaysSnapshot()
    });

    const winWidth = initialBounds.width;
    const winHeight = initialBounds.height;
    const initialPos = { x: initialBounds.x, y: initialBounds.y };

    renderWin = new BrowserWindow({
      width: winWidth,
      height: winHeight,
      x: initialPos.x,
      y: initialPos.y,
      transparent: true,
      frame: false,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      alwaysOnTop: !!prefs.alwaysOnTop,
      webPreferences: {
        preload: appPaths.stagePreload,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    });

    renderWin.setIgnoreMouseEvents(true, { forward: false });
    renderWin.loadFile(appPaths.stageHtml);

    hitActivationRuntime = createHitWindowActivationRuntime({ isWin: process.platform === "win32", getHitWindow: () => hitWin, onError: () => {} });

    hitWin = new BrowserWindow({
      width: winWidth,
      height: winHeight,
      x: initialPos.x,
      y: initialPos.y,
      transparent: true,
      frame: false,
      skipTaskbar: true,
      focusable: hitActivationRuntime.windowsHitWindowFocusable,
      resizable: false,
      alwaysOnTop: !!prefs.alwaysOnTop,
      webPreferences: {
        preload: appPaths.hitPreload,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    });

    if (hitActivationRuntime && hitActivationRuntime.controller && typeof hitActivationRuntime.controller.prepare === "function") {
      hitActivationRuntime.controller.prepare(hitWin);
    }
    hitWin.loadFile(appPaths.hitHtml);
    hitWin.webContents.once("did-finish-load", () => {
      if (hitActivationRuntime && typeof hitActivationRuntime.setHitWinFocusable === "function") {
        hitActivationRuntime.setHitWinFocusable(false);
      }
    });

    updateHitShapes(getActiveSceneSnapshot(Date.now()), scale);

    if (prefs.clickThrough) {
      hitWin.setIgnoreMouseEvents(true);
      hitWin.hide();
    }

    let trayIconImg = nativeImage.createEmpty();
    if (fs.existsSync(appPaths.trayIconPath)) {
      trayIconImg = nativeImage.createFromPath(appPaths.trayIconPath);
    }
    tray = new Tray(trayIconImg.isEmpty() ? nativeImage.createEmpty() : trayIconImg);
    tray.setToolTip("Agent Habitat");
    updateTrayMenu();

    tray.on("click", () => {
      togglePanel();
    });

    screen.on("display-added", relayoutWindows);
    screen.on("display-removed", relayoutWindows);
    screen.on("display-metrics-changed", relayoutWindows);

    ipcMain.on("habitat-stage:ready", () => {
      pushStageFrame({ force: true });
    });

    stageLoop = createAdaptiveStageLoop({
      isIdle000: () => isSceneIdle000(getActiveSceneSnapshot(Date.now()), demoMode) && !doneSigns.hasActive(Date.now()),
      onTick: () => pushStageFrame(),
      intervalMs: 33,
      reconcileMs: 5000,
      hasTrackedSessions: () => runtime.hasTrackedSessions(Date.now()),
      onReconcile: () => {
        runtime.reconcile(Date.now());
        pushStageFrame();
      }
    });
    // start(), não wake(): wake() é no-op enquanto o loop não foi iniciado e a cena congelava em 000.
    stageLoop.start();

    ipcMain.on("habitat-hit:click", async (event, pt) => {
      if (!pt || typeof pt.x !== "number" || typeof pt.y !== "number") return;
      const now = Date.now();
      // Plaquinha de conclusão: clique explícito foca a sessão daquele morador (D3) e a placa some.
      const signProvider = demoMode ? null : hitDoneSign(activeDoneSigns(now), pt.x, pt.y, prefs.scale || 1.5);
      if (signProvider) {
        doneSigns.dismiss(signProvider);
        pushStageFrame({ force: true });
        await focusProviderSession(signProvider);
        return;
      }
      const currentSceneSnap = getActiveSceneSnapshot(now);
      const hitResult = classifyHabitatHitPoint({
        x: pt.x,
        y: pt.y,
        manifest: { ...manifestData, cottageHitBox: currentTheme().manifest.cottageHitBox },
        snapshot: currentSceneSnap,
        scale: prefs.scale || 1.5
      });

      if (hitResult && hitResult.target === "resident" && hitResult.provider) {
        await focusProviderSession(hitResult.provider);
      } else if (hitResult && hitResult.target === "cottage") {
        togglePanel();
      }
    });

    ipcMain.on("habitat-hit:drag", (event, { dx, dy }) => {
      if (!renderWin || renderWin.isDestroyed() || !hitWin || hitWin.isDestroyed()) return;
      const [rx, ry] = renderWin.getPosition();
      const newX = rx + dx;
      const newY = ry + dy;
      renderWin.setPosition(newX, newY);
      hitWin.setPosition(newX, newY);
      prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { windowPosition: { x: newX, y: newY } } });
    });

    ipcMain.on("habitat-hit:drag-end", () => {
      relayoutWindows();
    });
    ipcMain.on("habitat-hit:context-menu", () => {
      if (tray && typeof tray.popUpContextMenu === "function") {
        tray.popUpContextMenu();
      }
    });

    ipcMain.handle("habitat:get-state", () => {
      return getPanelState();
    });

    ipcMain.handle("habitat:update-pref", (event, key, val) => {
      let patch = { [key]: val };
      if (key === "resident") {
        if (!residentProviders.includes(val?.provider)) return getPanelState();
        patch = { residents: normalizeResidents({
          ...prefs.residents,
          [val.provider]: val.character,
        }) };
      }
      prefs = saveHabitatPrefs({ filePath: prefsPath, patch });
      if (key === "openAtLogin" && typeof app.setLoginItemSettings === "function") {
        app.setLoginItemSettings({ openAtLogin: !!prefs.openAtLogin });
      }
      applyPrefsChanges();
      updateTrayMenu();
      if (key === "updateNotice" && val === true) runUpdateCheck();
      const state = getPanelState();
      pushPanelState(state);
      return state;
    });

    // Abre só o link da release calculado aqui no processo principal; nunca uma URL vinda da janela.
    ipcMain.handle("habitat:open-release", async () => {
      const notice = currentUpdateNotice();
      if (!notice || !notice.url || typeof shell.openExternal !== "function") return { ok: false };
      await shell.openExternal(notice.url);
      return { ok: true };
    });

    ipcMain.handle("habitat:set-demo-state", (event, stateObj) => {
      demoMode = true;
      const now = Date.now();
      demoSceneMachine.setAllProviders(stateObj && typeof stateObj === "object" ? stateObj : {}, now);
      demoSceneMachine.tick(now);
      if (stageLoop) stageLoop.wake();
      pushStageFrame({ force: true, now });
      updateTrayMenu();
      const state = getPanelState();
      pushPanelState(state);
      return state;
    });

    ipcMain.handle("habitat:trigger-demo-preset", (event, presetName) => {
      demoMode = true;
      const now = Date.now();
      demoSceneMachine.setAllProviders(resolveDemoPresetStates(presetName), now);
      demoSceneMachine.tick(now);
      if (stageLoop) stageLoop.wake();
      pushStageFrame({ force: true, now });
      updateTrayMenu();
      const state = getPanelState();
      pushPanelState(state);
      return state;
    });

    ipcMain.handle("habitat:stop-demo", () => {
      demoMode = false;
      if (stageLoop) stageLoop.wake();
      pushStageFrame({ force: true });
      updateTrayMenu();
      const state = getPanelState();
      pushPanelState(state);
      return state;
    });

    ipcMain.handle("habitat:focus-provider", async (event, arg) => {
      const provider = typeof arg === "string" ? arg : arg && arg.provider;
      const sessionKey = arg && typeof arg === "object" ? arg.sessionKey : null;
      const res = await focusProviderSession(provider, sessionKey);
      return { ok: Boolean(res && res.ok), ambiguous: Boolean(res && res.ambiguous), method: res && res.method, pid: res && res.pid };
    });

    ipcMain.handle("habitat:resume-session", async (event, req) => {
      if (!req || typeof req.provider !== "string" || typeof req.sessionId !== "string") return { ok: false, reason: "pedido-invalido" };
      return resumeHistorySession(historyStore, req, historyDeps());
    });

    ipcMain.handle("habitat:refresh-diagnostics", () => {
      lastDiagnostics = computeHabitatDiagnostics(runtime, { inspectLiveProcesses: true, prefs });
      const state = getPanelState();
      pushPanelState(state);
      return state;
    });

    function registerProviderSourceIpc({
      provider,
      ipcPrefix,
      prefKey,
      dialogTitle,
      planOptKey,
      events,
      listEffective,
      addEntry,
      removeEntry,
      renameEntry,
      buildPreview,
    }) {
      const targetPathOf = (s) => s.targetPath || s.settingsPath || s.hooksPath;
      const toPlanTargets = (sources, includePrimaryFlags = false) =>
        sources.map((s) => ({
          filePath: targetPathOf(s),
          sourceId: s.id,
          label: s.label,
          ...(includePrimaryFlags ? { primary: s.primary, createMissing: !s.primary } : {}),
        }));

      ipcMain.handle(`habitat:preview-${ipcPrefix}-sources`, () => {
        const sources = listEffective(prefs[prefKey]);
        const plan = planHabitatHookSync({ [planOptKey]: toPlanTargets(sources, true) });
        return {
          ok: true,
          preview: buildPreview(sources, plan, events),
          events: [...events],
        };
      });

      ipcMain.handle(`habitat:pick-${ipcPrefix}-source-dir`, async () => {
        if (!dialog || typeof dialog.showOpenDialog !== "function") {
          return { canceled: true };
        }
        const res = await dialog.showOpenDialog(panelWin || undefined, {
          title: dialogTitle,
          properties: ["openDirectory"],
        });
        if (!res || res.canceled || !Array.isArray(res.filePaths) || !res.filePaths[0]) {
          return { canceled: true };
        }
        const dir = res.filePaths[0];
        const sources = listEffective(prefs[prefKey]);
        const probeAdd = addEntry(prefs[prefKey], { dir, label: "" });
        const previewSource = probeAdd.ok ? probeAdd.source : null;
        const previewPlan = previewSource
          ? planHabitatHookSync({
              [planOptKey]: [{ filePath: targetPathOf(previewSource), sourceId: previewSource.id, label: previewSource.label }],
            })
          : null;
        return {
          canceled: false,
          dir,
          valid: probeAdd.ok,
          reason: probeAdd.reason || null,
          message: probeAdd.message || null,
          preview: previewSource ? buildPreview([previewSource], previewPlan, events)[0] : null,
          existingCount: sources.length,
        };
      });

      ipcMain.handle(`habitat:add-${ipcPrefix}-source`, (event, payload) => {
        const added = addEntry(prefs[prefKey], payload);
        if (!added.ok) {
          return { ok: false, reason: added.reason, message: added.message };
        }
        if (payload && payload.previewOnly === true) {
          const previewPlan = planHabitatHookSync({
            [planOptKey]: [{ filePath: targetPathOf(added.source), sourceId: added.source.id, label: added.source.label }],
          });
          return {
            ok: true,
            previewOnly: true,
            preview: buildPreview([added.source], previewPlan, events)[0],
          };
        }
        if (payload && payload.confirmInstall === true) {
          const syncRes = installHabitatHooks({
            confirm: true,
            providers: [provider],
            [planOptKey]: [{
              filePath: targetPathOf(added.source),
              sourceId: added.source.id,
              label: added.source.label,
              createMissing: true,
            }],
          });
          if (!syncRes.ok) {
            return { ok: false, reason: "hook-install-failed", errors: syncRes.errors };
          }
        }
        prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { [prefKey]: added.entries } });
        lastDiagnostics = computeHabitatDiagnostics(runtime, { inspectLiveProcesses: false, prefs });
        const state = getPanelState();
        pushPanelState(state);
        return { ok: true, sourceId: added.source.id, state };
      });

      ipcMain.handle(`habitat:remove-${ipcPrefix}-source`, (event, payload) => {
        const sourceId = typeof payload === "string" ? payload : payload && payload.sourceId;
        const removed = removeEntry(prefs[prefKey], sourceId);
        if (!removed.ok) {
          return { ok: false, reason: removed.reason, message: removed.message };
        }
        if (!payload || payload.uninstallHooks !== false) {
          uninstallHabitatHooks({
            providers: [provider],
            [planOptKey]: [{ filePath: targetPathOf(removed.removed), sourceId: removed.removed.id }],
          });
        }
        prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { [prefKey]: removed.entries } });
        lastDiagnostics = computeHabitatDiagnostics(runtime, { inspectLiveProcesses: false, prefs });
        const state = getPanelState();
        pushPanelState(state);
        return { ok: true, state };
      });

      ipcMain.handle(`habitat:rename-${ipcPrefix}-source`, (event, payload) => {
        const renamed = renameEntry(
          prefs[prefKey],
          payload && payload.sourceId,
          payload && payload.label
        );
        if (!renamed.ok) {
          return { ok: false, reason: renamed.reason, message: renamed.message };
        }
        prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { [prefKey]: renamed.entries } });
        lastDiagnostics = computeHabitatDiagnostics(runtime, { inspectLiveProcesses: false, prefs });
        const state = getPanelState();
        pushPanelState(state);
        return { ok: true, state };
      });
    }

    registerProviderSourceIpc({
      provider: "claude",
      ipcPrefix: "claude",
      prefKey: "claudeSources",
      dialogTitle: "Selecionar pasta de configuração do Claude Code",
      planOptKey: "claudeSettingsPaths",
      events: CLAUDE_EVENTS,
      listEffective: listEffectiveClaudeSources,
      addEntry: addClaudeSourceEntry,
      removeEntry: removeClaudeSourceEntry,
      renameEntry: renameClaudeSourceEntry,
      buildPreview: buildClaudeSyncPreview,
    });

    registerProviderSourceIpc({
      provider: "codex",
      ipcPrefix: "codex",
      prefKey: "codexSources",
      dialogTitle: "Selecionar pasta CODEX_HOME do Codex",
      planOptKey: "codexHooksPaths",
      events: CODEX_EVENTS,
      listEffective: listEffectiveCodexSources,
      addEntry: addCodexSourceEntry,
      removeEntry: removeCodexSourceEntry,
      renameEntry: renameCodexSourceEntry,
      buildPreview: buildCodexSyncPreview,
    });

    registerProviderSourceIpc({
      provider: "antigravity",
      ipcPrefix: "antigravity",
      prefKey: "antigravitySources",
      dialogTitle: "Selecionar a raiz do perfil do Antigravity (GEMINI_HOME / --gemini-dir do T3)",
      planOptKey: "antigravityHooksPaths",
      events: ANTIGRAVITY_EVENTS,
      listEffective: listEffectiveAntigravitySources,
      addEntry: addAntigravitySourceEntry,
      removeEntry: removeAntigravitySourceEntry,
      renameEntry: renameAntigravitySourceEntry,
      buildPreview: buildAntigravitySyncPreview,
    });

    ipcMain.handle("habitat:request-hook-sync", async (event, opts) => {
      if (!opts || !opts.confirm) return { ok: false, error: "confirmation-required" };
      try {
        const claudeSrcs = listEffectiveClaudeSources(prefs.claudeSources);
        const codexSrcs = listEffectiveCodexSources(prefs.codexSources);
        const agySrcs = listEffectiveAntigravitySources(prefs.antigravitySources);
        const result = installHabitatHooks({
          confirm: true,
          claudeSettingsPaths: claudeSrcs.map((s) => ({
            filePath: s.settingsPath,
            sourceId: s.id,
            label: s.label,
            primary: s.primary,
            createMissing: !s.primary,
          })),
          codexHooksPaths: codexSrcs.map((s) => ({
            filePath: s.hooksPath || s.targetPath,
            sourceId: s.id,
            label: s.label,
            primary: s.primary,
            createMissing: !s.primary,
          })),
          antigravityHooksPaths: agySrcs.map((s) => ({
            filePath: s.hooksPath || s.targetPath,
            sourceId: s.id,
            label: s.label,
            primary: s.primary,
            createMissing: !s.primary,
          })),
        });
        lastDiagnostics = computeHabitatDiagnostics(runtime, { inspectLiveProcesses: false, prefs });
        const state = getPanelState();
        pushPanelState(state);
        return { ok: Boolean(result && result.ok), result, state };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    });

    ipcMain.handle("habitat:uninstall-hooks", async () => {
      try {
        const claudeSrcs = listEffectiveClaudeSources(prefs.claudeSources);
        const codexSrcs = listEffectiveCodexSources(prefs.codexSources);
        const agySrcs = listEffectiveAntigravitySources(prefs.antigravitySources);
        const result = uninstallHabitatHooks({
          claudeSettingsPaths: claudeSrcs.map((s) => ({
            filePath: s.settingsPath,
            sourceId: s.id,
            label: s.label,
          })),
          codexHooksPaths: codexSrcs.map((s) => ({
            filePath: s.hooksPath || s.targetPath,
            sourceId: s.id,
            label: s.label,
          })),
          antigravityHooksPaths: agySrcs.map((s) => ({
            filePath: s.hooksPath || s.targetPath,
            sourceId: s.id,
            label: s.label,
          })),
        });
        lastDiagnostics = computeHabitatDiagnostics(runtime, { inspectLiveProcesses: false, prefs });
        const state = getPanelState();
        pushPanelState(state);
        return { ok: Boolean(result && result.ok), result, state };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    });

    ipcMain.handle("habitat:close", () => {
      if (panelWin && !panelWin.isDestroyed()) {
        panelWin.close();
      }
      return { ok: true };
    });
  });

  app.on("second-instance", () => {
    if (renderWin && !renderWin.isDestroyed()) {
      if (renderWin.isMinimized()) renderWin.restore();
      renderWin.focus();
    }
  });

  app.on("before-quit", () => {
    if (stageLoop) {
      try { stageLoop.dispose(); } catch {}
    }
    if (hitActivationRuntime && hitActivationRuntime.controller && typeof hitActivationRuntime.controller.dispose === "function") {
      try { hitActivationRuntime.controller.dispose(); } catch {}
    }
    try {
      screen.removeListener("display-added", relayoutWindows);
      screen.removeListener("display-removed", relayoutWindows);
      screen.removeListener("display-metrics-changed", relayoutWindows);
    } catch {}
    if (fullscreenCheckInterval) clearInterval(fullscreenCheckInterval);
    try { cardManager.dispose(); } catch {}
    if (serverCtl && typeof serverCtl.cleanup === "function") {
      try { serverCtl.cleanup(); } catch {}
    }
    if (deviceRuntime) { try { deviceRuntime.dispose(); } catch {} }
    if (runtime && typeof runtime.dispose === "function") {
      try { runtime.dispose(); } catch {}
    }
  });

  function applyPrefsChanges() {
    demoSceneMachine.setReducedMotion(!!prefs.reducedMotion, Date.now());
    if (runtime && typeof runtime.setReducedMotion === "function") {
      runtime.setReducedMotion(!!prefs.reducedMotion, Date.now());
    }
    cardManager.setCardsEnabled(!!prefs.cardsEnabled);
    syncFullscreenWatcher();

    if (!renderWin || renderWin.isDestroyed() || !hitWin || hitWin.isDestroyed()) return;
    const alwaysOnTop = !!prefs.alwaysOnTop;
    renderWin.setAlwaysOnTop(alwaysOnTop);
    hitWin.setAlwaysOnTop(alwaysOnTop);

    const scale = prefs.scale || 1.5;
    relayoutWindows();

    if (prefs.clickThrough) {
      hitWin.setIgnoreMouseEvents(true);
      hitWin.hide();
    } else {
      hitWin.setIgnoreMouseEvents(false);
      if (!isFullscreenHidden) hitWin.showInactive();
    }

    if (stageLoop) stageLoop.wake();
    pushStageFrame({ force: true });
  }

  function updateTrayMenu() {
    if (!tray) return;
    const template = buildTrayTemplateModel({ prefs, demoMode }).map(item => {
      if (item.type === "separator") return { type: "separator" };
      return {
        label: item.label,
        click: () => {
          if (item.id === "open-panel") {
            togglePanel();
          } else if (item.id === "toggle-demo") {
            demoMode = !demoMode;
            pushStageFrame({ force: true });
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "demo-presets") {
            demoMode = true;
            const now = Date.now();
            demoSceneMachine.setAllProviders(resolveDemoPresetStates("111"), now);
            demoSceneMachine.tick(now);
            pushStageFrame({ force: true, now });
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "toggle-click-through") {
            prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { clickThrough: !prefs.clickThrough } });
            applyPrefsChanges();
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "toggle-always-on-top") {
            prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { alwaysOnTop: !prefs.alwaysOnTop } });
            applyPrefsChanges();
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "toggle-fullscreen-auto-hide") {
            prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { fullscreenAutoHide: !prefs.fullscreenAutoHide } });
            applyPrefsChanges();
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "toggle-reduced-motion") {
            prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { reducedMotion: !prefs.reducedMotion } });
            applyPrefsChanges();
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "select-scale") {
            // Ciclo 0,5x -> 1x -> 1,5x -> 2x -> 0,5x (P3.6).
            const ciclo = [0.5, 1, 1.5, 2];
            const nextScale = ciclo[(ciclo.indexOf(prefs.scale) + 1) % ciclo.length];
            prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { scale: nextScale } });
            applyPrefsChanges();
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "bring-to-primary") {
            const primaryDisplay = screen.getPrimaryDisplay();
            const workArea = primaryDisplay.workArea;
            const scale = prefs.scale || 1.5;
            const winWidth = Math.round(manifestData.canvas.width * scale);
            const winHeight = Math.round(manifestData.canvas.height * scale);
            const newX = workArea.x + workArea.width - winWidth - 30;
            const newY = workArea.y + workArea.height - winHeight - 30;
            if (renderWin && !renderWin.isDestroyed() && hitWin && !hitWin.isDestroyed()) {
              renderWin.setPosition(newX, newY);
              hitWin.setPosition(newX, newY);
            }
            prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { windowPosition: { x: newX, y: newY } } });
            pushPanelState();
          } else if (item.id === "toggle-open-at-login") {
            prefs = saveHabitatPrefs({ filePath: prefsPath, patch: { openAtLogin: !prefs.openAtLogin } });
            if (typeof app.setLoginItemSettings === "function") {
              app.setLoginItemSettings({ openAtLogin: !!prefs.openAtLogin });
            }
            updateTrayMenu();
            pushPanelState();
          } else if (item.id === "quit") {
            app.quit();
          }
        }
      };
    });
    tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  function togglePanel() {
    if (panelWin && !panelWin.isDestroyed()) {
      panelWin.focus();
      return;
    }
    const stageBounds = renderWin && !renderWin.isDestroyed() ? renderWin.getBounds() : { x: 100, y: 100, width: 320, height: 180 };
    const workArea = resolveTargetDisplayWorkArea({ bounds: stageBounds, ...getDisplaysSnapshot() });
    const panelBounds = computeSafePanelBounds({ stageBounds, panelWidth: 480, panelHeight: 640, workArea });

    panelWin = new BrowserWindow({
      width: panelBounds.width,
      height: panelBounds.height,
      x: panelBounds.x,
      y: panelBounds.y,
      backgroundColor: "#24232A",
      webPreferences: {
        preload: appPaths.panelPreload,
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    panelWin.on("closed", () => {
      panelWin = null;
    });
    panelWin.loadFile(appPaths.panelHtml);
  }
}

module.exports = {
  runHabitatAppMode,
  resolveHabitatAppPaths,
  buildHabitatServerContext,
  extractSceneSnapshot,
  isSceneIdle000,
  buildTrayTemplateModel,
  clampStageBoundsToWorkArea,
  resolveDemoPresetStates,
  computeHabitatDiagnostics,
  buildHabitatPanelState,
  createAdaptiveStageLoop
};
