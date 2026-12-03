"use strict";

// Helpers puros de normalização de diretórios de perfil por provedor (sem fs, sem Electron, sem segredos).

const os = require("os");
const path = require("path");

const DEFAULT_MAX_DIRS = 8;
const DEFAULT_MAX_DIR_LENGTH = 1024;
const DEFAULT_MAX_LABEL_LENGTH = 24;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function pathApiFor(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function currentPlatform(options) {
  return options && typeof options.platform === "string" ? options.platform : process.platform;
}

function createProviderConfigDirHelpers({
  envVar,
  defaultDirName,
  labelStripRegex,
  maxDirs = DEFAULT_MAX_DIRS,
  maxDirLength = DEFAULT_MAX_DIR_LENGTH,
  maxLabelLength = DEFAULT_MAX_LABEL_LENGTH,
} = {}) {
  function normalizeConfigDir(value, options = {}) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > maxDirLength || CONTROL_CHARS.test(trimmed)) return null;
    const pathApi = pathApiFor(currentPlatform(options));
    if (!pathApi.isAbsolute(trimmed)) return null;
    let normalized = pathApi.normalize(trimmed);
    const root = pathApi.parse(normalized).root;
    while (normalized.length > root.length && /[\\/]$/.test(normalized)) {
      normalized = normalized.slice(0, -1);
    }
    return normalized;
  }

  function configDirKey(dir, options = {}) {
    const normalized = normalizeConfigDir(dir, options);
    if (!normalized) return null;
    const platform = currentPlatform(options);
    return platform === "win32" || platform === "darwin" ? normalized.toLowerCase() : normalized;
  }

  function sameConfigDir(a, b, options = {}) {
    const left = configDirKey(a, options);
    return !!left && left === configDirKey(b, options);
  }

  function normalizeLabel(value) {
    if (typeof value !== "string") return "";
    const collapsed = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    return Array.from(collapsed).slice(0, maxLabelLength).join("").trim();
  }

  function normalizeEntries(value, options = {}) {
    if (!Array.isArray(value)) return [];
    const out = [];
    const seen = new Set();
    for (const raw of value) {
      const entry = typeof raw === "string" ? { dir: raw } : raw;
      if (!entry || typeof entry !== "object") continue;
      const dir = normalizeConfigDir(entry.dir, options);
      if (!dir) continue;
      const key = configDirKey(dir, options);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ dir, label: normalizeLabel(entry.label) });
      if (out.length >= maxDirs) break;
    }
    return out;
  }

  function defaultConfigDir(options = {}) {
    const homeDir = typeof options.homeDir === "string" && options.homeDir ? options.homeDir : os.homedir();
    return pathApiFor(currentPlatform(options)).join(homeDir, defaultDirName);
  }

  function resolvePrimaryConfigDir(options = {}) {
    const env = options.env || process.env;
    const rawEnv = env && typeof env[envVar] === "string" ? env[envVar].trim() : "";
    return normalizeConfigDir(rawEnv, options)
      || normalizeConfigDir(defaultConfigDir(options), options)
      || defaultConfigDir(options);
  }

  function deriveProfileLabel(dir, options = {}) {
    const normalized = normalizeConfigDir(dir, options);
    if (!normalized) return "";
    if (sameConfigDir(normalized, defaultConfigDir(options), options)) return "default";
    const base = pathApiFor(currentPlatform(options)).basename(normalized);
    const stripped = labelStripRegex ? base.replace(labelStripRegex, "").replace(/^\./, "") : base.replace(/^\./, "");
    return normalizeLabel(stripped || base) || "default";
  }

  return {
    MAX_CONFIG_DIRS: maxDirs,
    MAX_CONFIG_DIR_LENGTH: maxDirLength,
    MAX_CONFIG_DIR_LABEL_LENGTH: maxLabelLength,
    normalizeConfigDir,
    configDirKey,
    sameConfigDir,
    normalizeLabel,
    normalizeEntries,
    defaultConfigDir,
    resolvePrimaryConfigDir,
    deriveProfileLabel,
  };
}

module.exports = {
  createProviderConfigDirHelpers,
};
