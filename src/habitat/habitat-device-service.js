"use strict";

// H1.2 — acesso SÓ LEITURA para a placa ESP32 (contrato habitat.summary v1).
// Serviço separado do servidor principal (que escuta só 127.0.0.1 e tem rotas que aprovam ações).
// Uma rota (GET /api/device/summary), credencial Bearer própria (só o hash fica no disco),
// ligada só em IPv4 de rede privada ou faixa do Tailscale (100.64/10, fd7a:115c:a1e0::/48) e DESLIGADA por padrão. Payload fechado: sem projeto,
// sessão, prompt, caminho ou texto. Bit que a fonte não sabe fica AUSENTE (ausente != falso).

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const DEVICE_ROUTE = "/api/device/summary";
const DEFAULT_PORT = 23440;
const MAX_PAYLOAD_BYTES = 768;
const AGENTS = Object.freeze(["claude", "codex", "antigravity"]);
const BUSY_STATES = new Set(["busy", "thinking", "working", "executing", "juggling", "sweeping", "carrying"]);
const QUIET_STATES = new Set(["idle", "offline", "done", "sleeping"]);
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 60 * 1000;

function configPath(homeDir = os.homedir()) {
  return path.join(homeDir, ".agent-habitat", "device-service.json");
}

// ---------- credencial ----------
function hashToken(token) {
  return crypto.createHash("sha256").update(String(token), "utf8").digest("hex");
}

function generateToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function tokenMatches(token, tokenHash) {
  if (typeof token !== "string" || typeof tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(tokenHash)) return false;
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(tokenHash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bearerFrom(header) {
  if (typeof header !== "string") return null;
  const m = /^Bearer ([A-Za-z0-9_\-.~+/]+=*)$/.exec(header.trim());
  return m ? m[1] : null;
}

// ---------- rede privada ----------
function isPrivateIPv4(ip) {
  if (typeof ip !== "string") return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

// 100.64.0.0/10 (CGNAT, faixa usada pelo Tailscale). Mesmo critério do Command (IsTailscaleOrCgnatIp).
function isTailscaleIPv4(ip) {
  if (typeof ip !== "string") return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return false;
  return o[0] === 100 && o[1] >= 64 && o[1] <= 127;
}

// fd7a:115c:a1e0::/48 (ULA IPv6 do Tailscale). Nenhum dos 3 primeiros hextets é zero, logo :: não os comprime.
function isTailscaleIPv6(ip) {
  if (typeof ip !== "string") return false;
  const clean = ip.split("%", 1)[0];
  if (!net.isIPv6(clean)) return false;
  const parts = clean.split(":");
  return parts.length >= 3
    && parts[0] !== "" && parts[1] !== "" && parts[2] !== ""
    && parseInt(parts[0], 16) === 0xfd7a
    && parseInt(parts[1], 16) === 0x115c
    && parseInt(parts[2], 16) === 0xa1e0;
}

// Endereços aceitos pela placa: rede privada (LAN) ou Tailscale (IPv4). O Bearer continua obrigatório.
function isAllowedDeviceIPv4(ip) {
  return isPrivateIPv4(ip) || isTailscaleIPv4(ip);
}

// Endereços aceitos pela placa: LAN IPv4 ou Tailscale (IPv4 100.64/10 ou IPv6 fd7a:115c:a1e0::/48).
function isAllowedDeviceIP(ip) {
  return isAllowedDeviceIPv4(ip) || isTailscaleIPv6(ip);
}

function normalizeRemote(addr) {
  if (typeof addr !== "string") return "";
  const noZone = addr.split("%", 1)[0];
  return noZone.toLowerCase().startsWith("::ffff:") ? noZone.slice(7) : noZone;
}

// ---------- configuração (desligada por padrão) ----------
function loadConfig(file = configPath()) {
  const base = { enabled: false, tokenHash: null };
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object") return base;
    return {
      enabled: raw.enabled === true,
      tokenHash: typeof raw.tokenHash === "string" && /^[0-9a-f]{64}$/.test(raw.tokenHash) ? raw.tokenHash : null,
    };
  } catch {
    return base;
  }
}

function saveConfig(cfg, file = configPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ enabled: cfg.enabled === true, tokenHash: cfg.tokenHash || null }, null, 2);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ---------- payload habitat.summary v1 ----------
function toIsoZ(ms) {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

// Só a partir de fatos confirmados pelo agregador. Estado desconhecido => bit ausente.
function buildSummary(snapshot, nowMs = Date.now()) {
  const residents = snapshot && snapshot.aggregator && snapshot.aggregator.residents
    && typeof snapshot.aggregator.residents === "object" ? snapshot.aggregator.residents : {};
  const agents = {};
  for (const name of AGENTS) {
    const r = residents[name];
    if (!r || typeof r !== "object") continue; // agente não informado
    const entry = {};
    const state = typeof r.state === "string" ? r.state : "";
    if (BUSY_STATES.has(state) && Number(r.activeSessionCount) > 0) entry.working = true;
    else if (QUIET_STATES.has(state)) entry.working = false;
    const sessions = Array.isArray(r.sessions) ? r.sessions : [];
    const pending = r.errorNeedsAction === true || sessions.some((s) => s && s.pendingPermission === true);
    if (pending) entry.attention = true;
    else if (entry.working !== undefined || state === "waiting_input") entry.attention = false;
    // lastDoneAt: o agregador não guarda o instante da última conclusão => ausente.
    // hooks: nada alimenta a saúde dos ganchos hoje; só "degraded" é fato (false).
    if (r.integrationHealth === "degraded") entry.hooks = false;
    agents[name] = entry;
  }
  return { schema: 1, generatedAt: toIsoZ(nowMs), agents };
}

// Validador estrito do contrato (a mesma regra que a placa aplica).
function validateSummary(p) {
  const err = (m) => ({ ok: false, error: m });
  if (!p || typeof p !== "object" || Array.isArray(p)) return err("raiz");
  const bytes = Buffer.byteLength(JSON.stringify(p), "utf8");
  if (bytes > MAX_PAYLOAD_BYTES) return err("maior-que-768");
  for (const k of Object.keys(p)) if (!["schema", "generatedAt", "agents"].includes(k)) return err(`raiz-extra:${k}`);
  if (p.schema !== 1) return err("schema");
  if (typeof p.generatedAt !== "string" || !ISO_Z.test(p.generatedAt) || Number.isNaN(Date.parse(p.generatedAt))) return err("generatedAt");
  if (!p.agents || typeof p.agents !== "object" || Array.isArray(p.agents)) return err("agents");
  for (const [name, a] of Object.entries(p.agents)) {
    if (!AGENTS.includes(name)) return err(`agente:${name}`);
    if (!a || typeof a !== "object" || Array.isArray(a)) return err(`agente-tipo:${name}`);
    for (const [k, v] of Object.entries(a)) {
      if (k === "working" || k === "attention" || k === "hooks") {
        if (typeof v !== "boolean") return err(`${name}.${k}`);
      } else if (k === "lastDoneAt") {
        if (v !== null && !(typeof v === "string" && ISO_Z.test(v) && !Number.isNaN(Date.parse(v)))) return err(`${name}.lastDoneAt`);
      } else return err(`${name}.campo-extra:${k}`);
    }
  }
  return { ok: true };
}

// ---------- HTTP ----------
function reply(res, status, body, extra = {}) {
  const text = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  });
  res.end(text);
}

function createDeviceRequestHandler({ tokenHash, getSnapshot, now = Date.now }) {
  const failures = new Map(); // ip -> [instantes]
  function limited(ip, t) {
    const arr = (failures.get(ip) || []).filter((x) => t - x < FAIL_WINDOW_MS);
    failures.set(ip, arr);
    return arr.length >= FAIL_LIMIT;
  }
  return async function handle(req, res) {
    const t = now();
    const ip = normalizeRemote(req.socket && req.socket.remoteAddress);
    // Defesa em profundidade: só pares em rede privada ou Tailscale (o bind já restringe a interface).
    if (!isAllowedDeviceIP(ip)) return reply(res, 403, { error: "rede-nao-permitida" });
    const url = typeof req.url === "string" ? req.url.split("?", 1)[0] : "";
    if (url !== DEVICE_ROUTE) return reply(res, 404, { error: "nao-encontrado" });
    if (req.method !== "GET") return reply(res, 405, { error: "metodo-nao-permitido" }, { Allow: "GET" });
    if (limited(ip, t)) return reply(res, 429, { error: "muitas-falhas" }, { "Retry-After": "60" });
    const token = bearerFrom(req.headers && req.headers.authorization);
    if (!token || !tokenMatches(token, tokenHash)) {
      failures.get(ip).push(t);
      return reply(res, 401, { error: "nao-autorizado" }, { "WWW-Authenticate": "Bearer" });
    }
    let snapshot = null;
    try { snapshot = await getSnapshot(); } catch { snapshot = null; }
    if (!snapshot) return reply(res, 503, { error: "fonte-indisponivel" });
    const summary = buildSummary(snapshot, t);
    if (!validateSummary(summary).ok) return reply(res, 500, { error: "payload-invalido" });
    return reply(res, 200, summary);
  };
}

async function startDeviceService({ host, port = DEFAULT_PORT, tokenHash, getSnapshot, now }) {
  if (!isAllowedDeviceIP(host)) {
    throw new Error("host precisa ser um IPv4 de rede privada (10.x, 172.16-31.x, 192.168.x) ou do Tailscale (100.64-127.x / fd7a:115c:a1e0::/48); 0.0.0.0 e loopback são recusados");
  }
  if (!/^[0-9a-f]{64}$/.test(tokenHash || "")) throw new Error("credencial da placa não configurada");
  const handler = createDeviceRequestHandler({ tokenHash, getSnapshot, now });
  const server = http.createServer((req, res) => { handler(req, res).catch(() => { try { reply(res, 500, { error: "erro" }); } catch {} }); });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

// Fonte: o snapshot do app local (só GET em 127.0.0.1; esse servidor nunca é aberto à rede).
async function fetchLocalSnapshot({ ports, timeoutMs = 2000, fetchImpl = fetch } = {}) {
  for (const port of ports) {
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}/habitat/snapshot`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) continue;
      const j = await r.json();
      if (j && j.aggregator && j.aggregator.residents) return j;
    } catch { /* tenta a próxima porta */ }
  }
  return null;
}

module.exports = {
  DEVICE_ROUTE, DEFAULT_PORT, MAX_PAYLOAD_BYTES,
  configPath, loadConfig, saveConfig, hashToken, generateToken, tokenMatches, bearerFrom,
  isPrivateIPv4, isTailscaleIPv4, isTailscaleIPv6, isAllowedDeviceIPv4, isAllowedDeviceIP, buildSummary, validateSummary, createDeviceRequestHandler, startDeviceService, fetchLocalSnapshot,
};
