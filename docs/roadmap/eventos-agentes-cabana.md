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
