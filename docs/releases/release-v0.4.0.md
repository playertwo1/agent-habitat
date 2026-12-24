## Novidades

- Personalização dos moradores e melhorias na cabana do habitat.
- Suporte a múltiplos perfis do Claude Code, Codex CLI (`CODEX_HOME`) e Antigravity/T3 (`GEMINI_HOME` / `--gemini-dir`).
- Acesso somente leitura para a placa ESP32 (`habitat.summary` v1, H1.2) e serviço da placa embutido no app com acompanhamento de IP e log.

## Correções

- Serviço da placa passa a aceitar o IP do Tailscale (#11).
- Superfície explícita do hook vence o entrypoint herdado.
- Testes do habitat alinhados ao app atual e dublê para o Codex CLI (#13).
- Política local-only atualizada para permitir `stitch-automerge.yml` e limpeza de `ELECTRON_RUN_AS_NODE` no teste de ACL do recap (#15).

## Instalação

Baixe o instalador NSIS para Windows x64 nos anexos. Os hashes dos arquivos estão em `SHA256SUMS.txt`.

> Nota: build gerado em ambiente Windows x64 automatizado; **não testado em hardware** (nem na placa ESP32 física).
