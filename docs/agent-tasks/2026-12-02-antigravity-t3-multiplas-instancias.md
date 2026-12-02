# Agent Habitat: reconhecer Antigravity no T3 Code e em várias instâncias

**Relato:** com o Antigravity rodando pelo T3 Code e em múltiplas instâncias no Windows, o Atom não aparece quando deveria trabalhar. O cenário exato, a versão e a forma de inicialização de cada instância ainda não foram inspecionados no PC do usuário.

## Evidência no código

1. [Instalador e diagnóstico atuais](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/src/habitat/habitat-hook-sync.js#L44-L61) usam o arquivo global `~/.gemini/config/hooks.json`. [O instalador](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/src/habitat/habitat-hook-sync.js#L267-L291) tem um override de caminho para testes, mas trabalha com um único alvo Antigravity por operação.
2. [Código de inicialização do T3](https://github.com/pingdotgg/t3code/blob/0353e276be35d8ab1a84d0d009db8c5bb7388cdd/apps/server/src/provider/antigravityAuthSupport.ts#L537-L561) executa `agy acp` com `--gemini-dir` e `--app-data-dir` próprios. [O mesmo código](https://github.com/pingdotgg/t3code/blob/0353e276be35d8ab1a84d0d009db8c5bb7388cdd/apps/server/src/provider/antigravityAuthSupport.ts#L226-L238) passa `GEMINI_HOME` por perfil. [A cópia/link de configuração](https://github.com/pingdotgg/t3code/blob/0353e276be35d8ab1a84d0d009db8c5bb7388cdd/apps/server/src/provider/antigravityAuthSupport.ts#L247-L280) reaproveita artefatos selecionados, não os hooks globais. Portanto, um conector saudável no Habitat não garante cobertura no T3. Isolamento de configuração comprovado no código, não entrega de hooks em um runtime ACP real.
3. [Detector de superfícies](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/src/habitat/habitat-adapters.js#L96-L110) reconhece nomes e caminhos fixos e devolve flags. Não enumera perfis individuais. Reconhecer um executável prova presença, não atividade. No Antigravity direto, duas janelas podem usar o mesmo arquivo de hooks; nem toda opção de perfil do Electron muda a raiz efetiva do Antigravity.
4. [Hook](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/hooks/agent-habitat-hook.js#L184-L222) e [agregador](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/src/habitat/provider-aggregator.js#L71-L84) convergem para `antigravity:default` sem ID. Com IDs ausentes ou iguais em perfis isolados, um evento de A pode sobrescrever B. [Normalização](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/src/habitat/habitat-adapters.js#L236-L289) assume IDE se a origem não for declarada e marca `Stop` como concluído, sem distinguir trabalho em segundo plano ou erro. Não ampliar a cobertura sem preservar a semântica de término. [Contrato do Google](https://antigravity.google/docs/hooks?tab=ide#stop).

**Reprodução executada:** rodei o instalador original e o planner com Node, diretórios temporários e três arquivos vazios (global + dois perfis fictícios do T3). O global recebeu os quatro eventos do Habitat; o diagnóstico global não apontou ausência; ambos os arquivos de perfil ficaram byte a byte intactos. Inspecionados explicitamente pelo override, faltavam os quatro eventos em ambos. Isso confirma o limite do instalador, não a causa física das instâncias do Rafael. Windows/T3 real, App/IDE real e release: **não testados**.

## Implementação em etapas

### 1. Provar a fonte em cada superfície, no Windows

- Separar a matriz: Antigravity App normal, Antigravity IDE normal, CLI, duas instâncias nativas e dois perfis no T3 com seu runtime gerenciado. Registrar versão, origem, modo e caminho de configuração efetivo, sem contas, comandos completos, tokens ou transcrições. Um nome de processo sozinho não basta; nenhum scan recursivo de perfis ou banco privado.
- Primeiro provar entrega de um evento válido via hook num workspace de teste com ação inofensiva; confirmar a raiz efetiva. Considerar `<GEMINI_HOME>/config/hooks.json` candidato para T3, não tratar como suportado até o ACP dessa versão emitir eventos. Não assumir que perfis nativos têm arquivos distintos só pelo nome da janela.
- Se o runtime do T3 não disparar hooks, investigar interface **local, suportada e opcional** de eventos de sessão do T3. Se não existir, registrar limitação e desenhar adaptador em integração autorizada pelo usuário; não interceptar ACP, banco, tráfego ou arquivos privados. Não trocar runtime nem mover credenciais.

### 2. Suporte por perfil e origem, atrás de opt-in

- Reusar o conector padrão. Para T3 ou instalações com raiz separada, permitir selecionar manualmente a raiz de configuração comprovada por perfil, com apelido local. Prévia por perfil, consentimento para gravar, backup atômico, validação de JSON e de destino canônico, deduplicação de caminhos equivalentes (inclusive junctions Windows). Não tocar em caminhos ambíguos, configurações compartilhadas não reconhecidas ou hooks existentes de terceiros. Reparar/remover só as entradas do Habitat naquele alvo.
- Separar `provider=antigravity`, origem (`t3`, `app`, `ide`, `cli` ou desconhecida) e `sourceId` local opaco. Chave composta `sourceId + sessionId` (mais ID de turno onde houver); concluir A nunca encerra B, inclusive com IDs brutos iguais. Evento sem identidade estável não vira uma sessão global compartilhada; mostrar diagnóstico de cobertura incompleta. Se duas janelas compartilham fonte, distinguir conversas por ID oficial, sem duplicar o hook. Manter um Atom e apresentar contagem por origem no painel.
- No painel: **Detectado**, **Sem eventos**, **Recebendo** e **Desatualizado**, separados de **Trabalhando**, **Precisa de atenção** e **Turno encerrado**. Janela aberta não tira Atom da cabana. Término confirmado não apaga outra sessão. Para Antigravity, usar os campos de resultado documentados somente quando presentes e comprovados; não celebrar `Stop` incompleto, erro ou cancelamento.
- Manter entrada em loopback e não adicionar autorização remota, telemetria ou lógica que peça decisões ao agente. Não alterar plugins ou hooks reais na etapa de diagnóstico.

## Aceite

| Cenário | Resultado esperado |
| --- | --- |
| Só o conector global está ativo; T3 tem dois perfis vazios | Painel não afirma que o T3 recebe eventos. |
| T3 A e B usam o mesmo ID de sessão bruto | Duas sessões distintas; fechar A mantém B e Atom ativo. |
| App e T3 trabalhando no mesmo projeto | Atom único, duas sessões; sem dedup por nome da pasta. |
| Abrir duas janelas sem iniciar tarefa | Detectado, sem mascote fora e sem falsa conclusão. |
| Perfil sem hook ou versão sem suporte | Falta de cobertura explícita; não inventa status. |
| Timeout, cancelamento, erro ou tarefas em segundo plano | Nenhum sucesso falso e nenhuma alteração de outro perfil. |
| Reparar, remover e reinstalar em duas raízes fictícias | Sem duplicatas; JSON inválido e hooks de terceiros preservados. |
| Build empacotado Windows e teste com dois perfis aprovados | Ações simples e independentes aparecem e terminam corretamente; sem abrir contas ou arquivos privados. |

Adicionar testes puros ao `test/habitat-adapters.test.js` e aos testes do agregador; repetir o diagnóstico com CWD com espaços e arquivos sintéticos, rodar `npm test` e validar no instalador Windows antes de marcar pronto. Sem GitHub Actions ou publicação automática. Este PR é diagnóstico e especificação, não altera a integração instalada.
