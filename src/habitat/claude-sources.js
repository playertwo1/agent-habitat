"use strict";

// Registro e diagnóstico de fontes locais do Claude Code no Agent Habitat.
// Nunca abre credenciais (.credentials.json, tokens, keychain) nem expõe
// caminhos completos em visão geral, snapshots ou diagnóstico.

const fs = require("fs");
const os = require("os");
const path = require("path");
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

function pathApiFor(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function defaultOptions(options = {}) {
  return {
    platform: typeof options.platform === "string" ? options.platform : process.platform,
    homeDir: typeof options.homeDir === "string" && options.homeDir ? options.homeDir : os.homedir(),
    env: options.env || process.env,
    fs: options.fs || fs,
    realpathSync: options.realpathSync,
    existsSync: options.existsSync,
    resolveRealpath: options.resolveRealpath,
  };
}

function defaultLabelFor(canonicalDir, isPrimary, opts) {
  const derived = deriveClaudeProfileLabel(canonicalDir, opts);
  if (isPrimary && derived === "default") return "Padrão";
  return derived || (isPrimary ? "Padrão" : "Perfil");
}

function listEffectiveClaudeSources(entries, options = {}) {
  const opts = defaultOptions(options);
  const pathApi = pathApiFor(opts.platform);

  const rawPrimary = normalizeClaudeConfigDir(options.primaryDir, opts) || resolvePrimaryClaudeConfigDir(opts);
  const canonicalPrimary = resolveCanonicalClaudeConfigDir(rawPrimary, opts) || rawPrimary;
  const primaryId = computeClaudeSourceId(canonicalPrimary, { ...opts, resolveRealpath: false });

  const normalizedEntries = normalizeClaudeConfigDirEntries(entries, opts);
  const canonicalEntries = [];
  for (const entry of normalizedEntries) {
    const canonicalDir = resolveCanonicalClaudeConfigDir(entry.dir, opts);
    if (!canonicalDir) continue;
    const id = computeClaudeSourceId(canonicalDir, { ...opts, resolveRealpath: false });
    if (!id) continue;
    canonicalEntries.push({ id, dir: canonicalDir, label: entry.label });
  }

  const primaryEntry = canonicalEntries.find((entry) => entry.id === primaryId);
  const out = [
    {
      id: primaryId,
      provider: "claude",
      surface: "claude-cli",
      dir: canonicalPrimary,
      settingsPath: pathApi.join(canonicalPrimary, "settings.json"),
      label: (primaryEntry && primaryEntry.label) || defaultLabelFor(canonicalPrimary, true, opts),
      primary: true,
    },
  ];

  const seenIds = new Set([primaryId]);
  for (const entry of canonicalEntries) {
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    out.push({
      id: entry.id,
      provider: "claude",
      surface: "claude-cli",
      dir: entry.dir,
      settingsPath: pathApi.join(entry.dir, "settings.json"),
      label: entry.label || defaultLabelFor(entry.dir, false, opts),
      primary: false,
    });
  }

  return out;
}

function addClaudeSourceEntry(entries, payload, options = {}) {
  if (!payload || typeof payload !== "object") {
    return { ok: false, reason: "invalid-payload", message: "Informe a pasta de configuração do Claude." };
  }
  const opts = defaultOptions(options);
  const canonicalDir = resolveCanonicalClaudeConfigDir(payload.dir, opts);
  if (!canonicalDir) {
    return { ok: false, reason: "invalid-path", message: "Informe um caminho absoluto válido para a pasta do perfil." };
  }

  const sourceId = computeClaudeSourceId(canonicalDir, { ...opts, resolveRealpath: false });
  const existingSources = listEffectiveClaudeSources(entries, opts);
  const duplicate = existingSources.find((s) => s.id === sourceId);
  if (duplicate) {
    return {
      ok: false,
      reason: duplicate.primary ? "alias-primary" : "alias-existing",
      message: `Essa pasta aponta para a mesma origem já cadastrada (${duplicate.label}).`,
      existingSource: { id: duplicate.id, label: duplicate.label, primary: duplicate.primary },
    };
  }

  const normalized = normalizeClaudeConfigDirEntries(entries, opts);
  if (normalized.length >= MAX_CLAUDE_CONFIG_DIRS) {
    return {
      ok: false,
      reason: "limit-reached",
      message: `Limite de ${MAX_CLAUDE_CONFIG_DIRS} pastas do Claude atingido.`,
    };
  }

  const label = normalizeClaudeConfigDirLabel(payload.label);
  const nextEntries = [...normalized, { dir: canonicalDir, label }];
  const updatedSources = listEffectiveClaudeSources(nextEntries, opts);
  const added = updatedSources.find((s) => s.id === sourceId);

  return {
    ok: true,
    entries: nextEntries,
    source: added,
  };
}

function removeClaudeSourceEntry(entries, sourceIdOrDir, options = {}) {
  const opts = defaultOptions(options);
  const sources = listEffectiveClaudeSources(entries, opts);
  const target = resolveSourceMatch(sources, sourceIdOrDir, opts);
  if (!target) {
    return { ok: false, reason: "not-found", message: "Origem do Claude não encontrada." };
  }
  if (target.primary) {
    return { ok: false, reason: "primary", message: "A origem padrão do Claude não pode ser removida." };
  }

  const normalized = normalizeClaudeConfigDirEntries(entries, opts);
  const nextEntries = normalized.filter((entry) => {
    const canonical = resolveCanonicalClaudeConfigDir(entry.dir, opts);
    const id = canonical ? computeClaudeSourceId(canonical, { ...opts, resolveRealpath: false }) : null;
    return id !== target.id;
  });

  return {
    ok: true,
    entries: nextEntries,
    removed: target,
  };
}

function renameClaudeSourceEntry(entries, sourceIdOrDir, label, options = {}) {
  if (typeof label !== "string") {
    return { ok: false, reason: "invalid-label", message: "Informe um apelido em texto." };
  }
  const opts = defaultOptions(options);
  const sources = listEffectiveClaudeSources(entries, opts);
  const target = resolveSourceMatch(sources, sourceIdOrDir, opts);
  if (!target) {
    return { ok: false, reason: "not-found", message: "Origem do Claude não encontrada." };
  }

  const cleanLabel = normalizeClaudeConfigDirLabel(label);
  const normalized = normalizeClaudeConfigDirEntries(entries, opts);
  const nextEntries = normalized.filter((entry) => {
    const canonical = resolveCanonicalClaudeConfigDir(entry.dir, opts);
    const id = canonical ? computeClaudeSourceId(canonical, { ...opts, resolveRealpath: false }) : null;
    return id !== target.id;
  });

  if (target.primary) {
    if (cleanLabel) {
      nextEntries.unshift({ dir: target.dir, label: cleanLabel });
    }
  } else {
    nextEntries.push({ dir: target.dir, label: cleanLabel });
  }

  const updated = listEffectiveClaudeSources(nextEntries.slice(0, MAX_CLAUDE_CONFIG_DIRS), opts);
  return {
    ok: true,
    entries: nextEntries.slice(0, MAX_CLAUDE_CONFIG_DIRS),
    source: updated.find((s) => s.id === target.id),
  };
}

function resolveSourceMatch(sources, sourceIdOrDir, opts) {
  if (typeof sourceIdOrDir !== "string" || !sourceIdOrDir.trim()) return null;
  const trimmed = sourceIdOrDir.trim();
  const byId = sources.find((s) => s.id === trimmed);
  if (byId) return byId;
  const canonical = resolveCanonicalClaudeConfigDir(trimmed, opts);
  if (!canonical) return null;
  const id = computeClaudeSourceId(canonical, { ...opts, resolveRealpath: false });
  return sources.find((s) => s.id === id) || null;
}

function buildClaudeSyncPreview(sources, plan, allEvents = []) {
  const list = Array.isArray(sources) ? sources : [];
  const targetPlans = Array.isArray(plan && plan.claudeTargets) ? plan.claudeTargets : [];

  return list.map((source) => {
    const tPlan = targetPlans.find((t) => t.sourceId === source.id)
      || (source.primary && plan && plan.targets ? plan.targets.claude : null);
    const missingEvents = tPlan && Array.isArray(tPlan.missingEvents) ? tPlan.missingEvents : [...allEvents];
    const invalidJson = Boolean(tPlan && tPlan.invalidJson);
    const outdated = Boolean(tPlan && tPlan.outdated);
    const exists = Boolean(tPlan && tPlan.exists);
    const foreignHooksPreserved = tPlan && Number.isFinite(tPlan.foreignHooksPreserved) ? tPlan.foreignHooksPreserved : 0;

    return {
      id: source.id,
      label: source.label,
      primary: Boolean(source.primary),
      targetFile: source.settingsPath,
      exists,
      invalidJson,
      outdated,
      missingEvents,
      eventsToWrite: invalidJson ? [] : missingEvents,
      foreignHooksPreserved,
      alreadySynced: !invalidJson && !outdated && missingEvents.length === 0 && Boolean(tPlan && tPlan.hasMarker),
    };
  });
}

function computeClaudeSourcesDiagnostics({ sources = [], runtime = null, plan = null, fsApi = fs } = {}) {
  const targetPlans = Array.isArray(plan && plan.claudeTargets) ? plan.claudeTargets : [];
  const snap = runtime && typeof runtime.getSnapshot === "function" ? runtime.getSnapshot() : null;
  const claudeResident = snap && snap.aggregator && snap.aggregator.residents ? snap.aggregator.residents.claude : null;
  const sessions = claudeResident && Array.isArray(claudeResident.sessions) ? claudeResident.sessions : [];
  const observedSources = runtime && typeof runtime.getObservedSources === "function"
    ? runtime.getObservedSources("claude")
    : {};

  return sources.map((source) => {
    let dirExists = false;
    try {
      dirExists = typeof source.dir === "string" && source.dir && typeof fsApi.existsSync === "function"
        ? fsApi.existsSync(source.dir)
        : false;
    } catch {
      dirExists = false;
    }

    const tPlan = targetPlans.find((t) => t.sourceId === source.id)
      || (source.primary && plan && plan.targets ? plan.targets.claude : null);

    let hookStatus = "missing";
    if (tPlan) {
      if (tPlan.invalidJson) {
        hookStatus = "invalid-json";
      } else if (tPlan.outdated || (tPlan.hasMarker && Array.isArray(tPlan.missingEvents) && tPlan.missingEvents.length > 0)) {
        hookStatus = "outdated";
      } else if (tPlan.hasMarker && (!Array.isArray(tPlan.missingEvents) || tPlan.missingEvents.length === 0)) {
        hookStatus = "installed";
      }
    }

    const matchingSessions = sessions.filter((s) => s && s.sourceId === source.id);
    const activeSessionCount = matchingSessions.filter((s) =>
      ["busy", "waiting_input", "needs_approval"].includes(s.state) || (s.state === "error" && s.errorNeedsAction)
    ).length;
    const totalSessionCount = matchingSessions.length;

    const observed = observedSources[source.id] || null;
    const lastEventAt = Math.max(
      observed && Number.isFinite(observed.lastEventAt) ? observed.lastEventAt : 0,
      ...matchingSessions.map((s) => (Number.isFinite(s.lastEventAt) ? s.lastEventAt : 0))
    );

    let deliveryStatus = "no-events";
    if (hookStatus === "invalid-json") {
      deliveryStatus = "invalid-json";
    } else if (hookStatus === "outdated") {
      deliveryStatus = "outdated";
    } else if (hookStatus === "installed") {
      deliveryStatus = lastEventAt > 0 ? "receiving" : "no-events";
    } else if (dirExists) {
      deliveryStatus = "detected";
    }

    return {
      id: source.id,
      label: source.label,
      primary: Boolean(source.primary),
      surface: source.surface || "claude-cli",
      dirExists,
      hookStatus,
      deliveryStatus,
      activeSessionCount,
      totalSessionCount,
      lastEventAt,
    };
  });
}

module.exports = {
  listEffectiveClaudeSources,
  addClaudeSourceEntry,
  removeClaudeSourceEntry,
  renameClaudeSourceEntry,
  buildClaudeSyncPreview,
  computeClaudeSourcesDiagnostics,
};
