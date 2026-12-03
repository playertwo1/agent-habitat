"use strict";

// Identidade opaca e canônica de origens por diretório de configuração (sem Electron, sem credenciais).
// Resolve aliases/junctions no FS e gera sourceId "<provider>:<sha256[:12]>".

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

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

function sanitizeExplicitSourceId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 96) return null;
  return /^[a-z0-9][a-z0-9:_-]{0,95}$/i.test(trimmed) ? trimmed : null;
}

function createSourceIdentityResolver({
  provider,
  envVar,
  normalizeConfigDir,
  configDirKey,
  defaultConfigDir,
  fallbackRawFromOptions = null,
} = {}) {
  const unidentifiedId = `${provider}:unidentified`;

  function resolveCanonicalConfigDir(value, options = {}) {
    const normalized = normalizeConfigDir(value, options);
    if (!normalized) return null;
    if (options.resolveRealpath === false) return normalized;
    const resolved = realpathDeepest(normalized, options);
    return normalizeConfigDir(resolved, options) || normalized;
  }

  function computeSourceId(dir, options = {}) {
    const canonical = resolveCanonicalConfigDir(dir, options);
    if (!canonical) return null;
    const key = configDirKey(canonical, options);
    if (!key) return null;
    const digest = crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 12);
    return `${provider}:${digest}`;
  }

  function resolveSourceIdentity(options = {}) {
    const env = options.env && typeof options.env === "object" ? options.env : process.env;
    const homeDir = typeof options.homeDir === "string" && options.homeDir ? options.homeDir : os.homedir();
    const baseOpts = { ...options, homeDir };

    const defaultRaw = defaultConfigDir(baseOpts);
    const defaultCanonical = resolveCanonicalConfigDir(defaultRaw, baseOpts) || defaultRaw;
    const defaultKey = configDirKey(defaultCanonical, baseOpts);

    const hasExplicitConfigDir = typeof options.configDir === "string";
    const hasEnvConfigDir = !hasExplicitConfigDir
      && Object.prototype.hasOwnProperty.call(env, envVar)
      && env[envVar] !== undefined
      && env[envVar] !== null
      && String(env[envVar]).trim() !== "";

    const fallbackRaw = !hasExplicitConfigDir && !hasEnvConfigDir && typeof fallbackRawFromOptions === "function"
      ? fallbackRawFromOptions(options, baseOpts)
      : null;

    if (hasExplicitConfigDir || hasEnvConfigDir || fallbackRaw) {
      const raw = hasExplicitConfigDir
        ? options.configDir
        : (hasEnvConfigDir ? String(env[envVar]) : fallbackRaw);
      const canonical = resolveCanonicalConfigDir(raw, baseOpts);
      if (!canonical) {
        return {
          sourceId: unidentifiedId,
          sourceKind: "unidentified",
          canonicalDir: null,
          isDefault: false,
          identityConfirmed: false,
        };
      }
      const key = configDirKey(canonical, baseOpts);
      const isDefault = Boolean(defaultKey && key === defaultKey);
      return {
        sourceId: computeSourceId(canonical, { ...baseOpts, resolveRealpath: false }),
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
        sourceKind: explicitSourceId === unidentifiedId ? "unidentified" : "custom",
        canonicalDir: null,
        isDefault: false,
        identityConfirmed: explicitSourceId !== unidentifiedId,
      };
    }

    return {
      sourceId: computeSourceId(defaultCanonical, { ...baseOpts, resolveRealpath: false }),
      sourceKind: "default",
      canonicalDir: defaultCanonical,
      isDefault: true,
      identityConfirmed: true,
    };
  }

  return {
    resolveCanonicalConfigDir,
    computeSourceId,
    resolveSourceIdentity,
    sanitizeExplicitSourceId,
  };
}

module.exports = {
  realpathDeepest,
  sanitizeExplicitSourceId,
  createSourceIdentityResolver,
};
