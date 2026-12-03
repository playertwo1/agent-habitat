"use strict";

// Identidade opaca e canônica de origens do Claude Code (sem Electron, sem ler credenciais).
// Reutiliza a normalização de hooks/claude-config-dirs.js e resolve aliases/junctions no FS.

const {
  normalizeClaudeConfigDir,
  claudeConfigDirKey,
  defaultClaudeConfigDir,
} = require("./claude-config-dirs");
const { createSourceIdentityResolver } = require("./profile-source-id");

const resolver = createSourceIdentityResolver({
  provider: "claude",
  envVar: "CLAUDE_CONFIG_DIR",
  normalizeConfigDir: normalizeClaudeConfigDir,
  configDirKey: claudeConfigDirKey,
  defaultConfigDir: defaultClaudeConfigDir,
});

module.exports = {
  resolveCanonicalClaudeConfigDir: resolver.resolveCanonicalConfigDir,
  computeClaudeSourceId: resolver.computeSourceId,
  resolveClaudeSourceIdentity: resolver.resolveSourceIdentity,
  sanitizeExplicitSourceId: resolver.sanitizeExplicitSourceId,
};
