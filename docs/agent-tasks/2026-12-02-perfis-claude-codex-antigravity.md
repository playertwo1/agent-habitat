# Agent Habitat: suportar vários perfis de Claude, Codex e Antigravity

**Objetivo:** duas contas Claude em paralelo e múltiplas instalações/perfis de Codex e Antigravity, inclusive via T3, sem misturar sessões. Este documento amplia o [diagnóstico original do Antigravity](2026-12-02-antigravity-t3-multiplas-instancias.md). Não pressupõe que cada conta tem um diretório próprio, que as três ferramentas têm o mesmo formato ou que todos os runtimes disparam hooks.

## Base verificada e ordem de implementação

O [script atual](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/src/habitat/habitat-hook-sync.js#L51-L61) resolve caminhos padrão a partir da pasta do usuário e o [instalador](https://github.com/playertwo1/agent-habitat/blob/b7abdfca22ffdfe8d9f83da657b9dd5a45682e9e/src/habitat/habitat-hook-sync.js#L267-L291) aceita apenas um destino por provedor em cada chamada. Rodei o planejador real com filesystem simulado: no modo padrão, consultou somente os três arquivos globais; com overrides, consultou os três alternativos, um por provedor, no lugar dos globais. Não foram lidas configurações do usuário.

| Ordem | Fonte | Caminho e teste inicial |
| --- | --- | --- |
| 1 | **Claude Code** | `~/.claude/settings.json` por padrão ou `<CLAUDE_CONFIG_DIR>/settings.json` para um perfil separado. Provar o sinal de duas sessões reais no Windows, usando ações fictícias. Verificar como cada conta inicia (dois diretórios, troca sequencial ou contas de outro app). A aba Code local do Claude Desktop merece teste próprio; não inferir suporte a perfis separados, chat comum, Cowork ou sessões na nuvem. [Settings da Anthropic](https://code.claude.com/docs/en/settings) · [Hooks](https://code.claude.com/docs/en/hooks). |
| 2 | **Codex** | `~/.codex/hooks.json`, ou `<CODEX_HOME>/hooks.json` se o runtime ativado lê esse diretório. Validar confiança e entrega dos hooks no CLI; app/IDE só recebem selo de suporte depois de teste próprio. O detector atual verifica `~/.codex/sessions`; não adicionar varredura de transcrições para contornar a falta de hooks. [Hooks](https://developers.openai.com/codex/hooks) · [Configuração e CODEX_HOME](https://developers.openai.com/codex/config-advanced). |
| 3 | **Antigravity** | Caminho padrão `~/.gemini/config/hooks.json`; perfis que usam outra raiz precisam de teste por launcher. No T3, provar que o ACP da versão usada oferece o sinal antes de prometer suporte. Seguir o [diagnóstico Antigravity/T3](2026-12-02-antigravity-t3-multiplas-instancias.md). Não presumir que T3 para Claude/Codex se comporte como os binários diretos; validar separadamente se entrar no escopo. |

## Uma infraestrutura, adaptadores por provedor

- **Cadastro de fontes locais:** provedor, superfície, ID opaco e apelido escolhidos no Habitat, como “Claude A” e “Claude B”. Permitir acrescentar uma raiz de configuração explicitamente selecionada, mostrar qual arquivo e eventos seriam alterados e pedir confirmação. Sem inferir conta por nome, e-mail, chave, histórico ou login. Dois aliases para o mesmo arquivo canônico (inclusive junctions) devem reutilizar o mesmo hook, não duplicar eventos nem fingir distinguir contas quando a origem não é informada.
- **Instalação/reparo/remoção:** reaproveitar os três formatos já existentes; iterar vários destinos por provedor. Validar caminho e schema, respeitar hooks gerenciados, preservar terceiros, backup atômico e remoção apenas da entrada do Habitat. Não mudar credenciais, permissões de ferramentas nem como o usuário alterna contas. Não pedir admin e não regravar JSON inválido. Novo suporte de perfis começa com observação local, sem novas ações de aprovação remota.
- **Sessões:** separar por `provider + sourceId + sessionId`; deduplicar por origem/turno. Evento sem identidade estável não sobrescreve outras sessões. Término, espera, perda de sinal e erro são distintos; fechar A não encerra B. Se duas contas ou janelas compartilham a mesma raiz, usar IDs de sessão para mantê-las independentes; exibir conta “não identificada” sem sinal confiável. Não prometer cotas por conta neste PR.
- **Interface:** um mascote por provedor (Clawd, Cloudling, Atom), com contagem e origem no painel. Cliques para focar uma janela só por correspondência confirmada, caso contrário mostrar as sessões disponíveis. Uma janela aberta e ociosa fica dentro da cabana. “Detectado”, “Sem eventos” e “Desatualizado” são estados do conector, não atividade. Visão e diagnóstico não mostram caminho completo, conversas, nomes de contas ou tokens.
- **Ordem de entrega:** primeira etapa com Claude A/B em configuração de teste, preservando a instalação padrão. Reaproveitar no Codex. Só então habilitar perfis nativos do Antigravity e o T3 após prova de emissão. Um provedor não bloqueia a entrega dos outros.

## Critérios de aceite adicionais

1. Para cada provedor, dois perfis com mesmo ID bruto produzem duas sessões, mesmo projeto e horários sobrepostos. Com um terminando ou ficando offline, o outro segue ativo: um mascote, contador 2 → 1.
2. Dois perfis registrados e só um configurado: o outro mostra “Sem eventos”, sem falso sucesso. Uma janela aberta não aumenta o número de sessões ocupadas.
3. Instalar, reparar e remover duas raízes fictícias por provedor, incluindo caminho com espaços, alias equivalente, JSON inválido e hook de terceiro. Nenhuma mudança fora dos destinos aprovados; rotina padrão ainda funciona.
4. Validar no Windows com dois Claude Code simultâneos; depois Codex CLI/app conforme cobertura e Antigravity nativo/T3. Iniciar trabalho curto em A e B, encerrar A e observar B, fechar ambos e confirmar repouso. Registrar o que foi confirmado por teste unitário, runtime real e instalador.
5. Verificar casos de espera, erro, desconexão, retomada, alteração de ordem dos eventos e ausência de identidade. Não usar login, prompt, histórico ou projeto de produção como fixture. Rodar a suíte local; não disparar GitHub Actions ou publicar versão por este PR.

**Status:** especificação e verificação de caminhos com fixtures; implementação de múltiplos perfis e testes físicos ainda pendentes.
