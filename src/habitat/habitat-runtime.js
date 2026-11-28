"use strict";

const path = require("path");
const fs = require("fs");
const { createHabitatProviderAggregator } = require("./provider-aggregator");
const { createHabitatSceneMachine } = require("./scene-machine");
const { createSubagentTracker } = require("./habitat-subagents");
const { mapAgentIdToProvider } = require("./mvp-scope");
const {
  detectWindowsMvpSurfaces,
  parseCodexRolloutLine,
  normalizeHookPayloadToAggregatorEvent
} = require("./habitat-adapters");

function createHabitatRuntime(options = {}) {
  const repoRoot = options.repoRoot || path.join(__dirname, "../..");
  const manifestPath = options.manifestPath || path.join(repoRoot, "assets/habitat/cozy-cottage/habitat-manifest.json");
  const onPermissionRequest = typeof options.onPermissionRequest === "function" ? options.onPermissionRequest : null;
  const onStateTransition = typeof options.onStateTransition === "function" ? options.onStateTransition : null;
  const onActivity = typeof options.onActivity === "function" ? options.onActivity : null;
  const subagents = createSubagentTracker();
  const onAcceptedEvent = typeof options.onAcceptedEvent === "function" ? options.onAcceptedEvent : null;

  let lastStatesMap = new Map();
  const inflightPermissions = new Map();
  const answeredPermissions = new Set();

  let manifest = {
    doorAnchor: { x: 160, y: 120 },
    stations: {
      claude: { character: "clawd", anchor: { x: 70, y: 130 } },
      codex: { character: "cloudling", anchor: { x: 160, y: 145 } },
      antigravity: { character: "atom", anchor: { x: 250, y: 130 } }
    }
  };

  try {
    if (fs.existsSync(manifestPath)) {
      const raw = fs.readFileSync(manifestPath, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && parsed.doorAnchor && parsed.stations) {
        manifest = parsed;
      }
    }
  } catch {}

  const aggregator = createHabitatProviderAggregator({ isPidAlive: options.isPidAlive });
  const sceneMachine = createHabitatSceneMachine({
    manifest,
    mode: "observed",
    reducedMotion: !!options.reducedMotion
  });

  function handleHttpEvent(rawPayload, nowMs = Date.now()) {
    if (!rawPayload || typeof rawPayload !== "object") {
      function dispose() {
    // Idempotent teardown
  }

  return { accepted: false, snapshot: getSnapshot(nowMs) };
    }

    const normalized = normalizeHookPayloadToAggregatorEvent(rawPayload, nowMs);
    const agentOrProvider = normalized.provider || normalized.agentId || rawPayload.provider || rawPayload.agentId;
    const provider = mapAgentIdToProvider(agentOrProvider);
    if (!provider) {
      function dispose() {
    // Idempotent teardown
  }

  return { accepted: false, snapshot: getSnapshot(nowMs) };
    }

    normalized.provider = provider;

    const eventNameLower = String(normalized.event || "").toLowerCase();
    const stateLower = String(normalized.state || "").toLowerCase();

    if (stateLower === "needs_approval" || eventNameLower.includes("permissionrequest")) {
      const accepted = aggregator.ingestEvent(normalized, nowMs);
    if (accepted && onActivity) {
      try {
        onActivity({ provider, source: "event" });
      } catch {}
    }
      // Só um pedido novo e aceito levanta o destaque: repetido, resolvido ou atrasado não levanta outro.
      if (accepted && typeof aggregator.setPendingPermission === "function") {
        aggregator.setPendingPermission({ provider, sessionId: normalized.sessionId, pending: true, requestId: normalized.requestId }, nowMs);
      }
      sceneMachine.setAllProviders(aggregator.toSceneProviderStates(nowMs), nowMs);
      sceneMachine.tick(nowMs);
      notifyStateTransitions(nowMs);
      function dispose() {
    // Idempotent teardown
  }

  return { accepted, snapshot: getSnapshot(nowMs) };
    }

    if (
      eventNameLower.includes("elicitationresult") ||
      eventNameLower.includes("posttooluse") ||
      eventNameLower === "task_started" ||
      eventNameLower === "userpromptsubmit" ||
      eventNameLower === "stop"
    ) {
      if (typeof aggregator.setPendingPermission === "function") {
        aggregator.setPendingPermission({ provider, sessionId: normalized.sessionId, pending: false }, nowMs);
      }
    }

    const accepted = aggregator.ingestEvent(normalized, nowMs);
    if (accepted && onActivity) {
      try {
        onActivity({ provider, source: "event" });
      } catch {}
    }
    if (accepted) {
      subagents.record({ provider, sessionId: normalized.sessionId, event: normalized.event, subagentId: rawPayload.agentId }, nowMs);
    }
    if (accepted && onAcceptedEvent) {
      try {
        onAcceptedEvent({ provider, sessionId: normalized.sessionId, event: normalized.event, cwd: rawPayload.cwd }, nowMs);
      } catch {}
    }

    sceneMachine.setAllProviders(aggregator.toSceneProviderStates(nowMs), nowMs);
    sceneMachine.tick(nowMs);
    notifyStateTransitions(nowMs);

    const snapshot = getSnapshot(nowMs);
    function dispose() {
    // Idempotent teardown
  }

  return { accepted, snapshot };
  }

  function ingestRolloutLine(line, nowMs = Date.now()) {
    const ev = parseCodexRolloutLine(line);
    if (!ev) return { accepted: false, snapshot: getSnapshot(nowMs) };
    return handleHttpEvent(ev, nowMs);
  }

  function inspectSurfaces(inspectOpts = {}) {
    return detectWindowsMvpSurfaces(inspectOpts);
  }

  function getSnapshot(nowMs = Date.now()) {
    sceneMachine.setAllProviders(aggregator.toSceneProviderStates(nowMs), nowMs);
    sceneMachine.tick(nowMs);
    function dispose() {
    // Idempotent teardown
  }

  return {
      schema: 1,
      mode: "observed",
      aggregator: aggregator.getSnapshot(nowMs),
      scene: { ...sceneMachine.getSnapshot(nowMs), helpers: subagents.counts(nowMs) }
    };
  }

  function getSessionForFocus(provider) {
    const provLower = mapAgentIdToProvider(provider);
    if (!provLower || typeof aggregator.getSnapshot !== "function") return null;
    const snap = aggregator.getSnapshot(Date.now());
    const sessions =
      (snap && snap.sessions && snap.sessions[provLower]) ||
      (snap && snap.residents && snap.residents[provLower] && snap.residents[provLower].sessions) ||
      null;
    if (!sessions) return null;
    let list = Array.isArray(sessions) ? sessions : Object.values(sessions);
    if (list.length === 0) return null;
    list.sort((a, b) => (b.lastEventAt || 0) - (a.lastEventAt || 0));
    return list[0] || null;
  }

  function getResidentsSummary() {
    const snap = getSnapshot(Date.now());
    const residents = snap && snap.scene && snap.scene.residents ? snap.scene.residents : {};
    const summary = {};
    for (const p of ["claude", "codex", "antigravity"]) {
      const res = residents[p] || {};
      summary[p] = {
        state: res.logicalState || res.state || "off",
        presence: res.presence || "inside"
      };
    }
    return summary;
  }

  async function handlePermissionRequest(payload) {
    if (!payload || typeof payload !== "object") {
      function dispose() {
    // Idempotent teardown
  }

  return { decision: "ask" };
    }
    const agentOrProvider = payload.provider || payload.agentId;
    const provider = mapAgentIdToProvider(agentOrProvider);
    if (!provider) {
      function dispose() {
    // Idempotent teardown
  }

  return { decision: "ask" };
    }
    payload.provider = provider;
    if (onActivity) {
      try {
        onActivity({ provider, source: "permission" });
      } catch {}
    }
    
    if (!payload.cwdName && payload.cwd) {
      try {
        payload.cwdName = path.basename(payload.cwd);
      } catch {
        payload.cwdName = "agent-habitat";
      }
    }
    if (!payload.cwdName) {
      payload.cwdName = "agent-habitat";
    }
    if (!payload.toolName) {
      payload.toolName = payload.action || payload.tool || "permission";
    }

    // O mesmo pedido (id explícito) em andamento ou já respondido não abre outro aviso nem outro destaque.
    const requestKey = permissionRequestKey(provider, payload);
    if (requestKey) {
      if (answeredPermissions.has(requestKey)) return { decision: "ask" };
      if (inflightPermissions.has(requestKey)) return inflightPermissions.get(requestKey);
    }

    const flow = runPermissionFlow(provider, payload, requestKey);
    if (requestKey) {
      inflightPermissions.set(requestKey, flow);
      flow.then(() => inflightPermissions.delete(requestKey), () => inflightPermissions.delete(requestKey));
    }
    return flow;
  }

  async function runPermissionFlow(provider, payload, requestKey) {
    handleHttpEvent(payload);

    if (!onPermissionRequest) {
      function dispose() {
    // Idempotent teardown
  }

  return { decision: "ask" };
    }

    try {
      const res = await onPermissionRequest(payload);
      if (res === "allow" || res === "deny") {
        // Respondido no fluxo existente: o destaque sai. A decisão é só a do usuário, nada é automático.
        resolvePendingPermission(provider, payload, requestKey);
        return { decision: res };
      }
      function dispose() {
    // Idempotent teardown
  }

  return { decision: "ask" };
    } catch {
      function dispose() {
    // Idempotent teardown
  }

  return { decision: "ask" };
    }
  }

  function permissionRequestKey(provider, payload) {
    const id = payload.requestId || payload.request_id || payload.permissionId || payload.id;
    if (typeof id !== "string" && typeof id !== "number") return null;
    const text = String(id).trim();
    if (!text) return null;
    return `${provider}|${String(payload.sessionId || payload.session_id || "")}|${text}`;
  }

  function resolvePendingPermission(provider, payload, requestKey, nowMs = Date.now()) {
    if (requestKey) {
      answeredPermissions.add(requestKey);
      if (answeredPermissions.size > 128) {
        answeredPermissions.delete(answeredPermissions.values().next().value);
      }
    }
    if (typeof aggregator.setPendingPermission === "function") {
      const sessionId = payload.sessionId || payload.session_id || `${provider}:default`;
      const requestId = payload.requestId || payload.request_id || payload.permissionId || payload.id;
      aggregator.setPendingPermission({ provider, sessionId, pending: false, requestId: requestId ? String(requestId) : undefined }, nowMs);
    }
    sceneMachine.setAllProviders(aggregator.toSceneProviderStates(nowMs), nowMs);
    sceneMachine.tick(nowMs);
    notifyStateTransitions(nowMs);
  }

  function notifyStateTransitions(nowMs) {
    if (!onStateTransition) return;
    const snap = getSnapshot(nowMs);
    const residents = snap && snap.scene && snap.scene.residents ? snap.scene.residents : {};
    for (const [provider, res] of Object.entries(residents)) {
      const currentState = res.logicalState || res.state || "off";
      const prevState = lastStatesMap.get(provider);
      if (prevState !== currentState) {
        lastStatesMap.set(provider, currentState);
        try {
          onStateTransition({ provider, state: currentState, resident: res });
        } catch {}
      }
    }
  }

  function setReducedMotion(enabled, nowMs = Date.now()) {
    sceneMachine.setReducedMotion(Boolean(enabled), nowMs);
  }

  function hasTrackedSessions(nowMs = Date.now()) {
    try {
      const snap = aggregator.getSnapshot(nowMs);
      const residents = snap && snap.residents ? snap.residents : {};
      for (const p of ["claude", "codex", "antigravity"]) {
        const res = residents[p];
        if (res && ((res.totalSessionCount && res.totalSessionCount > 0) || (Array.isArray(res.sessions) && res.sessions.length > 0))) {
          return true;
        }
      }
    } catch {}
    return false;
  }

  function reconcile(nowMs = Date.now()) {
    try {
      if (typeof aggregator.reconcile === "function") {
        aggregator.reconcile(nowMs);
      }
      sceneMachine.setAllProviders(aggregator.toSceneProviderStates(nowMs), nowMs);
      sceneMachine.tick(nowMs);
      notifyStateTransitions(nowMs);
    } catch {}
  }

  function dispose() {
    // Idempotent teardown
  }

  return {
    handleHttpEvent,
    ingestRolloutLine,
    inspectSurfaces,
    getSnapshot,
    getSessionForFocus,
    getResidentsSummary,
    handlePermissionRequest,
    setReducedMotion,
    hasTrackedSessions,
    reconcile,
    dispose
  };
}

module.exports = {
  createHabitatRuntime,
  parseCodexRolloutLine
};
