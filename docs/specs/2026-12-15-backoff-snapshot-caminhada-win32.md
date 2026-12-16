# Spec: trazer do clawd-on-desk o backoff de falha do snapshot e a caminhada nativa Win32/NT no Windows

- **Repositório:** playertwo1/agent-habitat
- **Base conferida:** `main` em `b7786464` ("fix(placa): aceitar o IP do Tailscale no serviço da placa (#11)")
- **Origem do pedido:** auditoria de 15/12/2026 do Revisor de PR (lembrete de 01/12). Rafael aprovou: "Sim, abrir PR com spec no agent-habitat para trazer o backoff de snapshot e a caminhada nativa Win32 do clawd-on-desk".
- **Tipo:** spec para outra pessoa implementar. Este PR **não** altera código.
- **Testes:** NOT_RUN (spec; nada foi executado).
- **Referência upstream:** [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk), `main` em `f3d91d81`.

## 1. Problema

No Windows, cada resolução de PID do hook que não tem cache em disco lista **todos os processos da máquina** abrindo `powershell.exe` e rodando `Get-CimInstance Win32_Process` (`hooks/shared-process.js:284`). Isso tem dois custos:

1. **Custo proporcional ao total de processos da máquina, via WMI.** O upstream documentou o problema na issue [#1432](https://github.com/rullerzhou-afk/clawd-on-desk/issues/1432): numa máquina Windows 11 com ~600–700 processos, o script completo do snapshot levou 9.264 ms, dos quais 8.119 ms só no `Get-CimInstance`, acima dos orçamentos de 3.000 ms (padrão) e 5.000 ms (máximo). O próprio teste local já registra que, com a suíte em paralelo, o `Get-CimInstance` pode estourar o orçamento de 3 s (`test/shared-process.test.js:132-133`).
2. **Sem espera depois de uma falha (tempestade de repetição).** Quando o snapshot estoura o tempo ou é bloqueado, o resultado é `snapshot-failed` e nada é gravado no cache v2. O próximo evento da mesma sessão, ou de outra sessão, erra o cache de novo e abre outro PowerShell com a mesma consulta cara. Não há nenhuma memória de falha entre processos de hook: `hooks/pid-cache.js` não tem backoff (conferido com busca por "backoff" em `hooks/`), e `hooks/shared-process.js` também não.

O efeito prático é carga repetida no `WmiPrvSE.exe` e nos hooks, e sessões que ficam sem metadados de processo (foco ao clicar no balão deixa de funcionar) enquanto a falha durar.

O upstream resolveu isso em duas partes, independentes entre si:

- **Backoff por orçamento de tempo** (commit [`aebe693`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/aebe693)): depois de um `snapshot-failed` real, os eventos seguintes pulam o snapshot durante um TTL curto.
- **Caminhada nativa Win32/NT limitada** (commit [`57e27a4`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/57e27a4)): em vez de listar a máquina toda pelo WMI, sobe a árvore de ancestrais a partir de `startPid` usando APIs Win32/NT, até `maxDepth`, mais uma consulta separada da janela em primeiro plano.

## 2. Evidência

### 2.1 Estado atual no agent-habitat (`b7786464`)

| Onde | O que está lá |
|---|---|
| `hooks/shared-process.js:257-292` | `WINDOWS_PROCESS_SNAPSHOT_SCRIPT`: PowerShell com `Add-Type` de `ClawdWin32` só para a janela em primeiro plano (user32). |
| `hooks/shared-process.js:284` | `$processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate ...)`: enumera a máquina inteira. |
| `hooks/shared-process.js:297-353` | `getWindowsProcessSnapshot(execFileSync, timeoutMs = 3000)`: um spawn por resolução; em qualquer erro devolve mapa vazio. Não recebe `startPid` nem `maxDepth`. |
| `hooks/shared-process.js:374-382` | `SKIP_REASON_SNAPSHOT_FAILED` e `SKIP_REASON_SELF_NOT_FOUND`. Não existe `SKIP_REASON_SNAPSHOT_BACKOFF`. |
| `hooks/shared-process.js:662` | `windowsSkipReason()`: portão offline/remoto (#681), sem memoização. |
| `hooks/shared-process.js:676-689` | `computeFreshSnapshot()`: chama o portão e depois o snapshot CIM. |
| `hooks/shared-process.js:832`, `:857-858` | `snapshotOk = mapa não vazio`; mapa vazio → `snapshot-failed`; mapa cheio sem o próprio processo → `snapshot-self-not-found`. |
| `hooks/shared-process.js:958-966` | `startLifecycle()`: sempre faz snapshot novo; não registra resultado para backoff. |
| `hooks/shared-process.js:997-1025` | `eventLifecycle()`: erro de cache → `freshMetadata()` direto, sem consultar backoff (`:1014`). |
| `hooks/pid-cache.js:115-117` | Diretório do cache = `os.tmpdir()` (com `__setCacheDirForTests`). |
| `hooks/pid-cache.js:418-423` | `classifyPidCacheName()` só reconhece v1 e v2. |
| `hooks/pid-cache.js:443-504`, `:506-528` | Varredura de órfãos e `module.exports` sem nada de backoff. |
| `test/shared-process.test.js:718`, `:777-781` | Testes só em win32 que exigem a string `Get-CimInstance Win32_Process -Property ...` e o `Select-Object` com `StartIdentity` de `CreationDate`. Vão precisar mudar com a caminhada nativa. |
| `test/helpers/workbuddy-pid-cache-probe.js:11`, `test/reasonix-hook-snapshot-fake.js:57` | Simulações que detectam o snapshot pela presença de `"Win32_Process"` nos argumentos. Vão precisar mudar com a caminhada nativa. |

### 2.2 Upstream clawd-on-desk (`main` `f3d91d81`)

**Backoff:**

- [`aebe693`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/aebe693) (29/11/2026, "fix(hooks): add budget-keyed backoff for Windows snapshot failures (#1432)"): `hooks/pid-cache.js` +125, `hooks/shared-process.js` +46, e os testes `test/win-snapshot-backoff.test.js` e `test/pid-cache.test.js`.
- Endurecimentos posteriores que **fazem parte** do estado atual e devem vir junto:
  - [`1f1dedde`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/1f1dedde): limites, carimbos de tempo e varredura.
  - [`f4e5bfb5`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/f4e5bfb5): leitor de backoff unificado e portão do Windows memoizado.
  - [`bb3b84c7`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/bb3b84c7): escritas monotônicas serializadas entre processos.
  - [`bac42987`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/bac42987) (02/12/2026): fecha corridas restantes do lock do backoff.
- Linhas no `f3d91d81`:
  - `hooks/shared-process.js:739`: `SKIP_REASON_SNAPSHOT_BACKOFF = "snapshot-backoff"`.
  - `hooks/shared-process.js:1344-1361`: `recordWindowsSnapshotOutcome()` grava o backoff só quando `attempted === true` e `skipReason === "snapshot-failed"`, e limpa quando `snapshotOk === true` e o sucesso é posterior à falha.
  - `hooks/shared-process.js:1386`: `startLifecycle` registra o resultado.
  - `hooks/shared-process.js:1445-1446` e `:1450`: `eventLifecycle` lê o backoff antes de um snapshot novo (depois do portão offline/remoto e só se não houver snapshot em memória) e registra o resultado depois.
  - `hooks/shared-process.js:998-1000`: injeções de teste `nowMs` e `snapshotBackoffTtlMs`.
  - `hooks/pid-cache.js:99-104`: prefixo `clawd-win-snapshot-backoff-`, TTL padrão 5.000 ms, TTL máximo 60.000 ms, tamanho máximo 4.096 bytes.
  - `hooks/pid-cache.js:426+`: leitura, escrita com lock, limpeza, classificação e varredura dos arquivos de backoff; exportações em `:875-886`.

**Caminhada nativa:**

- [`57e27a4`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/57e27a4) (29/11/2026, "fix(hooks): use bounded native Win32/NT ancestry walk on Windows"), em par com o PR upstream #1440. Endurecimentos: [`1322a5ad`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/1322a5ad) (codificação UTF-8, limites, testes) e [`7e5b3413`](https://github.com/rullerzhou-afk/clawd-on-desk/commit/7e5b3413) (abre o processo da janela em primeiro plano só quando a classe é do Windows Terminal).
- Linhas no `f3d91d81`:
  - `hooks/shared-process.js:262-585`: `WINDOWS_PROCESS_SNAPSHOT_TYPE_DEF`, com `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`, `QueryFullProcessImageName`, `GetProcessTimes`; `NtQueryInformationProcess` declarado em `:346`, usado com `ProcessBasicInformation` (classe 0) em `:404` para o PID pai e com `ProcessCommandLineInformation` (classe 60) em `:442` para a linha de comando.
  - `hooks/shared-process.js:608-629`: `buildWindowsProcessSnapshotScript(startPid, maxDepth)`, que limita o PID a Int32 positivo e a profundidade a no máximo 64 (padrão 8), e força saída UTF-8 sem BOM.
  - `hooks/shared-process.js:632-634`: comentário que descreve a caminhada limitada a partir de `startPid` em vez da enumeração WMI.
  - `hooks/shared-process.js:635-700`: `getWindowsProcessSnapshot(execFileSync, timeoutMs, walkOptions)`, que devolve também `selfNotFound`.
  - Teste novo: `test/win-native-ancestry-walk.test.js` (a parte ao vivo só roda em win32, `:358`).

## 3. Proposta de port

Trazer o **estado final do upstream em `f3d91d81`**, não só os dois commits originais, porque os endurecimentos posteriores corrigem corridas e limites. Sugestão: dois commits separados no PR de implementação (primeiro o backoff, depois a caminhada), já que as partes são independentes.

### 3.1 Backoff de falha do snapshot (`hooks/pid-cache.js` e `hooks/shared-process.js`)

1. Em `hooks/pid-cache.js`, portar o bloco do backoff do upstream (`:99-104` e `:426+`): prefixo de arquivo, versão, TTL padrão 5 s, TTL máximo 60 s, tamanho máximo 4 KB, leitura somente leitura (nunca renova o TTL), escrita atômica com lock e recuperação de lock de processo morto, limpeza condicionada ao horário do sucesso, classificação e varredura. Exportar as funções novas.
2. Em `hooks/shared-process.js`, adicionar `SKIP_REASON_SNAPSHOT_BACKOFF = "snapshot-backoff"`, `recordWindowsSnapshotOutcome()`, as injeções `nowMs` e `snapshotBackoffTtlMs`, e os carimbos de conclusão do snapshot.
3. `eventLifecycle()`: depois do portão offline/remoto e antes de um snapshot novo, se houver backoff ativo para `windowsSnapshotTimeoutMs`, devolver metadados indisponíveis com `snapshot-backoff` e `attempted: false`, sem abrir PowerShell. Depois do snapshot novo, registrar o resultado.
4. `startLifecycle()`: registrar o resultado (uma falha real grava o backoff; um sucesso posterior limpa).
5. `prompt` e `end` continuam só com cache e nunca abrem processo; o caminho sem argumento (`resolve()`) e o POSIX não mudam.

**Adaptações para o agent-habitat:**

- Manter o prefixo `clawd-win-snapshot-backoff-` do upstream, porque o cache local ainda usa os prefixos `clawd-pidcache-` e `clawd-pidcache2-` (`hooks/pid-cache.js:51-55`). Não renomear para "habitat" neste trabalho.
- `classifyPidCacheName()` e `sweepStalePidCaches()` locais precisam aprender o prefixo novo sem mexer nas regras de v1/v2.
- O `eventLifecycle` local não chama `windowsSkipReason()` antes do snapshot novo (o portão fica dentro de `computeFreshSnapshot()`). Ao portar, decidir se memoiza o portão como em `f4e5bfb5`; se memoizar, garantir que a decisão offline/remoto continua valendo por instância do resolvedor.
- Preservar o contrato "sem PID degradado" (#681): `snapshot-backoff` devolve a mesma forma indisponível, com `pidChain: []`.

### 3.2 Caminhada nativa Win32/NT (`hooks/shared-process.js`)

1. Trocar `WINDOWS_PROCESS_SNAPSHOT_SCRIPT` pelo `WINDOWS_PROCESS_SNAPSHOT_TYPE_DEF` e `buildWindowsProcessSnapshotScript(startPid, maxDepth)` do upstream, com UTF-8 sem BOM e limites de PID e profundidade.
2. `getWindowsProcessSnapshot(execFileSync, timeoutMs, walkOptions)` passa a receber `startPid` e `maxDepth` e a devolver `selfNotFound`. `computeFreshSnapshot()` passa `startPid` e `maxDepth` do resolvedor.
3. Tratar `selfNotFound`: `OpenProcess(startPid)` com `ERROR_INVALID_PARAMETER` (87) deve virar `snapshot-self-not-found`, e não `snapshot-failed`, descartando `foregroundWtHwnd` como hoje (`hooks/shared-process.js:851-858`).
4. Janela em primeiro plano: usar `foreground.processName` devolvido pela consulta isolada do dono da janela, com a regra do upstream de só abrir esse processo quando a classe é do Windows Terminal (`7e5b3413`).
5. Identidade de início: manter o formato `win32:<ticks>` em microssegundos, compatível com `hooks/session-recovery-lease.js:59-62`, e a validação de aresta pai/filho com precisão total de 100 ns para rejeitar PID pai reaproveitado.
6. Atualizar `test/shared-process.test.js:777-781`, `test/helpers/workbuddy-pid-cache-probe.js:11` e `test/reasonix-hook-snapshot-fake.js:57`, que procuram `Win32_Process`.

**Adaptações para o agent-habitat:**

- O código local tem mudanças próprias em relação ao ponto de origem (`playertwo1/clawd-on-desk` `e216f924`, v1.6.4, conforme `NOTICE.md`). Não copiar os arquivos inteiros do upstream: portar só os trechos destas duas mudanças e resolver conflitos à mão.
- Confirmar que os adaptadores locais que leem `agentCommandLine` (detecção de sessão headless e sonda de linha de comando) continuam recebendo a linha de comando, inclusive quando a classe 60 falha e o upstream devolve `""`.
- Continua sendo um spawn de `powershell.exe` por resolução; o ganho é não usar WMI e não varrer a máquina toda. Não trocar por módulo nativo do Node.

### 3.3 Licença e atribuição

- O upstream `rullerzhou-afk/clawd-on-desk` é **AGPL-3.0** (GitHub `agpl-3.0`; `package.json` declara `AGPL-3.0-only`).
- O agent-habitat também é **AGPL-3.0-only** (`LICENSE`), e o `NOTICE.md` já registra que ele deriva do clawd-on-desk. As licenças são compatíveis.
- Ao portar, manter os avisos de copyright e cabeçalhos que existirem nos trechos trazidos, citar na mensagem de commit ou no PR os commits de origem (`aebe693`, `57e27a4` e os endurecimentos listados) e atualizar o `NOTICE.md` com a origem e o commit upstream `f3d91d81`, se o mantenedor quiser esse registro. Esta spec não altera `NOTICE.md`.

## 4. Critérios de aceite

1. No Windows, o snapshot do hook não usa mais `Get-CimInstance Win32_Process`; a busca por `Win32_Process` em `hooks/shared-process.js` não encontra nada.
2. O snapshot devolve a cadeia de ancestrais a partir de `startPid` até `maxDepth`, com `name`, `ppid`, `commandLine` e `startIdentity` no mesmo formato de hoje, e o `foregroundWtHwnd` quando a janela em primeiro plano é do Windows Terminal.
3. Depois de um `snapshot-failed` real, um evento seguinte (qualquer sessão) com o mesmo orçamento de tempo, dentro do TTL, devolve `skipReason: "snapshot-backoff"`, `attempted: false`, e **não** abre PowerShell.
4. Um sucesso posterior do snapshot limpa o backoff; o TTL expira sozinho; a leitura não renova o TTL.
5. Um backoff gravado com orçamento de 3.000 ms não bloqueia um resolvedor com orçamento de 5.000 ms.
6. `snapshot-self-not-found`, offline (`clawd-offline`) e remoto (`clawd-remote`) continuam distintos e com o mesmo comportamento de hoje; offline e remoto continuam sem abrir processo.
7. `prompt` e `end` continuam sem abrir processo; o caminho `resolve()` sem argumento mantém a forma de 10 campos; macOS e Linux não mudam.
8. `npm test` passa. Testes novos e ajustados incluídos. Resultado esperado: PASS; hoje **NOT_RUN**.

## 5. Testes a escrever

- Portar e adaptar `test/win-snapshot-backoff.test.js` do upstream: falha grava, evento seguinte pula, sucesso limpa, expiração, chave por orçamento, arquivo corrompido ou grande demais, lock de processo morto, escritas concorrentes.
- Portar e adaptar `test/pid-cache.test.js` do upstream para as funções novas e para a varredura reconhecer o prefixo do backoff sem apagar v1/v2.
- Portar e adaptar `test/win-native-ancestry-walk.test.js`: limites de PID e profundidade, rejeição de PID pai reaproveitado, ciclos, `selfNotFound`, codificação UTF-8, linha de comando longa ou indisponível; a parte ao vivo só em win32.
- Ajustar `test/shared-process.test.js` (caminho PowerShell do Windows), `test/helpers/workbuddy-pid-cache-probe.js` e `test/reasonix-hook-snapshot-fake.js`.
- Teste de integração com `execFileSync` simulado: dois eventos seguidos depois de falha; o segundo não pode chamar `powershell.exe`.
- Medição manual no Windows (PENDING_HUMAN): tempo do snapshot antes e depois numa máquina com muitos processos.

## 6. Riscos

- **APIs não documentadas:** `NtQueryInformationProcess` com a classe 60 (`ProcessCommandLineInformation`) não é API pública. O upstream trata falha devolvendo linha vazia, mas uma versão futura do Windows pode mudar isso.
- **Antivírus e EDR:** `OpenProcess` e leitura de memória de outros processos podem ser sinalizados por software de segurança. O upstream usa `PROCESS_QUERY_LIMITED_INFORMATION`, que reduz isso, mas precisa de teste em máquina real.
- **PowerShell 5.1:** o `Add-Type` do código C# maior tem custo de compilação na primeira chamada de cada processo; medir.
- **Conflitos de port:** o agent-habitat divergiu do clawd; copiar arquivos inteiros apagaria mudanças locais.
- **Backoff escondendo recuperação:** com TTL de 5 s, uma falha passageira atrasa a volta dos metadados por até 5 s. É limitado, mas visível.
- **Relógio:** a ordenação entre falha e sucesso usa o relógio de parede; o upstream limita o efeito de um ajuste de relógio a um TTL.
- **Testes só em Windows:** parte dos testes novos só roda em win32, e o repositório não tem workflows em `.github/workflows`. A validação em Windows depende de execução manual.

## 7. Fora de escopo

- Qualquer outra mudança do upstream posterior ao ponto de origem do agent-habitat.
- Outros usos de `Get-CimInstance Win32_Process` fora do snapshot do hook (`src/process-app-focus.js`, `src/state.js`, `hooks/hermes-plugin/__init__.py`, instalador, scripts).
- Renomear prefixos `clawd-*` para `habitat-*`.
- Mudanças em macOS e Linux.
- Implementação, merge ou publicação neste PR de spec.
