# Aceite da prova de conceito
Esses testes são critérios futuros, não uma execução já aprovada. Trabalhe só com dados sintéticos até liberação formal para integração. Sem Actions; seguir AGENTS.md do repo.

| Caso | Verificação |
| --- | --- |
| G0 visual | Asset assimétrico renderiza frente, lado, costas e topo na ordem certa; pivô estável; alfa real. |
| G1 visual | Em 0°, 90°, 180°, 270° e 45°, telhado, porta, árvore, mesa e mascote não sofrem inversão, cortes externos ou troca de profundidade. |
| G2 estado | Cena inicial 000; Claude working 100; Codex waiting simultâneo 110; último turno encerra e volta a 000 após animação. |
| G3 isolamento | Duas sessões Claude; terminar uma não recolhe o mascote. Processo aberto, idle e unknown não contam presença fora. |
| G4 eventos | Duplicatas não repetem transições, ordem antiga não reabre sessão; snapshot reconciliado depois de reconectar. |
| G5 desktop | F2 apenas: teste Windows com DPI, múltiplos monitores e clique em região vazia, janela e tray; fechar experimento não interrompe o app original. |

Use [fixtures/cenas.json](../fixtures/cenas.json) como cenários simplificados; não são payloads de produção. Compare frame a frame e documente plataforma, recursos e resultados.
