# Plano Bento Programação — Agent Habitat na mesa

**Status:** proposta para revisão; não altera o Habitat desktop nem o firmware.  
**Objetivo:** levar a Casa Viva do Agent Habitat para uma tela ESP32-S3 de 480 × 480. A casinha mostra quem trabalha ou precisa da sua atenção; um atalho para **Uso** responde quanto da cota foi usada, quanto resta e quando renova. As telas **Agentes** e **Uso** atuais da placa permanecem.

## Inventário de reaproveitamento

| Fonte existente | Reaproveitar na placa | Não portar |
| --- | --- | --- |
| [Produto e estados](PRODUCT.md) | Oito cenas `000–111`; Clawd (Claude), Cloudling (Codex), Atom (Antigravity). Fora apenas com atividade confirmada ou intervenção pendente. Uma presença por provedor. | Janela aberta como proxy de trabalho; mascote parado do lado de fora em `idle`. |
| [Arquitetura / snapshot](ARCHITECTURE.md) | Semântica de estado por provedor, três posições fixas, separação observação/demo, eventos de conclusão e fila da porta. Porta e finalização são animações locais. | Electron, sobreposição e captura de cliques do Windows, Node, hooks, logs JSONL e foco de janela. A placa não ingere eventos brutos de ferramentas. |
| [Design e camadas](DESIGN.md), `assets/habitat/cozy-cottage/` | Cabana, chão, luz âmbar, porta e três estações em camadas; mesmos moradores quando o licenciamento permitir. Exportar sprites compactos por cena/clipe para render nativo. | Portar o diorama do desktop inteiro, carregar oito telas cheias juntas ou usar Godot/sprite stacking como pré-requisito. Um protótipo 2D mede o ganho primeiro. |
| UI já existente da placa | Preservar Agentes (Agora/Histórico de 24 h se a fonte fornecer), Uso, Tarefas, Alarmes e estados de conectividade. Toque no morador abre Agentes filtrado; régua/atalho abre Uso. | Painel desktop duplicado e aprovações remotas novas. A Casa Viva é de observação: “Precisa de você” aponta para o PC. |

## Fonte, contrato e verdade dos dados

**Fase 1:** usar os estados, cotas e histórico que o Lumen já fornece ao Bento, preferindo a fonte LAN validada. O Habitat fornece a linguagem visual e a regra de presença; não precisa estar aberto se o Lumen já fornecer os sinais. Não abrir as portas privadas do Habitat desktop nem reutilizar endpoints de ingestão ou permissões. Nenhum prompt, código, nome de projeto, caminho local, segredo, nome real de conta ou ID de sessão vai para a cena.

| Sinal observado | Cena |
| --- | --- |
| Trabalho ativo confirmado | Morador na estação; animação discreta. |
| Espera por pessoa confirmada | Morador visível, com destaque “Precisa de você”, sem ação remota no MVP. |
| Fim de turno confirmado | Uma celebração curta; se houver outra tarefa ativa do mesmo provedor, mantém o morador fora. |
| Apenas ocioso | Morador dentro. Com todos ociosos, animação em repouso, cabana fechada, cena `000`. |
| Fonte antiga, sem cobertura ou desconectada | Indicador “Dados antigos” / “Sem dados”; não simular sessão ativa, conclusão ou inatividade confirmada. Se a cena não puder ser representada com confiança, mostrar casa neutra com aviso visível. |

Adaptador interno proposto: snapshot com `schema`, `observed_at`, procedência/frescor e campos mínimos por provedor: estado, atividade confirmada, contagem de sessões ativas e último evento com ID de deduplicação **sintético**. Processar somente snapshots mais novos por fonte, suprimir repetição ao reconectar e não perder sessões simultâneas. Manter fixtures demo isoladas e marcadas. Se houver cobertura faltante (especialmente Antigravity), registrar a lacuna antes de criar outra integração. Uma futura saída do Habitat, se necessária, deve ser opcional, só de leitura, sanitizada e compatível com o isolamento localhost; evitar feeds competindo pelo mesmo provedor.

**Cota não é custo.** Uso deve mostrar provedor, conta por apelido opcional, janela, percentual usado/restante, renovação e carimbo de atualização, apenas se a fonte publicar esses campos; cotas de janelas diferentes não se somam. “Indisponível” não é `0%`. Tokens por sessão e custo em dinheiro só aparecem com medição confiável, unidade explícita e fonte documentada; não calcular custo a partir de porcentagem. A régua usa número/rótulo além de cor; o detalhe suporta contas múltiplas sem misturar janelas.

## Arte, performance e licenças

Começar com originais autorizados ou placeholders próprios. Separar base da cabana, máscara de luz, porta e sprites; recortar, usar frame cache limitado e atualizar regiões/camadas que mudam. Testar sem microSD com cena estática embutida, e com cartão ausente/lento/corrompido sem bloquear o LVGL. Medir flash por binário, PSRAM/heap livre e picos com os três moradores, tempo de troca, latência do toque e estabilidade durante 1 h. Pausar animação fora da tela ou em repouso. A conversão deve preservar pixel art, contraste e transparência.

Antes de copiar ou publicar código/arte, revisar [LICENSE](../LICENSE), [NOTICE](../NOTICE.md), [licenças de assets](../assets/LICENSE), [licença do cenário](../assets/habitat/LICENSE-HABITAT.md) e [inventário de origem](discovery-g0.md). A AGPL-3.0-only do código não concede direitos sobre sprites. Confirmar autorização para conversão, uso em firmware/microSD e redistribuição; se não cobrir, usar arte própria. Portar o comportamento via contrato/implementação nativa própria por padrão; copiar código só após revisar as obrigações de licenciamento. Este plano não adiciona ou publica artes ou código de terceiros.

## Etapas e critérios de aceite

1. **H-B0 · Cena com fixtures.** Rodar as oito combinações e cenários de espera, conclusão, dois eventos simultâneos, sessão órfã, fim de uma entre múltiplas sessões e fonte expirada. Garantir `000` sem moradores, tela demo reconhecível e nenhum alerta duplicado.
2. **H-B1 · Ligação à placa.** Reusar as telas Agentes e Uso; definir hitboxes e retorno ao mesmo ponto da Casa Viva. Conferir estatísticas em 480 × 480, janelas e contas isoladas, ausência de dados marcada, histórico fiel ao fornecedor e atalho para tarefas/alarmes. Não acessar logs ou credenciais dos agentes.
3. **H-B2 · Rede e resiliência.** Testar placa em 2,4 GHz e computador em 5 GHz na mesma LAN, com fonte real e sem novo túnel. Testar sono do PC, pacote atrasado, perda/reconexão de Wi‑Fi, relógio sem sincronização e perda do cartão. Medir latência e memória. Manter os caminhos Lumen já configurados; não criar novo envio de dados externo no MVP.
4. **H-B3 · Firmware independente.** Programação inicia na Casa Viva; Trabalho inicia no seu painel. Separar os binários, compartilhar base de hardware/persistência e adicionar troca em **Configurações**, com reinício e confirmação. Validar imagem de destino, mapa e espaço de flash antes da migração; preservar dados com esquema compatível, backup e plano de recuperação; testar ida e volta, destino inválido, queda de energia e boot sem estado saudável. Não sobrescrever automaticamente o outro produto como se fosse atualização do próprio. [Boot, partições e rollback no ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/latest/esp32s3/api-reference/system/ota.html).

**Primeira entrega que vale testar:** Casa Viva 2D com fixtures e dois atalhos para as telas já existentes. Nenhum porte de desktop e nenhuma mudança de firmware nesta entrega documental. A troca binária e testes físicos continuam pendentes.
