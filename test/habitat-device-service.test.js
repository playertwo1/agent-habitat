"use strict";

// H1.2 — acesso só leitura da placa (habitat.summary v1). Fixtures copiadas do contrato do Bento.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const svc = require("../src/habitat/habitat-device-service");

const FIX = path.join(__dirname, "fixtures", "habitat_summary");
const lerFixtures = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".json"))
  .map((f) => ({ f, json: JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) }));

const NOW = Date.parse("2026-12-02T17:42:00.789Z");
const res = (state, extra = {}) => ({ state, errorNeedsAction: false, activeSessionCount: 0, integrationHealth: "healthy", sessions: [], ...extra });
const snap = (residents) => ({ aggregator: { residents } });

test("fixtures válidas passam no validador; inválidas são recusadas", () => {
  const validas = lerFixtures(FIX);
  const invalidas = lerFixtures(path.join(FIX, "invalidos"));
  assert.ok(validas.length >= 5 && invalidas.length >= 6);
  for (const { f, json } of validas) assert.deepEqual(svc.validateSummary(json), { ok: true }, f);
  for (const { f, json } of invalidas) assert.equal(svc.validateSummary(json).ok, false, f);
});

test("payload > 768 B é recusado", () => {
  const p = { schema: 1, generatedAt: "2026-12-02T17:42:00Z", agents: {} };
  p.agents.claude = { working: true };
  assert.equal(svc.validateSummary(p).ok, true);
  const grande = JSON.parse(JSON.stringify(p)); grande.agents.claude.lastDoneAt = "2026-12-02T17:42:00Z";
  grande.pad = "x".repeat(800);
  assert.equal(svc.validateSummary(grande).ok, false);
});

test("buildSummary: formato fechado, bits conhecidos e sem vazar nada", () => {
  const out = svc.buildSummary(snap({
    claude: res("busy", { activeSessionCount: 2, sessions: [{ sessionId: "SEGREDO", cwdName: "projeto-x", pendingPermission: false }] }),
    codex: res("idle", { sessions: [{ pendingPermission: true, cwdName: "outro" }] }),
    antigravity: res("unknown", { integrationHealth: "degraded" }),
  }), NOW);
  assert.deepEqual(out, {
    schema: 1, generatedAt: "2026-12-02T17:42:00Z",
    agents: {
      claude: { working: true, attention: false },
      codex: { working: false, attention: true },
      antigravity: { hooks: false },
    },
  });
  assert.equal(svc.validateSummary(out).ok, true);
  const txt = JSON.stringify(out);
  for (const proibido of ["SEGREDO", "projeto-x", "outro", "cwd", "session"]) assert.ok(!txt.includes(proibido));
});

test("ausente não é falso: estado desconhecido e agente sem dado ficam sem bits", () => {
  const out = svc.buildSummary(snap({ claude: res("unknown") }), NOW);
  assert.deepEqual(out.agents, { claude: {} });
  assert.equal("codex" in out.agents, false);
  assert.deepEqual(svc.buildSummary(null, NOW).agents, {});
  // ocupado sem sessão ativa não é trabalho confirmado
  assert.equal("working" in svc.buildSummary(snap({ claude: res("busy", { activeSessionCount: 0 }) }), NOW).agents.claude, false);
  // lastDoneAt nunca é inventado
  assert.equal("lastDoneAt" in svc.buildSummary(snap({ claude: res("done") }), NOW).agents.claude, false);
});

test("Tailscale: aceita só 100.64/10 e fd7a:115c:a1e0::/48, sem afrouxar o resto", async () => {
  for (const ok of ["100.64.0.1", "100.100.5.20", "100.127.255.254"]) {
    assert.equal(svc.isTailscaleIPv4(ok), true, ok);
    assert.equal(svc.isAllowedDeviceIPv4(ok), true, ok);
    assert.equal(svc.isAllowedDeviceIP(ok), true, ok);
    assert.equal(svc.isPrivateIPv4(ok), false, ok);
  }
  for (const no of ["100.63.255.255", "100.128.0.1", "100.0.0.1", "101.64.0.1", "8.8.8.8", "127.0.0.1", "0.0.0.0", "", "100.64.0.256"]) {
    assert.equal(svc.isTailscaleIPv4(no), false, no);
    assert.equal(svc.isAllowedDeviceIPv4(no), false, no);
    assert.equal(svc.isAllowedDeviceIP(no), false, no);
  }
  for (const ok6 of ["fd7a:115c:a1e0::1", "FD7A:115C:A1E0:1234::5", "fd7a:115c:a1e0:0:0:0:0:1", "fd7a:115c:a1e0::1%tailscale0"]) {
    assert.equal(svc.isTailscaleIPv6(ok6), true, ok6);
    assert.equal(svc.isAllowedDeviceIP(ok6), true, ok6);
  }
  for (const no6 of ["fd7a:115c:a1e1::1", "fd7a:115c:a1e00::1", "fe80::1", "::1", "2001:4860:4860::8888", "::ffff:100.64.0.1", ""]) {
    assert.equal(svc.isTailscaleIPv6(no6), false, no6);
  }
  for (const lan of ["10.0.0.5", "172.16.0.1", "192.168.1.20"]) {
    assert.equal(svc.isAllowedDeviceIPv4(lan), true, lan);
    assert.equal(svc.isAllowedDeviceIP(lan), true, lan);
  }
  await assert.rejects(() => svc.startDeviceService({ host: "100.128.0.1", tokenHash: svc.hashToken("x"), getSnapshot: () => null }), /Tailscale/);
  await assert.rejects(() => svc.startDeviceService({ host: "fd7a:115c:a1e1::1", tokenHash: svc.hashToken("x"), getSnapshot: () => null }), /Tailscale/);
});

test("rede privada: só 10/8, 172.16/12 e 192.168/16", async () => {
  for (const ok of ["10.0.0.5", "172.16.0.1", "172.31.255.1", "192.168.1.20"]) assert.equal(svc.isPrivateIPv4(ok), true, ok);
  for (const no of ["0.0.0.0", "127.0.0.1", "8.8.8.8", "172.32.0.1", "169.254.1.1", "192.169.0.1", "::1", "", "10.0.0.256"]) assert.equal(svc.isPrivateIPv4(no), false, no);
  await assert.rejects(() => svc.startDeviceService({ host: "0.0.0.0", tokenHash: svc.hashToken("x"), getSnapshot: () => null }), /rede privada/);
  await assert.rejects(() => svc.startDeviceService({ host: "127.0.0.1", tokenHash: svc.hashToken("x"), getSnapshot: () => null }), /rede privada/);
});

test("config: desligado por padrão e só o hash vai ao disco", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hab-dev-"));
  const file = path.join(dir, "device-service.json");
  assert.deepEqual(svc.loadConfig(file), { enabled: false, tokenHash: null });
  fs.writeFileSync(file, "lixo{");
  assert.equal(svc.loadConfig(file).enabled, false);
  const token = svc.generateToken();
  svc.saveConfig({ enabled: true, tokenHash: svc.hashToken(token) }, file);
  const disco = fs.readFileSync(file, "utf8");
  assert.ok(!disco.includes(token));
  assert.equal(svc.loadConfig(file).enabled, true);
  assert.ok(svc.tokenMatches(token, svc.loadConfig(file).tokenHash));
  assert.ok(!svc.tokenMatches(token + "x", svc.loadConfig(file).tokenHash));
});

// Handler com sockets simulados: o teste não depende de ter IP de LAN na máquina.
function chamar(handler, { method = "GET", url = svc.DEVICE_ROUTE, auth, ip = "192.168.1.50" } = {}) {
  return new Promise((resolve) => {
    const req = { method, url, headers: auth ? { authorization: auth } : {}, socket: { remoteAddress: ip } };
    let status; let headers; let body = "";
    const rs = { writeHead(s, h) { status = s; headers = h; }, end(b) { body = b || ""; resolve({ status, headers, body }); } };
    handler(req, rs);
  });
}

test("par do Tailscale passa pelo filtro, mas ainda exige Bearer; IP público segue barrado", async () => {
  const token = svc.generateToken();
  const handler = svc.createDeviceRequestHandler({
    tokenHash: svc.hashToken(token), now: () => NOW,
    getSnapshot: () => snap({ claude: res("busy", { activeSessionCount: 1 }) }),
  });

  // (a) Par autorizado via IP 100.x (e IPv6 Tailscale) acessa o resumo sintético
  const okTs4 = await chamar(handler, { auth: `Bearer ${token}`, ip: "100.101.2.3" });
  assert.equal(okTs4.status, 200);
  const bodyTs4 = JSON.parse(okTs4.body);
  assert.equal(svc.validateSummary(bodyTs4).ok, true);
  assert.deepEqual(bodyTs4.agents.claude, { working: true, attention: false });

  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "::ffff:100.64.0.9" })).status, 200);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "::FFFF:100.64.0.9" })).status, 200);

  const okTs6 = await chamar(handler, { auth: `Bearer ${token}`, ip: "fd7a:115c:a1e0::1" });
  assert.equal(okTs6.status, 200);
  assert.equal(svc.validateSummary(JSON.parse(okTs6.body)).ok, true);

  // (b) Outro IP 100.x (ou IPv6 Tailscale) sem autorização válida é rejeitado (401)
  assert.equal((await chamar(handler, { ip: "100.101.2.3" })).status, 401);
  assert.equal((await chamar(handler, { ip: "100.102.3.4" })).status, 401);
  assert.equal((await chamar(handler, { auth: "Bearer errado", ip: "100.102.3.4" })).status, 401);
  assert.equal((await chamar(handler, { ip: "fd7a:115c:a1e0::2" })).status, 401);

  // (d) IPs fora das faixas (CGNAT fora de 100.64/10, público, loopback, IPv6 externo) são rejeitados (403)
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "100.128.0.1" })).status, 403);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "100.63.255.255" })).status, 403);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "8.8.8.8" })).status, 403);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "127.0.0.1" })).status, 403);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "::1" })).status, 403);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "2001:4860:4860::8888" })).status, 403);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "fd7a:115c:a1e1::1" })).status, 403);
});

test("rota: só GET /api/device/summary com Bearer; resto recusado", async () => {
  const token = svc.generateToken();
  const handler = svc.createDeviceRequestHandler({
    tokenHash: svc.hashToken(token), now: () => NOW,
    getSnapshot: () => snap({ claude: res("busy", { activeSessionCount: 1 }) }),
  });
  const ok = await chamar(handler, { auth: `Bearer ${token}` });
  assert.equal(ok.status, 200);
  assert.ok(Buffer.byteLength(ok.body) <= 768);
  assert.deepEqual(JSON.parse(ok.body).agents.claude, { working: true, attention: false });
  assert.equal(svc.validateSummary(JSON.parse(ok.body)).ok, true);
  assert.equal(ok.headers["Cache-Control"], "no-store");
  assert.equal("Access-Control-Allow-Origin" in ok.headers, false);

  assert.equal((await chamar(handler)).status, 401);
  assert.equal((await chamar(handler, { auth: "Bearer errado" })).status, 401);
  assert.equal((await chamar(handler, { auth: `Basic ${token}` })).status, 401);
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal((await chamar(handler, { method, auth: `Bearer ${token}` })).status, 405, method);
  for (const url of ["/habitat/snapshot", "/habitat/event", "/api/device", "/"]) assert.equal((await chamar(handler, { url, auth: `Bearer ${token}` })).status, 404, url);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "8.8.8.8" })).status, 403);
  assert.equal((await chamar(handler, { auth: `Bearer ${token}`, ip: "::ffff:192.168.1.7" })).status, 200);
});

test("falhas repetidas travam o cliente (429) e o segredo nunca aparece na resposta", async () => {
  const token = svc.generateToken();
  const handler = svc.createDeviceRequestHandler({ tokenHash: svc.hashToken(token), now: () => NOW, getSnapshot: () => snap({}) });
  let ultimo;
  for (let i = 0; i < 11; i++) ultimo = await chamar(handler, { auth: "Bearer ruim" });
  assert.equal(ultimo.status, 429);
  const certo = await chamar(handler, { auth: `Bearer ${token}` });
  assert.equal(certo.status, 429);
  assert.ok(!certo.body.includes(token));
});

test("fonte indisponível devolve 503, não um resumo falso", async () => {
  const token = svc.generateToken();
  const handler = svc.createDeviceRequestHandler({ tokenHash: svc.hashToken(token), now: () => NOW, getSnapshot: () => null });
  assert.equal((await chamar(handler, { auth: `Bearer ${token}` })).status, 503);
  const quebra = svc.createDeviceRequestHandler({ tokenHash: svc.hashToken(token), now: () => NOW, getSnapshot: () => { throw new Error("x"); } });
  assert.equal((await chamar(quebra, { auth: `Bearer ${token}` })).status, 503);
});

test("fetchLocalSnapshot só lê 127.0.0.1 e ignora fonte sem agregador", async () => {
  const urls = [];
  const fetchImpl = async (u) => { urls.push(u); return { ok: true, json: async () => (urls.length === 1 ? { error: "x" } : { aggregator: { residents: {} } }) }; };
  const r = await svc.fetchLocalSnapshot({ ports: [1, 2], fetchImpl });
  assert.ok(r && r.aggregator);
  assert.ok(urls.every((u) => u.startsWith("http://127.0.0.1:") && u.endsWith("/habitat/snapshot")));
});

test("servidor real: sobe no IPv4 privado da máquina e responde com Bearer (pula sem LAN)", async (t) => {
  const host = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal && svc.isPrivateIPv4(i.address));
  if (!host) return t.skip("sem IPv4 privado nesta máquina");
  const token = svc.generateToken();
  const server = await svc.startDeviceService({ host: host.address, port: 0, tokenHash: svc.hashToken(token), getSnapshot: () => snap({ codex: res("busy", { activeSessionCount: 1 }) }) });
  t.after(() => server.close());
  const { port } = server.address();
  const r = await fetch(`http://${host.address}:${port}${svc.DEVICE_ROUTE}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200);
  assert.equal(svc.validateSummary(await r.json()).ok, true);
  assert.equal((await fetch(`http://${host.address}:${port}${svc.DEVICE_ROUTE}`)).status, 401);
});
