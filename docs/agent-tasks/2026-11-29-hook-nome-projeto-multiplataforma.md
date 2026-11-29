# Agent Habitat: normalizar nomes de projetos no hook multiplataforma

**Prioridade:** P2.

**Reprodução local.** Na série de 55 testes direcionados, 54 passaram e [o teste do hook](https://github.com/playertwo1/agent-habitat/blob/d3028a4ad1c5068714a54a3caeb3042272a0f995/test/habitat-adapters.test.js#L194-L239) falhou também isolado: em Linux, a fixture Windows fornece o caminho inteiro como cwdName em vez de “agent-habitat”. [O hook](https://github.com/playertwo1/agent-habitat/blob/d3028a4ad1c5068714a54a3caeb3042272a0f995/hooks/agent-habitat-hook.js#L188-L215) usa basename dependente do sistema que o executa. Não há falha física Windows confirmada.

### Implementação
1. Extraia de forma determinística só o nome final de caminhos POSIX e Windows, independentemente do sistema executor. Considere drive, UNC, barra final, raiz e ausência de cwd. Não resolva o caminho nem acesse o disco só para o rótulo.
2. Aplique a normalização ao rótulo de apresentação, sem alterar ID de sessão, associação de projeto ou contrato do observador. Preserve o limite e os cuidados atuais com campos não relacionados.

### Aceite
- [x] Fixtures Windows, POSIX, UNC, raízes, caminho vazio e campo ausente passaram em Windows e Ubuntu via WSL.
- [x] 38 testes passaram em cada ambiente, incluindo o hook com sessões sintéticas em servidor local efêmero, o ciclo de vida, o agregador, a cena e a integração G2.

```powershell
node --test test/habitat-adapters.test.js test/subagent-lifecycle.test.js test/habitat-provider-aggregator.test.js test/habitat-scene-machine.test.js test/habitat-g2-e2e.test.js
```

### Entrega do agente

Antes de editar, confirme o comportamento na base atual e leia as orientações do repositório. Mantenha o escopo, apresente diff, comandos/resultados e limites da validação. Não faça merge, release ou alterações em contas reais.
