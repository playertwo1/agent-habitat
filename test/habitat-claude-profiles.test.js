"use strict";

// Testes da primeira etapa (Claude Code) para múltiplos perfis / origens no Agent Habitat.
// Usa exclusivamente diretórios temporários fictícios e tokens/IDs opacos de teste.
// Nunca lê ou modifica ~/.claude real nem arquivos de credenciais.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { execFile } = require("node:child_process");

const initServer = require("../src/server");
const { resolveClaudeSourceIdentity, resolveCanonicalClaudeConfigDir, computeClaudeSourceId } = require("../hooks/claude-source-id");
const {
  listEffectiveClaudeSources,
  addClaudeSourceEntry,
  removeClaudeSourceEntry,
  renameClaudeSourceEntry,
  buildClaudeSyncPreview,
  computeClaudeSourcesDiagnostics,
} = require("../src/habitat/claude-sources");
const {
  CLAUDE_EVENTS,
  planHabitatHookSync,
  installHabitatHooks,
  repairHabitatHooks,
  uninstallHabitatHooks,
} = require("../src/habitat/habitat-hook-sync");
const { createHabitatRuntime } = require("../src/habitat/habitat-runtime");
const { buildHabitatPanelState, computeHabitatDiagnostics } = require("../src/habitat/habitat-app-main");
const { normalizeHabitatPrefs } = require("../src/habitat/habitat-prefs");
const { createUsageCounter } = require("../src/habitat/habitat-usage-counter");
const { createHistoryStore, buildHistoryView, resumeHistorySession } = require("../src/habitat/habitat-history");
const { buildLumenSummary } = require("../src/habitat/habitat-lumen-bridge");

const HOOK_SCRIPT = path.resolve(__dirname, "../hooks/agent-habitat-hook.js");

function makeTmp(t, prefix = "ah-claude-prof-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fireClaudeHook(port, eventName, stdinInput, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [HOOK_SCRIPT, "claude", eventName],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          AGENT_HABITAT_PORT: String(port),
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

test("1. Identidade de origem: perfis separados vs raiz compartilhada vs aliases/junction", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const defaultDir = path.join(homeDir, ".claude");
  const profileBDir = path.join(tmp, "Perfil B com espacos");
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(profileBDir, { recursive: true });

  const idUnset = resolveClaudeSourceIdentity({ homeDir, env: {} });
  const idExplicitDefault = resolveClaudeSourceIdentity({ homeDir, env: { CLAUDE_CONFIG_DIR: defaultDir } });
  const idProfileB = resolveClaudeSourceIdentity({ homeDir, env: { CLAUDE_CONFIG_DIR: profileBDir } });

  assert.equal(idUnset.isDefault, true);
  assert.equal(idUnset.identityConfirmed, true);
  assert.equal(idUnset.sourceId, idExplicitDefault.sourceId, "CLAUDE_CONFIG_DIR explícito na raiz padrão gera mesmo sourceId");
  assert.notEqual(idUnset.sourceId, idProfileB.sourceId, "perfis separados geram sourceIds distintos");
  assert.equal(idProfileB.sourceKind, "custom");
  assert.ok(idProfileB.sourceId.startsWith("claude:"));
  assert.ok(!idProfileB.sourceId.includes("Perfil B"), "sourceId é opaco, sem caminho/nome");

  // Junction / symlink para o mesmo diretório canônico deve gerar o mesmo sourceId
  const aliasDir = path.join(tmp, "alias-para-b");
  if (process.platform === "win32") {
    fs.symlinkSync(profileBDir, aliasDir, "junction");
  } else {
    fs.symlinkSync(profileBDir, aliasDir, "dir");
  }
  const idAliasB = resolveClaudeSourceIdentity({ homeDir, env: { CLAUDE_CONFIG_DIR: aliasDir } });
  assert.equal(idAliasB.sourceId, idProfileB.sourceId, "junction/symlink resolve para o mesmo sourceId canônico");

  // CLAUDE_CONFIG_DIR inválido (relativo) -> não identificado
  const idInvalid = resolveClaudeSourceIdentity({ homeDir, env: { CLAUDE_CONFIG_DIR: "relativo/.claude" } });
  assert.equal(idInvalid.sourceId, "claude:unidentified");
  assert.equal(idInvalid.identityConfirmed, false);
});

test("2. Cadastro de fontes locais: deduplica aliases, preserva apelidos e rejeita remoção da principal", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const defaultDir = path.join(homeDir, ".claude");
  const dirB = path.join(tmp, "claude-b");
  const aliasB = path.join(tmp, "claude-b-alias");
  fs.mkdirSync(defaultDir, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.symlinkSync(dirB, aliasB, process.platform === "win32" ? "junction" : "dir");

  const opts = { homeDir, env: {} };
  const addB = addClaudeSourceEntry([], { dir: dirB, label: "Claude B" }, opts);
  assert.equal(addB.ok, true);
  assert.equal(addB.source.label, "Claude B");

  // Adicionar alias (junction) da mesma raiz B deve ser recusado como alias existente
  const addAlias = addClaudeSourceEntry(addB.entries, { dir: aliasB, label: "Outro" }, opts);
  assert.equal(addAlias.ok, false);
  assert.equal(addAlias.reason, "alias-existing");

  // Adicionar alias da raiz padrão também é recusado
  const addDefaultAlias = addClaudeSourceEntry(addB.entries, { dir: defaultDir + path.sep }, opts);
  assert.equal(addDefaultAlias.ok, false);
  assert.equal(addDefaultAlias.reason, "alias-primary");

  // Renomear principal e B
  const renamedPrimary = renameClaudeSourceEntry(addB.entries, computeClaudeSourceId(defaultDir), "Claude A", opts);
  assert.equal(renamedPrimary.ok, true);
  const sources = listEffectiveClaudeSources(renamedPrimary.entries, opts);
  assert.equal(sources.length, 2);
  assert.deepEqual(sources.map((s) => [s.label, s.primary]), [["Claude A", true], ["Claude B", false]]);

  // Não pode remover a origem principal
  const remPrimary = removeClaudeSourceEntry(renamedPrimary.entries, sources[0].id, opts);
  assert.equal(remPrimary.ok, false);
  assert.equal(remPrimary.reason, "primary");

  // Pode remover B
  const remB = removeClaudeSourceEntry(renamedPrimary.entries, sources[1].id, opts);
  assert.equal(remB.ok, true);
  assert.equal(listEffectiveClaudeSources(remB.entries, opts).length, 1);

  // normalizeHabitatPrefs normaliza claudeSources
  const norm = normalizeHabitatPrefs({ claudeSources: [{ dir: dirB, label: "  Claude\n B  " }, { dir: "relativo" }] });
  assert.equal(norm.claudeSources.length, 1);
  assert.equal(norm.claudeSources[0].label, "Claude B");
});

test("3. Entrega por origem real (hook -> HTTP server -> runtime) e isolamento total entre perfis com mesmo sessionId", async (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const profileA = path.join(homeDir, ".claude");
  const profileB = path.join(tmp, "claude-conta-b");
  const projDir = path.join(tmp, "mesmo-projeto");
  fs.mkdirSync(profileA, { recursive: true });
  fs.mkdirSync(profileB, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  const idA = resolveClaudeSourceIdentity({ homeDir, env: { CLAUDE_CONFIG_DIR: profileA } }).sourceId;
  const idB = resolveClaudeSourceIdentity({ homeDir, env: { CLAUDE_CONFIG_DIR: profileB } }).sourceId;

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

  // 1) Ambos abrem sessão ociosa (SessionStart) com MESMO raw session_id -> mascote continua dentro (000)
  await fireClaudeHook(port, "SessionStart", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileA });
  await fireClaudeHook(port, "SessionStart", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileB });

  let snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.claude.totalSessionCount, 2);
  assert.equal(snap.aggregator.residents.claude.activeSessionCount, 0);
  assert.equal(snap.scene.residents.claude.presence, "inside");

  // 2) Ambos iniciam trabalho com mesmo session_id e mesmo projeto -> 1 mascote (clawd), 2 sessões ativas
  await fireClaudeHook(port, "UserPromptSubmit", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileA });
  await fireClaudeHook(port, "UserPromptSubmit", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileB });

  snap = runtime.getSnapshot();
  assert.deepEqual(Object.keys(snap.scene.residents).sort(), ["antigravity", "claude", "codex"]);
  assert.equal(snap.scene.residents.claude.character, "clawd");
  assert.equal(snap.aggregator.residents.claude.activeSessionCount, 2);
  assert.equal(snap.aggregator.residents.claude.totalSessionCount, 2);
  const sessIds = snap.aggregator.residents.claude.sessions.map((s) => s.sourceId).sort();
  assert.deepEqual(sessIds, [idA, idB].sort());

  // 3) Fechar A (SessionEnd) NÃO pode apagar B (contador 2 -> 1, mascote continua ativo)
  await fireClaudeHook(port, "SessionEnd", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileA });
  snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.claude.totalSessionCount, 1);
  assert.equal(snap.aggregator.residents.claude.activeSessionCount, 1);
  assert.equal(snap.aggregator.residents.claude.sessions[0].sourceId, idB);
  assert.equal(snap.aggregator.residents.claude.state, "busy");

  // 4) Reabrir A e depois fechar B (sentido inverso) NÃO pode apagar A
  await fireClaudeHook(port, "UserPromptSubmit", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileA });
  assert.equal(runtime.getSnapshot().aggregator.residents.claude.activeSessionCount, 2);

  await fireClaudeHook(port, "SessionEnd", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileB });
  snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.claude.totalSessionCount, 1);
  assert.equal(snap.aggregator.residents.claude.activeSessionCount, 1);
  assert.equal(snap.aggregator.residents.claude.sessions[0].sourceId, idA);
  assert.equal(snap.aggregator.residents.claude.state, "busy");

  // 5) Fechar A também -> 0 sessões, repouso
  await fireClaudeHook(port, "SessionEnd", { session_id: "sess-mesmo-id", cwd: projDir }, { HOME: homeDir, USERPROFILE: homeDir, CLAUDE_CONFIG_DIR: profileA });
  snap = runtime.getSnapshot();
  assert.equal(snap.aggregator.residents.claude.totalSessionCount, 0);
  assert.equal(snap.aggregator.residents.claude.state, "offline");
});

test("4. Duas sessões numa raiz compartilhada vs dois perfis, foco desambiguado e ausência de identidade", () => {
  const runtime = createHabitatRuntime({ reducedMotion: true });
  const now = Date.now();
  const sourceA = "claude:aaaaaaaaaaaa";
  const sourceB = "claude:bbbbbbbbbbbb";

  // Duas sessões na MESMA raiz (sourceA)
  runtime.handleHttpEvent({ provider: "claude", sourceId: sourceA, sourceKind: "default", sessionId: "win-1", event: "UserPromptSubmit", cwdName: "proj-1", pid: 101 }, now);
  runtime.handleHttpEvent({ provider: "claude", sourceId: sourceA, sourceKind: "default", sessionId: "win-2", event: "UserPromptSubmit", cwdName: "proj-2", pid: 102 }, now + 10);

  let panel = buildHabitatPanelState({ prefs: {}, runtime, claudeSources: [{ id: sourceA, label: "Claude A", primary: true }] });
  let claudePanel = panel.residents.find((r) => r.id === "claude");
  assert.equal(claudePanel.totalSessionCount, 2);
  assert.equal(claudePanel.sourceCount, 1, "duas sessões na mesma raiz têm sourceCount = 1");

  // Foco sem sessionKey com 2 sessões é ambíguo (não adivinha janela)
  const amb = runtime.getFocusDecision("claude");
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.session, null);

  // Foco com sessionKey explícito escolhe exatamente a sessão confirmada
  const targetKey = claudePanel.sessions.find((s) => s.sessionId === "win-2").sessionKey;
  const exact = runtime.getFocusDecision("claude", { sessionKey: targetKey });
  assert.equal(exact.ambiguous, false);
  assert.equal(exact.session.sessionId, "win-2");

  // Evento sem identidade estável não sobrescreve nenhuma das sessões confirmadas
  runtime.handleHttpEvent({ provider: "claude", sourceId: "claude:unidentified", sourceKind: "unidentified", sessionIdMissing: true, event: "StopFailure", ppid: 555 }, now + 20);
  const snap = runtime.getSnapshot(now + 30);
  assert.equal(snap.aggregator.residents.claude.totalSessionCount, 3);
  const win1 = snap.aggregator.residents.claude.sessions.find((s) => s.sessionId === "win-1");
  const win2 = snap.aggregator.residents.claude.sessions.find((s) => s.sessionId === "win-2");
  assert.equal(win1.state, "busy");
  assert.equal(win2.state, "busy");
  assert.equal(runtime.getUnidentifiedEventCount("claude"), 1);

  // Também funciona com perfis separados A e B (espera, erro, permissão isolados)
  runtime.handleHttpEvent({ provider: "claude", sourceId: sourceB, sourceKind: "custom", sessionId: "win-1", event: "Elicitation", cwdName: "proj-b", pid: 201 }, now + 40);
  runtime.handleHttpEvent({ provider: "claude", sourceId: sourceB, sourceKind: "custom", sessionId: "win-1", event: "StopFailure", errorNeedsAction: true }, now + 50);
  const bSess = runtime.getSnapshot(now + 60).aggregator.residents.claude.sessions.find((s) => s.sourceId === sourceB);
  assert.equal(bSess.state, "error");
  assert.equal(win1.state, "busy", "erro em B não altera A mesmo com sessionId igual");
});

test("5. Diagnóstico por origem: dois perfis cadastrados, só um configurado/recebendo (sem falso sucesso)", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const dirA = path.join(homeDir, ".claude");
  const dirB = path.join(tmp, "claude-b");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  // Só A tem hooks instalados
  installHabitatHooks({
    confirm: true,
    providers: ["claude"],
    claudeSettingsPaths: [{ filePath: path.join(dirA, "settings.json") }],
  });

  const sources = listEffectiveClaudeSources([{ dir: dirB, label: "Claude B" }], { homeDir, env: {} });
  const runtime = createHabitatRuntime();
  // Só A recebeu evento
  runtime.handleHttpEvent({
    provider: "claude",
    sourceId: sources[0].id,
    sourceKind: "default",
    sessionId: "s-a",
    event: "SessionStart",
  }, 5000);

  const diag = computeHabitatDiagnostics(runtime, {
    claudeSources: sources,
  });

  assert.equal(diag.claudeSources.length, 2);
  assert.equal(diag.claudeSources[0].label, "Padrão");
  assert.equal(diag.claudeSources[0].hookStatus, "installed");
  assert.equal(diag.claudeSources[0].deliveryStatus, "receiving");

  assert.equal(diag.claudeSources[1].label, "Claude B");
  assert.equal(diag.claudeSources[1].hookStatus, "missing");
  assert.equal(diag.claudeSources[1].deliveryStatus, "detected", "B nunca mostra Recebendo quando não tem hooks/eventos");

  // Nenhum caminho completo ou token vaza no diagnóstico, snapshot do painel ou Lumen
  const serializedDiag = JSON.stringify(diag);
  assert.ok(!serializedDiag.includes(tmp), "diagnóstico não expõe caminho completo");
  assert.ok(!serializedDiag.includes("claude-b"), "diagnóstico não expõe nome da pasta no disco");

  const panelState = buildHabitatPanelState({
    prefs: { scale: 1.5, claudeSources: [{ dir: dirB, label: "Claude B" }] },
    runtime,
    diagnostics: diag,
    claudeSources: sources,
  });
  const serializedPanel = JSON.stringify({ residents: panelState.residents, diagnostics: panelState.diagnostics, prefs: panelState.prefs });
  assert.ok(!serializedPanel.includes(tmp), "estado de visão do painel não expõe caminho completo");

  const lumen = buildLumenSummary(runtime.getSnapshot(5001), 5001);
  assert.deepEqual(Object.keys(lumen.provedores.claude).sort(), ["estado", "fora", "pendente", "sessoes"]);
  assert.ok(!JSON.stringify(lumen).includes(sources[0].id), "Lumen não expõe sourceId");
});

test("6. Instalador, reparo e remoção em duas raízes fictícias (com espaços, alias, JSON inválido e hook de terceiros)", (t) => {
  const tmp = makeTmp(t);
  const home = os.homedir();
  const realClaudeSettings = path.join(home, ".claude", "settings.json");
  const realMtimeBefore = fs.existsSync(realClaudeSettings) ? fs.statSync(realClaudeSettings).mtimeMs : null;

  const dirA = path.join(tmp, "Claude Perfil A");
  const dirB = path.join(tmp, "Claude Perfil B");
  const aliasB = path.join(tmp, "Alias Perfil B");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.symlinkSync(dirB, aliasB, process.platform === "win32" ? "junction" : "dir");

  const settingsA = path.join(dirA, "settings.json");
  const settingsB = path.join(dirB, "settings.json");
  const settingsAliasB = path.join(aliasB, "settings.json");

  const foreignHook = { type: "command", command: "node /terceiros/meu-hook.js", timeout: 5 };
  fs.writeFileSync(settingsA, JSON.stringify({
    hooks: {
      SessionStart: [{ matcher: "*", hooks: [foreignHook] }],
    },
    extraConfig: "preservado",
  }, null, 2));
  fs.writeFileSync(settingsB, JSON.stringify({
    hooks: {
      PreToolUse: [{ hooks: [foreignHook] }],
    },
  }, null, 2));

  // Preview antes de gravar
  const sources = [
    { id: computeClaudeSourceId(dirA), label: "Claude A", primary: true, settingsPath: settingsA },
    { id: computeClaudeSourceId(dirB), label: "Claude B", primary: false, settingsPath: settingsB },
  ];
  const planBefore = planHabitatHookSync({ claudeSettingsPaths: [settingsA, settingsB, settingsAliasB] });
  assert.equal(planBefore.claudeTargets.length, 2, "aliasB (junction) foi deduplicado com settingsB");
  const preview = buildClaudeSyncPreview(sources, planBefore, CLAUDE_EVENTS);
  assert.equal(preview[0].eventsToWrite.length, CLAUDE_EVENTS.length);

  // Sem confirm: true nada é gravado
  const denied = installHabitatHooks({ claudeSettingsPaths: [settingsA, settingsB] });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "confirmation-required");

  // Instala em ambas as raízes (com alias incluído -> sem duplicar!)
  const installed = installHabitatHooks({
    confirm: true,
    providers: ["claude"],
    claudeSettingsPaths: [settingsA, settingsB, settingsAliasB],
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.installedCount, 2);
  assert.equal(installed.backupsCreated, 2);

  const parsedA = JSON.parse(fs.readFileSync(settingsA, "utf8"));
  const parsedB = JSON.parse(fs.readFileSync(settingsB, "utf8"));
  assert.equal(parsedA.extraConfig, "preservado");
  assert.equal(parsedA.hooks.SessionStart.length, 2, "hook de terceiro preservado + 1 grupo do Habitat");
  assert.equal(parsedB.hooks.PreToolUse.length, 2, "sem duplicação pelo alias");

  // Idempotente: rodar de novo não cria novos .bak
  const again = installHabitatHooks({
    confirm: true,
    providers: ["claude"],
    claudeSettingsPaths: [settingsA, settingsB],
  });
  assert.equal(again.backupsCreated, 0);

  // Apagar um evento em B -> plan detecta desatualizado e repair restaura
  delete parsedB.hooks.Stop;
  fs.writeFileSync(settingsB, JSON.stringify(parsedB, null, 2));
  const planOutdated = planHabitatHookSync({ claudeSettingsPaths: [settingsA, settingsB] });
  assert.equal(planOutdated.claudeTargets[1].outdated, true);
  assert.ok(planOutdated.claudeTargets[1].missingEvents.includes("Stop"));

  const repaired = repairHabitatHooks({
    confirm: true,
    providers: ["claude"],
    claudeSettingsPaths: [settingsA, settingsB],
  });
  assert.equal(repaired.ok, true);
  assert.ok(JSON.parse(fs.readFileSync(settingsB, "utf8")).hooks.Stop);

  // JSON inválido em A é preservado intacto enquanto B segue funcionando
  fs.writeFileSync(settingsA, "{ json invalido ");
  const withCorrupt = installHabitatHooks({
    confirm: true,
    providers: ["claude"],
    claudeSettingsPaths: [settingsA, settingsB],
  });
  assert.equal(withCorrupt.ok, false);
  assert.equal(withCorrupt.skippedInvalid, 1);
  assert.equal(fs.readFileSync(settingsA, "utf8"), "{ json invalido ");

  // Restaura A válido e remove hooks de ambas as raízes preservando terceiros
  fs.writeFileSync(settingsA, JSON.stringify(parsedA, null, 2));
  const uninstalled = uninstallHabitatHooks({
    providers: ["claude"],
    claudeSettingsPaths: [settingsA, settingsB],
  });
  assert.equal(uninstalled.ok, true);
  assert.equal(uninstalled.uninstalledCount, 2);
  const afterA = JSON.parse(fs.readFileSync(settingsA, "utf8"));
  const afterB = JSON.parse(fs.readFileSync(settingsB, "utf8"));
  assert.deepEqual(afterA.hooks.SessionStart, [{ matcher: "*", hooks: [foreignHook] }]);
  assert.deepEqual(afterB.hooks.PreToolUse, [{ hooks: [foreignHook] }]);
  assert.ok(!JSON.stringify(afterA).includes("agent-habitat-hook.js"));
  assert.ok(!JSON.stringify(afterB).includes("agent-habitat-hook.js"));

  // ~/.claude real intocado
  const realMtimeAfter = fs.existsSync(realClaudeSettings) ? fs.statSync(realClaudeSettings).mtimeMs : null;
  assert.equal(realMtimeAfter, realMtimeBefore, "~/.claude/settings.json real nunca pode ser alterado pelos testes");
});

test("7. Uso observado e histórico separam perfis por sourceId sem gravar caminhos completos no histórico", async (t) => {
  const tmp = makeTmp(t);
  const usageFile = path.join(tmp, "usage.json");
  const histFile = path.join(tmp, "history.json");
  const cwd = path.join(tmp, "projeto");
  fs.mkdirSync(cwd, { recursive: true });

  const counter = createUsageCounter({ filePath: usageFile, now: () => 1_800_000_000_000 });
  counter.record({ provider: "claude", sourceId: "claude:111111111111", sessionId: "same", event: "UserPromptSubmit" });
  counter.record({ provider: "claude", sourceId: "claude:222222222222", sessionId: "same", event: "UserPromptSubmit" });
  assert.deepEqual(counter.getUsage("today").claude, { sessions: 2, interactions: 2 });

  const store = createHistoryStore({ filePath: histFile });
  store.record({ provider: "claude", sourceId: "claude:111111111111", sessionId: "same", cwd }, 1_000_000);
  store.record({ provider: "claude", sourceId: "claude:222222222222", sessionId: "same", cwd }, 1_001_000);

  const view = buildHistoryView(store, {
    now: 2_000_000,
    probe: () => true,
    dirExists: () => true,
  });
  assert.equal(view.length, 2);

  const launched = [];
  const res = await resumeHistorySession(
    store,
    { provider: "claude", sessionId: "same", sourceId: "claude:222222222222" },
    {
      now: 2_000_000,
      probe: () => true,
      dirExists: () => true,
      resolveClaudeProfile: (sid) => (sid === "claude:222222222222" ? { kind: "custom", configDir: path.join(tmp, "cfg-b") } : { kind: "default", configDir: null }),
      launch: async (...args) => { launched.push(args); return { ok: true }; },
    }
  );
  assert.equal(res.ok, true);
  assert.deepEqual(launched[0][3], { kind: "custom", configDir: path.join(tmp, "cfg-b") });

  const diskHist = fs.readFileSync(histFile, "utf8");
  assert.ok(!diskHist.includes("cfg-b"), "history.json não grava caminho de configDir");
});

test("8. Segurança de credenciais: nunca abre .credentials.json, tokens ou arquivos secretos", (t) => {
  const tmp = makeTmp(t);
  const homeDir = path.join(tmp, "home");
  const dirA = path.join(homeDir, ".claude");
  const dirB = path.join(tmp, "claude-b");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  const credA = path.join(dirA, ".credentials.json");
  const credB = path.join(dirB, ".credentials.json");
  const secretToken = "sk-ant-oat01-SECRET-NEVER-READ";
  fs.writeFileSync(credA, JSON.stringify({ claudeAiOauth: { accessToken: secretToken } }));
  fs.writeFileSync(credB, JSON.stringify({ claudeAiOauth: { accessToken: secretToken } }));

  const forbiddenOpens = [];
  const origReadFileSync = fs.readFileSync;
  const origOpenSync = fs.openSync;
  const origPromisesReadFile = fs.promises.readFile;

  function checkPath(filePath) {
    const text = String(filePath || "");
    if (/\.credentials\.json|credentials\.json|keychain|auth\.json/i.test(text)) {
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
    resolveClaudeSourceIdentity({ homeDir, env: { CLAUDE_CONFIG_DIR: dirB } });
    const sources = listEffectiveClaudeSources([{ dir: dirB, label: "Claude B" }], { homeDir, env: {} });
    planHabitatHookSync({ claudeSettingsPaths: sources.map((s) => s.settingsPath) });
    installHabitatHooks({
      confirm: true,
      providers: ["claude"],
      claudeSettingsPaths: sources.map((s) => s.settingsPath),
    });
    const diag = computeClaudeSourcesDiagnostics({
      sources,
      plan: planHabitatHookSync({ claudeSettingsPaths: sources.map((s) => s.settingsPath) }),
    });
    uninstallHabitatHooks({
      providers: ["claude"],
      claudeSettingsPaths: sources.map((s) => s.settingsPath),
    });

    assert.deepEqual(forbiddenOpens, [], "nenhuma operação pode abrir arquivos de credencial");
    assert.ok(!JSON.stringify(diag).includes(secretToken));
  } finally {
    fs.readFileSync = origReadFileSync;
    fs.openSync = origOpenSync;
    fs.promises.readFile = origPromisesReadFile;
  }

  // Asserção estática: os novos módulos (sem comentários) não referenciam arquivos de credencial nem keychain
  for (const rel of ["hooks/claude-source-id.js", "src/habitat/claude-sources.js", "hooks/agent-habitat-hook.js"]) {
    const src = origReadFileSync(path.resolve(__dirname, "..", rel), "utf8");
    const codeOnly = src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/\.credentials\.json|keychain|credentialStore/i.test(codeOnly), false, `${rel} não deve ler credenciais`);
  }
});
