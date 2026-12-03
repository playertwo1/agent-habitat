#!/usr/bin/env node
"use strict";

const http = require("http");
const https = require("https");
const path = require("path");
const os = require("os");
const fs = require("fs");
const { stdoutForAntigravityEvent } = require("./antigravity-stdout");
const { resolveClaudeSourceIdentity } = require("./claude-source-id");
const { resolveCodexSourceIdentity } = require("./codex-source-id");
const { isCodexDesktopOriginator } = require("./codex-originator");
const { resolveAntigravitySourceIdentity } = require("./antigravity-source-id");
const { pickAntigravityStopFields } = require("./antigravity-stop");

const AGENT_HABITAT_HOOK_MARKER = "agent-habitat-hook.js";

function defaultHabitatRuntimeConfigPath() {
  return path.join(os.homedir(), ".agent-habitat", "runtime.json");
}

function resolveHabitatPort() {
  const envPort = parseInt(process.env.AGENT_HABITAT_PORT, 10);
  if (Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535) {
    return envPort;
  }
  const configPath = process.env.AGENT_HABITAT_RUNTIME_CONFIG || defaultHabitatRuntimeConfigPath();
  try {
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, "utf-8");
      const data = JSON.parse(content);
      const filePort = parseInt(data.port, 10);
      if (Number.isInteger(filePort) && filePort >= 1 && filePort <= 65535) {
        return filePort;
      }
    }
  } catch {}
  return 23433;
}

function readStdinWithTimeout(timeoutMs = 1500) {
  return new Promise((resolve) => {
    let raw = "";
    let resolved = false;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        tryParseAndResolve(raw);
      }
    }, timeoutMs);

    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk) => {
      raw += chunk;
    });
    process.stdin.on("end", () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        tryParseAndResolve(raw);
      }
    });
    process.stdin.on("error", () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({});
      }
    });

    if (process.stdin.destroyed) {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({});
      }
    }

    function tryParseAndResolve(str) {
      if (!str || !str.trim()) {
        return resolve({});
      }
      try {
        const parsed = JSON.parse(str.trim());
        resolve(parsed && typeof parsed === "object" ? parsed : {});
      } catch {
        resolve({});
      }
    }
  });
}

function postEventToHabitat(port, payload, timeoutMs = 150) {
  return new Promise((resolve) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/habitat/event",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
        },
      },
      (res) => {
        res.resume();
        resolve();
      }
    );

    req.on("error", () => {
      resolve();
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve();
    });

    req.write(data);
    req.end();
  });
}

function requestPermissionFromHabitat(port, payload, timeoutMs = 45000) {
  return new Promise((resolve) => {
    const data = JSON.stringify(payload);
    let resolved = false;

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/habitat/permission",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => {
          if (resolved) return;
          resolved = true;
          try {
            const json = JSON.parse(raw);
            if (json && (json.decision === "allow" || json.decision === "deny")) {
              resolve(json.decision);
            } else {
              resolve("ask");
            }
          } catch {
            resolve("ask");
          }
        });
      }
    );

    req.on("error", () => {
      if (!resolved) {
        resolved = true;
        resolve("ask");
      }
    });

    req.setTimeout(timeoutMs, () => {
      if (!resolved) {
        resolved = true;
        req.destroy();
        resolve("ask");
      }
    });

    req.write(data);
    req.end();
  });
}

async function main() {
  const args = process.argv.slice(2);
  const blockingPermission = args.includes("--blocking-permission");
  let explicitSourceId = null;
  const filteredArgs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--blocking-permission") continue;
    if (a === "--source-id") {
      if (i + 1 < args.length) {
        explicitSourceId = args[i + 1];
        i++;
      }
      continue;
    }
    if (a.startsWith("--source-id=")) {
      explicitSourceId = a.slice("--source-id=".length);
      continue;
    }
    filteredArgs.push(a);
  }

  const provider = (filteredArgs[0] || "").toLowerCase();
  const eventName = filteredArgs[1] || "UnknownEvent";

  const stdinData = await readStdinWithTimeout(1500);

  const rawSessionId =
    stdinData.sessionId ||
    stdinData.session_id ||
    stdinData.conversation_id ||
    stdinData.conversationId ||
    stdinData.thread_id ||
    stdinData.threadId ||
    stdinData.session?.id ||
    "";
  const sessionIdMissing = !String(rawSessionId || "").trim();
  const sessionId = sessionIdMissing ? `${provider || "generic"}:default` : String(rawSessionId).trim();

  let cwdName = "";
  if (stdinData.cwd && typeof stdinData.cwd === "string") {
    const cwd = stdinData.cwd;
    const pathFormat = /^(?:[a-z]:|\/\/)|\\/i.test(cwd) ? path.win32 : path.posix;
    cwdName = pathFormat.parse(cwd).base;
  }

  const ppid = Number.isInteger(process.ppid) && process.ppid > 0 ? process.ppid : null;
  const entrypoint = stdinData.entrypoint || process.env.CLAUDE_CODE_ENTRYPOINT || "";
  const originator = stdinData.originator || process.env.AGENT_HABITAT_ORIGINATOR || "";

  let originMeta = null;
  if (provider === "claude") {
    const identity = resolveClaudeSourceIdentity({
      env: process.env,
      explicitSourceId,
    });
    const isDesktop = entrypoint === "claude-desktop" || entrypoint.toLowerCase().includes("desktop");
    originMeta = {
      sourceId: identity.sourceId,
      sourceKind: identity.sourceKind,
      surface: isDesktop ? "claude-desktop" : "claude-cli",
    };
  } else if (provider === "codex") {
    const codexOrig = String(originator || process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE || "").trim().toLowerCase();
    // CLAUDE_CODE_ENTRYPOINT is inherited from a parent Claude/T3 terminal and says nothing about Codex.
    const codexEntry = String(stdinData.entrypoint || "").trim().toLowerCase();
    const codexSrc = String(stdinData.source || "").trim().toLowerCase();
    const isCodexDesktopSurface = isCodexDesktopOriginator(codexOrig)
      || codexOrig === "orca_desktop"
      || codexOrig.includes("desktop")
      || codexEntry === "codex-desktop";
    const isCodexIdeSurface = codexOrig === "vscode" || codexSrc === "vscode" || codexEntry === "codex-ide";

    // Superfícies App/Desktop e IDE do Codex permanecem desabilitadas até validação própria de entrega por perfil.
    if (isCodexDesktopSurface || isCodexIdeSurface) {
      if (blockingPermission) {
        console.log(JSON.stringify({ decision: "ask" }));
      }
      process.exit(0);
    }

    const identity = resolveCodexSourceIdentity({
      env: process.env,
      explicitSourceId,
      transcriptPath: stdinData.transcript_path,
    });
    originMeta = {
      sourceId: identity.sourceId,
      sourceKind: identity.sourceKind,
      surface: "codex-cli",
    };
  } else if (provider === "antigravity") {
    // A raiz efetiva vem dos caminhos que o Antigravity manda no stdin; GEMINI_HOME só vale sem eles
    // (o CLI ignora GEMINI_HOME, o runtime ACP usa --gemini-dir). Nunca abre a transcrição.
    // CLAUDE_CODE_ENTRYPOINT herdado de um terminal Claude/T3 não diz nada sobre o Antigravity.
    const identity = resolveAntigravitySourceIdentity({
      env: process.env,
      explicitSourceId,
      transcriptPath: stdinData.transcriptPath,
      artifactDirectoryPath: stdinData.artifactDirectoryPath,
    });
    originMeta = {
      sourceId: identity.sourceId,
      sourceKind: identity.sourceKind,
      surface: identity.sourceKind === "custom"
        ? "antigravity-acp"
        : (identity.sourceKind === "default" ? "antigravity-default" : "antigravity"),
      ...(eventName === "Stop" ? { stop: pickAntigravityStopFields(stdinData) } : {}),
    };
  }

  const payload = {
    schema: 1,
    provider: provider || "generic",
    agentId: stdinData.agentId || stdinData.agent_id || process.env.AGENT_HABITAT_AGENT_ID || "default",
    event: eventName,
    sessionId,
    ...(sessionIdMissing ? { sessionIdMissing: true } : {}),
    ...(originMeta || {}),
    pid: process.pid,
    ...(ppid !== null ? { ppid } : {}),
    cwdName,
    ...(typeof stdinData.cwd === "string" && stdinData.cwd.length <= 500 ? { cwd: stdinData.cwd } : {}),
    entrypoint: provider === "antigravity" ? String(stdinData.entrypoint || "") : entrypoint,
    originator,
    timestampMs: Date.now(),
    ...(blockingPermission ? { toolCall: { toolName: typeof (stdinData.tool_name || stdinData.toolName) === "string" ? String(stdinData.tool_name || stdinData.toolName).slice(0, 80) : "" } } : {}),
  };

  const port = resolveHabitatPort();
  const permissionTimeoutMs = parseInt(process.env.AGENT_HABITAT_PERMISSION_TIMEOUT_MS, 10) || 45000;

  if (blockingPermission) {
    const decision = await requestPermissionFromHabitat(port, payload, permissionTimeoutMs);
    console.log(JSON.stringify({ decision }));
    process.exit(0);
  } else {
    await postEventToHabitat(port, payload, 150);

    if (provider === "antigravity") {
      const out = stdoutForAntigravityEvent(eventName);
      process.stdout.write(out + "\n");
    }

    process.exit(0);
  }
}

if (require.main === module) {
  main().catch(() => process.exit(0));
}

module.exports = {
  AGENT_HABITAT_HOOK_MARKER,
  resolveHabitatPort,
  readStdinWithTimeout,
  postEventToHabitat,
  requestPermissionFromHabitat,
};
