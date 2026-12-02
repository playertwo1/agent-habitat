#!/usr/bin/env node
"use strict";

// H1.2 — serviço só leitura para a placa ESP32. Uso:
//   node scripts/habitat-device-service.js --gerar-credencial   (imprime o segredo UMA vez; guarda só o hash)
//   node scripts/habitat-device-service.js --ativar | --desativar
//   node scripts/habitat-device-service.js                      (sobe; recusa se estiver desativado)
// Variáveis: AGENT_HABITAT_DEVICE_HOST (IPv4 privado; padrão: detecta), AGENT_HABITAT_DEVICE_PORT (23440),
//            AGENT_HABITAT_PORT (porta do app local; padrão: 23433-23437).

const os = require("node:os");
const svc = require("../src/habitat/habitat-device-service");
const { HABITAT_SERVER_PORTS } = require("../src/habitat-identity");

function detectHost() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === "IPv4" && !i.internal && svc.isPrivateIPv4(i.address)) return i.address;
  }
  return null;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const file = svc.configPath();
  const cfg = svc.loadConfig(file);

  if (args.has("--gerar-credencial")) {
    const token = svc.generateToken();
    svc.saveConfig({ ...cfg, tokenHash: svc.hashToken(token) }, file);
    console.log("Credencial da placa (aparece só agora; guarde-a na placa, o PC guarda só o hash):");
    console.log(token);
    return;
  }
  if (args.has("--ativar") || args.has("--desativar")) {
    svc.saveConfig({ ...cfg, enabled: args.has("--ativar") }, file);
    console.log(args.has("--ativar") ? "Acesso da placa ATIVADO." : "Acesso da placa DESATIVADO.");
    return;
  }

  if (!cfg.enabled) { console.error("Acesso da placa desativado (padrão). Use --ativar."); process.exit(2); }
  if (!cfg.tokenHash) { console.error("Sem credencial. Use --gerar-credencial."); process.exit(2); }
  const host = (process.env.AGENT_HABITAT_DEVICE_HOST || detectHost() || "").trim();
  if (!host) { console.error("IPv4 privado não encontrado. Defina AGENT_HABITAT_DEVICE_HOST."); process.exit(2); }
  const port = Number(process.env.AGENT_HABITAT_DEVICE_PORT) || svc.DEFAULT_PORT;
  const appPorts = process.env.AGENT_HABITAT_PORT ? [Number(process.env.AGENT_HABITAT_PORT)] : HABITAT_SERVER_PORTS;
  const server = await svc.startDeviceService({
    host, port, tokenHash: cfg.tokenHash, getSnapshot: () => svc.fetchLocalSnapshot({ ports: appPorts }),
  });
  console.log(`Habitat Device Service ouvindo em http://${host}:${server.address().port}${svc.DEVICE_ROUTE} (só GET, Bearer)`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
