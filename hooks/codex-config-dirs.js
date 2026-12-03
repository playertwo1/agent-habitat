"use strict";

// Normalização de pastas de perfil do Codex via CODEX_HOME (fallback ~/.codex).
// Sem fs, sem Electron, sem credenciais.

const { createProviderConfigDirHelpers } = require("./provider-config-dirs");

const helpers = createProviderConfigDirHelpers({
  envVar: "CODEX_HOME",
  defaultDirName: ".codex",
  labelStripRegex: /^\.?codex[-_.\s]+(?=\S)/i,
});

module.exports = {
  MAX_CODEX_HOMES: helpers.MAX_CONFIG_DIRS,
  MAX_CODEX_HOME_LENGTH: helpers.MAX_CONFIG_DIR_LENGTH,
  MAX_CODEX_HOME_LABEL_LENGTH: helpers.MAX_CONFIG_DIR_LABEL_LENGTH,
  normalizeCodexHomeDir: helpers.normalizeConfigDir,
  codexHomeDirKey: helpers.configDirKey,
  sameCodexHomeDir: helpers.sameConfigDir,
  normalizeCodexHomeLabel: helpers.normalizeLabel,
  normalizeCodexHomeEntries: helpers.normalizeEntries,
  defaultCodexHomeDir: helpers.defaultConfigDir,
  resolvePrimaryCodexHomeDir: helpers.resolvePrimaryConfigDir,
  deriveCodexProfileLabel: helpers.deriveProfileLabel,
};
