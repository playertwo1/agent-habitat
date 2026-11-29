# Eventos dos agentes na cabana

## Proposta

Distinguir os quatro eventos abaixo sem substituir os conectores atuais, alterar a arte ou abrir canais remotos. O [PR do Lumen](https://github.com/playertwo1/lumen/pull/2) usa a mesma semântica, mas o Habitat mantém sua fonte de eventos e seu funcionamento local. Esta proposta é documentação para revisão; não muda o contrato de leitura do Lumen.

| Evento confirmado | O que mostrar |
| --- | --- |
| Começou a trabalhar | O mascote daquele provedor sai e trabalha. Abrir uma janela ou sessão ociosa não basta. Sem notificação. |
| Precisa de você | Um destaque no mascote ou no card local existente, uma vez por pedido explícito de resposta/permissão. Limpar ao resolver, cancelar ou expirar. Não deduzir do silêncio e não aprovar nada automaticamente. |
| Acabou o turno | Usar o sinal visual de conclusão existente uma vez. Recolher o mascote se não houver trabalho nem pedido pendente para esse provedor. A sessão pode ficar aberta para um novo turno. |
| Acabou a sessão | Remover da lista de sessões ativas quando houver evento explícito. Sem segunda comemoração. Uma sessão terminada não esconde o mascote se outra do mesmo provedor ainda estiver ativa. |

Perda do conector, suspensão, prazo vencido ou app fechado sem evento explícito significam estado indisponível/expirado, não sucesso. Interrupção e falha não comemoram. Em `000`, terminar com a cabana fechada e nenhum mascote fora após a transição prevista. A cabana nunca mostra dois mascotes do mesmo provedor.

## Implementação e limites

- Ler [STATE](../STATE.md), [PRODUCT](../PRODUCT.md), [ARCHITECTURE](../ARCHITECTURE.md) e a etapa ativa. Reutilizar agregador por provedor, máquina de cena e aviso local já existentes. Não mexer na arte, posições, foco ou canais de notificação já aprovados.
- Mapear por superfície e versão de Claude, Codex e Antigravity. Aplicar eventos por sessão e rodada; deduplicar pedidos e conclusões. Uma atualização duplicada ou atrasada não reabre uma rodada terminada. Antigravity `PostInvocation` ocorre por chamada do modelo, não é conclusão. Sem sinal confiável, não inventar fim de sessão nem pedido de atenção.
- Não adicionar OpenTelemetry, dependência do Lumen, MQTT, envio remoto, escrita na rota de leitura ou novos poderes de aprovação. Preservar `/lumen/v1/estado` como resumo local opcional. Usar dados fictícios e não incluir comandos, segredos ou prompts nos testes e registros.

## Aceite

1. Abra uma sessão sem tarefa: continua `000`. Rode uma tarefa: sai apenas o mascote correspondente, sem aviso.
2. A mesma solicitação recebida duas vezes gera um destaque. Responder no fluxo existente, cancelar ou expirar remove o destaque sem ação automática.
3. Termine um turno mantendo a IDE aberta: uma conclusão visual e recolhimento, se for a última rodada ativa. Inicie novo turno na mesma sessão: o mascote volta a sair. Encerrar a sessão sem trabalho não gera outra comemoração.
4. Com duas sessões do mesmo provedor, terminar uma mantém um único mascote fora enquanto a outra trabalha; com dois provedores ativos, terminar um não recolhe o outro. Evento atrasado não traz mascote de volta.
5. Queda da fonte, interrupção ou falha não geram conclusão. Testar com fixtures e executar `npm test` localmente; validar as transições no modo demonstração e nas superfícies Windows reais, registrando o que não foi possível observar. Não usar GitHub Actions.

## Estado da implementação (código local, aguardando revisão do dono)

Implementado em `src/habitat/provider-aggregator.js`, `habitat-runtime.js`, `habitat-adapters.js` e `scene-machine.js`, sem arte nova, sem mexer em posições, foco ou canais de notificação, e sem mudar o contrato de `/lumen/v1/estado`. Testes em `test/habitat-eventos-cabana.test.js` (dados fictícios, `npm test` local).

- **Rodadas por sessão:** cada sessão guarda `round` e `roundStatus` (`none`, `open`, `closed`). Só um sinal de início (`UserPromptSubmit`, `PreInvocation`, `task_started`, `user_message`) abre uma nova rodada depois do fim da anterior. Sinais de trabalho (`PreToolUse`, `PostToolUse`, `SubagentStart`/`SubagentStop`, saída de comando) que chegam com a rodada fechada são atrasados e ignorados. `turnId` opcional também identifica a rodada.
- **Fim de turno:** `Stop`/`task_complete` conclui uma vez; repetido ou atrasado não comemora de novo. Falha do turno (`StopFailure`) e interrupção (`TurnAborted`, `Interrupt`) fecham a rodada **sem** comemorar; o interrompido também cancela o pedido pendente.
- **Antigravity `PostInvocation`:** não muda o estado da sessão (nem conclui, nem recolhe). Só `Stop` conclui. Risco: em versões que não enviem `Stop`, a sessão só sai de `busy` pelo prazo (`staleActiveMs`) ou pelo fim do processo.
- **Fim de sessão:** `SessionEnd` remove a sessão e guarda a lembrança por 10 min. Evento atrasado dela não a recria; só um novo início explícito, mais novo que o fim, a traz de volta.
- **Pedidos:** `requestId` explícito (ou `id`/`toolUseId` em `PermissionRequest`/`Elicitation`) gera um destaque; repetido, ou já resolvido, não gera outro. O fluxo de permissão com o mesmo `id` em andamento divide o mesmo aviso e a mesma decisão. Responder (`allow`/`deny`), interrupção, `Stop` ou prazo (`pendingTtlMs`, 5 min) limpam o destaque. Nada é aprovado automaticamente: sem resposta, a decisão continua `ask`.
- **Cena:** uma conclusão repetida não rearma o relógio da comemoração. Continua um único morador por provedor.

Mapa de eventos usado hoje (por conector; versões reais não verificadas):

| Provedor | Início | Pede você | Fim do turno | Interrupção/falha | Fim da sessão |
| --- | --- | --- | --- | --- | --- |
| Claude (CLI e Desktop) | `UserPromptSubmit` | `PermissionRequest`, `Elicitation` | `Stop` | `StopFailure`, `PostToolUseFailure` (só ferramenta) | `SessionEnd` |
| Codex (CLI e Desktop) | `task_started`, `user_message` | `PermissionRequest` | `task_complete` (`Stop`) | `turn_aborted` | `SessionEnd` |
| Antigravity (IDE e `agy`) | `PreInvocation` | sem sinal confiável (o menu é do próprio `agy`) | `Stop` | sem sinal confiável | `SessionEnd` |

Itens **NOT_RUN / PENDING_HUMAN:** modo demonstração real, superfícies reais do Windows e dos três agentes, confirmação de quais versões enviam `Stop`/`turnId`, e o cartão local de pergunta que hoje também aparece junto do cartão de permissão (existente, não alterado).
