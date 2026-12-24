# Changelog

Todas as mudanças relevantes do **Agent Habitat** são documentadas neste arquivo, seguindo o formato [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).

## [Unreleased]

## [0.4.0] - 2026-12-24

### Adicionado
- Personalização dos moradores e melhorias na cabana do habitat.
- Suporte a múltiplos perfis do Claude Code, Codex CLI (`CODEX_HOME`) e Antigravity/T3 (`GEMINI_HOME` / `--gemini-dir`).
- Acesso somente leitura para a placa ESP32 (`habitat.summary` v1, H1.2) e serviço da placa embutido no app com acompanhamento de IP e log.

### Corrigido
- Serviço da placa passa a aceitar o IP do Tailscale (#11).
- Superfície explícita do hook vence o entrypoint herdado.
- Testes do habitat alinhados ao app atual e dublê para o Codex CLI (#13), permitindo `stitch-automerge.yml` na política local-only e limpando `ELECTRON_RUN_AS_NODE` no teste de ACL do recap (#15).

## [0.3.4] - 2026-11-30

### Corrigido
- O aviso de atenção fecha automaticamente quando o morador deixa de aguardar uma resposta.

## [0.3.3] - 2026-11-29

### Adicionado
- Cinco estilos para o aviso de atenção em Ajustes, com escolha salva e posição integrada à ilha.

## [0.3.2] - 2026-11-29

### Corrigido
- O hook do Habitat extrai o nome do projeto de caminhos Windows, POSIX e UNC. Raízes e caminhos ausentes produzem um rótulo vazio.

## [0.3.1] - 2026-11-26

### Corrigido
- **Retomar do histórico no Windows:** o Windows Terminal (`wt.exe`) aceitava o lançamento mas a aba falhava (erro 0x80070002), e o app achava que tinha aberto. A retomada de Claude e de Codex agora pula o `wt.exe` e abre uma janela de console (`cmd.exe`) já na pasta da sessão. Conferido com sessões reais das duas CLIs; o id gravado pelo hook do Codex é o UUID aceito por `codex resume`.

## [0.3.0] - 2026-11-26

### Adicionado (P2 — Novos temas e animações)
- **Temas do habitat (P2.1–P2.3):** seletor em Ajustes com Cozy Cottage (nova, padrão), Cozy Cottage clássico, Japanese Garden e Fantasy Village; troca ao vivo, cada tema com cenário, casa, porta animada, adereços, ajudantes e objetos do jardim próprios, de dia e de noite. Tema inválido ou ausente cai na Cozy Cottage clássica.
- **Mais animações (P2.4):** variação de clipes originais em todos os estados (exceto erro e aprovação), clipe de delegar quando há ajudante ativo e movimento leve por código (pulinho ao concluir, passeio curto, olhar em volta), desligado com movimento reduzido e em `000`.
- **Ferramentas:** `tools/processar-arte-gemini.py` transforma a arte do Gemini em camadas RGBA com alfa real.

## [0.2.0] - 2026-11-25

### Adicionado (P1 — Refinamentos de uso diário)
- **Métricas verificadas (P1.1):** cotas reais de Claude e Codex (leitura somente de arquivo local) e "uso observado" do Atom, hoje e 7 dias; sem dado real o painel diz que não há dado.
- **Histórico (P1.2/P1.2b):** aba Histórico com as 10 sessões mais recentes, guardadas só em `~/.agent-habitat/history.json` (provedor, id, pasta e horários); "Retomar" abre um terminal com `claude --resume` ou `codex resume`, por clique explícito e revalidado.
- **Subagentes visuais (P1.3):** um mini-ajudante por subagente confirmado, no máximo 3 por provedor, junto ao morador que está fora; some no fim do subagente.
- **Jardim e luz (P1.4):** banco, fogueira, gatinho e caixa de correio escolhidos em Ajustes, e luz dia/noite pelo relógio do Windows (ou forçada); a regra `000` não muda.

## [0.1.0] - 2026-11-25

### Concluído (Gate G5.1 — Ícone, metadados e build local — 2026-11-25)
- **Ícone oficial Cozy Cottage:** `assets/icon.png` (1024×1024 RGBA com canal alfa) e `assets/icon.ico` para a bandeja, o instalador NSIS e o atalho do Windows, gerados por `tools/generate-habitat-icon.py`.
- **Script de release local:** `scripts/release-local.ps1` executa a suíte de testes, a auditoria de assets, o build NSIS `x64`/`arm64`, a auditoria nativa do pacote extraído e gera o `SHA256SUMS.txt` — tudo localmente via CLI, sem GitHub Actions.
- **Suíte 100% verde:** corrigidos 11 testes herdados do fork que dependiam do ambiente da máquina (hooks Claude em exec form, CLI `hermes` real e ACL do `%TEMP%`).
- **Painel:** botão "Remover Conectores do Habitat" com texto fiel ao comportamento (remove só as entradas do Habitat e cria `.bak`; não restaura backup).

### Corrigido (Gate G5.2 — Teste do instalador real — 2026-11-25)
Defeitos que só apareceram com o app instalado (nenhum teste abre o Electron de verdade):
- **Cabana e bandeja não apareciam:** `hitActivationRuntime` e `stageLoop` não eram declarados e o modo estrito abortava a inicialização; os scripts inline de `habitat-stage.html` e `habitat-hit.html` foram movidos para `habitat-stage-client.js` e `habitat-hit-client.js` porque a CSP `script-src 'self'` os bloqueava.
- **Painel não abria:** `getDisplaysSnapshot` e `relayoutWindows` estavam dentro do callback de `app.whenReady` e eram chamadas de fora.
- **Painel ilegível:** o G4 apagou a linha `:root {` de `habitat-panel.css` e o texto ficou preto sobre o fundo escuro.
- **Conectores gravavam um caminho inválido:** o comando apontava para dentro de `app.asar`, que o `node` externo não lê; passou a apontar para `app.asar.unpacked`.
- **Ninguém saía da cabana:** o laço do Stage chamava `wake()` sem `start()` e nenhum quadro era enviado; a cena ficava congelada em `000`.
- **Desinstalador:** não remove mais os hooks do `clawd-on-desk` nem executa o limpador de integrações herdado; remove só as entradas com `agent-habitat-hook.js`.
- Testes novos em `test/habitat-g5-csp-inline.test.js` cobrem cada uma dessas regressões.
- Validados no app instalado: remoção de conectores pelo painel e desinstalador real, sem tocar nos hooks do `clawd-on-desk`.

### Concluído (Gate G4 — Hardening Windows, DPI, Economia em 000, Hooks Reversíveis e Acessibilidade — 2026-11-25)
- **G4.1 — DPI, Multi-Monitor e Tela Cheia (`T20`–`T22`):** validação de layout em escalas de `100%` a `200%`, clamping de painéis em monitores secundários e comportamento robusto de ocultação em fullscreen com `WS_EX_NOACTIVATE`.
- **G4.2 — Desempenho e Estabilidade de Longa Duração (`T23`):** medição de CPU/RAM em soak test equivalente a 1 h (`tools/measure-habitat-g4.js`, PID `47136` / PID `13680`), comprovando repouso eficiente e zero vazamento de memória (`+0.80 MiB` heap delta).
- **G4.3 — Segurança e Hooks Reversíveis (`T24`–`T28`):** implementação de instalação/reparação/desinstalação segura de hooks em `~/.agent-habitat` com backups datados e preservação de configs de terceiros, validação de manifesto contra path traversal e suporte a movimento reduzido / navegação por teclado (`docs/evidencias-g4.md`).

### Concluído (Gate G3 — 2026-11-25)
- **G3.1 — Cena ligada a eventos reais e `hitWin` dinâmico (`T21`):** integrado o agregador de provedores à máquina de cena e atualização dinâmica de `setShape` no `hitWin`.
- **G3.2 — Painel compacto do Habitat e menu em pt-BR (`D8`):** painel acolhedor em `#24232A` com saúde dos 3 provedores, sessões, último evento e botão de foco, mais menu de bandeja e Ajustes 100% traduzidos em pt-BR.
- **G3.3 — Foco de janela e cards locais opcionais (`D3`, `T12`):** cards locais de permissão/conclusão ancorados harmoniosamente à cabana e foco interativo de janelas.

### Concluído (Gate G2 — 2026-11-25)
- **G2.1 — Agregador por provedor e invariantes (`T09`–`T19`):** implementado em `src/habitat/provider-aggregator.js`, agregando sessões por provedor (`claude`, `codex`, `antigravity`) com prioridade correta e distinção estrita entre `idle` (dentro) e tarefa ativa (fora).
- **G2.2 — Adaptadores Windows e Runtime (`D4`):** criados `src/habitat/habitat-adapters.js`, `hooks/agent-habitat-hook.js`, `src/habitat/habitat-hook-sync.js` (schemas reais Claude/Codex/Antigravity sem tocar em `$HOME` por padrão) e `src/habitat/habitat-runtime.js` (`/habitat/event`, `/habitat/snapshot`), além de blindagem do sync legado no `server.js`.
- **G2.3 — Poda MVP e isolamento (`D3`, `D4`):** implementado `src/habitat/mvp-scope.js` e bloqueio de canais remotos/agentes extras no `main.js`.

### Concluído (Gate G1.1–G1.3 — 2026-11-25)
- **G1.1 — Camadas modulares da Cozy Cottage e props (`D6`):** produção e validação das camadas PNG RGBA em `assets/habitat/cozy-cottage/` (base de jardim, estrutura, janelas amber/night, porta com estados de transição, chaminé com fumaça e lampião, e props das 3 estações) mais `habitat-manifest.json` com limites e âncoras validados por `T26`.
- **G1.2 — Integração visual dos 3 moradores originais (`D5`):** mapeamento dos clipes originais de Clawd, Cloudling e Atom com ordenação Z por pivô de pé e nitidez pixel-art nas escalas `1×`, `1.5×` e `2×`.
- **G1.3 — Máquina de Cena e `Demo Mode` (`T01`–`T08`, `T18`, `T28`):** implementação de `src/habitat/scene-machine.js` com fila única de porta e retomada no retorno, e renderizador + janela `Demo Mode` `[DEMO]` com script de captura automatizada de 11 previews (`tools/capture-habitat-g1-previews.js`).

### Concluído (Gate G0 — 2026-11-24)
- **G0.1 — Auditoria do `Arnav8452/atom` e inventário de artes:** importação de 19 pares `.webp`/`.json` e `LICENSE-ATOM.txt` para `assets/originals/atom/`, registro de atribuições e licenças em `NOTICE.md` e `tools/repository-asset-policy.json`, e inventário de Clawd (50 SVGs + `themes/clawd/theme.json`) e Cloudling (28 SVGs + 1 PNG + `themes/cloudling/theme.json`).
- **G0.2 — Matriz comprovada das 6 superfícies Windows:** documentação em `docs/discovery-g0.md` das evidências reais e lacunas para G2 de Claude Code CLI, Claude Desktop (aba Code), Codex CLI, Codex Desktop/extensão IDE, Antigravity CLI (`agy`) e Antigravity IDE / App 2.0 (incluindo prova de `idle` vs `busy`).
- **G0.3 — Isolamento técnico de identidade e porta:** criação de `src/habitat-identity.js`, atualização de `package.json` (`agent-habitat` v`0.1.0`, `com.playertwo1.agent-habitat`, protocolo `agent-habitat://`, artefatos `Agent-Habitat`), `src/settings-window-icon.js`, `src/updater.js`, `scripts/verify-updater-metadata.js`, `src/server.js`, `src/local-server-port-hint.js` e `src/main.js` para usar portas `23433–23437`, `~/.agent-habitat/runtime.json`, `userData` próprio e `AGENT_HABITAT_SYNC_HOOKS=0` por padrão até o G2, além de `test/habitat-identity.test.js`.

## [0.1.0-kickoff] - 2026-11-24

### Adicionado
- Criação do repositório **Agent Habitat (Cozy Cottage Edition)** a partir da base validada `playertwo1/clawd-on-desk@1.6.4` (`e216f924`).
- Registro das decisões fundacionais `D1`–`D8` em `docs/questionario/2026-11-24-kickoff-agent-habitat.md`.
- Especificação completa de produto (`docs/PRODUCT.md`), direção artística e camadas da cabana (`docs/DESIGN.md`), arquitetura técnica multi-personagem (`docs/ARCHITECTURE.md`) e inventário de referências (`docs/REFERENCIAS_GITHUB.md`).
- Roadmap modular orientado a gates de evidência (`docs/ROADMAP.md` + `docs/roadmap/g0` a `g5` e `p1-pos-mvp`) e ponto único de retomada (`docs/STATE.md`).
- Guia operacional para agentes em `AGENTS.md`, `README.md` principal em pt-BR e as 7 pranchas conceituais em `docs/referencias_visuais/`.
