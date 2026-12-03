"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { writeJsonAtomic } = require("../../hooks/json-utils");
const { normalizeClaudeConfigDir, claudeConfigDirKey } = require("../../hooks/claude-config-dirs");
const { resolveCanonicalClaudeConfigDir, computeClaudeSourceId } = require("../../hooks/claude-source-id");
const { normalizeCodexHomeDir, codexHomeDirKey } = require("../../hooks/codex-config-dirs");
const { resolveCanonicalCodexHomeDir, computeCodexSourceId } = require("../../hooks/codex-source-id");
const { normalizeAntigravityHomeDir, antigravityHomeDirKey, ANTIGRAVITY_HOOKS_SUBDIR, ANTIGRAVITY_HOOKS_FILE } = require("../../hooks/antigravity-config-dirs");
const { resolveCanonicalAntigravityHomeDir, computeAntigravitySourceId } = require("../../hooks/antigravity-source-id");
const { checkCodexHooksFeature, checkCodexHookTrustText } = require("../doctor-detectors/codex-features-check");

const AGENT_HABITAT_HOOK_MARKER = "agent-habitat-hook.js";
const ANTIGRAVITY_GROUP_ID = "agent-habitat";
// No app empacotado o node externo não lê dentro do app.asar; hooks/** vai para app.asar.unpacked (asarUnpack).
function resolveDefaultHookScriptPath(baseDir = __dirname) {
  return path.resolve(baseDir, "../../hooks/agent-habitat-hook.js").replace(/([\\/])app\.asar(?=[\\/])/, "$1app.asar.unpacked");
}
const DEFAULT_HOOK_SCRIPT_PATH = resolveDefaultHookScriptPath();

const CLAUDE_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
  "TeammateIdle",
  "Elicitation",
  "ElicitationResult",
];

const CODEX_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "SessionEnd",
];

const ANTIGRAVITY_EVENTS = [
  "PreInvocation",
  "PostToolUse",
  "PostInvocation",
  "Stop",
];

function defaultClaudeSettingsPath() {
  return path.join(os.homedir(), ".claude", "settings.json");
}

function defaultCodexHooksPath() {
  return path.join(os.homedir(), ".codex", "hooks.json");
}

function defaultAntigravityHooksPath() {
  return path.join(os.homedir(), ".gemini", "config", "hooks.json");
}

function quotePowerShellSingleArg(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function buildHabitatHookCommand({ nodeBin = "node", hookScriptPath, provider, eventName }) {
  const script = hookScriptPath || DEFAULT_HOOK_SCRIPT_PATH;
  const escapedScript = script.replace(/\\/g, "/");
  return `${nodeBin} "${escapedScript}" ${provider} ${eventName}`;
}

function buildCodexWindowsHookCommand({ nodeBin = "node", hookScriptPath, eventName }) {
  const script = hookScriptPath || DEFAULT_HOOK_SCRIPT_PATH;
  return `& ${quotePowerShellSingleArg(nodeBin)} ${quotePowerShellSingleArg(script)} codex ${eventName}`;
}

function hookTimeoutFor(provider, eventName) {
  if (provider === "codex" && eventName === "SessionEnd") return 3;
  return 10;
}

function hasAgentHabitatMarker(entry) {
  if (!entry) return false;
  if (typeof entry === "string" && entry.includes(AGENT_HABITAT_HOOK_MARKER)) return true;
  if (Array.isArray(entry)) {
    return entry.some((item) => hasAgentHabitatMarker(item));
  }
  if (typeof entry === "object" && entry !== null) {
    if (typeof entry.command === "string" && entry.command.includes(AGENT_HABITAT_HOOK_MARKER)) {
      return true;
    }
    if (Array.isArray(entry.hooks)) {
      return entry.hooks.some((h) => hasAgentHabitatMarker(h));
    }
    for (const val of Object.values(entry)) {
      if (hasAgentHabitatMarker(val)) return true;
    }
  }
  return false;
}


// Remove só as entradas do Habitat. Um grupo misto (com hooks do Habitat e de
// terceiros na mesma lista `hooks`) mantém os de terceiros; só some o grupo
// que ficar sem nenhum hook.
function stripHabitatEntries(list) {
  const out = [];
  for (const item of list) {
    if (!hasAgentHabitatMarker(item)) { out.push(item); continue; }
    if (item && typeof item === "object" && !Array.isArray(item) && Array.isArray(item.hooks)) {
      const inner = item.hooks.filter((h) => !hasAgentHabitatMarker(h));
      if (inner.length > 0) out.push({ ...item, hooks: inner });
    }
  }
  return out;
}
function normalizeTargetFilePath(rawPath, spec, options = {}) {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  // eslint-disable-next-line no-control-regex
  if (!trimmed || trimmed.length > 1024 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const platform = options.platform || process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  if (!pathApi.isAbsolute(trimmed)) return null;
  let dir = pathApi.dirname(trimmed);
  const base = pathApi.basename(trimmed);
  if (!base) return null;
  // Antigravity: o destino é <raiz>/config/hooks.json; a identidade da origem é a raiz, não a pasta config.
  const subdir = spec.targetSubdir || "";
  if (subdir) {
    if (pathApi.basename(dir).toLowerCase() !== subdir) return null;
    dir = pathApi.dirname(dir);
  }
  const canonicalDir = spec.resolveCanonicalDir(dir, options) || spec.normalizeDir(dir, options);
  if (!canonicalDir) return null;
  const canonicalPath = subdir ? pathApi.join(canonicalDir, subdir, base) : pathApi.join(canonicalDir, base);
  const dirKey = spec.dirKey(canonicalDir, options) || canonicalDir;
  const relKey = subdir ? `${subdir}/${base}` : base;
  const key = platform === "win32" || platform === "darwin" ? `${dirKey}/${relKey.toLowerCase()}` : `${dirKey}/${relKey}`;
  const sourceId = spec.computeSourceId(canonicalDir, { ...options, resolveRealpath: false });
  return { filePath: canonicalPath, canonicalDir, key, sourceId };
}

function resolveProviderTargetList(rawEntries, spec, options = {}) {
  const out = [];
  const seenKeys = new Set();
  for (const entry of rawEntries) {
    const rawFile = entry && (entry.filePath || entry.path || entry.settingsPath || entry.hooksPath);
    const resolved = normalizeTargetFilePath(rawFile, spec, options);
    if (!resolved) {
      out.push({
        provider: spec.provider,
        filePath: typeof rawFile === "string" ? rawFile : "",
        events: spec.events,
        invalidPath: true,
        sourceId: (entry && entry.sourceId) || null,
        label: (entry && entry.label) || "",
        primary: Boolean(entry && entry.primary),
      });
      continue;
    }
    if (seenKeys.has(resolved.key)) continue;
    seenKeys.add(resolved.key);
    out.push({
      provider: spec.provider,
      filePath: resolved.filePath,
      events: spec.events,
      invalidPath: false,
      sourceId: (entry && entry.sourceId) || resolved.sourceId,
      label: (entry && entry.label) || "",
      primary: Boolean(entry && entry.primary),
      createMissing: Boolean(entry && entry.createMissing),
    });
  }
  return out;
}

const CLAUDE_TARGET_SPEC = {
  provider: "claude",
  events: CLAUDE_EVENTS,
  normalizeDir: normalizeClaudeConfigDir,
  dirKey: claudeConfigDirKey,
  resolveCanonicalDir: resolveCanonicalClaudeConfigDir,
  computeSourceId: computeClaudeSourceId,
};

const CODEX_TARGET_SPEC = {
  provider: "codex",
  events: CODEX_EVENTS,
  normalizeDir: normalizeCodexHomeDir,
  dirKey: codexHomeDirKey,
  resolveCanonicalDir: resolveCanonicalCodexHomeDir,
  computeSourceId: computeCodexSourceId,
};

const ANTIGRAVITY_TARGET_SPEC = {
  provider: "antigravity",
  events: ANTIGRAVITY_EVENTS,
  targetSubdir: ANTIGRAVITY_HOOKS_SUBDIR,
  normalizeDir: normalizeAntigravityHomeDir,
  dirKey: antigravityHomeDirKey,
  resolveCanonicalDir: resolveCanonicalAntigravityHomeDir,
  computeSourceId: computeAntigravitySourceId,
};

function resolveClaudeTargetList(options = {}) {
  const platform = options.platform || process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  let rawEntries = null;

  if (Array.isArray(options.claudeSettingsPaths) && options.claudeSettingsPaths.length > 0) {
    rawEntries = options.claudeSettingsPaths.map((item) =>
      typeof item === "string" ? { filePath: item } : item
    );
  } else if (Array.isArray(options.claudeConfigDirs) && options.claudeConfigDirs.length > 0) {
    rawEntries = options.claudeConfigDirs.map((item) => {
      if (typeof item === "string") {
        const dir = normalizeClaudeConfigDir(item, options);
        return { filePath: dir ? pathApi.join(dir, "settings.json") : item };
      }
      const dir = item && typeof item.dir === "string" ? normalizeClaudeConfigDir(item.dir, options) : null;
      return {
        filePath: dir ? pathApi.join(dir, "settings.json") : (item && item.dir),
        label: item && item.label,
        sourceId: item && item.id,
        createMissing: item && item.createMissing,
      };
    });
  } else {
    rawEntries = [{ filePath: options.claudeSettingsPath || defaultClaudeSettingsPath(), primary: true }];
  }

  return resolveProviderTargetList(rawEntries, CLAUDE_TARGET_SPEC, options);
}

function resolveCodexTargetList(options = {}) {
  const platform = options.platform || process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  let rawEntries = null;

  if (Array.isArray(options.codexHooksPaths) && options.codexHooksPaths.length > 0) {
    rawEntries = options.codexHooksPaths.map((item) =>
      typeof item === "string" ? { filePath: item } : item
    );
  } else if (Array.isArray(options.codexHomes) && options.codexHomes.length > 0) {
    rawEntries = options.codexHomes.map((item) => {
      if (typeof item === "string") {
        const dir = normalizeCodexHomeDir(item, options);
        return { filePath: dir ? pathApi.join(dir, "hooks.json") : item };
      }
      const dir = item && typeof item.dir === "string" ? normalizeCodexHomeDir(item.dir, options) : null;
      return {
        filePath: dir ? pathApi.join(dir, "hooks.json") : (item && item.dir),
        label: item && item.label,
        sourceId: item && item.id,
        createMissing: item && item.createMissing,
      };
    });
  } else {
    rawEntries = [{ filePath: options.codexHooksPath || defaultCodexHooksPath(), primary: true }];
  }

  return resolveProviderTargetList(rawEntries, CODEX_TARGET_SPEC, options);
}

// Antigravity: <GEMINI_HOME>/config/hooks.json por perfil (padrão ~/.gemini). Um caminho antigo único
// (antigravityHooksPath, usado em testes) continua valendo sem normalização nem identidade de origem.
function resolveAntigravityTargetList(options = {}) {
  const platform = options.platform || process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  let rawEntries = null;

  if (Array.isArray(options.antigravityHooksPaths) && options.antigravityHooksPaths.length > 0) {
    rawEntries = options.antigravityHooksPaths.map((item) =>
      typeof item === "string" ? { filePath: item } : item
    );
  } else if (Array.isArray(options.antigravityHomes) && options.antigravityHomes.length > 0) {
    rawEntries = options.antigravityHomes.map((item) => {
      if (typeof item === "string") {
        const dir = normalizeAntigravityHomeDir(item, options);
        return { filePath: dir ? pathApi.join(dir, ANTIGRAVITY_HOOKS_SUBDIR, ANTIGRAVITY_HOOKS_FILE) : item };
      }
      const dir = item && typeof item.dir === "string" ? normalizeAntigravityHomeDir(item.dir, options) : null;
      return {
        filePath: dir ? pathApi.join(dir, ANTIGRAVITY_HOOKS_SUBDIR, ANTIGRAVITY_HOOKS_FILE) : (item && item.dir),
        label: item && item.label,
        sourceId: item && item.id,
        createMissing: item && item.createMissing,
      };
    });
  } else if (typeof options.antigravityHooksPath === "string" && options.antigravityHooksPath) {
    return [{
      provider: "antigravity",
      filePath: options.antigravityHooksPath,
      events: ANTIGRAVITY_EVENTS,
      invalidPath: false,
      sourceId: null,
      label: "",
      primary: true,
    }];
  } else {
    rawEntries = [{ filePath: defaultAntigravityHooksPath(), primary: true }];
  }

  return resolveProviderTargetList(rawEntries, ANTIGRAVITY_TARGET_SPEC, options);
}

function commandMatchesExpected(entry, expectedCommand, expectedCommandWindows = null) {
  if (!entry) return false;
  const expectedNorm = expectedCommand.replace(/\\/g, "/");
  const checkCmd = (cmd) => typeof cmd === "string" && cmd.replace(/\\/g, "/") === expectedNorm;
  const checkWin = (cmdWin) => !expectedCommandWindows || (typeof cmdWin === "string" && cmdWin === expectedCommandWindows);
  if (typeof entry === "string") return !expectedCommandWindows && checkCmd(entry);
  if (Array.isArray(entry)) return entry.some((item) => commandMatchesExpected(item, expectedCommand, expectedCommandWindows));
  if (typeof entry === "object" && entry !== null) {
    if (typeof entry.command === "string" && checkCmd(entry.command) && checkWin(entry.commandWindows)) return true;
    if (Array.isArray(entry.hooks)) return entry.hooks.some((h) => commandMatchesExpected(h, expectedCommand, expectedCommandWindows));
  }
  return false;
}

function inspectCodexConfigCompliance(hooksFilePath, settingsData, hasMarker, options = {}) {
  const platform = options.platform || process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const configPath = pathApi.join(pathApi.dirname(hooksFilePath), "config.toml");

  const feature = checkCodexHooksFeature(configPath);
  const featureState = feature && feature.value ? feature.value : "uncertain";

  let trustState = "uncertain";
  let missingTrustEvents = [];
  if (hasMarker && settingsData && typeof settingsData === "object") {
    let configText = "";
    try {
      if (fs.existsSync(configPath)) {
        configText = fs.readFileSync(configPath, "utf-8");
      }
    } catch {}
    const trust = checkCodexHookTrustText(configText, settingsData, hooksFilePath, {
      marker: AGENT_HABITAT_HOOK_MARKER,
      platform,
    });
    if (trust && trust.value) {
      trustState = trust.value;
    }
    if (trust && Array.isArray(trust.missingEvents)) {
      missingTrustEvents = [...new Set(trust.missingEvents)];
    }
  }

  return { featureState, trustState, missingTrustEvents };
}

function planHabitatHookSync(options = {}) {
  const nodeBin = options.nodeBin || "node";
  const hookScriptPath = options.hookScriptPath || DEFAULT_HOOK_SCRIPT_PATH;
  const platform = options.platform || process.platform;

  const claudeTargets = resolveClaudeTargetList(options);
  const codexTargets = resolveCodexTargetList(options);
  const antigravityTargets = resolveAntigravityTargetList(options);

  function planForFile(filePath, events, providerName, meta = {}) {
    if (meta.invalidPath) {
      return {
        path: filePath,
        sourceId: meta.sourceId || null,
        label: meta.label || "",
        exists: false,
        invalidJson: false,
        invalidPath: true,
        missingEvents: [...events],
        outdated: false,
        hasMarker: false,
        foreignHooksPreserved: 0,
      };
    }

    let existingData = {};
    let fileExists = false;
    let invalidJson = false;
    try {
      if (fs.existsSync(filePath)) {
        fileExists = true;
        const content = fs.readFileSync(filePath, "utf-8");
        try {
          existingData = JSON.parse(content);
        } catch {
          invalidJson = true;
        }
      }
    } catch {}

    const missingEvents = [];
    let hasMarkerAnywhere = false;
    let hasOutdatedCommand = false;
    let foreignHooksPreserved = 0;

    if (!invalidJson) {
      if (providerName === "antigravity") {
        const agyObj = existingData[ANTIGRAVITY_GROUP_ID] && typeof existingData[ANTIGRAVITY_GROUP_ID] === "object" ? existingData[ANTIGRAVITY_GROUP_ID] : {};
        if (hasAgentHabitatMarker(agyObj)) {
          hasMarkerAnywhere = true;
        }
        for (const ev of events) {
          if (!agyObj[ev] || !hasAgentHabitatMarker(agyObj[ev])) {
            missingEvents.push(ev);
          }
        }
        for (const [k, v] of Object.entries(existingData)) {
          if (k !== ANTIGRAVITY_GROUP_ID) {
            foreignHooksPreserved++;
          }
        }
        if (existingData[ANTIGRAVITY_GROUP_ID]) {
          for (const [k, v] of Object.entries(existingData[ANTIGRAVITY_GROUP_ID])) {
            if (!hasAgentHabitatMarker(v)) foreignHooksPreserved++;
          }
        }
      } else {
        const hooksObj = existingData.hooks && typeof existingData.hooks === "object" ? existingData.hooks : {};
        for (const ev of events) {
          const currentEntry = hooksObj[ev];
          if (hasAgentHabitatMarker(currentEntry)) {
            hasMarkerAnywhere = true;
            const expectedCmd = buildHabitatHookCommand({ nodeBin, hookScriptPath, provider: providerName, eventName: ev });
            const expectedWinCmd = providerName === "codex" && platform === "win32"
              ? buildCodexWindowsHookCommand({ nodeBin, hookScriptPath, eventName: ev })
              : null;
            if (!commandMatchesExpected(currentEntry, expectedCmd, expectedWinCmd)) {
              hasOutdatedCommand = true;
            }
          } else {
            missingEvents.push(ev);
          }
          if (currentEntry) {
            if (Array.isArray(currentEntry)) {
              if (currentEntry.some((item) => !hasAgentHabitatMarker(item))) foreignHooksPreserved++;
            } else if (typeof currentEntry === "object") {
              if (!hasAgentHabitatMarker(currentEntry)) foreignHooksPreserved++;
            } else if (typeof currentEntry === "string" && !currentEntry.includes(AGENT_HABITAT_HOOK_MARKER)) {
              foreignHooksPreserved++;
            }
          }
        }
      }
    } else {
      for (const ev of events) {
        missingEvents.push(ev);
      }
    }

    const codexCompliance = providerName === "codex"
      ? inspectCodexConfigCompliance(filePath, invalidJson ? null : existingData, hasMarkerAnywhere, { platform })
      : null;

    return {
      path: filePath,
      ...(meta.sourceId ? { sourceId: meta.sourceId } : {}),
      ...(meta.label ? { label: meta.label } : {}),
      exists: fileExists,
      invalidJson,
      missingEvents,
      outdated: Boolean(hasMarkerAnywhere && (hasOutdatedCommand || missingEvents.length > 0)),
      hasMarker: hasMarkerAnywhere,
      foreignHooksPreserved,
      ...(codexCompliance || {}),
    };
  }

  const claudePlans = claudeTargets.map((t) => planForFile(t.filePath, CLAUDE_EVENTS, "claude", t));
  const claudePlan = claudePlans[0];
  const codexPlans = codexTargets.map((t) => planForFile(t.filePath, CODEX_EVENTS, "codex", t));
  const codexPlan = codexPlans[0];
  const antigravityPlans = antigravityTargets.map((t) => planForFile(t.filePath, ANTIGRAVITY_EVENTS, "antigravity", t));
  const antigravityPlan = antigravityPlans[0];

  const claudeAdditions = claudePlans.reduce((sum, p) => sum + p.missingEvents.length, 0);
  const codexAdditions = codexPlans.reduce((sum, p) => sum + p.missingEvents.length, 0);
  const totalAdditions =
    claudeAdditions +
    codexAdditions +
    antigravityPlans.reduce((sum, p) => sum + p.missingEvents.length, 0);

  return {
    targets: {
      claude: claudePlan,
      codex: codexPlan,
      antigravity: antigravityPlan,
    },
    claudeTargets: claudePlans,
    codexTargets: codexPlans,
    antigravityTargets: antigravityPlans,
    totalAdditions,
  };
}

function mutateHooksData(existingData, events, provider, options) {
  const nodeBin = options.nodeBin || "node";
  const hookScriptPath = options.hookScriptPath || DEFAULT_HOOK_SCRIPT_PATH;
  const platform = options.platform || process.platform;

  if (provider === "antigravity") {
    if (!existingData[ANTIGRAVITY_GROUP_ID] || typeof existingData[ANTIGRAVITY_GROUP_ID] !== "object") {
      existingData[ANTIGRAVITY_GROUP_ID] = {};
    }
    const group = existingData[ANTIGRAVITY_GROUP_ID];
    for (const ev of events) {
      const command = buildHabitatHookCommand({ nodeBin, hookScriptPath, provider, eventName: ev });
      const hookEntry = { type: "command", command, timeout: 10 };
      if (ev === "PostToolUse") {
        // preserve foreign hooks inside PostToolUse array if any
        const currentList = Array.isArray(group[ev]) ? stripHabitatEntries(group[ev]) : [];
        currentList.push({ matcher: "*", hooks: [hookEntry] });
        group[ev] = currentList;
      } else {
        const currentList = Array.isArray(group[ev]) ? stripHabitatEntries(group[ev]) : (group[ev] && !hasAgentHabitatMarker(group[ev]) ? [group[ev]] : []);
        currentList.push(hookEntry);
        group[ev] = currentList;
      }
    }
    return existingData;
  }

  if (!existingData.hooks || typeof existingData.hooks !== "object") {
    existingData.hooks = {};
  }

  for (const ev of events) {
    const command = buildHabitatHookCommand({ nodeBin, hookScriptPath, provider, eventName: ev });
    const current = existingData.hooks[ev];

    const innerHook = {
      type: "command",
      command,
      ...(provider === "codex" && platform === "win32"
        ? { commandWindows: buildCodexWindowsHookCommand({ nodeBin, hookScriptPath, eventName: ev }) }
        : {}),
      timeout: hookTimeoutFor(provider, ev),
    };
    const ourGroup = {
      hooks: [innerHook],
    };

    if (!current) {
      existingData.hooks[ev] = [ourGroup];
    } else if (Array.isArray(current)) {
      const filtered = stripHabitatEntries(current);
      filtered.push(ourGroup);
      existingData.hooks[ev] = filtered;
    } else {
      const filtered = !hasAgentHabitatMarker(current) ? [current] : [];
      filtered.push(ourGroup);
      existingData.hooks[ev] = filtered;
    }
  }

  return existingData;
}

function installHabitatHooks(options = {}) {
  if (options.confirm !== true) {
    return { ok: false, reason: "confirmation-required", installedCount: 0, skippedInvalid: 0, backupsCreated: 0, errors: [] };
  }

  const nodeBin = options.nodeBin || "node";
  const hookScriptPath = options.hookScriptPath || DEFAULT_HOOK_SCRIPT_PATH;
  const platform = options.platform || process.platform;
  const providerFilter = Array.isArray(options.providers) ? new Set(options.providers) : null;

  const paths = [
    ...resolveClaudeTargetList(options),
    ...resolveCodexTargetList(options),
    ...resolveAntigravityTargetList(options),
  ].filter((t) => !providerFilter || providerFilter.has(t.provider));

  let installedCount = 0;
  let skippedInvalid = 0;
  let backupsCreated = 0;
  const errors = [];
  const warnings = [];
  const claudeResults = [];
  const codexResults = [];
  const antigravityResults = [];
  const pushProviderResult = (provider, entry) => {
    if (provider === "claude") claudeResults.push(entry);
    else if (provider === "codex") codexResults.push(entry);
    else if (provider === "antigravity") antigravityResults.push(entry);
  };

  for (const target of paths) {
    if (target.invalidPath) {
      skippedInvalid++;
      const errEntry = { provider: target.provider, ...(target.sourceId ? { sourceId: target.sourceId } : {}), error: "invalid-path", message: "Caminho inválido" };
      errors.push(errEntry);
      pushProviderResult(target.provider, { ...errEntry, status: "error" });
      continue;
    }

    const dir = path.dirname(target.filePath);
    const fileExists = fs.existsSync(target.filePath);
    const allowCreateMissing = options.createMissing === true || target.createMissing === true;

    if (!fileExists && !allowCreateMissing && !fs.existsSync(dir)) {
      pushProviderResult(target.provider, { sourceId: target.sourceId || null, path: target.filePath, status: "skipped-missing-dir" });
      continue;
    }

    let existingData = {};
    let rawContent = "";
    if (fileExists) {
      try {
        rawContent = fs.readFileSync(target.filePath, "utf-8");
        existingData = JSON.parse(rawContent);
      } catch (err) {
        skippedInvalid++;
        const errEntry = { provider: target.provider, ...(target.sourceId ? { sourceId: target.sourceId } : {}), error: "invalid-json", message: err.message };
        errors.push(errEntry);
        pushProviderResult(target.provider, { ...errEntry, path: target.filePath, status: "error" });
        continue;
      }
    }

    if (!existingData || typeof existingData !== "object" || Array.isArray(existingData)) {
      skippedInvalid++;
      const errEntry = { provider: target.provider, ...(target.sourceId ? { sourceId: target.sourceId } : {}), error: "invalid-json", message: "JSON root must be an object" };
      errors.push(errEntry);
      pushProviderResult(target.provider, { ...errEntry, path: target.filePath, status: "error" });
      continue;
    }

    const mutated = mutateHooksData(JSON.parse(JSON.stringify(existingData)), target.events, target.provider, { nodeBin, hookScriptPath, platform });
    const currentSerialized = JSON.stringify(existingData, null, 2);
    const newSerialized = JSON.stringify(mutated, null, 2);

    const codexCompliance = target.provider === "codex"
      ? inspectCodexConfigCompliance(target.filePath, mutated, true, { platform })
      : null;
    if (codexCompliance && codexCompliance.featureState === "disabled") {
      warnings.push({
        provider: "codex",
        ...(target.sourceId ? { sourceId: target.sourceId } : {}),
        code: "hooks-disabled",
        message: "config.toml possui [features].hooks = false; hooks do Codex permanecem desabilitados pelo usuário.",
      });
    } else if (codexCompliance && codexCompliance.trustState === "needs-review") {
      warnings.push({
        provider: "codex",
        ...(target.sourceId ? { sourceId: target.sourceId } : {}),
        code: "needs-review",
        message: "Os hooks do Codex exigem revisão/aprovação (/hooks no Codex CLI) para disparar.",
      });
    }

    if (fileExists && currentSerialized === newSerialized) {
      // Idempotent: no real change, do not rewrite or create .bak
      pushProviderResult(target.provider, {
        sourceId: target.sourceId || null,
        path: target.filePath,
        status: "unchanged",
        ...(codexCompliance || {}),
      });
      continue;
    }

    if (fileExists) {
      try {
        const now = new Date();
        const stamp = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 17);
        const backupPath = `${target.filePath}.agent-habitat-${stamp}.bak`;
        fs.writeFileSync(backupPath, rawContent);
        backupsCreated++;
      } catch {}
    }

    writeJsonAtomic(target.filePath, mutated);
    installedCount++;
    pushProviderResult(target.provider, {
      sourceId: target.sourceId || null,
      path: target.filePath,
      status: "installed",
      ...(codexCompliance || {}),
    });
  }

  return { ok: errors.length === 0, installedCount, skippedInvalid, backupsCreated, errors, warnings, claudeResults, codexResults, antigravityResults };
}

const repairHabitatHooks = installHabitatHooks;

function uninstallHabitatHooks(options = {}) {
  const providerFilter = Array.isArray(options.providers) ? new Set(options.providers) : null;
  const paths = [
    ...resolveClaudeTargetList(options),
    ...resolveCodexTargetList(options),
    ...resolveAntigravityTargetList(options),
  ].filter((t) => !providerFilter || providerFilter.has(t.provider));

  let uninstalledCount = 0;
  let skippedInvalid = 0;
  let backupsCreated = 0;
  const errors = [];
  const claudeResults = [];
  const codexResults = [];
  const antigravityResults = [];
  const pushProviderResult = (provider, entry) => {
    if (provider === "claude") claudeResults.push(entry);
    else if (provider === "codex") codexResults.push(entry);
    else if (provider === "antigravity") antigravityResults.push(entry);
  };

  for (const target of paths) {
    if (target.invalidPath) {
      skippedInvalid++;
      const errEntry = { provider: target.provider, ...(target.sourceId ? { sourceId: target.sourceId } : {}), error: "invalid-path", message: "Caminho inválido" };
      errors.push(errEntry);
      pushProviderResult(target.provider, { ...errEntry, status: "error" });
      continue;
    }
    if (!fs.existsSync(target.filePath)) continue;

    let content = "";
    let data = {};
    try {
      content = fs.readFileSync(target.filePath, "utf-8");
      data = JSON.parse(content);
    } catch (err) {
      skippedInvalid++;
      const errEntry = { provider: target.provider, ...(target.sourceId ? { sourceId: target.sourceId } : {}), error: "invalid-json", message: err.message };
      errors.push(errEntry);
      pushProviderResult(target.provider, { ...errEntry, path: target.filePath, status: "error" });
      continue;
    }

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      skippedInvalid++;
      const errEntry = { provider: target.provider, ...(target.sourceId ? { sourceId: target.sourceId } : {}), error: "invalid-json", message: "JSON root must be an object" };
      errors.push(errEntry);
      pushProviderResult(target.provider, { ...errEntry, path: target.filePath, status: "error" });
      continue;
    }

    let changed = false;
    let backedUp = false;
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 17);

    function createBackupOnce() {
      if (!backedUp) {
        try {
          fs.writeFileSync(`${target.filePath}.agent-habitat-${stamp}.bak`, content);
          backupsCreated++;
          backedUp = true;
        } catch {}
      }
    }

    if (target.provider === "antigravity") {
      if (data[ANTIGRAVITY_GROUP_ID] && typeof data[ANTIGRAVITY_GROUP_ID] === "object") {
        const agyObj = data[ANTIGRAVITY_GROUP_ID];
        for (const ev of Object.keys(agyObj)) {
          const entry = agyObj[ev];
          if (hasAgentHabitatMarker(entry)) {
            createBackupOnce();
            if (Array.isArray(entry)) {
              const filtered = stripHabitatEntries(entry);
              if (filtered.length > 0) {
                agyObj[ev] = filtered;
              } else {
                delete agyObj[ev];
              }
            } else {
              delete agyObj[ev];
            }
            changed = true;
          }
        }
        if (Object.keys(agyObj).length === 0) {
          delete data[ANTIGRAVITY_GROUP_ID];
        }
      }
    } else {
      if (data.hooks && typeof data.hooks === "object") {
        for (const ev of Object.keys(data.hooks)) {
          const current = data.hooks[ev];
          if (hasAgentHabitatMarker(current)) {
            createBackupOnce();
            if (Array.isArray(current)) {
              const filtered = stripHabitatEntries(current);
              if (filtered.length > 0) {
                data.hooks[ev] = filtered;
              } else {
                delete data.hooks[ev];
              }
            } else {
              delete data.hooks[ev];
            }
            changed = true;
          }
        }
        if (Object.keys(data.hooks).length === 0) {
          delete data.hooks;
        }
      }
    }

    if (changed) {
      writeJsonAtomic(target.filePath, data);
      uninstalledCount++;
    }
    pushProviderResult(target.provider, { sourceId: target.sourceId || null, path: target.filePath, status: changed ? "uninstalled" : "unchanged" });
  }

  return { ok: errors.length === 0, uninstalledCount, skippedInvalid, backupsCreated, errors, claudeResults, codexResults, antigravityResults };
}

module.exports = {
  AGENT_HABITAT_HOOK_MARKER,
  ANTIGRAVITY_GROUP_ID,
  CLAUDE_EVENTS,
  CODEX_EVENTS,
  ANTIGRAVITY_EVENTS,
  defaultClaudeSettingsPath,
  defaultCodexHooksPath,
  defaultAntigravityHooksPath,
  buildHabitatHookCommand,
  buildCodexWindowsHookCommand,
  resolveDefaultHookScriptPath,
  hasAgentHabitatMarker,
  resolveClaudeTargetList,
  resolveCodexTargetList,
  resolveAntigravityTargetList,
  inspectCodexConfigCompliance,
  planHabitatHookSync,
  installHabitatHooks,
  repairHabitatHooks,
  uninstallHabitatHooks,
};
