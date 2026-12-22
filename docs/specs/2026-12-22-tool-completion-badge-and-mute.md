# C1 — feat(ui): exibir nome da última ferramenta concluída no balão do personagem e permitir silenciar agente

> Rascunho de especificação. Esta PR altera apenas documentação. Implementação, build de aplicativo, validação em dispositivo e publicação não foram executados.

## Contexto / Oportunidade
Inspirado no 3d9f154 que acabou de chegar no clawd-on-desk upstream, mostrar no agent-habitat qual ferramenta/ação acabou de terminar (ex.: Tests, Build, Git PR) torna o habitat 2D muito mais informativo sem precisar abrir cada terminal. Somar um botão rápido Silenciar alertas deste agente evita ruído durante sessões longas.
## Critérios de Aceite
Testes unitários para formatação do badge (truncamento elegante) e persistência do modo silenciado.

Entrega PC: incrementar versão (> v0.3.4), gerar EXE release versionado com changelog.

## Limites adicionais

Preservar os handlers e formatos atuais de eventos. Não esconder o agente nem suprimir alertas de outros agentes.

## Validação da implementação futura

Mostrar a última ferramenta concluída com abreviação legível, mantendo o nome completo acessível. Silenciar apenas os alertas do agente escolhido e preservar a preferência após reiniciar; permitir reativar.

Registrar comandos, versões e PASS / FAIL / NOT RUN. Publicar artefato versionado e changelog somente quando o escopo funcional e os testes aplicáveis estiverem concluídos, pelo processo de release do projeto.
