"use strict";

// P1.2: histórico próprio do Habitat (D9). Nunca lê nem escreve em ~/.clawd.
// Guarda, por sessão de Claude/Codex, só provedor, id, pasta e horários; nenhum prompt ou conteúdo.
const fs = require("fs");
const path = require("path");
const { writeJsonAtomic } = require("../../hooks/json-utils");
const { UUID } = require("./habitat-codex-launch");

const HISTORY_PROVIDERS = new Set(["claude", "codex"]);
const MAX_ROWS = 50;
const WRITE_EVERY_MS = 30_000;
const MAX_CWD = 500;

function createHistoryStore({ filePath } = {}) {
  let rows = [];
  let completions = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (parsed && parsed.version === 1 && Array.isArray(parsed.sessions)) {
      rows = parsed.sessions;
      if (Array.isArray(parsed.completions)) {
        completions = parsed.completions.filter(turn =>
          turn && ["claude", "codex", "antigravity"].includes(turn.provider) &&
          typeof turn.project === "string" && Number.isFinite(turn.at)
        ).slice(0, 24);
      }
    }
  } catch {}
  let lastWriteAt = 0;

  function save(nowMs) {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      writeJsonAtomic(filePath, { version: 1, sessions: rows, completions });
      lastWriteAt = nowMs;
    } catch {}
  }

  function record({ provider, sessionId, cwd, sourceId }, nowMs = Date.now()) {
    if (!HISTORY_PROVIDERS.has(provider) || typeof sessionId !== "string" || !sessionId) return;
    const cleanCwd = typeof cwd === "string" && cwd.length <= MAX_CWD && path.isAbsolute(cwd) ? cwd : "";
    const cleanSourceId = typeof sourceId === "string" && sourceId.trim() ? sourceId.trim() : null;
    let row = rows.find((r) => r.provider === provider && r.sessionId === sessionId && (r.sourceId || null) === cleanSourceId);
    const isNew = !row;
    if (isNew) {
      row = {
        provider,
        sessionId,
        ...(cleanSourceId ? { sourceId: cleanSourceId } : {}),
        cwd: cleanCwd,
        firstSeenAt: nowMs,
        lastEventAt: nowMs,
      };
      rows.push(row);
    }
    if (cleanCwd && row.cwd !== cleanCwd) row.cwd = cleanCwd;
    row.lastEventAt = nowMs;
    if (rows.length > MAX_ROWS) {
      rows.sort((a, b) => b.lastEventAt - a.lastEventAt);
      rows.length = MAX_ROWS;
    }
    if (isNew || nowMs - lastWriteAt >= WRITE_EVERY_MS) save(nowMs);
  }

  const recent = (limit = 10) => [...rows].sort((a, b) => b.lastEventAt - a.lastEventAt).slice(0, limit);
  const find = (provider, sessionId, sourceId = null) => {
    const cleanSourceId = typeof sourceId === "string" && sourceId.trim() ? sourceId.trim() : null;
    if (cleanSourceId) {
      return rows.find((r) => r.provider === provider && r.sessionId === sessionId && r.sourceId === cleanSourceId) || null;
    }
    return rows.find((r) => r.provider === provider && r.sessionId === sessionId) || null;
  };

  // shortcut: o último evento de uma sessão pode ficar até 30 s sem gravar; só afeta o horário exibido após queda do app.
  function recordCompletion({ provider, project }, nowMs = Date.now()) {
    if (!["claude", "codex", "antigravity"].includes(provider)) return;
    completions.unshift({
      provider,
      project: typeof project === "string" && project ? project.slice(0, 160) : "Projeto desconhecido",
      at: nowMs,
    });
    completions.length = Math.min(completions.length, 24);
    save(nowMs);
  }

  function completedToday(nowMs = Date.now(), limit = 3) {
    const today = new Date(nowMs).toDateString();
    return completions.filter(turn => new Date(turn.at).toDateString() === today).slice(0, limit);
  }

  return { record, recent, find, recordCompletion, completedToday };
}

const ACTIVE_WINDOW_MS = 60_000;
const DEFAULT_PROFILE = { kind: "default", configDir: null };

// Por que uma linha não pode ser retomada (null = pode). O Codex não tem sonda de transcrição: o próprio `codex resume` avisa se faltar.
function profileForRow(row, deps) {
  if (row.provider === "claude") {
    if (typeof deps.resolveClaudeProfile === "function") {
      const resolved = deps.resolveClaudeProfile(row.sourceId || null);
      if (resolved) return resolved;
    }
    return DEFAULT_PROFILE;
  }
  if (row.provider === "codex") {
    if (typeof deps.resolveCodexProfile === "function") {
      const resolved = deps.resolveCodexProfile(row.sourceId || null);
      if (resolved) return resolved;
    }
    return { kind: "default", codexHome: null };
  }
  return DEFAULT_PROFILE;
}

function resumeBlockReason(row, deps) {
  const { now, probe, dirExists } = deps;
  if (row.provider === "codex" && !UUID.test(row.sessionId)) return "sessao-invalida";
  if (!row.cwd) return "pasta-desconhecida";
  if (!dirExists(row.cwd)) return "pasta-ausente";
  if (row.provider === "claude" && probe("claude-code", row.sessionId, row.cwd, profileForRow(row, deps)) === false) return "transcricao-ausente";
  if (now - row.lastEventAt < ACTIVE_WINDOW_MS) return "em-andamento";
  return null;
}

function buildHistoryView(store, deps) {
  const limit = deps.limit || 10;
  return store.recent(limit).map((row) => {
    const reason = resumeBlockReason(row, deps);
    return {
      provider: row.provider,
      sessionId: row.sessionId,
      ...(row.sourceId ? { sourceId: row.sourceId } : {}),
      project: row.cwd ? path.basename(row.cwd) : "Projeto desconhecido",
      lastEventAt: row.lastEventAt,
      canResume: reason === null,
      reason,
    };
  });
}

// A retomada só acontece por pedido explícito do clique e revalida tudo no momento (nunca confia na lista exibida).
async function resumeHistorySession(store, { provider, sessionId, sourceId }, deps) {
  const row = store.find(provider, sessionId, sourceId);
  if (!row) return { ok: false, reason: "desconhecida" };
  const reason = resumeBlockReason(row, deps);
  if (reason) return { ok: false, reason };
  const profile = profileForRow(row, deps);
  const res = row.provider === "codex"
    ? (row.sourceId ? await deps.launch("codex-resume", row.cwd, row.sessionId, profile) : await deps.launch("codex-resume", row.cwd, row.sessionId))
    : (row.sourceId ? await deps.launch("resume", row.cwd, row.sessionId, profile) : await deps.launch("resume", row.cwd, row.sessionId));
  return res && res.ok === true ? { ok: true } : { ok: false, reason: "falha-ao-abrir" };
}

module.exports = { createHistoryStore, buildHistoryView, resumeHistorySession, HISTORY_PROVIDERS };
