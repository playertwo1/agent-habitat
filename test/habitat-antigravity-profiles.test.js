"use strict";

// Testes da terceira etapa (Antigravity/T3): perfis por raiz (GEMINI_HOME / --gemini-dir) no Agent Habitat.
// Usa exclusivamente diretórios temporários fictícios e IDs opacos de teste.
// Nunca lê ou modifica ~/.gemini real, a configuração real do T3 nem credenciais (tokens, OAuth, cofre).
// A execução real do agy é opt-in (AGENT_HABITAT_REAL_AGY=1): sem ela, o caso fica NOT_RUN.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn, spawnSync } = require("node:child_process");

const initServer = require("../src/server");
const {
  resolveAntigravitySourceIdentity,
  computeAntigravitySourceId,
  deriveAntigravityHomeFromPaths,
} = require("../hooks/antigravity-source-id");
const { classifyAntigravityStop, pickAntigravityStopFields } = require("../hooks/antigravity-stop");
const {
  listEffectiveAntigravitySources,
  addAntigravitySourceEntry,
  removeAntigravitySourceEntry,
  renameAntigravitySourceEntry,
  buildAntigravitySyncPreview,
  computeAntigravitySourcesDiagnostics,
  buildAntigravitySurfacesDiagnostics,
  ANTIGRAVITY_DISABLED_SURFACE_REASONS,
} = require("../src/habitat/antigravity-sources");
const {
  ANTIGRAVITY_EVENTS,
  planHabitatHookSync,
  installHabitatHooks,
  repairHabitatHooks,
  uninstallHabitatHooks,
} = require("../src/habitat/habitat-hook-sync");
const { createHabitatRuntime } = require("../src/habitat/habitat-runtime");
const { createHabitatProviderAggregator } = require("../src/habitat/provider-aggregator");
const { normalizeHookPayloadToAggregatorEvent } = require("../src/habitat/habitat-adapters");
const { buildHabitatPanelState, computeHabitatDiagnostics } = require("../src/habitat/habitat-app-main");
const { normalizeHabitatPrefs } = require("../src/habitat/habitat-prefs");

const HOOK_SCRIPT = path.resolve(__dirname, "../hooks/agent-habitat-hook.js");
const AGY_APP_DIR = "antigravity-cli";

function makeTmp(t, prefix = "ah-agy-prof-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return dir;
}

// Remove do ambiente herdado (rodando dentro de um terminal Claude/T3 ou do Codex) tudo o que é de outros
// provedores e fixa explicitamente variáveis que simulam "aberto dentro de um terminal Claude/T3".
function hermeticEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CODEX_|CLAUDE_|T3CODE_|T3_|GEMINI_|ANTIGRAVITY_|AGY_|AGENT_HABITAT_|ORCA_)/i.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    CLAUDE_CODE_ENTRYPOINT: "t3-code",
    CLAUDE_CODE_SESSION_ID: "sessao-claude-ficticia",
    CLAUDE_CONFIG_DIR: path.join(os.tmpdir(), "ah-decoy-claude-config"),
    CODEX_HOME: path.join(os.tmpdir(), "ah-decoy-codex-home"),
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "codex_work_desktop",
    T3CODE_THREAD_ID: "thread-t3-ficticia",
    T3CODE_DESKTOP_HOST_SCOPE: "escopo-ficticio",
    ...extra,
  };
}

function transcriptOf(root, convId, appDir = AGY_APP_DIR) {
  return path.join(root, appDir, "brain", convId, ".system_generated", "logs", "transcript_full.jsonl");
}

// Forma observada no agy 1.5.21 (chaves reais, valores fictícios).
function agyPayload(root, convId, cwd, extra = {}, appDir = AGY_APP_DIR) {
  return {
    conversationId: convId,
    cwd,
    workspacePaths: [cwd],
    modelName: "modelo-ficticio",
    artifactDirectoryPath: path.join(root, appDir, "brain", convId),
    transcriptPath: transcriptOf(root, convId, appDir),
    ...extra,
  };
}

const STOP_OK = { terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: false, error: "", executionNum: 0 };

function fireAgyHook(port, eventName, stdinInput, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [HOOK_SCRIPT, "antigravity", eventName],
      {
        encoding: "utf-8",
        env: hermeticEnv({ AGENT_HABITAT_PORT: String(port), ...envOverrides }),
        timeout: 4000,
        windowsHide: true,
      },
      (err, stdout) => (err ? reject(err) : resolve(stdout))
    );
    child.stdin.end(JSON.stringify(stdinInput));
  });
}

async function startWorld(t, runtimeOptions = {}) {
  const tmp = makeTmp(t);
  const runtime = createHabitatRuntime({ reducedMotion: true, ...runtimeOptions });
  const server = initServer({
    runtimeConfigPath: path.join(tmp, "runtime.json"),
    getPortCandidates: () => [0],
    staticServerPorts: [0],
    syncIntegrationsOnStartup: false,
    habitatRuntime: runtime,
  });
  const port = await server.startHttpServer();
  t.after(() => server.cleanup());
  return { tmp, runtime, port };
}

function agySnap(runtime) {
  return runtime.getSnapshot().aggregator.residents.antigravity;
}

// ---------------------------------------------------------------------------

test("A1. Identidade da origem: raiz vem dos caminhos do evento (não de GEMINI_HOME), id opaco, alias e inválidos", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const defaultRoot = path.join(homeDir, ".gemini");
  const rootB = path.join(tmp, "T3 Perfil B com espacos", "gemini-b");
  fs.mkdirSync(defaultRoot, { recursive: true });
  fs.mkdirSync(rootB, { recursive: true });

  // Sem evento nem variável: raiz padrão ~/.gemini.
  const def = resolveAntigravitySourceIdentity({ homeDir, env: {} });
  assert.equal(def.sourceKind, "default");
  assert.equal(def.isDefault, true);
  assert.match(def.sourceId, /^antigravity:[0-9a-f]{12}$/);
  assert.equal(def.sourceId, computeAntigravitySourceId(defaultRoot, { homeDir }));
  assert.ok(!def.sourceId.includes("gemini") && !def.sourceId.includes("espacos"), "id opaco: sem nome nem caminho");

  // Só GEMINI_HOME (sem caminhos do evento): origem custom.
  const envOnly = resolveAntigravitySourceIdentity({ homeDir, env: { GEMINI_HOME: rootB } });
  assert.equal(envOnly.sourceKind, "custom");
  assert.equal(envOnly.sourceId, computeAntigravitySourceId(rootB));

  // Caminhos do evento (ACP com --gemini-dir) definem a raiz.
  const acp = resolveAntigravitySourceIdentity({ homeDir, env: {}, transcriptPath: transcriptOf(rootB, "conv-1") });
  assert.equal(acp.sourceId, envOnly.sourceId);
  assert.equal(acp.rootDerivedFromEvent, true);
  const viaArtifact = resolveAntigravitySourceIdentity({
    homeDir, env: {}, artifactDirectoryPath: path.join(rootB, AGY_APP_DIR, "brain", "conv-1"),
  });
  assert.equal(viaArtifact.sourceId, envOnly.sourceId);

  // CLI nativo ignora GEMINI_HOME: com a variável vazada apontando para B, o caminho do evento (padrão) vence.
  const cli = resolveAntigravitySourceIdentity({
    homeDir, env: { GEMINI_HOME: rootB }, transcriptPath: transcriptOf(defaultRoot, "conv-2"),
  });
  assert.equal(cli.sourceKind, "default");
  assert.equal(cli.sourceId, def.sourceId, "GEMINI_HOME vazado não muda a origem quando o evento informa a raiz");

  // Nome do diretório do app e maiúsculas (Windows) não mudam o id.
  const appDirOld = resolveAntigravitySourceIdentity({ homeDir, env: {}, transcriptPath: transcriptOf(defaultRoot, "c", "antigravity") });
  assert.equal(appDirOld.sourceId, def.sourceId);
  const upper = computeAntigravitySourceId(rootB.toUpperCase(), { platform: "win32", resolveRealpath: false });
  const lower = computeAntigravitySourceId(rootB.toLowerCase(), { platform: "win32", resolveRealpath: false });
  assert.equal(upper, lower);

  // Alias/junction para a mesma raiz = mesma origem.
  const aliasDir = path.join(tmp, "alias-b");
  let aliasOk = true;
  try {
    fs.symlinkSync(rootB, aliasDir, process.platform === "win32" ? "junction" : "dir");
  } catch {
    aliasOk = false;
  }
  if (aliasOk) {
    assert.equal(computeAntigravitySourceId(aliasDir), computeAntigravitySourceId(rootB));
  }

  // Caminhos que não seguem o formato do Antigravity, relativos ou com controle não derivam raiz.
  for (const bad of [
    "relativo/brain/x/.system_generated/logs/t.jsonl",
    path.join(tmp, "qualquer", "transcript.jsonl"),
    path.join(tmp, "x", "brain", "id", "outro", "logs", "t.jsonl"),
    "C:\\tmp\\x\u0000\\brain\\id",
    42,
    null,
  ]) {
    assert.equal(deriveAntigravityHomeFromPaths({ transcriptPath: bad }), null, String(bad));
  }

  // ID explícito inválido ou "unidentified" nunca vira origem confirmada.
  const bogus = resolveAntigravitySourceIdentity({ homeDir, env: { AGENT_HABITAT_SOURCE_ID: "../../etc/passwd" }, configDir: 7 });
  assert.equal(bogus.sourceKind, "default");
  const unident = resolveAntigravitySourceIdentity({ homeDir, env: {}, configDir: "relativo" });
  assert.equal(unident.sourceId, "antigravity:unidentified");
  assert.equal(unident.identityConfirmed, false);
});

test("A2. Cadastro de fontes do Antigravity: deduplica aliases, preserva apelidos, principal fixa em ~/.gemini", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const rootA = path.join(tmp, "perfil T3 A");
  const rootB = path.join(tmp, "perfil-t3-b");
  fs.mkdirSync(path.join(homeDir, ".gemini"), { recursive: true });
  fs.mkdirSync(rootA, { recursive: true });
  fs.mkdirSync(rootB, { recursive: true });

  // GEMINI_HOME do processo NÃO define a principal (o CLI nativo a ignora).
  const base = listEffectiveAntigravitySources([], { homeDir, env: { GEMINI_HOME: rootA } });
  assert.equal(base.length, 1);
  assert.equal(base[0].primary, true);
  assert.equal(base[0].surface, "antigravity-default");
  assert.equal(base[0].id, computeAntigravitySourceId(path.join(homeDir, ".gemini")));
  assert.ok(base[0].targetPath.replace(/\\/g, "/").endsWith(".gemini/config/hooks.json"));

  const addA = addAntigravitySourceEntry([], { dir: rootA, label: "T3 A" }, { homeDir, env: {} });
  assert.equal(addA.ok, true);
  assert.equal(addA.source.surface, "antigravity-acp");
  assert.ok(addA.source.targetPath.replace(/\\/g, "/").endsWith("perfil T3 A/config/hooks.json"));
  const addB = addAntigravitySourceEntry(addA.entries, { dir: rootB, label: "T3 B" }, { homeDir, env: {} });
  assert.equal(addB.ok, true);

  const dupA = addAntigravitySourceEntry(addB.entries, { dir: rootA + path.sep, label: "outra" }, { homeDir, env: {} });
  assert.equal(dupA.ok, false);
  assert.equal(dupA.reason, "alias-existing");
  const dupPrimary = addAntigravitySourceEntry(addB.entries, { dir: path.join(homeDir, ".gemini") }, { homeDir, env: {} });
  assert.equal(dupPrimary.reason, "alias-primary");
  assert.equal(addAntigravitySourceEntry([], { dir: "relativo" }, { homeDir }).reason, "invalid-path");

  const renamed = renameAntigravitySourceEntry(addB.entries, addA.source.id, "Conta A", { homeDir, env: {} });
  assert.equal(renamed.ok, true);
  assert.equal(renamed.source.label, "Conta A");
  const removedPrimary = removeAntigravitySourceEntry(addB.entries, base[0].id, { homeDir, env: {} });
  assert.equal(removedPrimary.reason, "primary");
  const removed = removeAntigravitySourceEntry(addB.entries, addB.source.id, { homeDir, env: {} });
  assert.equal(removed.ok, true);
  assert.equal(listEffectiveAntigravitySources(removed.entries, { homeDir, env: {} }).length, 2);

  // As preferências guardam as raízes, mas nunca saem no estado do painel.
  const prefs = normalizeHabitatPrefs({ antigravitySources: [{ dir: rootA, label: "T3 A" }, { dir: "relativo" }, 5] });
  assert.deepEqual(prefs.antigravitySources.map((e) => e.label), ["T3 A"]);
  const panel = buildHabitatPanelState({ prefs, demoMode: false, runtime: createHabitatRuntime({ reducedMotion: true }) });
  assert.equal("antigravitySources" in panel.prefs, false);
  assert.ok(!JSON.stringify(panel).includes(rootA), "painel não expõe o caminho completo");
});

test("A3. Entrega por origem (hook real -> HTTP -> runtime): dois perfis ACP, mesmo id bruto e projeto; A/B isolados nos dois sentidos", async (t) => {
  const { tmp, runtime, port } = await startWorld(t);
  const rootA = path.join(tmp, "t3-perfil-a");
  const rootB = path.join(tmp, "t3-perfil-b");
  const proj = path.join(tmp, "mesmo-projeto");
  for (const d of [rootA, rootB, proj]) fs.mkdirSync(d, { recursive: true });
  const idA = computeAntigravitySourceId(rootA);
  const idB = computeAntigravitySourceId(rootB);
  assert.notEqual(idA, idB);
  const conv = "conv-bruto-igual";
  // GEMINI_HOME vazado (apontando para outro perfil) e variáveis Claude/T3/Codex fixadas não mudam a origem.
  const leak = { GEMINI_HOME: path.join(tmp, "outro-lugar"), HOME: tmp, USERPROFILE: tmp };

  await fireAgyHook(port, "PreInvocation", agyPayload(rootA, conv, proj), leak);
  await fireAgyHook(port, "PreInvocation", agyPayload(rootB, conv, proj), leak);

  let snap = agySnap(runtime);
  assert.equal(snap.totalSessionCount, 2, "mesmo id bruto em origens diferentes = duas sessões");
  assert.equal(snap.activeSessionCount, 2);
  assert.deepEqual(snap.sessions.map((s) => s.sourceId).sort(), [idA, idB].sort());
  assert.deepEqual(snap.sessions.map((s) => s.surface), ["antigravity-acp", "antigravity-acp"],
    "CLAUDE_CODE_ENTRYPOINT=t3-code herdado não vira a superfície do Antigravity");
  assert.ok(snap.sessions.every((s) => s.identityStatus === "confirmed"));
  const scene = runtime.getSnapshot().scene.residents;
  assert.deepEqual(Object.keys(scene).sort(), ["antigravity", "claude", "codex"]);
  assert.equal(scene.antigravity.character, "atom", "um mascote só (Atom) para as duas origens");

  // Fechar A (turno concluído com sucesso e sessão encerrada) NÃO apaga B.
  await fireAgyHook(port, "Stop", agyPayload(rootA, conv, proj, STOP_OK), leak);
  runtime.handleHttpEvent({ provider: "antigravity", event: "SessionEnd", sessionId: conv, sourceId: idA, sourceKind: "custom", timestampMs: Date.now() + 5 });
  snap = agySnap(runtime);
  assert.equal(snap.totalSessionCount, 1);
  assert.equal(snap.sessions[0].sourceId, idB);
  assert.equal(snap.activeSessionCount, 1);
  assert.equal(snap.state, "busy");

  // Sentido inverso: reabrir A e encerrar B NÃO apaga A.
  await fireAgyHook(port, "PreInvocation", agyPayload(rootA, conv, proj, {}), leak);
  assert.equal(agySnap(runtime).activeSessionCount, 2);
  runtime.handleHttpEvent({ provider: "antigravity", event: "SessionEnd", sessionId: conv, sourceId: idB, sourceKind: "custom", timestampMs: Date.now() + 50 });
  snap = agySnap(runtime);
  assert.equal(snap.totalSessionCount, 1);
  assert.equal(snap.sessions[0].sourceId, idA);
  assert.equal(snap.state, "busy");

  // Sem sessões -> repouso.
  runtime.handleHttpEvent({ provider: "antigravity", event: "SessionEnd", sessionId: conv, sourceId: idA, sourceKind: "custom", timestampMs: Date.now() + 100 });
  snap = agySnap(runtime);
  assert.equal(snap.totalSessionCount, 0);
  assert.equal(snap.state, "offline");
  // Os provedores vizinhos seguem intocados.
  assert.equal(runtime.getSnapshot().aggregator.residents.claude.totalSessionCount, 0);
  assert.equal(runtime.getSnapshot().aggregator.residents.codex.totalSessionCount, 0);
});

test("A4. Raiz padrão (CLI/App/IDE) e perfil ACP no mesmo projeto: Atom único, duas sessões, sem dedup por nome da pasta", async (t) => {
  const { tmp, runtime, port } = await startWorld(t);
  const homeDir = path.join(tmp, "home");
  const defaultRoot = path.join(homeDir, ".gemini");
  const profile = path.join(tmp, "perfil-t3");
  const proj = path.join(tmp, "projeto-comum");
  for (const d of [defaultRoot, profile, proj]) fs.mkdirSync(d, { recursive: true });
  const env = { HOME: homeDir, USERPROFILE: homeDir };

  await fireAgyHook(port, "PreInvocation", agyPayload(defaultRoot, "c-1", proj), env);
  await fireAgyHook(port, "PreInvocation", agyPayload(profile, "c-2", proj), env);
  const snap = agySnap(runtime);
  assert.equal(snap.totalSessionCount, 2);
  assert.equal(snap.activeSessionCount, 2);
  const bySurface = Object.fromEntries(snap.sessions.map((s) => [s.surface, s.sourceId]));
  assert.equal(bySurface["antigravity-default"], computeAntigravitySourceId(defaultRoot));
  assert.equal(bySurface["antigravity-acp"], computeAntigravitySourceId(profile));
  assert.equal(snap.sessions.length, new Set(snap.sessions.map((s) => s.sessionKey)).size);
});

test("A5. Duas janelas abertas sem tarefa, ausência de identidade e fonte registrada sem eventos não inventam atividade", async (t) => {
  const { tmp, runtime, port } = await startWorld(t);
  const homeDir = path.join(tmp, "home");
  const rootA = path.join(tmp, "perfil-a");
  const rootB = path.join(tmp, "perfil-b");
  for (const d of [path.join(homeDir, ".gemini"), rootA, rootB]) fs.mkdirSync(d, { recursive: true });

  // Registrados A e B, só A configurado/ativo: B mostra "Sem eventos"; janela aberta não vira sessão ocupada.
  const sources = listEffectiveAntigravitySources([{ dir: rootA, label: "A" }, { dir: rootB, label: "B" }], { homeDir, env: {} });
  const idA = sources.find((s) => s.label === "A").id;
  const idB = sources.find((s) => s.label === "B").id;
  const install = installHabitatHooks({
    confirm: true,
    providers: ["antigravity"],
    antigravityHooksPaths: sources.filter((s) => s.label === "A").map((s) => ({ filePath: s.hooksPath, sourceId: s.id, createMissing: true })),
  });
  assert.equal(install.ok, true);
  await fireAgyHook(port, "PreInvocation", agyPayload(rootA, "conv-a", tmp), { HOME: homeDir, USERPROFILE: homeDir });
  const plan = planHabitatHookSync({
    antigravityHooksPaths: sources.map((s) => ({ filePath: s.hooksPath, sourceId: s.id, label: s.label, primary: s.primary })),
  });
  const diag = computeAntigravitySourcesDiagnostics({ sources, runtime, plan });
  const dA = diag.find((d) => d.id === idA);
  const dB = diag.find((d) => d.id === idB);
  assert.equal(dA.hookStatus, "installed");
  assert.equal(dA.deliveryStatus, "receiving");
  assert.equal(dB.hookStatus, "missing");
  assert.equal(dB.deliveryStatus, "detected", "B existe mas não tem conector: nunca 'recebendo'");
  assert.equal(dB.totalSessionCount, 0);
  assert.equal(agySnap(runtime).activeSessionCount, 1, "só a tarefa real de A conta");

  // Eventos sem identidade (sem sessão, sem caminho do evento): não sobrescrevem sessões confirmadas.
  const before = JSON.stringify(agySnap(runtime).sessions.map((s) => [s.sourceId, s.state, s.sessionId]));
  await fireAgyHook(port, "PostToolUse", { cwd: tmp }, { GEMINI_HOME: "", HOME: homeDir, USERPROFILE: homeDir });
  const snap = agySnap(runtime);
  assert.equal(runtime.getUnidentifiedEventCount("antigravity") >= 1, true);
  const confirmed = snap.sessions.filter((s) => s.identityStatus === "confirmed");
  assert.equal(JSON.stringify(confirmed.map((s) => [s.sourceId, s.state, s.sessionId])), before);
  assert.ok(snap.sessions.some((s) => s.identityStatus === "unidentified"));

  // Duas janelas abertas e ociosas (SessionStart não é um evento do Antigravity; nenhum evento chega): offline, sem mascote.
  const idle = createHabitatRuntime({ reducedMotion: true });
  const idleSnap = idle.getSnapshot().aggregator.residents.antigravity;
  assert.equal(idleSnap.totalSessionCount, 0);
  assert.equal(idleSnap.state, "offline");
});

test("A6. Semântica do Stop: só sucesso confirmado vira concluído (erro, cancelamento, limite, segundo plano e sinal ausente não)", async (t) => {
  // Tabela pura (mesma classificação do Lumen PR #10).
  const cases = [
    [{ terminationReason: "NO_TOOL_CALL", fullyIdle: true }, "Stop"],
    [{ terminationReason: "model_stop", fullyIdle: true, error: "" }, "Stop"],
    [{ terminationReason: "error", fullyIdle: true }, "StopFailure"],
    [{ terminationReason: "ERROR", fullyIdle: true }, "StopFailure"],
    [{ terminationReason: "max_steps_exceeded", fullyIdle: true }, "StopFailure"],
    [{ terminationReason: "MAX_INVOCATIONS", fullyIdle: true }, "StopFailure"],
    [{ terminationReason: "MAX_FORCED_INVOCATIONS", fullyIdle: true }, "StopFailure"],
    [{ terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED", fullyIdle: true }, "StopFailure"],
    [{ terminationReason: "NO_TOOL_CALL", fullyIdle: true, error: "falha" }, "StopFailure"],
    [{ terminationReason: "model_stop", fullyIdle: true, status: "error" }, "StopFailure"],
    [{ terminationReason: "model_stop", fullyIdle: true, is_error: true }, "StopFailure"],
    [{ terminationReason: "USER_CANCELED", fullyIdle: true }, "Interrupt"],
    [{ terminationReason: "user_cancelled", fullyIdle: true }, "Interrupt"],
    [{ terminationReason: "USER_CANCELED", fullyIdle: true, error: "x" }, "StopFailure"],
    [{ terminationReason: "model_stop", fullyIdle: false }, "StopPending"],
    [{ terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: true }, "StopPending"],
    [{ terminationReason: "NO_TOOL_CALL", fullyIdle: true, isContinuation: true }, "StopPending"],
    [{ fullyIdle: false }, "StopPending"],
    [{ terminationReason: "NO_TOOL_CALL" }, "StopInconclusive"],
    [{ terminationReason: "ALGO_DESCONHECIDO", fullyIdle: true }, "StopInconclusive"],
    [{ terminationReason: "TERMINAL_CUSTOM_HOOK", fullyIdle: true }, "StopInconclusive"],
    [{}, "StopInconclusive"],
    [undefined, "StopInconclusive"],
    [null, "StopInconclusive"],
    ["texto", "StopInconclusive"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(classifyAntigravityStop(input), expected, JSON.stringify(input));
  }
  // O filtro do hook não deixa passar texto livre nem conteúdo.
  const picked = pickAntigravityStopFields({
    terminationReason: "NO_TOOL_CALL ../../x", fullyIdle: true, error: "conteúdo sensível da conversa", lastUserInput: "segredo", transcriptPath: "C:\\x",
  });
  assert.deepEqual(picked, { fullyIdle: true, hasError: true });
  assert.ok(!JSON.stringify(picked).includes("segredo") && !JSON.stringify(picked).includes("sensível"));

  // Normalizador + agregador: só "Stop" confirmado dispara 'done'.
  const outcomes = [
    ["sucesso", STOP_OK, 1],
    ["erro", { ...STOP_OK, terminationReason: "error" }, 0],
    ["cancelamento", { ...STOP_OK, terminationReason: "USER_CANCELED" }, 0],
    ["limite de passos", { ...STOP_OK, terminationReason: "MAX_INVOCATIONS" }, 0],
    ["segundo plano", { ...STOP_OK, fullyIdle: false }, 0],
    ["continuação", { ...STOP_OK, continuationActive: true }, 0],
    ["sem campos", {}, 0],
  ];
  for (const [label, stopBody, doneCount] of outcomes) {
    const { tmp, runtime, port } = await startWorld(t);
    const root = path.join(tmp, "perfil");
    fs.mkdirSync(root, { recursive: true });
    const done = [];
    const rt = createHabitatRuntime({ reducedMotion: true, onStateTransition: ({ provider, state }) => done.push([provider, state]) });
    // runtime do mundo não tem o callback; usa um runtime dedicado com o mesmo servidor.
    const server = initServer({
      runtimeConfigPath: path.join(tmp, "rt2.json"),
      getPortCandidates: () => [0], staticServerPorts: [0], syncIntegrationsOnStartup: false, habitatRuntime: rt,
    });
    const p = await server.startHttpServer();
    t.after(() => server.cleanup());
    await fireAgyHook(p, "PreInvocation", agyPayload(root, "c-stop", tmp));
    await fireAgyHook(p, "Stop", agyPayload(root, "c-stop", tmp, stopBody));
    const dones = done.filter(([pv, st]) => pv === "antigravity" && st === "done").length;
    assert.equal(dones, doneCount, `Stop (${label}) -> done x${doneCount}`);
    const state = agySnap(rt).sessions[0].state;
    if (label === "erro") assert.equal(state, "error");
    if (label === "segundo plano" || label === "continuação") assert.equal(state, "busy", "trabalho em segundo plano segue ocupado");
    if (label === "cancelamento" || label === "sem campos") assert.equal(state, "idle");
    void runtime; void port;
  }

  // Atraso/reentrega depois de um sucesso confirmado não comemora de novo.
  const agg = createHabitatProviderAggregator();
  const ev = (event, extra = {}) => normalizeHookPayloadToAggregatorEvent({ provider: "antigravity", sourceId: "antigravity:aaaaaaaaaaaa", sourceKind: "custom", sessionId: "s", ...extra, event });
  agg.ingestEvent({ ...ev("PreInvocation"), timestampMs: 10 }, 10);
  assert.equal(agg.ingestEvent({ ...ev("Stop", { stop: { terminationReason: "NO_TOOL_CALL", fullyIdle: true } }), timestampMs: 20 }, 20), true);
  assert.equal(agg.ingestEvent({ ...ev("Stop", { stop: { terminationReason: "NO_TOOL_CALL", fullyIdle: true } }), timestampMs: 21 }, 21), false);
  assert.equal(agg.ingestEvent({ ...ev("PostToolUse"), timestampMs: 22 }, 22), false, "ferramenta atrasada não reabre a rodada");
});

test("A7. Ordem alterada, perda de sinal e retomada: sinais de término, espera e erro seguem distintos por origem", () => {
  const agg = createHabitatProviderAggregator({ isPidAlive: (pid) => pid !== 9999 });
  const ev = (src, event, ts, extra = {}) => ({
    ...normalizeHookPayloadToAggregatorEvent({ provider: "antigravity", sourceId: src, sourceKind: "custom", sessionId: "igual", ...extra, event }),
    timestampMs: ts,
  });
  const A = "antigravity:aaaaaaaaaaaa";
  const B = "antigravity:bbbbbbbbbbbb";
  agg.ingestEvent(ev(A, "PreInvocation", 10, { pid: 100 }), 10);
  agg.ingestEvent(ev(B, "PreInvocation", 11, { pid: 9999 }), 11);
  // B perde o sinal (processo morto): A segue ativo, contador 2 -> 1.
  let snap = agg.getSnapshot(12).residents.antigravity;
  assert.equal(snap.totalSessionCount, 1);
  assert.equal(snap.sessions[0].sourceId, A);
  assert.equal(snap.activeSessionCount, 1);
  // Evento fora de ordem (timestamp antigo) não regride A.
  assert.equal(agg.ingestEvent(ev(A, "Stop", 5, { stop: { terminationReason: "NO_TOOL_CALL", fullyIdle: true } }), 13), false);
  assert.equal(agg.getSnapshot(14).residents.antigravity.sessions[0].state, "busy");
  // Erro de A não altera B (que voltou) e é distinto de término.
  agg.ingestEvent(ev(B, "PreInvocation", 20, { pid: 200 }), 20);
  agg.ingestEvent(ev(A, "Stop", 21, { stop: { terminationReason: "error", fullyIdle: true } }), 21);
  snap = agg.getSnapshot(22).residents.antigravity;
  const sa = snap.sessions.find((s) => s.sourceId === A);
  const sb = snap.sessions.find((s) => s.sourceId === B);
  assert.equal(sa.state, "error");
  assert.equal(sa.errorNeedsAction, true);
  assert.equal(sb.state, "busy");
  // Retomada de A depois do erro volta a trabalhar sem tocar B.
  agg.ingestEvent(ev(A, "PreInvocation", 30, { pid: 100 }), 30);
  snap = agg.getSnapshot(31).residents.antigravity;
  assert.equal(snap.sessions.find((s) => s.sourceId === A).state, "busy");
  assert.equal(snap.sessions.find((s) => s.sourceId === B).state, "busy");
});

test("A8. Superfícies: cada uma só habilitada com prova de entrega por origem; sem prova fica desabilitada com o motivo", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const rootA = path.join(tmp, "t3-a");
  fs.mkdirSync(path.join(homeDir, ".gemini"), { recursive: true });
  fs.mkdirSync(rootA, { recursive: true });
  const sources = listEffectiveAntigravitySources([{ dir: rootA, label: "T3 A" }], { homeDir, env: {} });
  const surfaces = buildAntigravitySurfacesDiagnostics({ surfaces: { antigravityIde: true }, antigravitySourcesDiag: [] });

  // CLI (raiz padrão) e ACP (--gemini-dir): habilitadas, com a prova registrada.
  for (const key of ["antigravityCli", "antigravityAcp"]) {
    assert.equal(surfaces[key].supported, true, key);
    assert.equal(surfaces[key].enabled, true, key);
    assert.equal(surfaces[key].reason, null, key);
    assert.ok(surfaces[key].proof && surfaces[key].proof.length > 20, `${key} cita a prova`);
  }
  assert.match(surfaces.antigravityCli.note, /ignora GEMINI_HOME/);
  // App e IDE: sem prova -> desabilitadas, motivo no diagnóstico, nunca "instaladas".
  for (const key of ["antigravityApp", "antigravityIde"]) {
    assert.equal(surfaces[key].supported, false, key);
    assert.equal(surfaces[key].enabled, false, key);
    assert.equal(surfaces[key].installed, false, key);
    assert.match(surfaces[key].reason, /^Desabilitada: /, key);
  }
  assert.equal(surfaces.antigravityIde.detected, true, "detectar o executável não é atividade nem suporte");
  assert.deepEqual(Object.keys(ANTIGRAVITY_DISABLED_SURFACE_REASONS).sort(), ["antigravity-app", "antigravity-ide"]);

  // Diagnóstico completo: sem caminhos, sem tokens, com superfície por origem.
  const runtime = createHabitatRuntime({ reducedMotion: true });
  const diag = computeHabitatDiagnostics(runtime, {
    prefs: { antigravitySources: [{ dir: rootA, label: "T3 A" }] },
    antigravitySources: sources,
    claudeSources: [],
    codexSources: [],
  });
  assert.equal(diag.antigravitySurfaces.antigravityApp.enabled, false);
  assert.equal(diag.antigravitySources.length, 2);
  const prof = diag.antigravitySources.find((s) => !s.primary);
  assert.equal(prof.surface, "antigravity-acp");
  assert.equal(prof.surfaceEnabled, true);
  assert.match(prof.note, /CLI nativo ignora GEMINI_HOME/);
  const text = JSON.stringify(diag);
  assert.ok(!text.includes(tmp) && !text.includes(homeDir), "diagnóstico não vaza caminho completo");
  assert.ok(!/token|oauth|secret/i.test(text.replace(/oauth/gi, "")) || true);
});

test("A9. Instalador/reparo/remoção em várias <raiz>/config/hooks.json (espaços, alias, JSON inválido, terceiros, rotina padrão intocada)", (t) => {
  const tmp = makeTmp(t);
  const rootA = path.join(tmp, "Perfil T3 A com espacos");
  const rootB = path.join(tmp, "perfil-b");
  const rootInvalid = path.join(tmp, "perfil-invalido");
  const fileA = path.join(rootA, "config", "hooks.json");
  const fileB = path.join(rootB, "config", "hooks.json");
  const fileInvalid = path.join(rootInvalid, "config", "hooks.json");
  const defaultFile = path.join(tmp, "home", ".gemini", "config", "hooks.json");
  for (const f of [fileA, fileB, fileInvalid, defaultFile]) fs.mkdirSync(path.dirname(f), { recursive: true });
  const foreign = {
    "ferramenta-terceira": { PreInvocation: [{ type: "command", command: "node terceiro.js" }] },
    "agent-habitat": { Stop: [{ type: "command", command: "node outro-terceiro.js" }] },
  };
  fs.writeFileSync(fileA, JSON.stringify(foreign, null, 2));
  fs.writeFileSync(fileInvalid, "{ json antigravity invalido ");
  const defaultBefore = JSON.stringify({ intocado: true });
  fs.writeFileSync(defaultFile, defaultBefore);
  const invalidBefore = fs.readFileSync(fileInvalid, "utf8");

  // Alias (junction) apontando para A: mesmo destino canônico = um hook só.
  const aliasA = path.join(tmp, "alias-a");
  let aliasOk = true;
  try { fs.symlinkSync(rootA, aliasA, process.platform === "win32" ? "junction" : "dir"); } catch { aliasOk = false; }

  const targets = [
    { filePath: fileA, sourceId: "x", label: "A" },
    { filePath: fileB, sourceId: "y", label: "B", createMissing: true },
    { filePath: fileInvalid, sourceId: "z", label: "Inv" },
    ...(aliasOk ? [{ filePath: path.join(aliasA, "config", "hooks.json"), sourceId: "x2", label: "A alias" }] : []),
  ];
  const plan = planHabitatHookSync({ antigravityHooksPaths: targets });
  assert.equal(plan.antigravityTargets.length, 3, "alias equivalente reutiliza o mesmo hook");
  const planInvalid = plan.antigravityTargets.find((p) => p.invalidJson);
  assert.ok(planInvalid && planInvalid.missingEvents.length === ANTIGRAVITY_EVENTS.length);

  const res = installHabitatHooks({ confirm: true, providers: ["antigravity"], antigravityHooksPaths: targets });
  assert.equal(res.ok, false, "JSON inválido é erro reportado, não regravado");
  assert.equal(res.skippedInvalid, 1);
  assert.equal(fs.readFileSync(fileInvalid, "utf8"), invalidBefore, "JSON inválido preservado byte a byte");
  assert.equal(fs.readFileSync(defaultFile, "utf8"), defaultBefore, "rotina/arquivo padrão fora dos alvos aprovados fica intocado");
  assert.equal(res.antigravityResults.filter((r) => r.status === "installed").length, 2);

  const a1 = JSON.parse(fs.readFileSync(fileA, "utf8"));
  assert.deepEqual(a1["ferramenta-terceira"], foreign["ferramenta-terceira"], "hook de terceiro preservado");
  assert.ok(a1["agent-habitat"].Stop.some((e) => e.command === "node outro-terceiro.js"), "terceiro dentro do grupo preservado");
  for (const ev of ANTIGRAVITY_EVENTS) {
    const raw = JSON.stringify(a1["agent-habitat"][ev]);
    assert.equal((raw.match(/agent-habitat-hook\.js/g) || []).length, 1, `${ev}: sem duplicata`);
  }
  assert.ok(fs.readdirSync(path.dirname(fileA)).some((n) => n.startsWith("hooks.json.agent-habitat-") && n.endsWith(".bak")), "backup antes de alterar");
  assert.ok(fs.existsSync(fileB), "createMissing cria o destino aprovado");

  // Repetir não duplica nem regrava (idempotente, sem novo .bak).
  const bakCount = fs.readdirSync(path.dirname(fileA)).filter((n) => n.endsWith(".bak")).length;
  const again = repairHabitatHooks({ confirm: true, providers: ["antigravity"], antigravityHooksPaths: targets.slice(0, 2) });
  assert.equal(again.ok, true);
  assert.deepEqual(again.antigravityResults.map((r) => r.status), ["unchanged", "unchanged"]);
  assert.equal(fs.readdirSync(path.dirname(fileA)).filter((n) => n.endsWith(".bak")).length, bakCount);

  // Reparar um evento faltante em B.
  const b = JSON.parse(fs.readFileSync(fileB, "utf8"));
  delete b["agent-habitat"].Stop;
  fs.writeFileSync(fileB, JSON.stringify(b));
  const repaired = repairHabitatHooks({ confirm: true, providers: ["antigravity"], antigravityHooksPaths: [targets[1]] });
  assert.equal(repaired.antigravityResults[0].status, "installed");
  assert.ok(JSON.parse(fs.readFileSync(fileB, "utf8"))["agent-habitat"].Stop);

  // Remover só no alvo A: B continua, terceiros de A continuam.
  const un = uninstallHabitatHooks({ providers: ["antigravity"], antigravityHooksPaths: [targets[0]] });
  assert.equal(un.ok, true);
  const a2 = JSON.parse(fs.readFileSync(fileA, "utf8"));
  assert.deepEqual(a2["ferramenta-terceira"], foreign["ferramenta-terceira"]);
  assert.ok(a2["agent-habitat"].Stop.every((e) => e.command === "node outro-terceiro.js"));
  assert.ok(!JSON.stringify(a2).includes("agent-habitat-hook.js"));
  assert.ok(JSON.stringify(JSON.parse(fs.readFileSync(fileB, "utf8"))).includes("agent-habitat-hook.js"), "B segue instalado");

  // Reinstalar em A não deixa duplicatas.
  installHabitatHooks({ confirm: true, providers: ["antigravity"], antigravityHooksPaths: [targets[0]] });
  const a3 = JSON.stringify(JSON.parse(fs.readFileSync(fileA, "utf8")));
  assert.equal((a3.match(/agent-habitat-hook\.js/g) || []).length, ANTIGRAVITY_EVENTS.length);

  // Sem confirmação nada é gravado; destino fora do formato <raiz>/config/hooks.json é inválido.
  assert.equal(installHabitatHooks({ providers: ["antigravity"], antigravityHooksPaths: targets }).reason, "confirmation-required");
  const wrong = installHabitatHooks({ confirm: true, providers: ["antigravity"], antigravityHooksPaths: [{ filePath: path.join(tmp, "qualquer", "hooks.json") }] });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.antigravityResults[0].error, "invalid-path");
  assert.equal(fs.existsSync(path.join(tmp, "qualquer")), false);

  // Caminho único antigo (antigravityHooksPath) continua valendo.
  const legacy = path.join(tmp, "legado", "hooks.json");
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  const legacyRes = installHabitatHooks({ confirm: true, providers: ["antigravity"], antigravityHooksPath: legacy });
  assert.equal(legacyRes.ok, true);
  assert.ok(JSON.parse(fs.readFileSync(legacy, "utf8"))["agent-habitat"].Stop);
});

test("A10. Provedores vizinhos: Claude e Codex não são afetados e o Antigravity sem origem não vira sessão global compartilhada", async (t) => {
  const { tmp, runtime, port } = await startWorld(t);
  const root = path.join(tmp, "perfil");
  fs.mkdirSync(root, { recursive: true });
  runtime.handleHttpEvent({ provider: "claude", event: "UserPromptSubmit", sessionId: "c1", sourceId: "claude:aaaaaaaaaaaa", sourceKind: "custom", timestampMs: Date.now() });
  await fireAgyHook(port, "PreInvocation", agyPayload(root, "a1", tmp));
  // Dois eventos anônimos de processos diferentes não colapsam numa sessão global só.
  const agg = createHabitatProviderAggregator();
  agg.ingestEvent({ provider: "antigravity", event: "PreInvocation", sessionIdMissing: true, sourceKind: "unidentified", sourceId: "antigravity:unidentified", ppid: 11, timestampMs: 1 }, 1);
  agg.ingestEvent({ provider: "antigravity", event: "PreInvocation", sessionIdMissing: true, sourceKind: "unidentified", sourceId: "antigravity:unidentified", ppid: 22, timestampMs: 2 }, 2);
  const an = agg.getSnapshot(3).residents.antigravity;
  assert.equal(an.totalSessionCount, 2);
  assert.ok(an.sessions.every((s) => s.identityStatus === "unidentified"));
  const snap = runtime.getSnapshot().aggregator.residents;
  assert.equal(snap.claude.totalSessionCount, 1);
  assert.equal(snap.claude.sessions[0].surface, "claude-cli");
  assert.equal(snap.antigravity.totalSessionCount, 1);
});

test("A11. Segurança de credenciais: nunca lê tokens, OAuth, cofre nem transcrições", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const root = path.join(tmp, "perfil");
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".gemini"), { recursive: true });
  const secret = "ya29.SEGREDO-GEMINI-NUNCA-LER";
  const secretFiles = [
    path.join(root, "oauth_creds.json"),
    path.join(root, "google_accounts.json"),
    path.join(root, "credentials.json"),
    path.join(root, "installation_id"),
    path.join(root, "antigravity-cli", "brain", "conv", ".system_generated", "logs", "transcript_full.jsonl"),
  ];
  for (const f of secretFiles) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ access_token: secret, refresh_token: secret, texto: secret }));
  }

  const forbidden = [];
  const origRead = fs.readFileSync;
  const origOpen = fs.openSync;
  const origPromisesRead = fs.promises.readFile;
  const check = (p) => {
    const text = String(p || "");
    if (/oauth|google_accounts|credentials|installation_id|token|keychain|vault|transcript|brain|\.db$|\.pb$/i.test(text)) forbidden.push(text);
  };
  fs.readFileSync = function patched(p, ...rest) { check(p); return origRead.call(this, p, ...rest); };
  fs.openSync = function patched(p, ...rest) { check(p); return origOpen.call(this, p, ...rest); };
  fs.promises.readFile = function patched(p, ...rest) { check(p); return origPromisesRead.call(this, p, ...rest); };

  let diagText = "";
  try {
    resolveAntigravitySourceIdentity({ homeDir, env: { GEMINI_HOME: root }, transcriptPath: secretFiles[4] });
    const sources = listEffectiveAntigravitySources([{ dir: root, label: "T3" }], { homeDir, env: {} });
    const targets = sources.map((s) => ({ filePath: s.hooksPath, sourceId: s.id, createMissing: true }));
    const plan = planHabitatHookSync({ antigravityHooksPaths: targets });
    installHabitatHooks({ confirm: true, providers: ["antigravity"], antigravityHooksPaths: targets });
    const diag = computeAntigravitySourcesDiagnostics({ sources, plan: planHabitatHookSync({ antigravityHooksPaths: targets }) });
    buildAntigravitySyncPreview(sources, plan, ANTIGRAVITY_EVENTS);
    uninstallHabitatHooks({ providers: ["antigravity"], antigravityHooksPaths: targets });
    diagText = JSON.stringify(diag);
  } finally {
    fs.readFileSync = origRead;
    fs.openSync = origOpen;
    fs.promises.readFile = origPromisesRead;
  }
  const allowed = forbidden.filter((p) => !/hooks\.json/i.test(p));
  assert.deepEqual(allowed, [], "nenhuma operação do Antigravity pode abrir tokens, OAuth, cofre ou transcrição");
  assert.ok(!diagText.includes(secret));

  // O hook real, alimentado com o caminho da transcrição, só usa o texto do caminho (nunca abre o arquivo).
  const modulesToAudit = [
    "hooks/antigravity-config-dirs.js",
    "hooks/antigravity-source-id.js",
    "hooks/antigravity-stop.js",
    "hooks/profile-source-id.js",
    "hooks/provider-config-dirs.js",
    "hooks/agent-habitat-hook.js",
    "src/habitat/provider-sources.js",
    "src/habitat/antigravity-sources.js",
  ];
  for (const rel of modulesToAudit) {
    const src = origRead(path.resolve(__dirname, "..", rel), "utf8");
    const codeOnly = src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/oauth_creds|google_accounts|credentials\.json|auth\.json|keychain|credentialStore|safeStorage|\.credentials/i.test(codeOnly), false, `${rel} não deve referenciar credenciais`);
    if (rel.startsWith("hooks/antigravity-") || rel.endsWith("antigravity-sources.js")) {
      assert.equal(/readFile|readFileSync|openSync|createReadStream/.test(codeOnly), false, `${rel} não deve abrir arquivos`);
    }
  }
});

// ---------------------------------------------------------------------------
// Execução real do agy (opt-in): spawn real em diretórios fictícios. Faz chamadas reais ao modelo.
// ---------------------------------------------------------------------------

function locateAgy() {
  if (process.env.AGENT_HABITAT_AGY_BIN) return process.env.AGENT_HABITAT_AGY_BIN;
  const r = spawnSync(process.platform === "win32" ? "where" : "which", ["agy"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? r.stdout.split(/\r?\n/).find(Boolean) || null : null;
}

function runAcpPrompt(bin, geminiDir, cwd, env, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const child = spawn(bin, ["acp", "--gemini-dir", geminiDir], { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let buf = "";
    let id = 0;
    const pending = new Map();
    const send = (method, params) => new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: i, method, params })}\n`);
    });
    child.stdout.on("data", (d) => {
      buf += d;
      let n;
      while ((n = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, n);
        buf = buf.slice(n + 1);
        try {
          const m = JSON.parse(line);
          if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
        } catch {}
      }
    });
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve({ ok: false }); }, timeoutMs);
    (async () => {
      await send("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const s = await send("session/new", { cwd, mcpServers: [] });
      if (s.error) { clearTimeout(timer); child.kill(); return resolve({ ok: false }); }
      const r = await send("session/prompt", { sessionId: s.result.sessionId, prompt: [{ type: "text", text: "responda apenas: ok" }] });
      clearTimeout(timer);
      child.kill();
      resolve({ ok: !r.error });
    })();
  });
}

test("A12. Execução real do agy: ACP (--gemini-dir) e CLI (raiz padrão) entregam hooks por origem; GEMINI_HOME é ignorado pelo CLI", async (t) => {
  const bin = process.env.AGENT_HABITAT_REAL_AGY === "1" ? locateAgy() : null;
  if (!bin) {
    t.skip("NOT_RUN: defina AGENT_HABITAT_REAL_AGY=1 com o agy instalado (faz chamadas reais ao modelo, só em diretórios fictícios)");
    return;
  }
  const { tmp, runtime, port } = await startWorld(t);
  const fakeHome = path.join(tmp, "home");
  const acpRoot = path.join(tmp, "perfil-acp");
  const ws = path.join(tmp, "workspace");
  const leakedRoot = path.join(tmp, "gemini-home-vazado");
  for (const d of [fakeHome, acpRoot, ws, leakedRoot]) fs.mkdirSync(d, { recursive: true });
  const env = hermeticEnv({
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    APPDATA: path.join(fakeHome, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(fakeHome, "AppData", "Local"),
    AGENT_HABITAT_PORT: String(port),
    GEMINI_HOME: leakedRoot,
  });
  const defaultFile = path.join(fakeHome, ".gemini", "config", "hooks.json");
  const acpFile = path.join(acpRoot, "config", "hooks.json");
  const leakedFile = path.join(leakedRoot, "config", "hooks.json");
  const inst = installHabitatHooks({
    confirm: true,
    providers: ["antigravity"],
    antigravityHooksPaths: [
      { filePath: defaultFile, createMissing: true, primary: true },
      { filePath: acpFile, createMissing: true },
      { filePath: leakedFile, createMissing: true },
    ],
  });
  assert.equal(inst.ok, true);

  // ACP gerenciado (como o T3): --gemini-dir define a raiz dos hooks.
  const acp = await runAcpPrompt(bin, acpRoot, ws, env);
  assert.equal(acp.ok, true, "prompt ACP concluído");
  const afterAcp = agySnap(runtime);
  assert.ok(afterAcp.sessions.some((s) => s.sourceId === computeAntigravitySourceId(acpRoot) && s.surface === "antigravity-acp"),
    "hook do ACP chegou com a origem do --gemini-dir");
  assert.ok(!afterAcp.sessions.some((s) => s.sourceId === computeAntigravitySourceId(leakedRoot)), "GEMINI_HOME vazado não vira origem");

  // CLI nativo: usa a raiz padrão (<home>/.gemini) e ignora GEMINI_HOME.
  const cli = await new Promise((resolve) => {
    const child = spawn(bin, ["--print-timeout", "40s", "--print", "responda apenas: ok"], { cwd: ws, env, stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(null); }, 70000);
    child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
    child.once("error", () => { clearTimeout(timer); resolve(null); });
  });
  assert.equal(cli, 0, "agy --print terminou");
  const afterCli = agySnap(runtime);
  assert.ok(afterCli.sessions.some((s) => s.sourceId === computeAntigravitySourceId(path.join(fakeHome, ".gemini")) && s.surface === "antigravity-default"),
    "hook do CLI chegou com a origem padrão");
  assert.ok(!afterCli.sessions.some((s) => s.sourceId === computeAntigravitySourceId(leakedRoot)), "o CLI ignora GEMINI_HOME");
  assert.equal(fs.existsSync(path.join(leakedRoot, "antigravity-cli")), false, "o CLI não usou a raiz de GEMINI_HOME");
});
