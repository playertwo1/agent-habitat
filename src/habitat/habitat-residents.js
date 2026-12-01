"use strict";

const atomCatalog = require("./atom-resident-catalog.json");

const PROVIDERS = ["claude", "codex", "antigravity"];
const OPTIONS = Object.freeze([
  { id: "clawd", label: "Clawd" },
  { id: "cloudling", label: "Cloudling" },
  { id: "calico", label: "Calico" },
  { id: "atom", label: "Atom clássico" },
  { id: "orbita", label: "Órbita" },
  ...Object.entries(atomCatalog).map(([id, { label }]) => ({ id, label })),
]);

const EXTRA_ACTORS = {
  calico: {
    kind: "image",
    baseDir: "../../../themes/calico/assets",
    clips: {
      exiting: "calico-mini-crabwalk.apng",
      busy: "calico-working-typing.apng",
      delegating: "calico-working-juggling.apng",
      waiting_input: "calico-thinking.apng",
      needs_approval: "calico-notification.apng",
      error: "calico-error.apng",
      done: "calico-happy.apng",
      entering: "calico-mini-enter.apng",
    },
  },
  orbita: {
    kind: "svg",
    baseDir: "../actors/orbita",
    clips: {
      exiting: "trabalho.svg",
      busy: "trabalho.svg",
      waiting_input: "atencao.svg",
      needs_approval: "atencao.svg",
      error: "erro.svg",
      done: "concluido.svg",
      entering: "trabalho.svg",
    },
  },
};

for (const [id, { clips }] of Object.entries(atomCatalog)) {
  EXTRA_ACTORS[id] = {
    kind: "spritesheet-webp",
    baseDir: "../actors/atom-variantes/" + id,
    clips,
  };
}

function normalizeResidents(value) {
  const residents = {};
  for (const provider of PROVIDERS) {
    const id = value?.[provider];
    if (OPTIONS.some(option => option.id === id)) residents[provider] = id;
  }
  return residents;
}

function applyResidents(manifest, selection) {
  const residents = normalizeResidents(selection);
  if (!Object.keys(residents).length) return manifest;
  const actors = { ...manifest.actors, ...EXTRA_ACTORS };
  const stations = Object.fromEntries(Object.entries(manifest.stations).map(([provider, station]) => {
    const chosen = residents[provider];
    return [provider, chosen && actors[chosen] ? { ...station, character: chosen } : station];
  }));
  return { ...manifest, actors, stations };
}

module.exports = { OPTIONS, PROVIDERS, normalizeResidents, applyResidents };
