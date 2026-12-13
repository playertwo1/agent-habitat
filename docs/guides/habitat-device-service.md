# Acesso só leitura para a placa ESP32 (H1.2)

Decisão registrada em 2026-12-02. Contrato: `habitat.summary` v1 (repositório do Bento, `docs/roadmap/dois-firmwares/contratos/HABITAT-SUMMARY-v1.md`; fixtures copiadas em `test/fixtures/habitat_summary/`).

## Decisões
- **Serviço separado** (`scripts/habitat-device-service.js`, lógica em `src/habitat/habitat-device-service.js`). O servidor do app continua só em `127.0.0.1`; o serviço apenas lê dele `GET /habitat/snapshot` (loopback) e projeta o resumo. Nenhuma rota que aprova ação fica exposta.
- **Uma rota:** `GET /api/device/summary`. Qualquer outro método responde 405, outro caminho 404.
- **Credencial Bearer própria da placa.** Segredo de 32 bytes aleatórios; no disco (`~/.agent-habitat/device-service.json`) fica só o SHA-256. O segredo é impresso uma vez por `--gerar-credencial` e nunca é logado. Comparação em tempo constante; 10 falhas por minuto por IP geram 429.
- **Rede privada e desligado por padrão:** só sobe com `enabled: true` (`--ativar`). O bind exige IPv4 privado (10/8, 172.16/12, 192.168/16) ou faixa do Tailscale (100.64/10 ou `fd7a:115c:a1e0::/48`); `0.0.0.0`, loopback e IP público são recusados. Cada requisição também confere se o par está numa dessas faixas, e o Bearer continua obrigatório em todas.
- **Ausente não é falso** (escolha mais segura onde o contrato deixava dúvida):
  - `working`: `true` só com estado ocupado e sessão ativa; `false` só com estado calmo conhecido; estado `unknown` fica sem o bit.
  - `attention`: `true` com pedido pendente; `false` só quando o estado do agente é conhecido.
  - `lastDoneAt`: **sempre ausente** por ora; o agregador não guarda o instante da última conclusão.
  - `hooks`: só `false` quando a integração está `degraded`; nada alimenta a saúde dos ganchos hoje, então não se afirma `true`.
- Payload fechado (≤ 768 B, validado antes de enviar); sem projeto, sessão, prompt, caminho nem texto. Fonte fora do ar devolve 503, nunca um resumo inventado.

## Uso
```powershell
node scripts\habitat-device-service.js --gerar-credencial   # copie o segredo para a placa
node scripts\habitat-device-service.js --ativar
.\scripts\device-start.ps1                                    # sobe no IPv4 privado, porta 23440
node scripts\habitat-device-service.js --desativar            # volta ao padrão
```
Variáveis: `AGENT_HABITAT_DEVICE_HOST`, `AGENT_HABITAT_DEVICE_PORT` (23440), `AGENT_HABITAT_PORT` (porta do app).
Testes: `node --test test/habitat-device-service.test.js`.

## Embutido no app

O app (`habitat-app-main.js`) sobe esse serviço sozinho quando `~/.agent-habitat/device-service.json` tem `enabled: true` e credencial. Escuta em cada IP de rede privada ou do Tailscale (`100.64/10` e `fd7a:115c:a1e0::/48`) do PC (porta 23440), relê os endereços a cada 30 s e usa o snapshot do runtime em processo. Diagnóstico em `~/.agent-habitat/device-service.log`. O `scripts/habitat-device-service.js` continua valendo para uso avulso.
