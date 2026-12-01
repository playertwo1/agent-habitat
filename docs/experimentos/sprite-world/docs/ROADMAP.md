# Roadmap e gates
## F0 — Auditoria
Identificar repositório original, contrato de eventos, dependências, baseline CPU/RAM/GPU e licenças. Fixar commits upstream. Gate: relatório reproduzível.
## F1 — Prova de conceito
Cinco assets, cena isolada Godot, rotação, cache, estados simulados e preview. Comparar pilhas dinâmicas com sprites pré-renderizados. Gate: aprovação visual, sem defeitos críticos nas quatro direções.
## F2 — Desktop
Janela transparente, tray, DPI, modo compacto, FPS adaptativo e repouso. Medir CPU/RAM/GPU por 10 min em repouso e atividade no Galaxy Book. Metas iniciais propostas: CPU em repouso abaixo de 2% do total, RAM abaixo de 250 MB, 30 FPS durante interação; ajustar após baseline, não tratar como resultados.
## F3 — Integração
Adaptador somente leitura para eventos reais; testes de duplicação, reconexão, erro e múltiplos agentes. Gate: estados corretos e ausência de regressão no monitor original.
## F4 — Expansão
Personalização, animações, clima e biblioteca reutilizável para jogos. Somente após aprovação das fases anteriores.
