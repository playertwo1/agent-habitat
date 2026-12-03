"use strict";

// Identidade opaca e canônica de origens do Codex via CODEX_HOME (sem Electron, sem ler credenciais).
// Nunca lê auth.json, tokens ou conteúdo de transcrições; apenas deriva caminho se transcript_path vier do hook.

const path = require("path");
const {
  normalizeCodexHomeDir,
  codexHomeDirKey,
  defaultCodexHomeDir,
} = require("./codex-config-dirs");
const { createSourceIdentityResolver } = require("./profile-source-id");

function deriveCodexHomeFromTranscriptPath(transcriptPath, options = {}) {
  if (typeof transcriptPath !== "string") return null;
  const trimmed = transcriptPath.trim();
  // eslint-disable-next-line no-control-regex
  if (!trimmed || trimmed.length > 4096 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const platform = options && typeof options.platform === "string" ? options.platform : process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  if (!pathApi.isAbsolute(trimmed)) return null;

  const dayDir = pathApi.dirname(trimmed);
  const monthDir = pathApi.dirname(dayDir);
  const yearDir = pathApi.dirname(monthDir);
  const sessionsDir = pathApi.dirname(yearDir);
  if (
    !/^\d{2}$/.test(pathApi.basename(dayDir))
    || !/^\d{2}$/.test(pathApi.basename(monthDir))
    || !/^\d{4}$/.test(pathApi.basename(yearDir))
    || pathApi.basename(sessionsDir).toLowerCase() !== "sessions"
  ) {
    return null;
  }
  return normalizeCodexHomeDir(pathApi.dirname(sessionsDir), options);
}

const resolver = createSourceIdentityResolver({
  provider: "codex",
  envVar: "CODEX_HOME",
  normalizeConfigDir: normalizeCodexHomeDir,
  configDirKey: codexHomeDirKey,
  defaultConfigDir: defaultCodexHomeDir,
  fallbackRawFromOptions: (options, baseOpts) => deriveCodexHomeFromTranscriptPath(options.transcriptPath, baseOpts),
});

module.exports = {
  resolveCanonicalCodexHomeDir: resolver.resolveCanonicalConfigDir,
  computeCodexSourceId: resolver.computeSourceId,
  resolveCodexSourceIdentity: resolver.resolveSourceIdentity,
  sanitizeExplicitSourceId: resolver.sanitizeExplicitSourceId,
  deriveCodexHomeFromTranscriptPath,
};
