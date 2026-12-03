"use strict";

// Registro e diagnóstico de fontes locais do Claude Code no Agent Habitat.
// Nunca abre credenciais (.credentials.json, tokens, keychain) nem expõe
// caminhos completos em visão geral, snapshots ou diagnóstico.

const {
  MAX_CLAUDE_CONFIG_DIRS,
  normalizeClaudeConfigDir,
  normalizeClaudeConfigDirLabel,
  normalizeClaudeConfigDirEntries,
  resolvePrimaryClaudeConfigDir,
  deriveClaudeProfileLabel,
} = require("../../hooks/claude-config-dirs");
const {
  resolveCanonicalClaudeConfigDir,
  computeClaudeSourceId,
} = require("../../hooks/claude-source-id");
const { createProviderSourcesManager } = require("./provider-sources");

const manager = createProviderSourcesManager({
  provider: "claude",
  displayName: "Claude",
  surface: "claude-cli",
  targetFileName: "settings.json",
  planListKey: "claudeTargets",
  planTargetKey: "claude",
  maxDirs: MAX_CLAUDE_CONFIG_DIRS,
  normalizeConfigDir: normalizeClaudeConfigDir,
  normalizeLabel: normalizeClaudeConfigDirLabel,
  normalizeEntries: normalizeClaudeConfigDirEntries,
  resolvePrimaryConfigDir: resolvePrimaryClaudeConfigDir,
  deriveProfileLabel: deriveClaudeProfileLabel,
  resolveCanonicalConfigDir: resolveCanonicalClaudeConfigDir,
  computeSourceId: computeClaudeSourceId,
});

module.exports = {
  listEffectiveClaudeSources: manager.listEffectiveSources,
  addClaudeSourceEntry: manager.addSourceEntry,
  removeClaudeSourceEntry: manager.removeSourceEntry,
  renameClaudeSourceEntry: manager.renameSourceEntry,
  buildClaudeSyncPreview: manager.buildSyncPreview,
  computeClaudeSourcesDiagnostics: manager.computeSourcesDiagnostics,
};
