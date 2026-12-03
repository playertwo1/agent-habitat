"use strict";

// Registro e diagnóstico de fontes locais do Codex via CODEX_HOME no Agent Habitat.
// Nunca lê arquivos de credencial/token nem expõe caminhos completos no resumo.
// Apenas a superfície codex-cli tem suporte comprovado; App/Desktop e IDE ficam desabilitadas.

const {
  MAX_CODEX_HOMES,
  normalizeCodexHomeDir,
  normalizeCodexHomeLabel,
  normalizeCodexHomeEntries,
  resolvePrimaryCodexHomeDir,
  deriveCodexProfileLabel,
} = require("../../hooks/codex-config-dirs");
const {
  resolveCanonicalCodexHomeDir,
  computeCodexSourceId,
} = require("../../hooks/codex-source-id");
const { createProviderSourcesManager } = require("./provider-sources");

const CODEX_DISABLED_SURFACE_REASONS = Object.freeze({
  "codex-desktop": "Desabilitada: entrega de hooks por perfil não comprovada no app Desktop; não usamos varredura de transcrições como contorno.",
  "codex-ide": "Desabilitada: entrega de hooks por perfil não comprovada na extensão de IDE.",
});

const manager = createProviderSourcesManager({
  provider: "codex",
  displayName: "Codex",
  surface: "codex-cli",
  targetFileName: "hooks.json",
  planListKey: "codexTargets",
  planTargetKey: "codex",
  maxDirs: MAX_CODEX_HOMES,
  normalizeConfigDir: normalizeCodexHomeDir,
  normalizeLabel: normalizeCodexHomeLabel,
  normalizeEntries: normalizeCodexHomeEntries,
  resolvePrimaryConfigDir: resolvePrimaryCodexHomeDir,
  deriveProfileLabel: deriveCodexProfileLabel,
  resolveCanonicalConfigDir: resolveCanonicalCodexHomeDir,
  computeSourceId: computeCodexSourceId,
  enrichSourceDiagnostics: (base, { tPlan, lastEventAt }) => {
    const featureState = tPlan && tPlan.featureState ? tPlan.featureState : "uncertain";
    const trustState = tPlan && tPlan.trustState ? tPlan.trustState : "uncertain";
    const missingTrustEvents = tPlan && Array.isArray(tPlan.missingTrustEvents) ? [...tPlan.missingTrustEvents] : [];

    let deliveryStatus = base.deliveryStatus;
    if (base.hookStatus !== "invalid-json") {
      if (featureState === "disabled") {
        deliveryStatus = "hooks-disabled";
      } else if (base.hookStatus === "installed" && lastEventAt <= 0 && trustState === "needs-review") {
        deliveryStatus = "needs-review";
      }
    }

    return {
      ...base,
      hooksPath: undefined,
      featureState,
      trustState,
      missingTrustEvents,
      deliveryStatus,
    };
  },
});

function listEffectiveCodexSources(entries, options = {}) {
  return manager.listEffectiveSources(entries, options).map((s) => ({
    ...s,
    hooksPath: s.targetPath,
  }));
}

function buildCodexSurfacesDiagnostics({ surfaces = {}, codexSourcesDiag = [] } = {}) {
  const anyCliDetected = Boolean(surfaces.codexCli) || codexSourcesDiag.some((s) => s.dirExists);
  const anyCliInstalled = codexSourcesDiag.some((s) => s.hookStatus === "installed");
  return {
    codexCli: {
      surface: "codex-cli",
      label: "Codex CLI",
      supported: true,
      enabled: true,
      detected: anyCliDetected,
      installed: anyCliInstalled,
      reason: null,
    },
    codexDesktop: {
      surface: "codex-desktop",
      label: "Codex App (Desktop)",
      supported: false,
      enabled: false,
      detected: Boolean(surfaces.codexDesktop),
      installed: false,
      reason: CODEX_DISABLED_SURFACE_REASONS["codex-desktop"],
    },
    codexIde: {
      surface: "codex-ide",
      label: "Codex IDE",
      supported: false,
      enabled: false,
      detected: Boolean(surfaces.codexIde),
      installed: false,
      reason: CODEX_DISABLED_SURFACE_REASONS["codex-ide"],
    },
  };
}

module.exports = {
  CODEX_DISABLED_SURFACE_REASONS,
  listEffectiveCodexSources,
  addCodexSourceEntry: manager.addSourceEntry,
  removeCodexSourceEntry: manager.removeSourceEntry,
  renameCodexSourceEntry: manager.renameSourceEntry,
  buildCodexSyncPreview: manager.buildSyncPreview,
  computeCodexSourcesDiagnostics: manager.computeSourcesDiagnostics,
  buildCodexSurfacesDiagnostics,
};
