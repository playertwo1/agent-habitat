"use strict";

// Testes da segunda etapa (Codex) para múltiplos perfis / origens via CODEX_HOME no Agent Habitat.
// Usa exclusivamente diretórios temporários fictícios e IDs opacos de teste.
// Nunca lê ou modifica ~/.codex real nem arquivos de credenciais (auth.json).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");

const initServer = require("../src/server");
const { resolveCodexSourceIdentity, computeCodexSourceId } = require("../hooks/codex-source-id");
const {
  listEffectiveCodexSources,
  addCodexSourceEntry,
  removeCodexSourceEntry,
  renameCodexSourceEntry,
  buildCodexSyncPreview,
  computeCodexSourcesDiagnostics,
} = require("../src/habitat/codex-sources");
const {
  CODEX_EVENTS,
  planHabitatHookSync,
  installHabitatHooks,
  repairHabitatHooks,
  uninstallHabitatHooks,
} = require("../src/habitat/habitat-hook-sync");
const { computeCodexHookTrustedHash } = require("../src/doctor-detectors/codex-features-check");
const { createHabitatRuntime } = require("../src/habitat/habitat-runtime");
const { buildHabitatPanelState, computeHabitatDiagnostics } = require("../src/habitat/habitat-app-main");
const { normalizeHabitatPrefs } = require("../src/habitat/habitat-prefs");
const { createUsageCounter } = require("../src/habitat/habitat-usage-counter");
const { createHistoryStore, buildHistoryView, resumeHistorySession } = require("../src/habitat/habitat-history");
const { buildLumenSummary } = require("../src/habitat/habitat-lumen-bridge");
const { launchCodexResume } = require("../src/habitat/habitat-codex-launch");

const HOOK_SCRIPT = path.resolve(__dirname, "../hooks/agent-habitat-hook.js");

// Dublê do Codex CLI: nunca executa o binário `codex` real (não gasta cota nem depende de login/rede).
const FAKE_CODEX_CLI = path.resolve(__dirname, "fixtures", "fake-codex-cli.js");

function runCodexExecAsync(args, { env, timeoutMs = 15000, stopWhen = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [FAKE_CODEX_CLI, ...args], {
      env,
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true,
    });
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (pollTimer) clearInterval(pollTimer);
      resolve({ code });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(null);
    }, timeoutMs);
    const pollTimer = typeof stopWhen === "function"
      ? setInterval(() => {
          try {
            if (stopWhen()) {
              try { child.kill(); } catch {}
              finish(0);
            }
          } catch {}
        }, 150)
      : null;
    child.once("exit", (code) => finish(code));
    child.once("error", () => finish(null));
  });
}

function makeTmp(t, prefix = "ah-codex-prof-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return dir;
}

function fireCodexHook(port, eventName, stdinInput, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.CODEX_HOME;
    delete cleanEnv.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
    delete cleanEnv.AGENT_HABITAT_ORIGINATOR;
    const child = execFile(
      process.execPath,
      [HOOK_SCRIPT, "codex", eventName],
      {
        encoding: "utf-8",
        env: {
          ...cleanEnv,
          AGENT_HABITAT_PORT: String(port),
          // Regressão: um Codex aberto num terminal do Claude/T3 herda esta variável;
          // ela não pode mudar a superfície do Codex (deve continuar "codex-cli").
          CLAUDE_CODE_ENTRYPOINT: "t3-code",
          ...envOverrides,
        },
        timeout: 4000,
        windowsHide: true,
      },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout);
      }
    );
    child.stdin.end(JSON.stringify(stdinInput));
  });
}

test("1. Identidade de origem CODEX_HOME: fallback ~/.codex, opacidade, junctions, maiúsculas e inválido", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const defaultDir = path.join(homeDir, ".codex");
  const profileBDir = path.join(tmp, "Codex Perfil B com espacos");
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(profileBDir, { recursive: true });

  const idUnset = resolveCodexSourceIdentity({ homeDir, env: {} });
  const idExplicitDefault = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: defaultDir } });
  const idProfileB = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: profileBDir } });

  assert.equal(idUnset.isDefault, true);
  assert.equal(idUnset.identityConfirmed, true);
  assert.equal(idUnset.sourceId, idExplicitDefault.sourceId, "CODEX_HOME explícito na raiz padrão gera mesmo sourceId");
  assert.notEqual(idUnset.sourceId, idProfileB.sourceId, "perfis separados geram sourceIds distintos");
  assert.equal(idProfileB.sourceKind, "custom");
  assert.ok(idProfileB.sourceId.startsWith("codex:"));
  assert.ok(!idProfileB.sourceId.includes("Codex Perfil B"), "sourceId é opaco, sem caminho/nome");

  // Junction / symlink para o mesmo diretório canônico deve gerar o mesmo sourceId
  const aliasDir = path.join(tmp, "alias-para-codex-b");
  fs.symlinkSync(profileBDir, aliasDir, process.platform === "win32" ? "junction" : "dir");
  const idAliasB = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: aliasDir } });
  assert.equal(idAliasB.sourceId, idProfileB.sourceId, "junction/symlink resolve para o mesmo sourceId canônico");

  // Maiúsculas/minúsculas no Windows devem resolver para o mesmo sourceId
  if (process.platform === "win32") {
    const idUpper = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: profileBDir.toUpperCase() } });
    assert.equal(idUpper.sourceId, idProfileB.sourceId, "diferença de maiúsculas no Windows mantém mesmo sourceId");
  }

  // Fallback por transcript_path quando CODEX_HOME não está no env
  const rolloutPath = path.join(profileBDir, "sessions", "2026", "12", "03", "rollout-2026-12-03T15-00-00-11111111-1111-4111-8111-111111111111.jsonl");
  const idFromTranscript = resolveCodexSourceIdentity({ homeDir, env: {}, transcriptPath: rolloutPath });
  assert.equal(idFromTranscript.sourceId, idProfileB.sourceId, "deriva CODEX_HOME do transcript_path sem abrir o arquivo");

  // CODEX_HOME inválido (relativo) -> não identificado
  const idInvalid = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: "relativo/.codex" } });
  assert.equal(idInvalid.sourceId, "codex:unidentified");
  assert.equal(idInvalid.identityConfirmed, false);
});

test("2. Cadastro de fontes locais do Codex: deduplica aliases, preserva apelidos e rejeita remoção da principal", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const defaultDir = path.join(homeDir, ".codex");
  const dirB = path.join(tmp, "codex-b");
  const aliasB = path.join(tmp, "codex-b-alias");
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.symlinkSync(dirB, aliasB, process.platform === "win32" ? "junction" : "dir");

  const opts = { homeDir, env: {} };
  const addB = addCodexSourceEntry([], { dir: dirB, label: "Codex B" }, opts);
  assert.equal(addB.ok, true);
  assert.equal(addB.source.label, "Codex B");

  // Adicionar alias (junction) da mesma raiz B deve ser recusado como alias existente
  const addAlias = addCodexSourceEntry(addB.entries, { dir: aliasB, label: "Outro" }, opts);
  assert.equal(addAlias.ok, false);
  assert.equal(addAlias.reason, "alias-existing");

  // Adicionar alias da raiz padrão também é recusado
  const addDefaultAlias = addCodexSourceEntry(addB.entries, { dir: defaultDir + path.sep }, opts);
  assert.equal(addDefaultAlias.ok, false);
  assert.equal(addDefaultAlias.reason, "alias-primary");

  // Renomear principal e B
  const renamedPrimary = renameCodexSourceEntry(addB.entries, computeCodexSourceId(defaultDir), "Codex A", opts);
  assert.equal(renamedPrimary.ok, true);
  const sources = listEffectiveCodexSources(renamedPrimary.entries, opts);
  assert.equal(sources.length, 2);
  assert.deepEqual(sources.map((s) => [s.label, s.primary]), [["Codex A", true], ["Codex B", false]]);

  // Não pode remover a origem principal
  const remPrimary = removeCodexSourceEntry(renamedPrimary.entries, sources[0].id, opts);
  assert.equal(remPrimary.ok, false);
  assert.equal(remPrimary.reason, "primary");

  // Pode remover B
  const remB = removeCodexSourceEntry(renamedPrimary.entries, sources[1].id, opts);
  assert.equal(remB.ok, true);
  assert.equal(listEffectiveCodexSources(remB.entries, opts).length, 1);

  // normalizeHabitatPrefs normaliza codexSources
  const norm = normalizeHabitatPrefs({ codexSources: [{ dir: dirB, label: "  Codex\n B  " }, { dir: "relativo" }] });
  assert.equal(norm.codexSources.length, 1);
  assert.equal(norm.codexSources[0].label, "Codex B");
});

test("3. Superfície codex-cli: entrega por origem real (hook -> HTTP server -> runtime) e isolamento A/B nos dois sentidos", async (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const profileA = path.join(homeDir, ".codex");
  const profileB = path.join(tmp, "codex-conta-b");
  const projDir = path.join(tmp, "mesmo-projeto");
  fs.mkdirSync(profileA, { recursive: true });
  fs.mkdirSync(profileB, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  const idA = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: profileA } }).sourceId;
  const idB = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: profileB } }).sourceId;

  const runtime = createHabitatRuntime({ reducedMotion: true });
  const server = initServer({
    runtimeConfigPath: path.join(tmp, "runtime.json"),
    getPortCandidates: () => [0],
    staticServerPorts: [0],
    syncIntegrationsOnStartup: false,
    habitatRuntime: runtime,
  });
  const port = await server.startHttpServer();
  t.after(() => server.cleanup());

  const sameUuid = "11111111-1111-4111-8111-111111111111";

  // 1) Ambos abrem sessão ociosa (SessionStart) com MESMO thread_id -> mascote continua dentro (000)
  await fireCodexHook(port, "SessionStart", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileA });
  await fireCodexHook(port, "SessionStart", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileB });

  let snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.codex.totalSessionCount, 2);
  assert.equal(snap.aggregator.residents.codex.activeSessionCount, 0);
  assert.equal(snap.scene.residents.codex.presence, "inside");

  // 2) Ambos iniciam trabalho com mesmo session_id e mesmo projeto -> 1 mascote (cloudling), 2 sessões ativas
  await fireCodexHook(port, "UserPromptSubmit", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileA });
  await fireCodexHook(port, "UserPromptSubmit", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileB });

  snap = runtime.getSnapshot();
  assert.deepEqual(Object.keys(snap.scene.residents).sort(), ["antigravity", "claude", "codex"]);
  assert.equal(snap.scene.residents.codex.character, "cloudling");
  assert.equal(snap.aggregator.residents.codex.activeSessionCount, 2);
  assert.equal(snap.aggregator.residents.codex.totalSessionCount, 2);
  assert.deepEqual(
    snap.aggregator.residents.codex.sessions.map((s) => s.surface),
    ["codex-cli", "codex-cli"]
  );
  const sessSources = snap.aggregator.residents.codex.sessions.map((s) => s.sourceId).sort();
  assert.deepEqual(sessSources, [idA, idB].sort());

  // 3) Fechar A (SessionEnd) NÃO apaga B (contador 2 -> 1, mascote continua ativo)
  await fireCodexHook(port, "SessionEnd", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileA });
  snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.codex.totalSessionCount, 1);
  assert.equal(snap.aggregator.residents.codex.activeSessionCount, 1);
  assert.equal(snap.aggregator.residents.codex.sessions[0].sourceId, idB);
  assert.equal(snap.aggregator.residents.codex.state, "busy");

  // 4) Reabrir A e depois fechar B (sentido inverso) NÃO apaga A
  await fireCodexHook(port, "UserPromptSubmit", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileA });
  assert.equal(runtime.getSnapshot().aggregator.residents.codex.activeSessionCount, 2);

  await fireCodexHook(port, "SessionEnd", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileB });
  snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.codex.totalSessionCount, 1);
  assert.equal(snap.aggregator.residents.codex.activeSessionCount, 1);
  assert.equal(snap.aggregator.residents.codex.sessions[0].sourceId, idA);
  assert.equal(snap.aggregator.residents.codex.state, "busy");

  // 5) Fechar A também -> 0 sessões, repouso
  await fireCodexHook(port, "SessionEnd", { session_id: sameUuid, cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: profileA });
  snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.codex.totalSessionCount, 0);
  assert.equal(snap.aggregator.residents.codex.state, "offline");
});

test("4. Validação das superfícies Codex: Codex CLI (dublê) dispara hook só com trusted_hash em CODEX_HOME fictício; App/Desktop e IDE ficam desabilitadas", async (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const codexHome = path.join(tmp, "Codex CLI Perfil Teste");
  const workDir = path.join(tmp, "workspace");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const runtime = createHabitatRuntime({ reducedMotion: true });
  const server = initServer({
    runtimeConfigPath: path.join(tmp, "runtime.json"),
    getPortCandidates: () => [0],
    staticServerPorts: [0],
    syncIntegrationsOnStartup: false,
    habitatRuntime: runtime,
  });
  const port = await server.startHttpServer();
  t.after(() => server.cleanup());

  // Superfícies desabilitadas (Desktop e IDE) não emitem nem falsificam suporte
  await fireCodexHook(
    port,
    "SessionStart",
    { session_id: "desktop-ignored", cwd: workDir },
    { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: codexHome, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "codex_work_desktop" }
  );
  await fireCodexHook(
    port,
    "SessionStart",
    { session_id: "ide-ignored", cwd: workDir, source: "vscode" },
    { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: codexHome, AGENT_HABITAT_ORIGINATOR: "vscode" }
  );
  assert.equal(runtime.getSnapshot().aggregator.residents.codex.totalSessionCount, 0, "superfícies App/Desktop e IDE desabilitadas não emitem");

  // Diagnóstico deve mostrar codex-cli habilitada e App/Desktop + IDE desabilitadas com motivo
  const diag = computeHabitatDiagnostics(runtime, {
    codexSources: listEffectiveCodexSources([{ dir: codexHome, label: "Codex Teste" }], { homeDir, env: {} }),
  });
  assert.equal(diag.codexSurfaces.codexCli.supported, true);
  assert.equal(diag.codexSurfaces.codexCli.enabled, true);
  assert.equal(diag.codexSurfaces.codexDesktop.supported, false);
  assert.equal(diag.codexSurfaces.codexDesktop.enabled, false);
  assert.match(diag.codexSurfaces.codexDesktop.reason, /Desabilitada/i);
  assert.equal(diag.codexSurfaces.codexIde.supported, false);
  assert.equal(diag.codexSurfaces.codexIde.enabled, false);
  assert.match(diag.codexSurfaces.codexIde.reason, /Desabilitada/i);
  assert.equal(diag.codexRollout.supported, false);
  assert.equal(diag.codexRollout.enabled, false);

  // Codex CLI dublê (test/fixtures/fake-codex-cli.js) com a mesma regra de confiança do hook:
  // o binário real nunca é executado pela suíte.
  const hooksPath = path.join(codexHome, "hooks.json");
  const runtimeCfg = path.join(tmp, "runtime.json");
  fs.writeFileSync(runtimeCfg, JSON.stringify({ port }));

  installHabitatHooks({
    confirm: true,
    providers: ["codex"],
    codexHooksPaths: [{ filePath: hooksPath, createMissing: true }],
    nodeBin: process.execPath,
    hookScriptPath: HOOK_SCRIPT,
  });

  const parsedHooks = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
  const ssGroup = parsedHooks.hooks.SessionStart[0];
  const ssHook = ssGroup.hooks[0];
  const hash = computeCodexHookTrustedHash("SessionStart", ssGroup, ssHook, process.platform);
  const trustId = `${hooksPath}:session_start:0:0`;
  const codexEnv = { ...process.env, CODEX_HOME: codexHome, AGENT_HABITAT_PORT: String(port), AGENT_HABITAT_RUNTIME_CONFIG: runtimeCfg };
  delete codexEnv.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
  delete codexEnv.AGENT_HABITAT_ORIGINATOR;

  // 4a) Sem trusted_hash em config.toml, o Codex CLI NÃO dispara o hook (regra de confiança)
  await runCodexExecAsync(["--no-daemon", "exec", "--skip-git-repo-check", "-C", workDir, "ping"], {
    env: codexEnv,
    timeoutMs: 6000,
  });
  assert.equal(runtime.getSnapshot().aggregator.residents.codex.totalSessionCount, 0, "sem trusted_hash o Codex CLI bloqueia o hook");

  // 4b) Com [features].hooks=true e [hooks.state] trusted_hash válido, o Codex CLI dispara SessionStart para o Habitat
  fs.writeFileSync(
    path.join(codexHome, "config.toml"),
    `[features]\nhooks = true\n\n[hooks.state.${JSON.stringify(trustId)}]\ntrusted_hash = ${JSON.stringify(hash)}\n`
  );
  await runCodexExecAsync(["--no-daemon", "exec", "--skip-git-repo-check", "-C", workDir, "ping"], {
    env: codexEnv,
    timeoutMs: 15000,
    stopWhen: () => runtime.getSnapshot().aggregator.residents.codex.totalSessionCount >= 1,
  });
  const snapAfterCli = runtime.getSnapshot();
  const expectedId = resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: codexHome } }).sourceId;
  assert.equal(snapAfterCli.aggregator.residents.codex.totalSessionCount, 1, "Codex CLI (dublê) entregou SessionStart via CODEX_HOME fictício");
  assert.equal(snapAfterCli.aggregator.residents.codex.sessions[0].sourceId, expectedId);
  assert.equal(snapAfterCli.aggregator.residents.codex.sessions[0].surface, "codex-cli");
});

test("5. Raiz compartilhada, foco desambiguado, espera/erro/fora-de-ordem e ausência de identidade no Codex", () => {
  const runtime = createHabitatRuntime({ reducedMotion: true });
  const now = Date.now();
  const sourceA = "codex:aaaaaaaaaaaa";
  const sourceB = "codex:bbbbbbbbbbbb";

  // Duas sessões na MESMA raiz (sourceA)
  runtime.handleHttpEvent({ provider: "codex", sourceId: sourceA, sourceKind: "default", sessionId: "win-1", event: "UserPromptSubmit", cwdName: "proj-1", pid: 101, seq: 2 }, now);
  runtime.handleHttpEvent({ provider: "codex", sourceId: sourceA, sourceKind: "default", sessionId: "win-2", event: "UserPromptSubmit", cwdName: "proj-2", pid: 102, seq: 2 }, now + 10);

  // Evento fora de ordem (seq menor) é ignorado
  const rejectedOutOfOrder = runtime.handleHttpEvent({ provider: "codex", sourceId: sourceA, sourceKind: "default", sessionId: "win-1", event: "Stop", seq: 1 }, now + 15);
  assert.equal(rejectedOutOfOrder.accepted, false);

  const panel = buildHabitatPanelState({
    prefs: {},
    runtime,
    codexSources: [{ id: sourceA, label: "Codex A", primary: true }],
  });
  const codexPanel = panel.residents.find((r) => r.id === "codex");
  assert.equal(codexPanel.totalSessionCount, 2);
  assert.equal(codexPanel.sourceCount, 1, "duas sessões na mesma raiz têm sourceCount = 1");

  // Foco sem sessionKey é ambíguo; com sessionKey é exato
  assert.equal(runtime.getFocusDecision("codex").ambiguous, true);
  const targetKey = codexPanel.sessions.find((s) => s.sessionId === "win-2").sessionKey;
  const exact = runtime.getFocusDecision("codex", { sessionKey: targetKey });
  assert.equal(exact.ambiguous, false);
  assert.equal(exact.session.sessionId, "win-2");

  // Evento sem identidade estável não sobrescreve sessões confirmadas
  runtime.handleHttpEvent({ provider: "codex", sourceId: "codex:unidentified", sourceKind: "unidentified", sessionIdMissing: true, event: "StopFailure", ppid: 777 }, now + 20);
  const snap = runtime.getSnapshot(now + 30);
  assert.equal(snap.aggregator.residents.codex.totalSessionCount, 3);
  const win1 = snap.aggregator.residents.codex.sessions.find((s) => s.sessionId === "win-1");
  assert.equal(win1.state, "busy");
  assert.equal(runtime.getUnidentifiedEventCount("codex"), 1);

  // Perfil B isolado com espera (PermissionRequest -> PostToolUse) e erro (StopFailure)
  runtime.handleHttpEvent({ provider: "codex", sourceId: sourceB, sourceKind: "custom", sessionId: "win-1", event: "PermissionRequest", cwdName: "proj-b", requestId: "req-1" }, now + 40);
  assert.equal(runtime.getSnapshot(now + 45).aggregator.residents.codex.sessions.find((s) => s.sourceId === sourceB).state, "needs_approval");

  runtime.handleHttpEvent({ provider: "codex", sourceId: sourceB, sourceKind: "custom", sessionId: "win-1", event: "PostToolUse" }, now + 48);
  assert.equal(runtime.getSnapshot(now + 49).aggregator.residents.codex.sessions.find((s) => s.sourceId === sourceB).state, "busy");

  runtime.handleHttpEvent({ provider: "codex", sourceId: sourceB, sourceKind: "custom", sessionId: "win-1", event: "StopFailure", errorNeedsAction: true }, now + 50);
  assert.equal(runtime.getSnapshot(now + 60).aggregator.residents.codex.sessions.find((s) => s.sourceId === sourceB).state, "error");
  assert.equal(win1.state, "busy", "erro em B não altera A mesmo com sessionId igual");
});

test("6. Diagnóstico por origem e regras do Codex (config.toml hooks=false, trusted_hash, sem vazar caminhos)", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const dirA = path.join(homeDir, ".codex");
  const dirB = path.join(tmp, "codex-b");
  const dirC = path.join(tmp, "codex-c-disabled");
  const dirD = path.join(tmp, "codex-d-trusted");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.mkdirSync(dirC, { recursive: true });
  fs.mkdirSync(dirD, { recursive: true });

  // C tem [features].hooks = false -> instalador deve respeitar e nunca alterar config.toml
  const configCPath = path.join(dirC, "config.toml");
  const originalConfigC = "[features]\nhooks = false\n";
  fs.writeFileSync(configCPath, originalConfigC);

  const hooksA = path.join(dirA, "hooks.json");
  const hooksC = path.join(dirC, "hooks.json");
  const hooksD = path.join(dirD, "hooks.json");

  const installRes = installHabitatHooks({
    confirm: true,
    providers: ["codex"],
    codexHooksPaths: [{ filePath: hooksA }, { filePath: hooksC }, { filePath: hooksD }],
  });
  assert.equal(installRes.ok, true);
  assert.equal(fs.readFileSync(configCPath, "utf8"), originalConfigC, "nunca sobrescreve [features].hooks = false");
  assert.ok(installRes.warnings.some((w) => w.code === "hooks-disabled"));
  assert.ok(installRes.warnings.some((w) => w.code === "needs-review"));

  // D ganha trusted_hash válido para todas as posições de CODEX_HOOK_EVENTS presentes
  const parsedD = JSON.parse(fs.readFileSync(hooksD, "utf8"));
  const trustLines = ["[features]", "hooks = true", ""];
  for (const ev of ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "Stop", "SessionEnd"]) {
    const group = parsedD.hooks[ev][0];
    const hook = group.hooks[0];
    const evKey = ev.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    const trustId = `${hooksD}:${evKey}:0:0`.replace(/\\/g, "/");
    const hash = computeCodexHookTrustedHash(ev, group, hook, process.platform);
    trustLines.push(`[hooks.state.${JSON.stringify(trustId)}]`, `trusted_hash = ${JSON.stringify(hash)}`, "");
  }
  fs.writeFileSync(path.join(dirD, "config.toml"), trustLines.join("\n"));

  const sources = listEffectiveCodexSources(
    [{ dir: dirB, label: "Codex B" }, { dir: dirC, label: "Codex C" }, { dir: dirD, label: "Codex D" }],
    { homeDir, env: {} }
  );
  const runtime = createHabitatRuntime();
  // Só A recebeu evento
  runtime.handleHttpEvent({
    provider: "codex",
    sourceId: sources[0].id,
    sourceKind: "default",
    sessionId: "s-a",
    event: "SessionStart",
  }, 5000);

  const diag = computeHabitatDiagnostics(runtime, { codexSources: sources });
  assert.equal(diag.codexSources.length, 4);
  assert.equal(diag.codexSources[0].deliveryStatus, "receiving");
  assert.equal(diag.codexSources[1].hookStatus, "missing");
  assert.equal(diag.codexSources[1].deliveryStatus, "detected", "B sem hooks nunca mostra Recebendo");
  assert.equal(diag.codexSources[2].featureState, "disabled");
  assert.equal(diag.codexSources[2].deliveryStatus, "hooks-disabled");
  assert.equal(diag.codexSources[3].trustState, "trusted");
  assert.equal(diag.codexSources[3].deliveryStatus, "no-events", "D confiável mas sem eventos ainda mostra Sem eventos");

  const serializedDiag = JSON.stringify(diag);
  assert.ok(!serializedDiag.includes(tmp), "diagnóstico não expõe caminho completo");
  assert.ok(!serializedDiag.includes("codex-b"), "diagnóstico não expõe pasta no disco");

  const panelState = buildHabitatPanelState({
    prefs: { scale: 1.5, codexSources: [{ dir: dirB, label: "Codex B" }] },
    runtime,
    diagnostics: diag,
    codexSources: sources,
  });
  const serializedPanel = JSON.stringify({ residents: panelState.residents, diagnostics: panelState.diagnostics, prefs: panelState.prefs });
  assert.ok(!serializedPanel.includes(tmp), "estado do painel não expõe caminho completo");

  const lumen = buildLumenSummary(runtime.getSnapshot(5001), 5001);
  assert.deepEqual(Object.keys(lumen.provedores.codex).sort(), ["estado", "fora", "pendente", "sessoes"]);
  assert.ok(!JSON.stringify(lumen).includes(sources[0].id), "Lumen não expõe sourceId");
});

test("7. Instalador, reparo e remoção em múltiplos <CODEX_HOME>/hooks.json (espaços, alias, JSON inválido, terceiros e ~/.codex intocado)", (t) => {
  const tmp = makeTmp(t);
  const home = os.homedir();
  const realCodexHooks = path.join(home, ".codex", "hooks.json");
  const realMtimeBefore = fs.existsSync(realCodexHooks) ? fs.statSync(realCodexHooks).mtimeMs : null;

  const dirA = path.join(tmp, "Codex Perfil A");
  const dirB = path.join(tmp, "Codex Perfil B");
  const aliasB = path.join(tmp, "Alias Codex B");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.symlinkSync(dirB, aliasB, process.platform === "win32" ? "junction" : "dir");

  const hooksA = path.join(dirA, "hooks.json");
  const hooksB = path.join(dirB, "hooks.json");
  const hooksAliasB = path.join(aliasB, "hooks.json");

  const foreignHook = { type: "command", command: "node /terceiros/codex-terceiro.js", timeout: 5 };
  fs.writeFileSync(hooksA, JSON.stringify({
    hooks: {
      SessionStart: [{ matcher: "*", hooks: [foreignHook] }],
    },
    extraConfig: "preservado",
  }, null, 2));
  fs.writeFileSync(hooksB, JSON.stringify({
    hooks: {
      PreToolUse: [{ hooks: [foreignHook] }],
    },
  }, null, 2));

  const sources = [
    { id: computeCodexSourceId(dirA), label: "Codex A", primary: true, hooksPath: hooksA, targetPath: hooksA },
    { id: computeCodexSourceId(dirB), label: "Codex B", primary: false, hooksPath: hooksB, targetPath: hooksB },
  ];
  const planBefore = planHabitatHookSync({ codexHooksPaths: [hooksA, hooksB, hooksAliasB] });
  assert.equal(planBefore.codexTargets.length, 2, "aliasB (junction) deduplicado com hooksB");
  const preview = buildCodexSyncPreview(sources, planBefore, CODEX_EVENTS);
  assert.equal(preview[0].eventsToWrite.length, CODEX_EVENTS.length);

  // Sem confirm: true nada é gravado
  const denied = installHabitatHooks({ codexHooksPaths: [hooksA, hooksB] });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "confirmation-required");

  // Instala em ambas as raízes (com alias incluído -> sem duplicar)
  const installed = installHabitatHooks({
    confirm: true,
    providers: ["codex"],
    codexHooksPaths: [hooksA, hooksB, hooksAliasB],
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.installedCount, 2);
  assert.equal(installed.backupsCreated, 2);

  const parsedA = JSON.parse(fs.readFileSync(hooksA, "utf8"));
  const parsedB = JSON.parse(fs.readFileSync(hooksB, "utf8"));
  assert.equal(parsedA.extraConfig, "preservado");
  assert.equal(parsedA.hooks.SessionStart.length, 2);
  assert.equal(parsedB.hooks.PreToolUse.length, 2);
  const endHookA = parsedA.hooks.SessionEnd.find((g) => g.hooks && g.hooks[0] && String(g.hooks[0].command).includes("agent-habitat-hook.js")).hooks[0];
  assert.equal(endHookA.timeout, 3, "SessionEnd respeita teto de 3s do Codex");
  if (process.platform === "win32") {
    assert.ok(String(endHookA.commandWindows || "").startsWith("& "), "commandWindows usa operador & do PowerShell");
  }

  // Idempotente
  const again = installHabitatHooks({
    confirm: true,
    providers: ["codex"],
    codexHooksPaths: [hooksA, hooksB],
  });
  assert.equal(again.backupsCreated, 0);

  // Reparo quando Stop é removido de B
  delete parsedB.hooks.Stop;
  fs.writeFileSync(hooksB, JSON.stringify(parsedB, null, 2));
  const planOutdated = planHabitatHookSync({ codexHooksPaths: [hooksA, hooksB] });
  assert.equal(planOutdated.codexTargets[1].outdated, true);
  assert.ok(planOutdated.codexTargets[1].missingEvents.includes("Stop"));

  const repaired = repairHabitatHooks({
    confirm: true,
    providers: ["codex"],
    codexHooksPaths: [hooksA, hooksB],
  });
  assert.equal(repaired.ok, true);
  assert.ok(JSON.parse(fs.readFileSync(hooksB, "utf8")).hooks.Stop);

  // JSON inválido em A é preservado intacto
  fs.writeFileSync(hooksA, "{ json codex invalido ");
  const withCorrupt = installHabitatHooks({
    confirm: true,
    providers: ["codex"],
    codexHooksPaths: [hooksA, hooksB],
  });
  assert.equal(withCorrupt.ok, false);
  assert.equal(withCorrupt.skippedInvalid, 1);
  assert.equal(fs.readFileSync(hooksA, "utf8"), "{ json codex invalido ");

  // Remoção preserva terceiros
  fs.writeFileSync(hooksA, JSON.stringify(parsedA, null, 2));
  const uninstalled = uninstallHabitatHooks({
    providers: ["codex"],
    codexHooksPaths: [hooksA, hooksB],
  });
  assert.equal(uninstalled.ok, true);
  assert.equal(uninstalled.uninstalledCount, 2);
  const afterA = JSON.parse(fs.readFileSync(hooksA, "utf8"));
  const afterB = JSON.parse(fs.readFileSync(hooksB, "utf8"));
  assert.deepEqual(afterA.hooks.SessionStart, [{ matcher: "*", hooks: [foreignHook] }]);
  assert.deepEqual(afterB.hooks.PreToolUse, [{ hooks: [foreignHook] }]);
  assert.ok(!JSON.stringify(afterA).includes("agent-habitat-hook.js"));
  assert.ok(!JSON.stringify(afterB).includes("agent-habitat-hook.js"));

  const realMtimeAfter = fs.existsSync(realCodexHooks) ? fs.statSync(realCodexHooks).mtimeMs : null;
  assert.equal(realMtimeAfter, realMtimeBefore, "~/.codex/hooks.json real nunca pode ser alterado pelos testes");
});

test("8. Uso observado e histórico separam perfis do Codex por sourceId e lançam retomada com CODEX_HOME do perfil", async (t) => {
  const tmp = makeTmp(t);
  const usageFile = path.join(tmp, "usage.json");
  const histFile = path.join(tmp, "history.json");
  const cwd = path.join(tmp, "projeto");
  fs.mkdirSync(cwd, { recursive: true });

  const uuid = "22222222-2222-4222-8222-222222222222";
  const counter = createUsageCounter({ filePath: usageFile, now: () => 1_800_000_000_000 });
  counter.record({ provider: "codex", sourceId: "codex:111111111111", sessionId: uuid, event: "UserPromptSubmit" });
  counter.record({ provider: "codex", sourceId: "codex:222222222222", sessionId: uuid, event: "UserPromptSubmit" });
  assert.deepEqual(counter.getUsage("today").codex, { sessions: 2, interactions: 2 });

  const store = createHistoryStore({ filePath: histFile });
  store.record({ provider: "codex", sourceId: "codex:111111111111", sessionId: uuid, cwd }, 1_000_000);
  store.record({ provider: "codex", sourceId: "codex:222222222222", sessionId: uuid, cwd }, 1_001_000);

  const view = buildHistoryView(store, {
    now: 2_000_000,
    probe: () => true,
    dirExists: () => true,
  });
  assert.equal(view.length, 2);

  const launched = [];
  const customHome = path.join(tmp, "codex-cfg-b");
  const res = await resumeHistorySession(
    store,
    { provider: "codex", sessionId: uuid, sourceId: "codex:222222222222" },
    {
      now: 2_000_000,
      probe: () => true,
      dirExists: () => true,
      resolveCodexProfile: (sid) => (sid === "codex:222222222222" ? { kind: "custom", codexHome: customHome } : { kind: "default", codexHome: null }),
      launch: async (...args) => { launched.push(args); return { ok: true }; },
    }
  );
  assert.equal(res.ok, true);
  assert.deepEqual(launched[0][3], { kind: "custom", codexHome: customHome });

  const spawnCalls = [];
  const launchRes = await launchCodexResume(
    cwd,
    uuid,
    {
      platform: () => "win32",
      tryLaunch: async (bin, args, opts) => {
        spawnCalls.push({ bin, args, opts });
        return { ok: true };
      },
    },
    { kind: "custom", codexHome: customHome }
  );
  assert.equal(launchRes.ok, true);
  assert.equal(spawnCalls[0].opts.env.CODEX_HOME, customHome);

  const diskHist = fs.readFileSync(histFile, "utf8");
  assert.ok(!diskHist.includes("codex-cfg-b"), "history.json não grava caminho de CODEX_HOME");
});

test("9. Segurança de credenciais: nunca lê auth.json, tokens ou arquivos secretos", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const dirA = path.join(homeDir, ".codex");
  const dirB = path.join(tmp, "codex-b");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  const authA = path.join(dirA, "auth.json");
  const authB = path.join(dirB, "auth.json");
  const secretToken = "sk-proj-CODEX-SECRET-NEVER-READ";
  fs.writeFileSync(authA, JSON.stringify({ OPENAI_API_KEY: secretToken, tokens: { access_token: secretToken } }));
  fs.writeFileSync(authB, JSON.stringify({ OPENAI_API_KEY: secretToken, tokens: { access_token: secretToken } }));

  const forbiddenOpens = [];
  const origReadFileSync = fs.readFileSync;
  const origOpenSync = fs.openSync;
  const origPromisesReadFile = fs.promises.readFile;

  function checkPath(filePath) {
    const text = String(filePath || "");
    if (/auth\.json|\.credentials\.json|credentials\.json|keychain/i.test(text)) {
      forbiddenOpens.push(text);
    }
  }

  fs.readFileSync = function patchedReadFileSync(filePath, ...rest) {
    checkPath(filePath);
    return origReadFileSync.call(this, filePath, ...rest);
  };
  fs.openSync = function patchedOpenSync(filePath, ...rest) {
    checkPath(filePath);
    return origOpenSync.call(this, filePath, ...rest);
  };
  fs.promises.readFile = function patchedPromisesReadFile(filePath, ...rest) {
    checkPath(filePath);
    return origPromisesReadFile.call(this, filePath, ...rest);
  };

  try {
    resolveCodexSourceIdentity({ homeDir, env: { CODEX_HOME: dirB } });
    const sources = listEffectiveCodexSources([{ dir: dirB, label: "Codex B" }], { homeDir, env: {} });
    planHabitatHookSync({ codexHooksPaths: sources.map((s) => s.hooksPath) });
    installHabitatHooks({
      confirm: true,
      providers: ["codex"],
      codexHooksPaths: sources.map((s) => s.hooksPath),
    });
    const diag = computeCodexSourcesDiagnostics({
      sources,
      plan: planHabitatHookSync({ codexHooksPaths: sources.map((s) => s.hooksPath) }),
    });
    uninstallHabitatHooks({
      providers: ["codex"],
      codexHooksPaths: sources.map((s) => s.hooksPath),
    });

    assert.deepEqual(forbiddenOpens, [], "nenhuma operação do Codex pode abrir auth.json ou arquivos de credencial");
    assert.ok(!JSON.stringify(diag).includes(secretToken));
  } finally {
    fs.readFileSync = origReadFileSync;
    fs.openSync = origOpenSync;
    fs.promises.readFile = origPromisesReadFile;
  }

  const modulesToAudit = [
    "hooks/provider-config-dirs.js",
    "hooks/codex-config-dirs.js",
    "hooks/profile-source-id.js",
    "hooks/codex-source-id.js",
    "hooks/agent-habitat-hook.js",
    "src/habitat/provider-sources.js",
    "src/habitat/codex-sources.js",
  ];
  for (const rel of modulesToAudit) {
    const src = origReadFileSync(path.resolve(__dirname, "..", rel), "utf8");
    const codeOnly = src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/auth\.json|\.credentials\.json|keychain|credentialStore/i.test(codeOnly), false, `${rel} não deve referenciar credenciais`);
  }
});
