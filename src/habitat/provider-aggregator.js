"use strict";

const path = require("path");
const { mapAgentIdToProvider, HABITAT_MVP_PROVIDERS } = require("./mvp-scope");

const PROVIDER_CHARACTERS = Object.freeze({
  claude: "clawd",
  codex: "cloudling",
  antigravity: "atom"
});

const STATE_PRECEDENCE = Object.freeze({
  needs_approval: 7,
  waiting_input: 6,
  busy: 5,
  error: 4,
  done: 3,
  idle: 1,
  unknown: 0,
  offline: -1
});

// Eventos que abrem uma rodada (turno) de trabalho. Os demais sinais de trabalho (ferramenta, subagente,
// saída de comando) só prolongam uma rodada já aberta: chegando depois do fim dela, são atrasados.
const ROUND_START_EVENTS = new Set(["userpromptsubmit", "preinvocation", "task_started", "user_message"]);
const INTERRUPT_PATTERN = /(interrupt|abort|cancel)/;
const BUSY_STATES = new Set(["busy", "thinking", "working", "executing", "juggling", "sweeping", "carrying"]);
const REQUEST_MEMORY = 64;
const ENDED_SESSION_MEMORY = 64;
const CLOSED_TURN_MEMORY = 32;

function createHabitatProviderAggregator({
  isPidAlive,
  staleActiveMs = 20 * 60 * 1000,
  doneHoldMs = 1500,
  pendingTtlMs = 5 * 60 * 1000,
  endedSessionTtlMs = 10 * 60 * 1000
} = {}) {
  const sessionsByProvider = new Map();
  for (const p of HABITAT_MVP_PROVIDERS) {
    sessionsByProvider.set(p, new Map());
  }

  const healthByProvider = new Map();
  for (const p of HABITAT_MVP_PROVIDERS) {
    healthByProvider.set(p, "healthy");
  }

  // Sessões encerradas por evento explícito: um evento atrasado delas não pode recriar a sessão.
  const endedSessionsByProvider = new Map();
  for (const p of HABITAT_MVP_PROVIDERS) {
    endedSessionsByProvider.set(p, new Map());
  }

  const eventIdCacheByProvider = new Map();
  for (const p of HABITAT_MVP_PROVIDERS) {
    eventIdCacheByProvider.set(p, []);
  }

  function buildSessionKey(sourceId, sessionId) {
    const srcPart = typeof sourceId === "string" && sourceId.trim() ? sourceId.trim() : "default";
    return `${srcPart}::${sessionId}`;
  }

  function checkEventIdDuplicate(provider, sourceId, eventId) {
    if (!eventId) return false;
    const cache = eventIdCacheByProvider.get(provider);
    const cacheKey = `${sourceId || "default"}::${eventId}`;
    if (cache.includes(cacheKey)) return true;
    cache.push(cacheKey);
    if (cache.length > 256) {
      cache.shift();
    }
    return false;
  }

  function ingestEvent(rawEvent, nowMs = Date.now()) {
    if (!rawEvent || typeof rawEvent !== "object") return false;
    const agentCandidate = rawEvent.provider || rawEvent.agentId;
    const provider = mapAgentIdToProvider(agentCandidate);
    if (!provider) return false;

    const sourceId = typeof rawEvent.sourceId === "string" && rawEvent.sourceId.trim()
      ? rawEvent.sourceId.trim()
      : (typeof rawEvent.source_id === "string" && rawEvent.source_id.trim() ? rawEvent.source_id.trim() : null);
    const sourceKind = typeof rawEvent.sourceKind === "string" && rawEvent.sourceKind.trim()
      ? rawEvent.sourceKind.trim().toLowerCase()
      : null;

    const eventId = rawEvent.eventId;
    if (eventId && checkEventIdDuplicate(provider, sourceId, eventId)) {
      return false;
    }

    const rawSid = String(rawEvent.sessionId || "").trim();
    const sessionIdMissing = rawEvent.sessionIdMissing === true || !rawSid;
    let sessionId = rawSid || `${provider}:default`;
    const supportsMultiSource = provider === "claude" || provider === "codex" || provider === "antigravity";
    if (supportsMultiSource && sessionIdMissing && (sourceKind === "unidentified" || sourceId === `${provider}:unidentified` || !sourceId)) {
      sessionId = Number.isInteger(rawEvent.ppid) && rawEvent.ppid > 0
        ? `unidentified:ppid:${rawEvent.ppid}`
        : `${provider}:unidentified`;
    }
    const identityStatus = supportsMultiSource && (sourceKind === "unidentified" || sourceId === `${provider}:unidentified` || sessionIdMissing)
      ? "unidentified"
      : "confirmed";

    const sessionKey = buildSessionKey(sourceId, sessionId);
    const providerSessions = sessionsByProvider.get(provider);
    const existingSession = providerSessions.get(sessionKey);

    const timestampMs = Number.isFinite(rawEvent.timestampMs) ? rawEvent.timestampMs : null;
    const seq = Number.isFinite(rawEvent.seq) ? rawEvent.seq : null;

    const eventName = String(rawEvent.type || rawEvent.event || rawEvent.name || "");
    const rawState = rawEvent.state || null;

    if (existingSession) {
      if (
        timestampMs !== null &&
        existingSession.lastTimestampMs === timestampMs &&
        existingSession.lastEventName === eventName &&
        existingSession.lastRawState === rawState
      ) {
        return false;
      }
    }

    if (existingSession) {
      if (seq !== null && existingSession.lastSeq !== null && seq < existingSession.lastSeq) {
        return false;
      }
      if (timestampMs !== null && existingSession.lastTimestampMs !== null && timestampMs < existingSession.lastTimestampMs) {
        return false;
      }
    }

    const typeLower = eventName.toLowerCase();
    const stateLower = typeof rawState === "string" ? rawState.toLowerCase() : "";

    const isSessionEnd =
      typeLower.includes("sessionend") ||
      stateLower === "sleeping" ||
      stateLower === "offline";

    if (isSessionEnd) {
      providerSessions.delete(sessionKey);
      rememberEndedSession(provider, sessionKey, timestampMs !== null ? timestampMs : nowMs, nowMs);
      return true;
    }

    const isPostInvocation = typeLower.includes("postinvocation");
    // StopInconclusive (Antigravity sem resultado confirmado) fecha a rodada sem comemorar, como uma interrupção.
    const isStopPending = typeLower === "stoppending";
    const isInterrupt = !isPostInvocation && (INTERRUPT_PATTERN.test(typeLower) || typeLower === "stopinconclusive");
    const isRoundStart = ROUND_START_EVENTS.has(typeLower);
    const isSessionStart = typeLower.includes("sessionstart");
    const isFailureOfTurn = typeLower.includes("stopfailure");
    const isFailure = isFailureOfTurn || typeLower.includes("posttoolusefailure");
    const isPermission = typeLower.includes("permissionrequest") || stateLower === "needs_approval" || rawEvent.pendingPermission === true;
    const isAsk = (typeLower.includes("elicitation") && !typeLower.includes("result")) || stateLower === "waiting_input" || rawEvent.turnAskPending === true;
    const isAttention = isPermission || isAsk;
    const isElicitationResult = typeLower.includes("elicitationresult");
    const hasBusyState = BUSY_STATES.has(stateLower);
    const isTurnEnd = !isFailure && !isInterrupt && !isPostInvocation && !isStopPending && !isAttention && !isElicitationResult &&
      !hasBusyState && !typeLower.startsWith("subagent") && (
      typeLower.includes("stop") ||
      typeLower.includes("attention") ||
      typeLower.includes("done") ||
      typeLower.includes("codex-turn-end")
    );
    const isBusySignal = !isAttention && !isFailure && !isInterrupt && !isTurnEnd && !isPostInvocation && (
      hasBusyState || isElicitationResult || isStopPending ||
      isRoundStart || typeLower === "pretooluse" || typeLower === "posttooluse" ||
      typeLower === "subagentstart" || typeLower === "subagentstop"
    );
    // Evento sem nome (fontes só de estado) mantém o comportamento antigo: conta como início de trabalho.
    const startsRound = isRoundStart || (isBusySignal && eventName === "");
    const turnId = typeof rawEvent.turnId === "string" && rawEvent.turnId.trim() ? rawEvent.turnId.trim() : null;
    const requestId = typeof rawEvent.requestId === "string" && rawEvent.requestId.trim() ? rawEvent.requestId.trim() : null;

    // Sessão encerrada: só um novo início explícito, mais novo que o fim, a traz de volta.
    if (!existingSession) {
      const ended = endedSessionsByProvider.get(provider).get(sessionKey);
      if (ended && nowMs - ended.atMs <= endedSessionTtlMs) {
        const reopens = (startsRound || isSessionStart) && (timestampMs === null || timestampMs > ended.timestampMs);
        if (!reopens) return false;
      }
      endedSessionsByProvider.get(provider).delete(sessionKey);
    }

    // Rodada já terminada: duplicata ou atraso não a reabre nem comemora de novo.
    if (existingSession && existingSession.roundStatus === "closed") {
      if (turnId && existingSession.closedTurnIds.includes(turnId)) return false;
      if (isBusySignal && !startsRound) return false;
      if (isTurnEnd || isFailure || isInterrupt) return false;
    }

    // O mesmo pedido (id explícito) recebido de novo não gera outro destaque, nem depois de resolvido.
    if (existingSession && isAttention && requestId && existingSession.requests[requestId]) {
      return false;
    }

    let session = existingSession;
    if (!session) {
      const ppidVal = Number.isInteger(rawEvent.ppid) && rawEvent.ppid > 0 ? rawEvent.ppid : null;
      const cwdInput = typeof rawEvent.cwdName === "string" ? rawEvent.cwdName.trim() : (rawEvent.cwd && typeof rawEvent.cwd === "string" ? path.basename(rawEvent.cwd) : "");
      session = {
        sessionKey,
        sessionId,
        sourceId,
        sourceKind,
        identityStatus,
        state: "idle",
        errorNeedsAction: false,
        pendingPermission: false,
        terminalUntil: 0,
        lastEventAt: nowMs,
        lastSeq: seq,
        lastTimestampMs: timestampMs,
        lastEventName: eventName,
        lastRawState: rawState,
        round: 0,
        roundStatus: "none",
        currentTurnId: null,
        closedTurnIds: [],
        requests: {},
        pendingSince: 0,
        pid: Number.isFinite(rawEvent.pid) ? rawEvent.pid : null,
        ppid: ppidVal,
        cwdName: cwdInput,
        surface: rawEvent.surface || rawEvent.entrypoint || rawEvent.originator || provider,
        stateBeforePermission: "busy"
      };
      providerSessions.set(sessionKey, session);
    } else {
      if (sourceId && !session.sourceId) session.sourceId = sourceId;
      if (sourceKind && !session.sourceKind) session.sourceKind = sourceKind;
      if (identityStatus === "confirmed" && session.identityStatus !== "confirmed") {
        session.identityStatus = "confirmed";
      }
      if (Number.isInteger(rawEvent.ppid) && rawEvent.ppid > 0) {
        session.ppid = rawEvent.ppid;
      }
      if (typeof rawEvent.cwdName === "string" && rawEvent.cwdName.trim()) {
        session.cwdName = rawEvent.cwdName.trim();
      } else if (rawEvent.cwd && typeof rawEvent.cwd === "string") {
        session.cwdName = path.basename(rawEvent.cwd);
      }
      if (rawEvent.surface || rawEvent.entrypoint || rawEvent.originator) {
        session.surface = rawEvent.surface || rawEvent.entrypoint || rawEvent.originator;
      }
    }

    let nextState = session.state;
    let nextErrorNeedsAction = session.errorNeedsAction;
    let nextTerminalUntil = session.terminalUntil;
    let nextPendingPermission = session.pendingPermission;

    if (isPostInvocation) {
      // Ocorre a cada chamada do modelo (Antigravity): não conclui nada e não muda o estado da sessão.
      nextState = session.state;
    } else if (isInterrupt) {
      // Interrupção encerra a rodada sem comemorar e cancela o pedido pendente.
      nextState = "idle";
      nextErrorNeedsAction = false;
      nextTerminalUntil = 0;
      nextPendingPermission = false;
    } else if (typeLower === "teammateidle") {
      if (!isActiveState(session.state)) {
        nextState = "idle";
      }
    } else if (isAsk) {
      nextState = "waiting_input";
    } else if (typeLower.includes("elicitationresult")) {
      if (session.state === "waiting_input" || session.state === "idle" || session.state === "done") {
        nextState = "busy";
      }
    } else if (isPermission || session.pendingPermission) {
      if (!session.pendingPermission) {
        session.stateBeforePermission = isActiveState(session.state) ? session.state : "busy";
      }
      nextState = "needs_approval";
      nextPendingPermission = true;
    } else if (
      stateLower === "busy" ||
      stateLower === "thinking" ||
      stateLower === "working" ||
      stateLower === "executing" ||
      stateLower === "juggling" ||
      stateLower === "sweeping" ||
      stateLower === "carrying" ||
      typeLower === "userpromptsubmit" ||
      typeLower === "pretooluse" ||
      typeLower === "posttooluse" ||
      typeLower === "preinvocation" ||
      typeLower === "subagentstart" ||
      typeLower === "subagentstop"
    ) {
      nextState = "busy";
    } else if (
      stateLower === "error" ||
      isFailure ||
      typeLower.includes("error")
    ) {
      nextState = "error";
      if (rawEvent.errorNeedsAction === true) {
        nextErrorNeedsAction = true;
        nextTerminalUntil = 0;
      } else {
        nextErrorNeedsAction = false;
        nextTerminalUntil = nowMs + doneHoldMs;
      }
    } else if (isTurnEnd) {
      if (isActiveState(session.state) || session.state === "error") {
        nextState = "done";
        nextTerminalUntil = nowMs + doneHoldMs;
        nextErrorNeedsAction = false;
      } else {
        nextState = "idle";
      }
    } else if (typeLower.includes("sessionstart") || stateLower === "idle") {
      nextState = "idle";
    } else if (rawEvent.state) {
      if (["busy", "waiting_input", "needs_approval", "idle", "done", "error"].includes(stateLower)) {
        nextState = stateLower;
        if (stateLower === "error") {
          nextErrorNeedsAction = !!rawEvent.errorNeedsAction;
          if (!nextErrorNeedsAction) nextTerminalUntil = nowMs + doneHoldMs;
        }
      }
    }

    // Rodadas: só abre quando o sinal é de trabalho ou de pedido; fim, falha do turno e interrupção fecham.
    const activeAfter = isActiveState(nextState) || (nextState === "error" && nextErrorNeedsAction);
    if (isTurnEnd || isInterrupt || isFailureOfTurn) {
      closeRound(session, turnId);
    } else if (!isPostInvocation && activeAfter && (isBusySignal || isAttention || isFailure)) {
      openRound(session, turnId, startsRound);
    }
    if (isAttention && requestId) {
      session.requests[requestId] = "pending";
      trimRequests(session);
    }
    if (isInterrupt || isTurnEnd || isElicitationResult) {
      resolveRequests(session);
    }
    if (nextPendingPermission && !session.pendingPermission) session.pendingSince = nowMs;
    if (!nextPendingPermission) session.pendingSince = 0;

    session.state = nextState;
    session.errorNeedsAction = nextErrorNeedsAction;
    session.terminalUntil = nextTerminalUntil;
    session.pendingPermission = nextPendingPermission;
    session.lastEventAt = nowMs;
    if (seq !== null) session.lastSeq = seq;
    if (timestampMs !== null) session.lastTimestampMs = timestampMs;
    session.lastEventName = eventName;
    session.lastRawState = rawState;
    if (Number.isFinite(rawEvent.pid)) {
      session.pid = rawEvent.pid;
    }

    return true;
  }

  function openRound(session, turnId, startsRound) {
    const isNewTurn = turnId !== null && turnId !== session.currentTurnId;
    if (session.roundStatus !== "open" || (startsRound && isNewTurn)) {
      session.round += 1;
    }
    session.roundStatus = "open";
    if (turnId !== null) session.currentTurnId = turnId;
  }

  function closeRound(session, turnId) {
    const closing = turnId !== null ? turnId : session.currentTurnId;
    if (closing !== null && !session.closedTurnIds.includes(closing)) {
      session.closedTurnIds.push(closing);
      if (session.closedTurnIds.length > CLOSED_TURN_MEMORY) session.closedTurnIds.shift();
    }
    session.roundStatus = "closed";
    session.currentTurnId = null;
  }

  function trimRequests(session) {
    const ids = Object.keys(session.requests);
    for (let i = 0; i < ids.length - REQUEST_MEMORY; i++) delete session.requests[ids[i]];
  }

  function resolveRequests(session, requestId) {
    for (const id of Object.keys(session.requests)) {
      if (requestId && id !== requestId) continue;
      session.requests[id] = "resolved";
    }
  }

  function rememberEndedSession(provider, sessionId, timestampMs, nowMs) {
    const ended = endedSessionsByProvider.get(provider);
    ended.delete(sessionId);
    ended.set(sessionId, { timestampMs, atMs: nowMs });
    for (const [sid, info] of ended) {
      if (ended.size <= ENDED_SESSION_MEMORY && nowMs - info.atMs <= endedSessionTtlMs) break;
      ended.delete(sid);
    }
  }

  function isActiveState(st) {
    return ["busy", "waiting_input", "needs_approval"].includes(st);
  }

  function setPendingPermission({ agentId, provider: provParam, sourceId, sessionId, pending, requestId: requestIdParam }, nowMs = Date.now()) {
    const requestId = typeof requestIdParam === "string" && requestIdParam.trim() ? requestIdParam.trim() : null;
    const provider = mapAgentIdToProvider(provParam || agentId);
    if (!provider) return false;
    const providerSessions = sessionsByProvider.get(provider);
    const sid = String(sessionId || "").trim() || `${provider}:default`;
    const cleanSourceId = typeof sourceId === "string" && sourceId.trim() ? sourceId.trim() : null;
    let sessionKey = buildSessionKey(cleanSourceId, sid);
    let session = providerSessions.get(sessionKey);

    if (!session && !cleanSourceId) {
      const matches = [];
      for (const [k, s] of providerSessions.entries()) {
        if (s && s.sessionId === sid) matches.push([k, s]);
      }
      if (matches.length === 1) {
        sessionKey = matches[0][0];
        session = matches[0][1];
      }
    }

    if (!session && pending) {
      session = {
        sessionKey,
        sessionId: sid,
        sourceId: cleanSourceId,
        sourceKind: null,
        identityStatus: /^(claude|codex|antigravity):unidentified$/.test(cleanSourceId || "") ? "unidentified" : "confirmed",
        state: "needs_approval",
        errorNeedsAction: false,
        pendingPermission: true,
        terminalUntil: 0,
        lastEventAt: nowMs,
        lastSeq: null,
        lastTimestampMs: null,
        lastEventName: "setPendingPermission",
        lastRawState: null,
        round: 1,
        roundStatus: "open",
        currentTurnId: null,
        closedTurnIds: [],
        requests: requestId ? { [requestId]: "pending" } : {},
        pendingSince: nowMs,
        pid: null,
        stateBeforePermission: "busy"
      };
      providerSessions.set(sessionKey, session);
      return true;
    }

    if (!session) return false;

    // Pedido já visto (pendente ou resolvido): não gera outro destaque.
    if (pending && requestId && session.requests[requestId] && session.requests[requestId] !== "pending") {
      return false;
    }
    if (pending && requestId) {
      session.requests[requestId] = "pending";
      trimRequests(session);
    }
    if (!pending) resolveRequests(session, requestId);

    if (pending && !session.pendingPermission) {
      session.stateBeforePermission = isActiveState(session.state) ? session.state : "busy";
    }

    session.pendingPermission = !!pending;
    if (pending) {
      session.state = "needs_approval";
      session.pendingSince = nowMs;
      if (session.roundStatus !== "open") {
        session.round += 1;
        session.roundStatus = "open";
      }
    } else {
      session.pendingSince = 0;
      if (session.state === "needs_approval") {
        session.state = session.stateBeforePermission || "busy";
      }
    }
    session.lastEventAt = nowMs;
    return true;
  }

  function setIntegrationHealth(provider, health, nowMs = Date.now()) {
    if (!HABITAT_MVP_PROVIDERS.includes(provider)) return false;
    if (!["healthy", "degraded", "unknown"].includes(health)) return false;
    healthByProvider.set(provider, health);
    return true;
  }

  function reconcile(nowMs = Date.now()) {
    for (const provider of HABITAT_MVP_PROVIDERS) {
      const providerSessions = sessionsByProvider.get(provider);
      for (const [sid, session] of providerSessions.entries()) {
        if (session.pid != null && typeof isPidAlive === "function") {
          try {
            if (isPidAlive(session.pid) === false) {
              providerSessions.delete(sid);
              continue;
            }
          } catch {}
        }

        // Pedido sem resposta por tempo demais expira: o destaque sai e nada é aprovado.
        if (session.pendingPermission && session.pendingSince > 0 && nowMs - session.pendingSince >= pendingTtlMs) {
          session.pendingPermission = false;
          session.pendingSince = 0;
          resolveRequests(session);
          if (session.state === "needs_approval") {
            session.state = session.stateBeforePermission || "busy";
          }
        }

        if ((session.state === "done" || session.state === "error") && !session.errorNeedsAction) {
          if (session.terminalUntil > 0 && nowMs >= session.terminalUntil) {
            session.state = "idle";
            session.terminalUntil = 0;
          }
        }

        if (isActiveState(session.state) || (session.state === "error" && session.errorNeedsAction)) {
          if (nowMs - session.lastEventAt > staleActiveMs) {
            let pidAlive = false;
            if (session.pid != null && typeof isPidAlive === "function") {
              try {
                pidAlive = isPidAlive(session.pid);
              } catch {}
            }
            if (!pidAlive) {
              session.state = "idle";
              session.errorNeedsAction = false;
              session.pendingPermission = false;
            }
          }
        }
      }
    }
  }

  function getSnapshot(nowMs = Date.now()) {
    reconcile(nowMs);

    const residents = {};

    for (const provider of HABITAT_MVP_PROVIDERS) {
      const providerSessions = sessionsByProvider.get(provider);
      const character = PROVIDER_CHARACTERS[provider];
      const health = healthByProvider.get(provider) || "healthy";

      let activeSessionCount = 0;
      let idleSessionCount = 0;
      const sessionsArr = [];

      for (const session of providerSessions.values()) {
        sessionsArr.push({ ...session });
        if (
          isActiveState(session.state) ||
          (session.state === "error" && session.errorNeedsAction)
        ) {
          activeSessionCount++;
        } else if (session.state === "idle") {
          idleSessionCount++;
        }
      }

      const totalSessionCount = providerSessions.size;

      let providerState = "offline";
      let errorNeedsAction = false;

      if (totalSessionCount === 0) {
        if (health === "unknown") {
          providerState = "unknown";
        } else {
          providerState = "offline";
        }
      } else {
        let bestPrec = -2;
        let bestState = "idle";
        let hasErrorNeedsAction = false;

        for (const s of providerSessions.values()) {
          let st = s.state;
          if (st === "error" && s.errorNeedsAction) {
            hasErrorNeedsAction = true;
          }
          let prec = STATE_PRECEDENCE[st] || 0;
          if (prec > bestPrec) {
            bestPrec = prec;
            bestState = st;
          }
        }

        providerState = bestState;
        errorNeedsAction = hasErrorNeedsAction;

        if (activeSessionCount === 0 && idleSessionCount > 0 && bestState === "idle") {
          providerState = "idle";
        }
      }

      residents[provider] = {
        provider,
        character,
        state: providerState,
        errorNeedsAction,
        activeSessionCount,
        idleSessionCount,
        totalSessionCount,
        integrationHealth: health,
        lastEventAt: sessionsArr.length > 0 ? Math.max(...sessionsArr.map(s => s.lastEventAt)) : 0,
        sessions: sessionsArr
      };
    }

    return {
      schema: 1,
      nowMs,
      residents
    };
  }

  function toSceneProviderStates(nowMs = Date.now()) {
    const snap = getSnapshot(nowMs);
    const result = {};
    for (const p of HABITAT_MVP_PROVIDERS) {
      const res = snap.residents[p];
      result[p] = {
        state: res.state,
        errorNeedsAction: res.errorNeedsAction
      };
    }
    return result;
  }

  return {
    ingestEvent,
    setPendingPermission,
    setIntegrationHealth,
    reconcile,
    getSnapshot,
    toSceneProviderStates
  };
}

module.exports = {
  createHabitatProviderAggregator
};
