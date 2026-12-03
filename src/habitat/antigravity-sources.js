"use strict";

// Registro e diagnóstico de fontes locais do Antigravity por raiz (GEMINI_HOME / --gemini-dir).
// Nunca lê credenciais, tokens, cofre nem transcrições, e não expõe caminhos completos no resumo.
//
// Cada superfície só fica habilitada com PROVA de entrega por origem. Sem prova, fica desabilitada,
// com o motivo no diagnóstico. A prova abaixo foi obtida com o `agy` 1.5.21 real em diretórios
// fictícios (USERPROFILE e GEMINI_HOME descartáveis; nenhum ~/.gemini nem configuração do T3 tocados):
//   - runtime ACP gerenciado pelo T3 (`agy acp --gemini-dir <raiz>`): lê <raiz>/config/hooks.json e dispara
//     PreInvocation, PostInvocation e Stop; GEMINI_HOME não é necessário;
//   - CLI (`agy --print`): lê <USERPROFILE>/.gemini/config/hooks.json (raiz padrão) e dispara os mesmos
//     eventos; a variável GEMINI_HOME é IGNORADA, então perfis separados via GEMINI_HOME não existem no CLI;
//   - App e IDE: não executados (interface gráfica sem automação segura neste ambiente) -> sem prova.

const {
  MAX_ANTIGRAVITY_HOMES,
  ANTIGRAVITY_HOOKS_SUBDIR,
  ANTIGRAVITY_HOOKS_FILE,
  normalizeAntigravityHomeDir,
  normalizeAntigravityHomeLabel,
  normalizeAntigravityHomeEntries,
  defaultAntigravityHomeDir,
  deriveAntigravityProfileLabel,
} = require("../../hooks/antigravity-config-dirs");
const {
  resolveCanonicalAntigravityHomeDir,
  computeAntigravitySourceId,
} = require("../../hooks/antigravity-source-id");
const { createProviderSourcesManager } = require("./provider-sources");

const ANTIGRAVITY_SURFACE_DEFAULT = "antigravity-default";
const ANTIGRAVITY_SURFACE_ACP = "antigravity-acp";

const ANTIGRAVITY_SURFACE_PROOFS = Object.freeze({
  "antigravity-cli": Object.freeze({
    agyVersion: "1.5.21",
    method: "execução real do agy --print com USERPROFILE fictício",
    summary: "Hooks da raiz padrão (<home>/.gemini/config/hooks.json) dispararam; GEMINI_HOME é ignorado pelo CLI.",
  }),
  "antigravity-acp": Object.freeze({
    agyVersion: "1.5.21",
    method: "execução real do agy acp --gemini-dir com raiz fictícia",
    summary: "Hooks de <raiz>/config/hooks.json dispararam (PreInvocation, PostInvocation, Stop) no runtime ACP.",
  }),
});

const ANTIGRAVITY_DISABLED_SURFACE_REASONS = Object.freeze({
  "antigravity-app": "Desabilitada: entrega de hooks por origem não comprovada no App (sem automação segura da interface neste ambiente). Eventos da raiz padrão chegam sem distinguir App, IDE ou CLI.",
  "antigravity-ide": "Desabilitada: entrega de hooks por origem não comprovada na IDE. Duas janelas podem compartilhar a mesma raiz; o hook não identifica a janela.",
});

const ANTIGRAVITY_CLI_PROFILE_NOTE = "O CLI nativo ignora GEMINI_HOME (agy 1.5.21): perfis separados só valem no runtime ACP gerenciado pelo T3 (--gemini-dir).";

const manager = createProviderSourcesManager({
  provider: "antigravity",
  displayName: "Antigravity",
  surface: ANTIGRAVITY_SURFACE_ACP,
  surfaceForSource: (primary) => (primary ? ANTIGRAVITY_SURFACE_DEFAULT : ANTIGRAVITY_SURFACE_ACP),
  targetFileName: `${ANTIGRAVITY_HOOKS_SUBDIR}/${ANTIGRAVITY_HOOKS_FILE}`,
  planListKey: "antigravityTargets",
  planTargetKey: "antigravity",
  maxDirs: MAX_ANTIGRAVITY_HOMES,
  normalizeConfigDir: normalizeAntigravityHomeDir,
  normalizeLabel: normalizeAntigravityHomeLabel,
  normalizeEntries: normalizeAntigravityHomeEntries,
  // A raiz padrão é sempre ~/.gemini: o CLI ignora GEMINI_HOME, então a variável não define a origem principal.
  resolvePrimaryConfigDir: (options = {}) => normalizeAntigravityHomeDir(defaultAntigravityHomeDir(options), options),
  deriveProfileLabel: deriveAntigravityProfileLabel,
  resolveCanonicalConfigDir: resolveCanonicalAntigravityHomeDir,
  computeSourceId: computeAntigravitySourceId,
  enrichSourceDiagnostics: (base) => ({
    ...base,
    surfaceEnabled: true,
    surfaceProof: base.primary ? "antigravity-cli" : "antigravity-acp",
    ...(base.primary ? {} : { note: ANTIGRAVITY_CLI_PROFILE_NOTE }),
  }),
});

function listEffectiveAntigravitySources(entries, options = {}) {
  return manager.listEffectiveSources(entries, options).map((s) => ({
    ...s,
    hooksPath: s.targetPath,
  }));
}

function buildAntigravitySurfacesDiagnostics({ surfaces = {}, antigravitySourcesDiag = [] } = {}) {
  const defaultDiag = antigravitySourcesDiag.filter((s) => s.primary);
  const profileDiag = antigravitySourcesDiag.filter((s) => !s.primary);
  return {
    antigravityCli: {
      surface: "antigravity-cli",
      label: "Antigravity CLI (raiz padrão)",
      supported: true,
      enabled: true,
      detected: Boolean(surfaces.antigravityCli) || defaultDiag.some((s) => s.dirExists),
      installed: defaultDiag.some((s) => s.hookStatus === "installed"),
      proof: ANTIGRAVITY_SURFACE_PROOFS["antigravity-cli"].summary,
      reason: null,
      note: ANTIGRAVITY_CLI_PROFILE_NOTE,
    },
    antigravityAcp: {
      surface: "antigravity-acp",
      label: "Antigravity ACP (perfis do T3)",
      supported: true,
      enabled: true,
      detected: profileDiag.some((s) => s.dirExists),
      installed: profileDiag.some((s) => s.hookStatus === "installed"),
      proof: ANTIGRAVITY_SURFACE_PROOFS["antigravity-acp"].summary,
      reason: null,
    },
    antigravityApp: {
      surface: "antigravity-app",
      label: "Antigravity App",
      supported: false,
      enabled: false,
      detected: false,
      installed: false,
      reason: ANTIGRAVITY_DISABLED_SURFACE_REASONS["antigravity-app"],
    },
    antigravityIde: {
      surface: "antigravity-ide",
      label: "Antigravity IDE",
      supported: false,
      enabled: false,
      detected: Boolean(surfaces.antigravityIde),
      installed: false,
      reason: ANTIGRAVITY_DISABLED_SURFACE_REASONS["antigravity-ide"],
    },
  };
}

module.exports = {
  ANTIGRAVITY_SURFACE_DEFAULT,
  ANTIGRAVITY_SURFACE_ACP,
  ANTIGRAVITY_SURFACE_PROOFS,
  ANTIGRAVITY_DISABLED_SURFACE_REASONS,
  ANTIGRAVITY_CLI_PROFILE_NOTE,
  listEffectiveAntigravitySources,
  addAntigravitySourceEntry: manager.addSourceEntry,
  removeAntigravitySourceEntry: manager.removeSourceEntry,
  renameAntigravitySourceEntry: manager.renameSourceEntry,
  buildAntigravitySyncPreview: manager.buildSyncPreview,
  computeAntigravitySourcesDiagnostics: manager.computeSourcesDiagnostics,
  buildAntigravitySurfacesDiagnostics,
};
