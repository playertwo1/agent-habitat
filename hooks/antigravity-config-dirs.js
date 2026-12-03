"use strict";

// Normalização de raízes de perfil do Antigravity (GEMINI_HOME / --gemini-dir; fallback ~/.gemini).
// A raiz contém config/hooks.json. Sem fs, sem Electron, sem credenciais.

const { createProviderConfigDirHelpers } = require("./provider-config-dirs");

const ANTIGRAVITY_HOOKS_SUBDIR = "config";
const ANTIGRAVITY_HOOKS_FILE = "hooks.json";

const helpers = createProviderConfigDirHelpers({
  envVar: "GEMINI_HOME",
  defaultDirName: ".gemini",
  labelStripRegex: /^\.?(?:gemini|antigravity|agy|t3)[-_.\s]+(?=\S)/i,
});

module.exports = {
  ANTIGRAVITY_HOOKS_SUBDIR,
  ANTIGRAVITY_HOOKS_FILE,
  MAX_ANTIGRAVITY_HOMES: helpers.MAX_CONFIG_DIRS,
  normalizeAntigravityHomeDir: helpers.normalizeConfigDir,
  antigravityHomeDirKey: helpers.configDirKey,
  sameAntigravityHomeDir: helpers.sameConfigDir,
  normalizeAntigravityHomeLabel: helpers.normalizeLabel,
  normalizeAntigravityHomeEntries: helpers.normalizeEntries,
  defaultAntigravityHomeDir: helpers.defaultConfigDir,
  resolvePrimaryAntigravityHomeDir: helpers.resolvePrimaryConfigDir,
  deriveAntigravityProfileLabel: helpers.deriveProfileLabel,
};
