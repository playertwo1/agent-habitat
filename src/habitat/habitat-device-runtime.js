"use strict";

// Liga o serviço da placa (habitat-device-service) dentro do app. Continua DESLIGADO por padrão:
// só sobe com enabled=true e credencial em ~/.agent-habitat/device-service.json.
// Escuta em cada IP de rede privada ou do Tailscale do PC (um servidor por endereço) e reajusta quando o IP muda.
// A fonte é o snapshot do runtime em processo: nada de HTTP, nada de rota nova no servidor principal.

const os = require("node:os");
const svc = require("./habitat-device-service");

const RECONCILE_MS = 30 * 1000;

function privateAddresses(interfaces = os.networkInterfaces()) {
  const out = new Set();
  for (const list of Object.values(interfaces)) {
    for (const i of list || []) {
      if (i.internal) continue;
      if (i.family === "IPv4" && svc.isAllowedDeviceIPv4(i.address)) out.add(i.address);
      else if (i.family === "IPv6" && svc.isTailscaleIPv6(i.address)) out.add(i.address.split("%", 1)[0]);
    }
  }
  return out;
}

function createDeviceRuntime({ getSnapshot, port = Number(process.env.AGENT_HABITAT_DEVICE_PORT) || svc.DEFAULT_PORT,
  configFile = svc.configPath(), log = () => {}, listInterfaces = os.networkInterfaces } = {}) {
  const servers = new Map(); // ip -> server
  const starting = new Set();
  let timer = null;
  let disposed = false;

  function closeServer(ip) {
    const s = servers.get(ip);
    servers.delete(ip);
    if (s) { try { s.close(); } catch {} }
  }

  async function reconcile() {
    if (disposed) return;
    const cfg = svc.loadConfig(configFile);
    const wanted = cfg.enabled && cfg.tokenHash ? privateAddresses(listInterfaces()) : new Set();
    for (const ip of [...servers.keys()]) if (!wanted.has(ip)) { closeServer(ip); log(`device service: fechou ${ip}`); }
    for (const ip of wanted) {
      if (servers.has(ip) || starting.has(ip)) continue;
      starting.add(ip);
      try {
        const server = await svc.startDeviceService({ host: ip, port, tokenHash: cfg.tokenHash, getSnapshot });
        if (disposed) { server.close(); } else { servers.set(ip, server); log(`device service: ouvindo em ${ip}:${port}`); }
      } catch (err) {
        log(`device service: ${ip}:${port} falhou (${err && err.code || err && err.message})`);
      } finally {
        starting.delete(ip);
      }
    }
  }

  return {
    start() {
      if (timer || disposed) return;
      const run = () => reconcile().catch((e) => log(`device service: erro ${e && e.message}`));
      log("device service: iniciando");
      run();
      timer = setInterval(run, RECONCILE_MS);
      if (timer.unref) timer.unref();
    },
    reconcile,
    listening() { return [...servers.keys()]; },
    dispose() {
      disposed = true;
      if (timer) clearInterval(timer);
      timer = null;
      for (const ip of [...servers.keys()]) closeServer(ip);
    },
  };
}

module.exports = { createDeviceRuntime, privateAddresses };
