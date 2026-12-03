"use strict";

// Eventos dos agentes na cabana (docs/roadmap/eventos-agentes-cabana.md).
// Fixtures 100% fictícias: ids opacos, nenhum comando, prompt, pasta real ou segredo.
// Cobre os 5 critérios de aceite e as regras negativas (PostInvocation, falha, interrupção,
// perda de fonte, deduplicação, atraso e um único mascote por provedor).

const test = require("node:test");
const assert = require("node:assert/strict");

const { createHabitatRuntime } = require("../src/habitat/habitat-runtime");
const { createHabitatProviderAggregator } = require("../src/habitat/provider-aggregator");
const { normalizeHookPayloadToAggregatorEvent } = require("../src/habitat/habitat-adapters");
const { buildLumenSummary } = require("../src/habitat/habitat-lumen-bridge");

const PROVIDERS = ["claude", "codex", "antigravity"];
const WALK_AND_HOLD_MS = 5000; // celebração (1,5 s) + volta pela porta (0,7 s) + porta fechando, com folga

function createWorld(options = {}) {
  const transitions = [];
  const permissionCalls = [];
  const runtime = createHabitatRuntime({
    isPidAlive: options.isPidAlive,
    onStateTransition: ({ provider, state }) => transitions.push({ provider, state }),
    onPermissionRequest: options.onPermissionRequest
      ? async (payload) => {
          permissionCalls.push(payload.id || payload.requestId || null);
          return options.onPermissionRequest(payload);
        }
      : undefined
  });
  let clock = 1_000_000;
  const world = {
    runtime,
    transitions,
    permissionCalls,
    now: () => clock,
    // Avança o relógio em passos curtos, como o laço do palco, para a máquina de cena andar de verdade.
    advance(ms) {
      const step = 250;
      for (let done = 0; done < ms; done += step) {
        clock += Math.min(step, ms - done);
        runtime.reconcile(clock);
      }
      return clock;
    },
    send(provider, event, extra = {}) {
      clock += 10;
      return runtime.handleHttpEvent({ provider, event, sessionId: "s1", timestampMs: clock, ...extra }, clock);
    },
    snap() {
      return runtime.getSnapshot(clock);
    },
    scene(provider) {
      return world.snap().scene.residents[provider];
    },
    aggregated(provider) {
      return world.snap().aggregator.residents[provider];
    },
    count(provider, state) {
      return transitions.filter((t) => t.provider === provider && t.state === state).length;
    },
    outsideProviders() {
      const residents = world.snap().scene.residents;
      return PROVIDERS.filter((p) => residents[p].presence !== "inside");
    }
  };
  return world;
}

// ---------------------------------------------------------------------------
// Critério 1 — sessão sem tarefa continua 000; uma tarefa tira só o mascote certo, sem aviso.
// ---------------------------------------------------------------------------

test("C1: abrir sessões sem tarefa mantém a cena 000 (cabana fechada, ninguém fora)", () => {
  const w = createWorld();
  w.send("claude", "SessionStart", { sessionId: "claude-a" });
  w.send("codex", "SessionStart", { sessionId: "codex-a" });
  w.send("antigravity", "SessionStart", { sessionId: "agy-a" });
  w.advance(WALK_AND_HOLD_MS);

  const snap = w.snap();
  assert.equal(snap.scene.cottage.lights, "night");
  assert.equal(snap.scene.cottage.door, "closed");
  assert.deepEqual(w.outsideProviders(), []);
  for (const p of PROVIDERS) {
    assert.equal(snap.aggregator.residents[p].activeSessionCount, 0);
    assert.equal(snap.aggregator.residents[p].totalSessionCount, 1);
  }
  assert.deepEqual(w.transitions.filter((t) => t.state !== "idle" && t.state !== "offline"), []);
});

test("C1: rodar uma tarefa tira só o mascote do provedor, sem aviso (sem done/waiting/needs_approval)", () => {
  const w = createWorld();
  w.send("claude", "SessionStart", { sessionId: "claude-a" });
  w.send("codex", "SessionStart", { sessionId: "codex-a" });
  w.send("codex", "UserPromptSubmit", { sessionId: "codex-a" });
  w.advance(1000);

  assert.deepEqual(w.outsideProviders(), ["codex"]);
  assert.equal(w.scene("codex").logicalState, "busy");
  assert.equal(w.scene("claude").presence, "inside");
  const alertStates = new Set(["done", "waiting_input", "needs_approval", "error"]);
  assert.deepEqual(w.transitions.filter((t) => alertStates.has(t.state)), []);
});

test("C1: Antigravity PreInvocation e Codex task_started (rollout) iniciam o trabalho do provedor certo", () => {
  const w = createWorld();
  w.send("antigravity", "PreInvocation", { sessionId: "agy-a" });
  w.advance(1000);
  assert.deepEqual(w.outsideProviders(), ["antigravity"]);

  const line = JSON.stringify({ type: "event_msg", subType: "task_started", sessionId: "codex-a", timestampMs: w.now() + 5 });
  w.runtime.ingestRolloutLine(line, w.now() + 5);
  w.advance(1000);
  assert.deepEqual(w.outsideProviders().sort(), ["antigravity", "codex"]);
  assert.equal(w.scene("claude").presence, "inside");
});

// ---------------------------------------------------------------------------
// Critério 2 — o pedido repetido gera um destaque; responder, cancelar ou expirar remove, sem ação automática.
// ---------------------------------------------------------------------------

test("C2: o mesmo pedido recebido duas vezes gera um destaque só", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  const first = w.send("claude", "PermissionRequest", { requestId: "pedido-1" });
  const second = w.send("claude", "PermissionRequest", { requestId: "pedido-1" });

  assert.equal(first.accepted, true);
  assert.equal(second.accepted, false);
  assert.equal(w.count("claude", "needs_approval"), 1);
  assert.equal(w.aggregated("claude").sessions.filter((s) => s.pendingPermission).length, 1);
  assert.equal(w.aggregated("claude").state, "needs_approval");
});

test("C2: duas chamadas ao fluxo de permissão com o mesmo id abrem um aviso só e dão a mesma decisão", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const w = createWorld({ onPermissionRequest: () => gate });
  w.send("codex", "UserPromptSubmit", { sessionId: "codex-a" });

  const payload = { provider: "codex", sessionId: "codex-a", event: "PermissionRequest", id: "perm-fixture-1" };
  const a = w.runtime.handlePermissionRequest({ ...payload });
  const b = w.runtime.handlePermissionRequest({ ...payload });
  release("allow");
  const [ra, rb] = await Promise.all([a, b]);

  assert.deepEqual(w.permissionCalls, ["perm-fixture-1"]);
  assert.deepEqual(ra, { decision: "allow" });
  assert.deepEqual(rb, { decision: "allow" });
  assert.equal(w.count("codex", "needs_approval"), 1);
});

test("C2: responder (allow ou deny) no fluxo existente remove o destaque; a decisão é só a do usuário", async () => {
  for (const answer of ["allow", "deny"]) {
    const w = createWorld({ onPermissionRequest: async () => answer });
    w.send("claude", "UserPromptSubmit");
    const result = await w.runtime.handlePermissionRequest({
      provider: "claude", sessionId: "s1", event: "PermissionRequest", id: `perm-${answer}`
    });
    assert.deepEqual(result, { decision: answer });
    assert.equal(w.aggregated("claude").state, "busy", `${answer}: o destaque sai e o trabalho continua`);
    assert.equal(w.aggregated("claude").sessions[0].pendingPermission, false);
  }
});

test("C2: pedido já respondido que chega de novo não reabre destaque nem aviso, e nunca aprova sozinho", async () => {
  const w = createWorld({ onPermissionRequest: async () => "deny" });
  w.send("claude", "UserPromptSubmit");
  const payload = { provider: "claude", sessionId: "s1", event: "PermissionRequest", id: "perm-tardio" };
  await w.runtime.handlePermissionRequest({ ...payload });
  const again = await w.runtime.handlePermissionRequest({ ...payload });

  assert.deepEqual(again, { decision: "ask" }, "sem decisão nova: devolve ao fluxo nativo");
  assert.deepEqual(w.permissionCalls, ["perm-tardio"], "o aviso não abre de novo");
  assert.notEqual(w.aggregated("claude").state, "needs_approval");
});

test("C2: sem aviso configurado ou sem resposta, a decisão é 'ask' (nada é aprovado automaticamente)", async () => {
  const semAviso = createWorld();
  assert.deepEqual(
    await semAviso.runtime.handlePermissionRequest({ provider: "claude", sessionId: "s1", event: "PermissionRequest", id: "p-1" }),
    { decision: "ask" }
  );
  const expirou = createWorld({ onPermissionRequest: async () => "ask" });
  assert.deepEqual(
    await expirou.runtime.handlePermissionRequest({ provider: "claude", sessionId: "s1", event: "PermissionRequest", id: "p-2" }),
    { decision: "ask" }
  );
});

test("C2: cancelar (interrupção do turno ou setPendingPermission false) remove o destaque sem celebrar", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.send("claude", "PermissionRequest", { requestId: "pedido-2" });
  assert.equal(w.aggregated("claude").state, "needs_approval");
  w.send("claude", "TurnAborted");
  assert.equal(w.aggregated("claude").state, "idle");
  assert.equal(w.aggregated("claude").sessions[0].pendingPermission, false);
  assert.equal(w.count("claude", "done"), 0);

  const agg = createHabitatProviderAggregator();
  agg.ingestEvent({ provider: "codex", sessionId: "c1", type: "UserPromptSubmit", timestampMs: 1 }, 1);
  agg.ingestEvent({ provider: "codex", sessionId: "c1", type: "PermissionRequest", requestId: "r1", timestampMs: 2 }, 2);
  agg.setPendingPermission({ provider: "codex", sessionId: "c1", pending: true, requestId: "r1" }, 2);
  assert.equal(agg.getSnapshot(3).residents.codex.state, "needs_approval");
  agg.setPendingPermission({ provider: "codex", sessionId: "c1", pending: false, requestId: "r1" }, 4);
  assert.equal(agg.getSnapshot(5).residents.codex.state, "busy");
  assert.equal(agg.ingestEvent({ provider: "codex", sessionId: "c1", type: "PermissionRequest", requestId: "r1", timestampMs: 6 }, 6), false);
});

test("C2: pedido sem resposta expira e o destaque sai, sem aprovar nada", () => {
  const agg = createHabitatProviderAggregator({ pendingTtlMs: 60_000 });
  agg.ingestEvent({ provider: "antigravity", sessionId: "a1", type: "PreInvocation", timestampMs: 1 }, 1);
  agg.ingestEvent({ provider: "antigravity", sessionId: "a1", type: "PermissionRequest", requestId: "r9", timestampMs: 2 }, 100);
  agg.setPendingPermission({ provider: "antigravity", sessionId: "a1", pending: true, requestId: "r9" }, 100);
  assert.equal(agg.getSnapshot(30_000).residents.antigravity.state, "needs_approval");
  const depois = agg.getSnapshot(61_000).residents.antigravity;
  assert.equal(depois.state, "busy");
  assert.equal(depois.sessions[0].pendingPermission, false);
  assert.equal(agg.ingestEvent({ provider: "antigravity", sessionId: "a1", type: "PermissionRequest", requestId: "r9", timestampMs: 3 }, 61_500), false);
});

test("C2: silêncio não vira pedido (sem Elicitation/PermissionRequest explícito, nunca há destaque)", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.advance(10 * 60 * 1000);
  assert.equal(w.count("claude", "waiting_input"), 0);
  assert.equal(w.count("claude", "needs_approval"), 0);
});

// ---------------------------------------------------------------------------
// Critério 3 — fim do turno: uma conclusão e recolhimento; novo turno sai de novo; fim de sessão não comemora.
// ---------------------------------------------------------------------------

test("C3: terminar o turno com a sessão aberta dá uma conclusão e recolhe; um novo turno faz o mascote sair de novo", () => {
  const w = createWorld();
  w.send("claude", "SessionStart");
  w.send("claude", "UserPromptSubmit");
  w.advance(1000);
  assert.equal(w.scene("claude").presence, "outside");

  w.send("claude", "Stop");
  assert.equal(w.count("claude", "done"), 1);
  w.advance(WALK_AND_HOLD_MS);

  assert.deepEqual(w.outsideProviders(), [], "recolhido: 000");
  assert.equal(w.snap().scene.cottage.lights, "night");
  assert.equal(w.aggregated("claude").totalSessionCount, 1, "a sessão (IDE) continua aberta");

  w.send("claude", "UserPromptSubmit");
  w.advance(1000);
  assert.deepEqual(w.outsideProviders(), ["claude"]);
  assert.equal(w.count("claude", "done"), 1, "sair de novo não comemora");
});

test("C3: encerrar a sessão sem trabalho depois do fim do turno não gera outra comemoração", () => {
  const w = createWorld();
  w.send("codex", "SessionStart", { sessionId: "codex-a" });
  w.send("codex", "UserPromptSubmit", { sessionId: "codex-a" });
  w.send("codex", "Stop", { sessionId: "codex-a" });
  w.advance(WALK_AND_HOLD_MS);
  const doneAntes = w.count("codex", "done");
  w.send("codex", "SessionEnd", { sessionId: "codex-a" });
  w.advance(WALK_AND_HOLD_MS);

  assert.equal(doneAntes, 1);
  assert.equal(w.count("codex", "done"), 1);
  assert.equal(w.aggregated("codex").totalSessionCount, 0);
  assert.deepEqual(w.outsideProviders(), []);
});

test("C3: conclusão duplicada (mesma rodada) comemora uma vez só", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.send("claude", "Stop");
  const dup = w.send("claude", "Stop");
  const retry = w.send("claude", "Stop", { turnId: "turno-1" });
  assert.equal(dup.accepted, false);
  assert.equal(retry.accepted, false);
  assert.equal(w.count("claude", "done"), 1);

  const agg = createHabitatProviderAggregator();
  agg.ingestEvent({ provider: "codex", sessionId: "c1", type: "task_started", state: "busy", turnId: "t1", timestampMs: 1 }, 1);
  agg.ingestEvent({ provider: "codex", sessionId: "c1", type: "Stop", state: "done", turnId: "t1", timestampMs: 2 }, 2);
  assert.equal(agg.ingestEvent({ provider: "codex", sessionId: "c1", type: "task_started", state: "busy", turnId: "t1", timestampMs: 3 }, 3), false,
    "evento atrasado do mesmo turno não reabre a rodada");
  assert.equal(agg.getSnapshot(4).residents.codex.state, "done");
});

test("C3: duas rodadas na mesma sessão contam rodadas distintas, cada uma com uma conclusão", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.send("claude", "Stop");
  w.advance(WALK_AND_HOLD_MS);
  w.send("claude", "UserPromptSubmit");
  w.send("claude", "Stop");
  assert.equal(w.count("claude", "done"), 2);
  assert.equal(w.aggregated("claude").sessions[0].round, 2);
});

// ---------------------------------------------------------------------------
// Critério 4 — um mascote por provedor; sessões e provedores independentes; evento atrasado não traz de volta.
// ---------------------------------------------------------------------------

test("C4: duas sessões do mesmo provedor: terminar uma mantém um único mascote fora enquanto a outra trabalha", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit", { sessionId: "claude-a" });
  w.send("claude", "UserPromptSubmit", { sessionId: "claude-b" });
  w.advance(1000);
  w.send("claude", "Stop", { sessionId: "claude-a" });
  w.advance(WALK_AND_HOLD_MS);

  assert.deepEqual(w.outsideProviders(), ["claude"]);
  assert.equal(w.scene("claude").logicalState, "busy");
  assert.equal(w.count("claude", "done"), 0, "só a última rodada ativa conclui");
  assert.equal(w.aggregated("claude").activeSessionCount, 1);

  w.send("claude", "Stop", { sessionId: "claude-b" });
  assert.equal(w.count("claude", "done"), 1);
});

test("C4: com dois provedores ativos, terminar um não recolhe o outro", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.send("codex", "UserPromptSubmit", { sessionId: "codex-a" });
  w.advance(1000);
  w.send("claude", "Stop");
  w.advance(WALK_AND_HOLD_MS);

  assert.deepEqual(w.outsideProviders(), ["codex"]);
  assert.equal(w.scene("codex").logicalState, "busy");
});

test("C4: evento atrasado depois do fim do turno ou da sessão não traz o mascote de volta", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.send("claude", "Stop");
  w.advance(WALK_AND_HOLD_MS);
  for (const late of ["PostToolUse", "PreToolUse", "SubagentStop"]) {
    const r = w.send("claude", late);
    assert.equal(r.accepted, false, `${late} atrasado é ignorado`);
  }
  w.advance(1000);
  assert.deepEqual(w.outsideProviders(), []);

  w.send("codex", "UserPromptSubmit", { sessionId: "codex-a" });
  w.send("codex", "SessionEnd", { sessionId: "codex-a" });
  const lateAfterEnd = w.send("codex", "PostToolUse", { sessionId: "codex-a" });
  w.advance(1000);
  assert.equal(lateAfterEnd.accepted, false);
  assert.equal(w.aggregated("codex").totalSessionCount, 0, "a sessão encerrada não é recriada");
  assert.deepEqual(w.outsideProviders(), []);
});

test("C4: uma sessão encerrada pode voltar só com um novo início explícito mais novo que o fim", () => {
  const agg = createHabitatProviderAggregator();
  agg.ingestEvent({ provider: "claude", sessionId: "c1", type: "UserPromptSubmit", timestampMs: 10 }, 10);
  agg.ingestEvent({ provider: "claude", sessionId: "c1", type: "SessionEnd", timestampMs: 20 }, 20);
  assert.equal(agg.ingestEvent({ provider: "claude", sessionId: "c1", type: "UserPromptSubmit", timestampMs: 15 }, 21), false,
    "início mais antigo que o fim é atraso");
  assert.equal(agg.getSnapshot(22).residents.claude.totalSessionCount, 0);
  assert.equal(agg.ingestEvent({ provider: "claude", sessionId: "c1", type: "UserPromptSubmit", timestampMs: 30 }, 30), true);
  assert.equal(agg.getSnapshot(31).residents.claude.state, "busy");
});

test("C4: nunca dois mascotes do mesmo provedor (um morador por provedor, qualquer número de sessões)", () => {
  const w = createWorld();
  for (const id of ["a", "b", "c", "d"]) {
    w.send("claude", "UserPromptSubmit", { sessionId: `claude-${id}` });
    w.send("codex", "UserPromptSubmit", { sessionId: `codex-${id}` });
    w.send("antigravity", "PreInvocation", { sessionId: `agy-${id}` });
  }
  w.advance(1000);
  const residents = w.snap().scene.residents;
  assert.deepEqual(Object.keys(residents).sort(), [...PROVIDERS].sort());
  for (const p of PROVIDERS) {
    assert.equal(residents[p].presence, "outside");
    assert.equal(w.aggregated(p).activeSessionCount, 4);
  }
  const characters = PROVIDERS.map((p) => residents[p].character);
  assert.equal(new Set(characters).size, 3, "cada provedor tem o seu mascote, sem repetição");
});

// ---------------------------------------------------------------------------
// Critério 5 — queda da fonte, interrupção e falha não geram conclusão.
// ---------------------------------------------------------------------------

test("C5: queda da fonte (processo morto ou sem eventos) nunca comemora", () => {
  let alive = true;
  const w = createWorld({ isPidAlive: () => alive });
  w.send("claude", "UserPromptSubmit", { pid: 4321 });
  w.advance(1000);
  assert.equal(w.scene("claude").presence, "outside");

  alive = false;
  w.advance(WALK_AND_HOLD_MS);
  assert.equal(w.aggregated("claude").totalSessionCount, 0);
  assert.equal(w.count("claude", "done"), 0);
  assert.deepEqual(w.outsideProviders(), []);

  const agg = createHabitatProviderAggregator({ staleActiveMs: 1000 });
  agg.ingestEvent({ provider: "codex", sessionId: "c1", type: "UserPromptSubmit", timestampMs: 1 }, 1);
  const prazo = agg.getSnapshot(5000).residents.codex;
  assert.equal(prazo.state, "idle", "prazo vencido é expirado, não sucesso");
  assert.notEqual(prazo.state, "done");

  const semFonte = createHabitatProviderAggregator();
  semFonte.setIntegrationHealth("antigravity", "unknown", 1);
  assert.equal(semFonte.getSnapshot(2).residents.antigravity.state, "unknown");
});

test("C5: interrupção (turno abortado) não comemora e fecha a rodada", () => {
  const w = createWorld();
  w.send("codex", "UserPromptSubmit", { sessionId: "codex-a" });
  w.send("codex", "TurnAborted", { sessionId: "codex-a" });
  assert.equal(w.aggregated("codex").state, "idle");
  const lateStop = w.send("codex", "Stop", { sessionId: "codex-a" });
  w.advance(WALK_AND_HOLD_MS);
  assert.equal(lateStop.accepted, false);
  assert.equal(w.count("codex", "done"), 0);
  assert.deepEqual(w.outsideProviders(), []);

  const rollout = createWorld();
  rollout.runtime.ingestRolloutLine(JSON.stringify({ type: "event_msg", subType: "task_started", sessionId: "x1", timestampMs: 10 }), 10);
  rollout.runtime.ingestRolloutLine(JSON.stringify({ type: "event_msg", subType: "turn_aborted", sessionId: "x1", timestampMs: 20 }), 20);
  assert.equal(rollout.count("codex", "done"), 0);
});

test("C5: falha do turno não comemora, e um Stop atrasado depois dela também não", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.send("claude", "StopFailure");
  assert.equal(w.aggregated("claude").state, "error");
  const lateStop = w.send("claude", "Stop");
  assert.equal(lateStop.accepted, false);
  assert.equal(w.count("claude", "done"), 0);

  const terminal = createHabitatProviderAggregator();
  terminal.ingestEvent({ provider: "codex", sessionId: "c1", type: "task_started", state: "busy", timestampMs: 1 }, 1);
  terminal.ingestEvent({ provider: "codex", sessionId: "c1", type: "StopFailure", state: "error", errorNeedsAction: false, timestampMs: 2 }, 2);
  assert.equal(terminal.getSnapshot(3).residents.codex.state, "error");
  assert.equal(terminal.getSnapshot(3000).residents.codex.state, "idle");
});

test("C5: falha de uma ferramenta no meio do turno não encerra a rodada", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit");
  w.send("claude", "PostToolUseFailure");
  const retry = w.send("claude", "PostToolUse");
  assert.equal(retry.accepted, true);
  assert.equal(w.aggregated("claude").state, "busy");
  w.send("claude", "Stop");
  assert.equal(w.count("claude", "done"), 1);
});

test("Antigravity: PostInvocation não é conclusão (nem dispara done, nem recolhe o mascote no meio do turno)", () => {
  const w = createWorld();
  w.send("antigravity", "PreInvocation", { sessionId: "agy-a" });
  w.send("antigravity", "PostInvocation", { sessionId: "agy-a" });
  w.advance(1000);
  assert.equal(w.aggregated("antigravity").state, "busy");
  assert.equal(w.count("antigravity", "done"), 0);
  assert.deepEqual(w.outsideProviders(), ["antigravity"]);

  w.send("antigravity", "PreInvocation", { sessionId: "agy-a" });
  w.send("antigravity", "PostInvocation", { sessionId: "agy-a" });
  assert.equal(w.count("antigravity", "done"), 0);

  // Um Stop sem os campos estruturados (terminationReason/fullyIdle) é inconclusivo: não comemora.
  w.send("antigravity", "Stop", { sessionId: "agy-a" });
  assert.equal(w.count("antigravity", "done"), 0, "Stop sem resultado confirmado não conclui");

  w.send("antigravity", "PreInvocation", { sessionId: "agy-a" });
  w.send("antigravity", "Stop", { sessionId: "agy-a", stop: { terminationReason: "NO_TOOL_CALL", fullyIdle: true } });
  assert.equal(w.count("antigravity", "done"), 1, "só o Stop com sucesso confirmado conclui");
});

test("Antigravity: PostInvocation sozinho (com qualquer estado) nunca conclui nem tira o mascote", () => {
  const agg = createHabitatProviderAggregator();
  for (const state of ["idle", "done", "attention", "busy", undefined]) {
    agg.ingestEvent({ provider: "antigravity", sessionId: `a-${state}`, type: "PostInvocation", state, timestampMs: 1 }, 1);
  }
  const snap = agg.getSnapshot(2).residents.antigravity;
  assert.notEqual(snap.state, "done");
  assert.equal(snap.activeSessionCount, 0);
  const normalizado = normalizeHookPayloadToAggregatorEvent({ provider: "antigravity", event: "PostInvocation", state: "done" });
  const agg2 = createHabitatProviderAggregator();
  agg2.ingestEvent({ ...normalizado, sessionId: "a-1" }, 1);
  assert.notEqual(agg2.getSnapshot(2).residents.antigravity.state, "done");
});

// ---------------------------------------------------------------------------
// Contratos preservados.
// ---------------------------------------------------------------------------

test("o resumo do Lumen mantém o contrato (schema 1, 4 campos por provedor, sem ids) com as novas rodadas", () => {
  const w = createWorld();
  w.send("claude", "UserPromptSubmit", { sessionId: "SEGREDO-ID", turnId: "turno-secreto", cwd: "/tmp/pasta-secreta" });
  w.send("claude", "PermissionRequest", { sessionId: "SEGREDO-ID", requestId: "pedido-secreto" });
  w.advance(1000);
  const summary = buildLumenSummary(w.snap(), 123);
  assert.equal(summary.schema, 1);
  assert.deepEqual(Object.keys(summary.provedores).sort(), [...PROVIDERS].sort());
  for (const p of PROVIDERS) {
    assert.deepEqual(Object.keys(summary.provedores[p]).sort(), ["estado", "fora", "pendente", "sessoes"]);
  }
  assert.deepEqual(summary.provedores.claude, { fora: true, estado: "waiting", pendente: true, sessoes: 1 });
  const text = JSON.stringify(summary);
  assert.ok(!/SEGREDO|secreto|turno|pedido/.test(text), "nenhum id vaza pela rota do Lumen");
});

test("a normalização só repassa ids opacos de turno e de pedido (nada de comando, prompt ou resumo)", () => {
  const ev = normalizeHookPayloadToAggregatorEvent({
    provider: "claude", event: "PermissionRequest", sessionId: "s1", id: "perm-1", turn_id: "t-1",
    command: "rm -rf /nao-existe", prompt: "texto fictício"
  });
  assert.equal(ev.requestId, "perm-1");
  assert.equal(ev.turnId, "t-1");
  assert.ok(!("command" in ev) && !("prompt" in ev));
  const comum = normalizeHookPayloadToAggregatorEvent({ provider: "claude", event: "PostToolUse", id: "qualquer" });
  assert.equal(comum.requestId, null, "só PermissionRequest/Elicitation usam o id genérico como pedido");
});

test("cena: a mesma conclusão repetida não rearma a comemoração (uma só)", () => {
  const { createHabitatSceneMachine, TERMINAL_ERROR_MS } = require("../src/habitat/scene-machine");
  const manifest = {
    doorAnchor: { x: 160, y: 120 },
    stations: {
      claude: { character: "clawd", anchor: { x: 70, y: 130 } },
      codex: { character: "cloudling", anchor: { x: 160, y: 145 } },
      antigravity: { character: "atom", anchor: { x: 250, y: 130 } }
    }
  };
  const machine = createHabitatSceneMachine({ manifest });
  machine.setProviderState("claude", { state: "busy" }, 0);
  machine.tick(1000);
  machine.setProviderState("claude", { state: "done" }, 1000);
  machine.setProviderState("claude", { state: "done" }, 1000 + TERMINAL_ERROR_MS - 100);
  const snap = machine.getSnapshot(1000 + TERMINAL_ERROR_MS + 10);
  assert.equal(snap.residents.claude.presence, "entering", "o segundo done não prolongou a comemoração");
});
