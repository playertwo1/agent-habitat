# Especificação técnica
## Objetivo
Maquete viva de desktop: casa cozy com telhado azul, árvore de cerejeira, jardim, estações de trabalho e mascotes Claude, Codex e Antigravity. Sem agentes ativos, casa em repouso; somente agentes ativos aparecem. Estados: trabalhando, aguardando autorização, concluído, erro, offline. Eventos desconhecidos não devem simular atividade.
## Arquitetura
Pipeline offline Python/Pillow/NumPy (dependências a confirmar no upstream) -> vistas ortográficas -> camadas PNG -> manifesto -> validação -> renderizador. Godot 4 em modo Compatibility como hipótese inicial; comparar com stack atual. Backend de monitoramento preservado, adaptador local de eventos, sem novo daemon. Separar domínio de estados, cena e renderização. Python não deve ser necessário em runtime.
## Renderização
Câmera ortográfica, rotação horizontal, filtro nearest, escala inteira quando possível, pivôs consistentes, ordenação de profundidade e cache. Objetos rígidos em pilhas; mascotes em pilhas por pose ou partes articuladas. Telhado e paredes independentes para revelar interior. Máscaras emissivas opcionais. Evitar renderização contínua em repouso. Modo compacto, janela transparente e always-on-top configuráveis; validar click-through, DPI, múltiplos monitores e tray no Windows.
## Eventos
Contrato proposto: schema_version, event_id, agent, session_id, state, timestamp, sequence. Deduplicar por event_id; ignorar eventos fora de ordem; reconciliar snapshot após reconexão. Adaptar ao contrato real após auditoria. Não transmitir conteúdo de prompts por padrão.
## Escopo futuro
Decoração modular, ciclo dia/noite, clima, caminhada e expansão da casa. Fora do MVP: física complexa, mundo aberto, editor completo, geração em runtime.
## Licenças
Referências upstream indicadas como MIT no estudo anterior; verificar arquivos LICENSE no commit fixado. Preservar avisos. Licenças dos mascotes e imagens são independentes. Não redistribuir assets sem autorização documentada. Licença do novo projeto ainda não definida pelo proprietário.
