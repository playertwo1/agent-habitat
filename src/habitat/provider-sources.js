"use strict";

// Base parametrizável de registro e diagnóstico de fontes locais por provedor.
// Nunca lê credenciais nem expõe caminhos completos em diagnóstico ou resumo.

const fs = require("fs");
const os = require("os");
const path = require("path");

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

function createProviderSourcesManager({
  provider,
  displayName,
  surface,
  surfaceForSource = null,
  targetFileName,
  planListKey,
  planTargetKey,
  maxDirs,
  normalizeConfigDir,
  normalizeLabel,
  normalizeEntries,
  resolvePrimaryConfigDir,
  deriveProfileLabel,
  resolveCanonicalConfigDir,
  computeSourceId,
  enrichSourceDiagnostics = null,
} = {}) {
  // Algumas fontes têm superfície por origem (Antigravity: raiz padrão x raiz de perfil do runtime ACP).
  function surfaceOf(primary) {
    return typeof surfaceForSource === "function" ? surfaceForSource(Boolean(primary)) : surface;
  }

  function defaultLabelFor(canonicalDir, isPrimary, opts) {
    const derived = deriveProfileLabel(canonicalDir, opts);
    if (isPrimary && derived === "default") return "Padrão";
    return derived || (isPrimary ? "Padrão" : "Perfil");
  }

  function listEffectiveSources(entries, options = {}) {
    const opts = defaultOptions(options);
    const pathApi = pathApiFor(opts.platform);

    const rawPrimary = normalizeConfigDir(options.primaryDir, opts) || resolvePrimaryConfigDir(opts);
    const canonicalPrimary = resolveCanonicalConfigDir(rawPrimary, opts) || rawPrimary;
    const primaryId = computeSourceId(canonicalPrimary, { ...opts, resolveRealpath: false });

    const normalizedEntries = normalizeEntries(entries, opts);
    const canonicalEntries = [];
    for (const entry of normalizedEntries) {
      const canonicalDir = resolveCanonicalConfigDir(entry.dir, opts);
      if (!canonicalDir) continue;
      const id = computeSourceId(canonicalDir, { ...opts, resolveRealpath: false });
      if (!id) continue;
      canonicalEntries.push({ id, dir: canonicalDir, label: entry.label });
    }

    const primaryEntry = canonicalEntries.find((entry) => entry.id === primaryId);
    const out = [
      {
        id: primaryId,
        provider,
        surface: surfaceOf(true),
        dir: canonicalPrimary,
        targetPath: pathApi.join(canonicalPrimary, targetFileName),
        settingsPath: pathApi.join(canonicalPrimary, targetFileName),
        label: (primaryEntry && primaryEntry.label) || defaultLabelFor(canonicalPrimary, true, opts),
        primary: true,
      },
    ];

    const seenIds = new Set([primaryId]);
    for (const entry of canonicalEntries) {
      if (seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      const targetFile = pathApi.join(entry.dir, targetFileName);
      out.push({
        id: entry.id,
        provider,
        surface: surfaceOf(false),
        dir: entry.dir,
        targetPath: targetFile,
        settingsPath: targetFile,
        label: entry.label || defaultLabelFor(entry.dir, false, opts),
        primary: false,
      });
    }

    return out;
  }

  function resolveSourceMatch(sources, sourceIdOrDir, opts) {
    if (typeof sourceIdOrDir !== "string" || !sourceIdOrDir.trim()) return null;
    const trimmed = sourceIdOrDir.trim();
    const byId = sources.find((s) => s.id === trimmed);
    if (byId) return byId;
    const canonical = resolveCanonicalConfigDir(trimmed, opts);
    if (!canonical) return null;
    const id = computeSourceId(canonical, { ...opts, resolveRealpath: false });
    return sources.find((s) => s.id === id) || null;
  }

  function addSourceEntry(entries, payload, options = {}) {
    if (!payload || typeof payload !== "object") {
      return { ok: false, reason: "invalid-payload", message: `Informe a pasta de configuração do ${displayName}.` };
    }
    const opts = defaultOptions(options);
    const canonicalDir = resolveCanonicalConfigDir(payload.dir, opts);
    if (!canonicalDir) {
      return { ok: false, reason: "invalid-path", message: "Informe um caminho absoluto válido para a pasta do perfil." };
    }

    const sourceId = computeSourceId(canonicalDir, { ...opts, resolveRealpath: false });
    const existingSources = listEffectiveSources(entries, opts);
    const duplicate = existingSources.find((s) => s.id === sourceId);
    if (duplicate) {
      return {
        ok: false,
        reason: duplicate.primary ? "alias-primary" : "alias-existing",
        message: `Essa pasta aponta para a mesma origem já cadastrada (${duplicate.label}).`,
        existingSource: { id: duplicate.id, label: duplicate.label, primary: duplicate.primary },
      };
    }

    const normalized = normalizeEntries(entries, opts);
    if (normalized.length >= maxDirs) {
      return {
        ok: false,
        reason: "limit-reached",
        message: `Limite de ${maxDirs} pastas do ${displayName} atingido.`,
      };
    }

    const label = normalizeLabel(payload.label);
    const nextEntries = [...normalized, { dir: canonicalDir, label }];
    const updatedSources = listEffectiveSources(nextEntries, opts);
    const added = updatedSources.find((s) => s.id === sourceId);

    return {
      ok: true,
      entries: nextEntries,
      source: added,
    };
  }

  function removeSourceEntry(entries, sourceIdOrDir, options = {}) {
    const opts = defaultOptions(options);
    const sources = listEffectiveSources(entries, opts);
    const target = resolveSourceMatch(sources, sourceIdOrDir, opts);
    if (!target) {
      return { ok: false, reason: "not-found", message: `Origem do ${displayName} não encontrada.` };
    }
    if (target.primary) {
      return { ok: false, reason: "primary", message: `A origem padrão do ${displayName} não pode ser removida.` };
    }

    const normalized = normalizeEntries(entries, opts);
    const nextEntries = normalized.filter((entry) => {
      const canonical = resolveCanonicalConfigDir(entry.dir, opts);
      const id = canonical ? computeSourceId(canonical, { ...opts, resolveRealpath: false }) : null;
      return id !== target.id;
    });

    return {
      ok: true,
      entries: nextEntries,
      removed: target,
    };
  }

  function renameSourceEntry(entries, sourceIdOrDir, label, options = {}) {
    if (typeof label !== "string") {
      return { ok: false, reason: "invalid-label", message: "Informe um apelido em texto." };
    }
    const opts = defaultOptions(options);
    const sources = listEffectiveSources(entries, opts);
    const target = resolveSourceMatch(sources, sourceIdOrDir, opts);
    if (!target) {
      return { ok: false, reason: "not-found", message: `Origem do ${displayName} não encontrada.` };
    }

    const cleanLabel = normalizeLabel(label);
    const normalized = normalizeEntries(entries, opts);
    const nextEntries = normalized.filter((entry) => {
      const canonical = resolveCanonicalConfigDir(entry.dir, opts);
      const id = canonical ? computeSourceId(canonical, { ...opts, resolveRealpath: false }) : null;
      return id !== target.id;
    });

    if (target.primary) {
      if (cleanLabel) {
        nextEntries.unshift({ dir: target.dir, label: cleanLabel });
      }
    } else {
      nextEntries.push({ dir: target.dir, label: cleanLabel });
    }

    const updated = listEffectiveSources(nextEntries.slice(0, maxDirs), opts);
    return {
      ok: true,
      entries: nextEntries.slice(0, maxDirs),
      source: updated.find((s) => s.id === target.id),
    };
  }

  function findPlanForSource(source, plan) {
    const targetPlans = Array.isArray(plan && plan[planListKey]) ? plan[planListKey] : [];
    return targetPlans.find((t) => t.sourceId === source.id)
      || (source.primary && plan && plan.targets ? plan.targets[planTargetKey] : null);
  }

  function buildSyncPreview(sources, plan, allEvents = []) {
    const list = Array.isArray(sources) ? sources : [];

    return list.map((source) => {
      const tPlan = findPlanForSource(source, plan);
      const missingEvents = tPlan && Array.isArray(tPlan.missingEvents) ? tPlan.missingEvents : [...allEvents];
      const invalidJson = Boolean(tPlan && tPlan.invalidJson);
      const outdated = Boolean(tPlan && tPlan.outdated);
      const exists = Boolean(tPlan && tPlan.exists);
      const foreignHooksPreserved = tPlan && Number.isFinite(tPlan.foreignHooksPreserved) ? tPlan.foreignHooksPreserved : 0;

      return {
        id: source.id,
        label: source.label,
        primary: Boolean(source.primary),
        targetFile: source.targetPath || source.settingsPath,
        exists,
        invalidJson,
        outdated,
        missingEvents,
        eventsToWrite: invalidJson ? [] : missingEvents,
        foreignHooksPreserved,
        alreadySynced: !invalidJson && !outdated && missingEvents.length === 0 && Boolean(tPlan && tPlan.hasMarker),
        ...(tPlan && tPlan.featureState ? { featureState: tPlan.featureState } : {}),
        ...(tPlan && tPlan.trustState ? { trustState: tPlan.trustState } : {}),
      };
    });
  }

  function computeSourcesDiagnostics({ sources = [], runtime = null, plan = null, fsApi = fs } = {}) {
    const snap = runtime && typeof runtime.getSnapshot === "function" ? runtime.getSnapshot() : null;
    const resident = snap && snap.aggregator && snap.aggregator.residents ? snap.aggregator.residents[provider] : null;
    const sessions = resident && Array.isArray(resident.sessions) ? resident.sessions : [];
    const observedSources = runtime && typeof runtime.getObservedSources === "function"
      ? runtime.getObservedSources(provider)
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

      const tPlan = findPlanForSource(source, plan);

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

      const base = {
        id: source.id,
        label: source.label,
        primary: Boolean(source.primary),
        surface: source.surface || surface,
        dirExists,
        hookStatus,
        deliveryStatus,
        activeSessionCount,
        totalSessionCount,
        lastEventAt,
      };

      return typeof enrichSourceDiagnostics === "function"
        ? enrichSourceDiagnostics(base, { source, tPlan, dirExists, lastEventAt })
        : base;
    });
  }

  return {
    listEffectiveSources,
    addSourceEntry,
    removeSourceEntry,
    renameSourceEntry,
    buildSyncPreview,
    computeSourcesDiagnostics,
  };
}

module.exports = {
  createProviderSourcesManager,
};
