"use strict";

// Classifica o `Stop` do Antigravity usando só campos estruturados e documentados
// (terminationReason, fullyIdle, continuationActive/isContinuation, error/status).
// Só `NO_TOOL_CALL`/`model_stop` com fullyIdle:true e sem erro vale "concluído".
// Erro, limite de passos, cancelamento, trabalho em segundo plano e sinal ausente nunca viram sucesso.
// Mesma classificação do Lumen PR #10 (playertwo1/lumen). Nunca devolve texto livre da conversa.

const SAFE_REASON = /^[A-Za-z0-9_.-]{1,64}$/;
const FAILURE_REASONS = new Set([
  "error",
  "max_steps_exceeded",
  "max_invocations",
  "max_forced_invocations",
  "max_token_budget_exceeded",
]);

function hasErrorIndicator(fields) {
  const status = typeof fields.status === "string" ? fields.status.trim().toLowerCase() : "";
  if (["error", "failed", "failure"].includes(status)) return true;
  if (fields.is_error === true || fields.isError === true || fields.hasError === true) return true;
  const error = fields.error;
  if (error === undefined || error === null || error === false) return false;
  if (typeof error === "string") return error.trim() !== "";
  return true;
}

// -> "Stop" | "StopFailure" | "Interrupt" | "StopPending" | "StopInconclusive"
function classifyAntigravityStop(input) {
  const fields = input && typeof input === "object" ? input : {};
  const reason = typeof fields.terminationReason === "string" ? fields.terminationReason.trim().toLowerCase() : "";
  const fullyIdle = typeof fields.fullyIdle === "boolean" ? fields.fullyIdle : null;
  const continuation = fields.continuationActive === true || fields.isContinuation === true;
  const errored = hasErrorIndicator(fields);

  if (reason === "user_canceled" || reason === "user_cancelled") return errored ? "StopFailure" : "Interrupt";
  if (errored) return "StopFailure";
  if (FAILURE_REASONS.has(reason)) return "StopFailure";
  if (continuation) return "StopPending";
  if (reason === "no_tool_call" || reason === "model_stop") {
    if (fullyIdle === true) return "Stop";
    if (fullyIdle === false) return "StopPending";
    return "StopInconclusive";
  }
  if (fullyIdle === false) return "StopPending";
  return "StopInconclusive";
}

// Reduz o stdin do hook aos campos seguros que o classificador usa (sem conteúdo da conversa).
function pickAntigravityStopFields(stdinData) {
  const d = stdinData && typeof stdinData === "object" ? stdinData : {};
  const out = {};
  if (typeof d.terminationReason === "string" && SAFE_REASON.test(d.terminationReason.trim())) {
    out.terminationReason = d.terminationReason.trim();
  }
  if (typeof d.fullyIdle === "boolean") out.fullyIdle = d.fullyIdle;
  if (d.continuationActive === true || d.isContinuation === true) out.continuationActive = true;
  if (hasErrorIndicator(d)) out.hasError = true;
  if (Number.isInteger(d.executionNum) && d.executionNum >= 0) out.executionNum = d.executionNum;
  return out;
}

module.exports = {
  classifyAntigravityStop,
  pickAntigravityStopFields,
};
