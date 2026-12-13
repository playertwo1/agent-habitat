"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const svc = require("../src/habitat/habitat-device-service");
const { createDeviceRuntime, privateAddresses } = require("../src/habitat/habitat-device-runtime");

test("privateAddresses ignora loopback, interna e IP público", () => {
  const r = privateAddresses({
    a: [{ family: "IPv4", address: "192.168.1.5", internal: false }, { family: "IPv4", address: "127.0.0.1", internal: true }],
    b: [{ family: "IPv4", address: "8.8.8.8", internal: false }, { family: "IPv6", address: "fe80::1", internal: false }],
  });
  assert.deepStrictEqual([...r], ["192.168.1.5"]);
});

test("privateAddresses inclui o IP do Tailscale (100.64/10 e fd7a:115c:a1e0::/48) e ignora o resto", () => {
  const r = privateAddresses({
    lan: [{ family: "IPv4", address: "192.168.1.5", internal: false }],
    tailscale: [
      { family: "IPv4", address: "100.88.1.2", internal: false },
      { family: "IPv6", address: "fd7a:115c:a1e0::1%tailscale0", internal: false },
    ],
    fora: [
      { family: "IPv4", address: "100.128.0.1", internal: false },
      { family: "IPv6", address: "fd7a:115c:a1e1::1", internal: false },
      { family: "IPv6", address: "2001:4860:4860::8888", internal: false },
    ],
  });
  assert.deepStrictEqual([...r], ["192.168.1.5", "100.88.1.2", "fd7a:115c:a1e0::1"]);
});

test("desligado por padrão e segue o IP", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hdev-"));
  const file = path.join(dir, "device-service.json");
  const token = svc.generateToken();
  let ifs = { a: [{ family: "IPv4", address: "127.0.0.1", internal: true }] };
  const rt = createDeviceRuntime({ configFile: file, port: 23491, getSnapshot: async () => null, listInterfaces: () => ifs });
  await rt.reconcile();
  assert.deepStrictEqual(rt.listening(), []); // sem config: nada sobe
  svc.saveConfig({ enabled: true, tokenHash: svc.hashToken(token) }, file);
  await rt.reconcile();
  assert.deepStrictEqual(rt.listening(), []); // sem IP privado: nada sobe
  const real = Object.values(os.networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal && svc.isPrivateIPv4(i.address));
  if (!real) return rt.dispose();
  ifs = { a: [{ family: "IPv4", address: real.address, internal: false }] };
  await rt.reconcile();
  assert.deepStrictEqual(rt.listening(), [real.address]);
  const r = await fetch(`http://${real.address}:23491/api/device/summary`, { headers: { Authorization: `Bearer ${token}` } });
  assert.strictEqual(r.status, 503); // sem snapshot
  svc.saveConfig({ enabled: false, tokenHash: svc.hashToken(token) }, file);
  await rt.reconcile();
  assert.deepStrictEqual(rt.listening(), []); // desativar fecha
  rt.dispose();
});
