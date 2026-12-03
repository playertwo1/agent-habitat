"use strict";

// Identidade opaca e canônica de origens do Antigravity (sem Electron, sem ler credenciais).
//
// Evidência (agy 1.5.21, diretórios fictícios):
//  - o runtime ACP (`agy acp --gemini-dir <raiz>`) lê <raiz>/config/hooks.json e dispara o hook;
//  - o CLI `agy` IGNORA a variável GEMINI_HOME (usa ~/.gemini), mas o hook herda a variável do ambiente pai.
// Por isso a raiz efetiva vem primeiro dos caminhos que o próprio Antigravity manda no stdin do hook
// (transcriptPath / artifactDirectoryPath) e só depois de GEMINI_HOME. Só deriva texto de caminho:
// nunca abre transcrição, tokens ou cofre.

const path = require("path");
const {
  normalizeAntigravityHomeDir,
  antigravityHomeDirKey,
  defaultAntigravityHomeDir,
} = require("./antigravity-config-dirs");
const { createSourceIdentityResolver } = require("./profile-source-id");

function isSafePathText(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  // eslint-disable-next-line no-control-regex
  return Boolean(trimmed) && trimmed.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(trimmed);
}

function pathApiForText(text, options = {}) {
  const platform = options && typeof options.platform === "string" ? options.platform : process.platform;
  if (platform === "win32") return path.win32;
  return /^[a-z]:[\\/]|^\\\\/i.test(text) ? path.win32 : path.posix;
}

// artifactDirectoryPath = <raiz>/<appData>/brain/<id>; transcriptPath = <artifact>/.system_generated/logs/<arquivo>.
function deriveAntigravityHomeFromPaths({ transcriptPath, artifactDirectoryPath } = {}, options = {}) {
  const candidates = [];
  if (isSafePathText(artifactDirectoryPath)) candidates.push({ text: artifactDirectoryPath.trim(), up: 1 });
  if (isSafePathText(transcriptPath)) candidates.push({ text: transcriptPath.trim(), up: 4 });
  for (const { text, up } of candidates) {
    const pathApi = pathApiForText(text, options);
    if (!pathApi.isAbsolute(text)) continue;
    let cursor = text;
    for (let i = 0; i < up; i++) cursor = pathApi.dirname(cursor);
    // cursor = diretório "brain"
    if (pathApi.basename(cursor).toLowerCase() !== "brain") continue;
    if (up === 4) {
      const logsDir = pathApi.dirname(text);
      const sysDir = pathApi.dirname(logsDir);
      if (pathApi.basename(logsDir).toLowerCase() !== "logs" || pathApi.basename(sysDir).toLowerCase() !== ".system_generated") continue;
    }
    const appDataDir = pathApi.dirname(cursor);
    if (!/^[\w.-]+$/.test(pathApi.basename(appDataDir))) continue;
    const root = normalizeAntigravityHomeDir(pathApi.dirname(appDataDir), options);
    if (root) return root;
  }
  return null;
}

const resolver = createSourceIdentityResolver({
  provider: "antigravity",
  envVar: "GEMINI_HOME",
  normalizeConfigDir: normalizeAntigravityHomeDir,
  configDirKey: antigravityHomeDirKey,
  defaultConfigDir: defaultAntigravityHomeDir,
});

function resolveAntigravitySourceIdentity(options = {}) {
  const derived = typeof options.configDir === "string"
    ? null
    : deriveAntigravityHomeFromPaths(options, options);
  const identity = resolver.resolveSourceIdentity(derived ? { ...options, configDir: derived } : options);
  return { ...identity, rootDerivedFromEvent: Boolean(derived) };
}

module.exports = {
  deriveAntigravityHomeFromPaths,
  resolveCanonicalAntigravityHomeDir: resolver.resolveCanonicalConfigDir,
  computeAntigravitySourceId: resolver.computeSourceId,
  resolveAntigravitySourceIdentity,
  sanitizeExplicitSourceId: resolver.sanitizeExplicitSourceId,
};
