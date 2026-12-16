"use strict";

// Dublê do Codex CLI para o teste 4 de habitat-codex-profiles.test.js.
// NÃO é o binário real: nunca chama a API do Codex nem gasta cota. Reproduz só
// a regra que o teste verifica: o hook SessionStart de hooks.json roda somente
// quando config.toml do CODEX_HOME tem [features] hooks = true e o trusted_hash
// do hook. Sem essa confiança, nada é disparado.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { computeCodexHookTrustedHash } = require("../../src/doctor-detectors/codex-features-check");

function argValue(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
}

function runTrustedSessionStart(codexHome, args) {
  const hooksPath = path.join(codexHome, "hooks.json");
  const configPath = path.join(codexHome, "config.toml");
  if (!fs.existsSync(hooksPath) || !fs.existsSync(configPath)) return;

  const group = JSON.parse(fs.readFileSync(hooksPath, "utf8")).hooks?.SessionStart?.[0];
  const hook = group?.hooks?.[0];
  if (!hook) return;

  const trustId = `${hooksPath}:session_start:0:0`;
  const hash = computeCodexHookTrustedHash("SessionStart", group, hook, process.platform);
  const config = fs.readFileSync(configPath, "utf8");
  const trusted = /\[features\]\s*\r?\nhooks\s*=\s*true/.test(config)
    && config.includes(`[hooks.state.${JSON.stringify(trustId)}]`)
    && config.includes(`trusted_hash = ${JSON.stringify(hash)}`);
  if (!trusted) return;

  // Mesmo comando que o Codex executaria: PowerShell no Windows, sh no resto.
  const command = process.platform === "win32" && typeof hook.commandWindows === "string"
    ? hook.commandWindows
    : hook.command;
  const payload = JSON.stringify({
    session_id: "fake-codex-cli-session",
    cwd: argValue(args, "-C") || process.cwd(),
    hook_event_name: "SessionStart",
    source: "startup",
  });
  const shell = process.platform === "win32"
    ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command]]
    : ["/bin/sh", ["-c", command]];
  spawnSync(shell[0], shell[1], {
    input: payload,
    env: process.env,
    encoding: "utf8",
    timeout: 10000,
    windowsHide: true,
  });
}

function main(args) {
  const codexHome = process.env.CODEX_HOME;
  if (!codexHome || !args.includes("exec")) return 0;
  runTrustedSessionStart(codexHome, args);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
