"use strict";

// Identidade opaca e canônica de origens do Claude Code (sem Electron, sem ler credenciais).
// Reutiliza a normalização de hooks/claude-config-dirs.js e resolve aliases/junctions no FS.

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  normalizeClaudeConfigDir,
  claudeConfigDirKey,
  defaultClaudeConfigDir,
} = require("./claude-config-dirs");

function pathApiFor(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function currentPlatform(options) {
  return options && typeof options.platform === "string" ? options.platform : process.platform;
}

function realpathDeepest(targetPath, options = {}) {
  const fsApi = options.fs || fs;
  const realpathFn = options.realpathSync
    || (fsApi && fsApi.realpathSync && (fsApi.realpathSync.native || fsApi.realpathSync));
  const existsFn = options.existsSync || (fsApi && fsApi.existsSync);
  if (typeof realpathFn !== "function") return targetPath;

  const platform = currentPlatform(options);
  const pathApi = pathApiFor(platform);
  const segments = [];
  let cursor = targetPath;

  while (cursor) {
    const canCheck = typeof existsFn === "function" ? existsFn(cursor) : true;
    if (canCheck) {
      try {
        const resolved = realpathFn(cursor);
        if (typeof resolved === "string" && resolved) {
          return segments.length ? pathApi.join(resolved, ...segments) : resolved;
        }
      } catch {}
    }
    const parent = pathApi.dirname(cursor);
    if (!parent || parent === cursor) break;
    segments.unshift(pathApi.basename(cursor));
    cursor = parent;
  }
  return targetPath;
}

function resolveCanonicalClaudeConfigDir(value, options = {}) {
  const normalized = normalizeClaudeConfigDir(value, options);
  if (!normalized) return null;
  if (options.resolveRealpath === false) return normalized;
  const resolved = realpathDeepest(normalized, options);
  return normalizeClaudeConfigDir(resolved, options) || normalized;
}

function computeClaudeSourceId(dir, options = {}) {
  const canonical = resolveCanonicalClaudeConfigDir(dir, options);
  if (!canonical) return null;
  const key = claudeConfigDirKey(canonical, options);
  if (!key) return null;
  const digest = crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 12);
  return `claude:${digest}`;
}

function sanitizeExplicitSourceId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 96) return null;
  return /^[a-z0-9][a-z0-9:_-]{0,95}$/i.test(trimmed) ? trimmed : null;
}

function resolveClaudeSourceIdentity(options = {}) {
  const env = options.env && typeof options.env === "object" ? options.env : process.env;
  const homeDir = typeof options.homeDir === "string" && options.homeDir ? options.homeDir : os.homedir();
  const baseOpts = { ...options, homeDir };

  const defaultRaw = defaultClaudeConfigDir(baseOpts);
  const defaultCanonical = resolveCanonicalClaudeConfigDir(defaultRaw, baseOpts) || defaultRaw;
  const defaultKey = claudeConfigDirKey(defaultCanonical, baseOpts);

  const hasExplicitConfigDir = typeof options.configDir === "string";
  const hasEnvConfigDir = !hasExplicitConfigDir
    && Object.prototype.hasOwnProperty.call(env, "CLAUDE_CONFIG_DIR")
    && env.CLAUDE_CONFIG_DIR !== undefined
    && env.CLAUDE_CONFIG_DIR !== null
    && String(env.CLAUDE_CONFIG_DIR).trim() !== "";

  if (hasExplicitConfigDir || hasEnvConfigDir) {
    const raw = hasExplicitConfigDir ? options.configDir : String(env.CLAUDE_CONFIG_DIR);
    const canonical = resolveCanonicalClaudeConfigDir(raw, baseOpts);
    if (!canonical) {
      return {
        sourceId: "claude:unidentified",
        sourceKind: "unidentified",
        canonicalDir: null,
        isDefault: false,
        identityConfirmed: false,
      };
    }
    const key = claudeConfigDirKey(canonical, baseOpts);
    const isDefault = Boolean(defaultKey && key === defaultKey);
    return {
      sourceId: computeClaudeSourceId(canonical, { ...baseOpts, resolveRealpath: false }),
      sourceKind: isDefault ? "default" : "custom",
      canonicalDir: canonical,
      isDefault,
      identityConfirmed: true,
    };
  }

  const explicitSourceId = sanitizeExplicitSourceId(options.explicitSourceId || env.AGENT_HABITAT_SOURCE_ID);
  if (explicitSourceId) {
    return {
      sourceId: explicitSourceId,
      sourceKind: explicitSourceId === "claude:unidentified" ? "unidentified" : "custom",
      canonicalDir: null,
      isDefault: false,
      identityConfirmed: explicitSourceId !== "claude:unidentified",
    };
  }

  return {
    sourceId: computeClaudeSourceId(defaultCanonical, { ...baseOpts, resolveRealpath: false }),
    sourceKind: "default",
    canonicalDir: defaultCanonical,
    isDefault: true,
    identityConfirmed: true,
  };
}

module.exports = {
  resolveCanonicalClaudeConfigDir,
  computeClaudeSourceId,
  resolveClaudeSourceIdentity,
  sanitizeExplicitSourceId,
};
