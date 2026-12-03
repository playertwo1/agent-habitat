"use strict";

(function () {
  const bridge = window.habitatPanel;
  if (!bridge) {
    console.error("window.habitatPanel bridge not found!");
    return;
  }

  let currentState = {
    activeTab: "residents",
    scale: 1,
    prefs: {
      alwaysOnTop: false,
      fullscreenAutoHide: false,
      reducedMotion: false,
      clickThrough: false,
      cardsEnabled: true,
      lumenBridge: false,
      openAtLogin: false
    },
    residents: [
      { id: "claude", name: "Claude Code", state: "idle", project: "Nenhum", surface: "Claude Hook Local" },
      { id: "codex", name: "Codex", state: "idle", project: "Nenhum", surface: "Codex Rollout Engine" },
      { id: "antigravity", name: "Antigravity", state: "idle", project: "Nenhum", surface: "Antigravity Extension" }
    ],
    diagnostics: {
      claudeHook: false,
      claudeDesktop: false,
      codexHook: false,
      codexRollout: false,
      antigravityHook: false,
      antigravityExtension: false
    },
    demoMode: false
  };

  const stateLabelsPTBR = {
    idle: "Ocioso",
    busy: "Em execução",
    waiting_input: "Aguardando entrada",
    needs_approval: "Aguardando aprovação",
    error: "Erro / Atenção",
    done: "Concluído",
    offline: "Offline"
  };

  const surfaceNamesPTBR = {
    claudeHook: "Conector local do Claude",
    claudeDesktop: "Claude Desktop",
    codexHook: "Conector local do Codex",
    codexRollout: "Sessões locais do Codex",
    antigravityHook: "Conector local do Antigravity",
    antigravityExtension: "Extensão do Antigravity"
  };

  // DOM Elements
  const bodyEl = document.body;
  const tabResidentsBtn = document.getElementById("tab-residents");
  const tabSettingsBtn = document.getElementById("tab-settings");
  const panelResidents = document.getElementById("panel-residents");
  const panelSettings = document.getElementById("panel-settings");
  const residentsGrid = document.getElementById("residents-grid");
  const diagnosticsGrid = document.getElementById("diagnostics-grid");
  const globalStatusPill = document.getElementById("habitat-status-pill");

  const btnStopDemo = document.getElementById("btn-stop-demo");
  const btnRefreshDiag = document.getElementById("btn-refresh-diag");
  const btnRequestSync = document.getElementById("btn-request-sync");
  const btnUninstallHooks = document.getElementById("btn-uninstall-hooks");

  const modalOverlay = document.getElementById("hook-confirm-modal");
  const modalYes = document.getElementById("modal-confirm-yes");
  const modalCancel = document.getElementById("modal-confirm-cancel");

  // Pref inputs
  const scaleRadios = document.querySelectorAll('input[name="ui-scale"]');
  const prefAlwaysOnTop = document.getElementById("pref-alwaysOnTop");
  const prefFullscreenAutoHide = document.getElementById("pref-fullscreenAutoHide");
  const prefReducedMotion = document.getElementById("pref-reducedMotion");
  const prefClickThrough = document.getElementById("pref-clickThrough");
  const prefCardsEnabled = document.getElementById("pref-cardsEnabled");
  const prefQuestionCardStyle = document.getElementById("pref-questionCardStyle");
  const prefOpenAtLogin = document.getElementById("pref-openAtLogin");
  const prefLumenBridge = document.getElementById("pref-lumenBridge");
  const prefUpdateNotice = document.getElementById("pref-updateNotice");
  const updateBanner = document.getElementById("update-notice-banner");
  const updateText = document.getElementById("update-notice-text");
  const updateLink = document.getElementById("update-notice-link");

  // Keyboard navigation for tabs
  const tabHistoryBtn = document.getElementById("tab-history");
  const panelHistory = document.getElementById("panel-history");
  const historyList = document.getElementById("history-list");
  const TAB_NAMES = ["residents", "history", "settings"];
  const tabButtons = [tabResidentsBtn, tabHistoryBtn, tabSettingsBtn];
  const tabPanels = [panelResidents, panelHistory, panelSettings];
  let currentTabIdx = 0;

  function switchTab(tabName) {
    currentState.activeTab = tabName;
    currentTabIdx = Math.max(0, TAB_NAMES.indexOf(tabName));
    tabButtons.forEach((btn, i) => {
      const on = i === currentTabIdx;
      btn.setAttribute("aria-selected", String(on));
      btn.setAttribute("tabindex", on ? "0" : "-1");
      btn.classList.toggle("active", on);
      tabPanels[i].hidden = !on;
    });
  }

  tabButtons.forEach((btn, i) => btn.addEventListener("click", () => switchTab(TAB_NAMES[i])));

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!modalOverlay.hidden) {
        modalOverlay.hidden = true;
        if (btnRequestSync) btnRequestSync.focus();
        return;
      }
      bridge.close();
      return;
    }

    if (e.target.getAttribute("role") === "tab") {
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        currentTabIdx = (currentTabIdx + 1) % tabButtons.length;
        tabButtons[currentTabIdx].focus();
        switchTab(TAB_NAMES[currentTabIdx]);
        e.preventDefault();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        currentTabIdx = (currentTabIdx - 1 + tabButtons.length) % tabButtons.length;
        tabButtons[currentTabIdx].focus();
        switchTab(TAB_NAMES[currentTabIdx]);
        e.preventDefault();
      }
    }
  });

  // P1.1: métricas por morador. Cota vem só do arquivo de cotas do clawd-on-desk (somente leitura); sem dado, o painel diz "sem dados".
  let metricsPeriod = "today";
  const btnPeriodToday = document.getElementById("metrics-period-today");
  const btnPeriodWeek = document.getElementById("metrics-period-week");
  function setMetricsPeriod(period) {
    metricsPeriod = period;
    btnPeriodToday.classList.toggle("active", period === "today");
    btnPeriodToday.setAttribute("aria-pressed", String(period === "today"));
    btnPeriodWeek.classList.toggle("active", period === "week");
    btnPeriodWeek.setAttribute("aria-pressed", String(period === "week"));
    render(currentState);
  }
  if (btnPeriodToday) btnPeriodToday.addEventListener("click", () => setMetricsPeriod("today"));
  if (btnPeriodWeek) btnPeriodWeek.addEventListener("click", () => setMetricsPeriod("week"));

  function metricsHtml(providerId, state) {
    const metrics = state.metrics || {};
    const quota = metrics.quota;
    const q = quota && quota.providers ? quota.providers[providerId] : null;
    let quotaPart;
    if (q && q.status === "ok") {
      const rings = q.buckets.map((b) => {
        const pct = Math.round(b.usedPercent);
        const label = `${escapeHtml(b.label)}: ${pct}% usado${b.expired ? " (janela reiniciada)" : ""}`;
        return `<div class="quota-ring${b.expired ? " expired" : ""}" role="img" aria-label="${label}" title="${label}" style="--used:${pct}"><span>${pct}%</span><em>${escapeHtml(b.label)}</em></div>`;
      }).join("");
      const mins = q.lastSeenAt ? Math.max(0, Math.round((Date.now() - q.lastSeenAt) / 60000)) : null;
      quotaPart = `<div class="quota-rings">${rings}</div>` + (mins !== null ? `<span class="metrics-note">Cota vista há ${mins} min</span>` : "");
    } else if (quota && quota.file !== "ok") {
      quotaPart = `<span class="metrics-note">Sem dados de cota: o arquivo de cotas do clawd-on-desk não está disponível.</span>`;
    } else {
      quotaPart = `<span class="metrics-note">Sem dados de cota para este morador.</span>`;
    }
    const usage = metrics.usage ? (metricsPeriod === "week" ? metrics.usage.week : metrics.usage.today) : null;
    const u = usage ? usage[providerId] : null;
    const usagePart = u
      ? `<span class="metrics-usage"><strong>${metricsPeriod === "week" ? "7 dias" : "Hoje"}:</strong> ${u.sessions} sessões · ${u.interactions} interações</span>`
      : "";
    return `<div class="resident-metrics">${quotaPart}${usagePart}</div>`;
  }

  // Render state
  function render(state) {
    if (!state) return;
    currentState = state;
    renderHistory(state.history);
    renderDailyBoard(state);

    // Scale
    bodyEl.setAttribute("data-scale", String(state.scale || 1));
    scaleRadios.forEach(r => {
      r.checked = Math.abs(parseFloat(r.value) - (state.scale || 1)) < 0.01;
    });

    // Prefs
    // Set reduced motion preference
  const prefs = state.prefs || {};
  if (bodyEl) {
    bodyEl.setAttribute("data-reduced-motion", String(Boolean(prefs.reducedMotion)));
  }
    if (prefAlwaysOnTop) prefAlwaysOnTop.checked = Boolean(prefs.alwaysOnTop);
    if (prefFullscreenAutoHide) prefFullscreenAutoHide.checked = Boolean(prefs.fullscreenAutoHide);
    if (prefReducedMotion) prefReducedMotion.checked = Boolean(prefs.reducedMotion);
    if (prefClickThrough) prefClickThrough.checked = Boolean(prefs.clickThrough);
    if (prefCardsEnabled) prefCardsEnabled.checked = prefs.cardsEnabled !== false;
    if (prefQuestionCardStyle) {
      prefQuestionCardStyle.value = prefs.questionCardStyle || "placa";
      prefQuestionCardStyle.disabled = prefs.cardsEnabled === false;
    }
    if (prefOpenAtLogin) prefOpenAtLogin.checked = Boolean(prefs.openAtLogin);
    if (prefLumenBridge) prefLumenBridge.checked = prefs.lumenBridge === true;
    if (prefUpdateNotice) prefUpdateNotice.checked = prefs.updateNotice === true;
    if (updateBanner) {
      const notice = state && state.updateNotice;
      updateBanner.hidden = !notice;
      if (notice && updateText) updateText.textContent = "Versão " + notice.version + " disponível.";
    }

    // Tema (P2.1): o cartão só aparece quando há mais de um tema instalado
    const residentBox = document.getElementById("resident-options");
    if (residentBox && state.residentOptions?.length) {
      if (!residentBox.childElementCount) {
        for (const [provider, label] of [["claude", "Claude"], ["codex", "Codex"], ["antigravity", "Antigravity"]]) {
          const row = document.createElement("label");
          row.className = "toggle-row";
          const select = document.createElement("select");
          select.dataset.provider = provider;
          select.add(new Option("Padrão", ""));
          for (const option of state.residentOptions) select.add(new Option(option.label, option.id));
          select.addEventListener("change", async () => {
            const next = await bridge.updatePref("resident", { provider, character: select.value });
            if (next) render(next);
          });
          row.append(label, select);
          residentBox.append(row);
        }
      }
      for (const select of residentBox.querySelectorAll("select")) {
        select.value = prefs.residents?.[select.dataset.provider] || "";
      }
    }

    const themeCard = document.getElementById("theme-card");
    const themeBox = document.getElementById("theme-options");
    const themes = Array.isArray(state.themes) ? state.themes : [];
    if (themeCard && themeBox) {
      themeCard.hidden = themes.length < 2;
      themeBox.innerHTML = themes.map((t) => `<label><input type="radio" name="theme" value="${escapeHtml(t.id)}"${t.id === (prefs.theme || "cozy-cottage-v2") ? " checked" : ""}> ${escapeHtml(t.name)}</label>`).join("");
      themeBox.querySelectorAll('input[name="theme"]').forEach((el) => {
        el.addEventListener("change", () => bridge.updatePref("theme", el.value).then((s) => { if (s) render(s); }));
      });
    }

    // Jardim e luz (P1.4)
    const garden = prefs.garden || {};
    document.querySelectorAll("[data-garden]").forEach((el) => { el.checked = garden[el.dataset.garden] === true; });
    document.querySelectorAll('input[name="light-mode"]').forEach((el) => { el.checked = el.value === (prefs.lightMode || "auto"); });

    // Global pill status
    const residents = Array.isArray(state.residents) ? state.residents : [];
    let anyBusy = residents.some(r => r.state === "busy" || r.state === "needs_approval");
    let globalStateKey = anyBusy ? "busy" : "idle";
    globalStatusPill.className = `pill ${globalStateKey}`;
    globalStatusPill.textContent = stateLabelsPTBR[globalStateKey] || "Ocioso";

  const claudeSourcesList = document.getElementById("claude-sources-list");
  const claudeSourceDirInput = document.getElementById("claude-source-dir");
  const claudeSourceLabelInput = document.getElementById("claude-source-label");
  const btnPickClaudeDir = document.getElementById("btn-pick-claude-dir");
  const btnAddClaudeSource = document.getElementById("btn-add-claude-source");
  const claudeSourcePreview = document.getElementById("claude-source-preview");
  const codexSourcesList = document.getElementById("codex-sources-list");
  const codexSourceDirInput = document.getElementById("codex-source-dir");
  const codexSourceLabelInput = document.getElementById("codex-source-label");
  const btnPickCodexDir = document.getElementById("btn-pick-codex-dir");
  const btnAddCodexSource = document.getElementById("btn-add-codex-source");
  const codexSourcePreview = document.getElementById("codex-source-preview");
  const antigravitySourcesList = document.getElementById("antigravity-sources-list");
  const antigravitySourceDirInput = document.getElementById("antigravity-source-dir");
  const antigravitySourceLabelInput = document.getElementById("antigravity-source-label");
  const btnPickAntigravityDir = document.getElementById("btn-pick-antigravity-dir");
  const btnAddAntigravitySource = document.getElementById("btn-add-antigravity-source");
  const antigravitySourcePreview = document.getElementById("antigravity-source-preview");
  const hookConfirmPreview = document.getElementById("hook-confirm-preview");

  const DELIVERY_LABELS_PTBR = {
    receiving: "Recebendo",
    "no-events": "Sem eventos",
    "needs-review": "Aguardando revisão (/hooks)",
    "hooks-disabled": "Desabilitado no config.toml",
    outdated: "Desatualizado",
    detected: "Detectado",
    "invalid-json": "JSON inválido"
  };

  // Residents list
    if (residentsGrid) {
      residentsGrid.innerHTML = "";
      residents.forEach(r => {
        const card = document.createElement("div");
        card.className = "resident-card";
        const stKey = r.state || "idle";
        const stLabel = stateLabelsPTBR[stKey] || stKey;
        const sessions = Array.isArray(r.sessions) ? r.sessions : [];
        const totalCount = Number.isFinite(r.totalSessionCount) ? r.totalSessionCount : sessions.length;
        const activeCount = Number.isFinite(r.activeSessionCount) ? r.activeSessionCount : 0;
        const countLabel = totalCount > 0 ? `${activeCount} ativa(s) · ${totalCount} sessão(ões)` : "Nenhuma sessão";

        const sessionsHtml = sessions.length > 0
          ? `<div class="resident-sessions-list">${sessions.map(s => {
              const sOrigin = s.sourceLabel || "Padrão";
              const sState = stateLabelsPTBR[s.state] || s.state;
              const focusBtn = sessions.length > 1
                ? `<button class="action-btn" data-focus-provider="${escapeHtml(r.id)}" data-focus-session="${escapeHtml(s.sessionKey)}">Focar</button>`
                : "";
              return `<div class="resident-session-row"><span><strong>${escapeHtml(sOrigin)}</strong> · ${escapeHtml(s.project || "Nenhum")} · ${escapeHtml(sState)}</span>${focusBtn}</div>`;
            }).join("")}</div>`
          : "";

        card.innerHTML = `
          <div class="resident-header">
            <h3>${escapeHtml(r.name)}</h3>
            <span class="pill ${escapeHtml(stKey)}">${escapeHtml(stLabel)}</span>
          </div>
          <div class="resident-details">
            <span><strong>Projeto:</strong> ${escapeHtml(r.project || "Nenhum")}</span>
            <span><strong>Superfície:</strong> ${escapeHtml(r.surface || "Padrão")}</span>
            <span><strong>Sessões:</strong> ${escapeHtml(countLabel)}</span>
          </div>
          ${sessionsHtml}
          ${metricsHtml(r.id, state)}
          <div class="resident-actions">
            <button class="action-btn" data-focus-provider="${escapeHtml(r.id)}">${sessions.length > 1 ? "Escolher janela" : "Focar janela"}</button>
          </div>
        `;
        residentsGrid.appendChild(card);
      });

      // Bind focus buttons
      residentsGrid.querySelectorAll("button[data-focus-provider]").forEach(btn => {
        btn.addEventListener("click", () => {
          const provId = btn.getAttribute("data-focus-provider");
          const sessionKey = btn.getAttribute("data-focus-session");
          if (sessionKey) {
            bridge.focusProvider({ provider: provId, sessionKey });
          } else {
            bridge.focusProvider(provId);
          }
        });
      });
    }

    function renderProviderSourcesList(listEl, sources, unidentifiedCount, removeAttr, removeFn) {
      if (!listEl) return;
      listEl.innerHTML = "";
      (Array.isArray(sources) ? sources : []).forEach(src => {
        const item = document.createElement("div");
        item.className = "diagnostic-item";
        const statusText = DELIVERY_LABELS_PTBR[src.deliveryStatus] || "Sem eventos";
        const isHealthy = src.deliveryStatus === "receiving" || (src.hookStatus === "installed" && src.deliveryStatus === "no-events");
        const countText = src.totalSessionCount > 0 ? ` (${src.activeSessionCount}/${src.totalSessionCount})` : "";
        const removeBtn = !src.primary
          ? `<button type="button" class="action-btn" ${removeAttr}="${escapeHtml(src.id)}">Remover</button>`
          : "";
        item.innerHTML = `
          <span class="diagnostic-name">${escapeHtml(src.label)}${src.primary ? " (Principal)" : ""}${escapeHtml(countText)}</span>
          <span class="diagnostic-status ${isHealthy ? "detected" : ""}">${escapeHtml(statusText)}</span>
          ${removeBtn}
        `;
        listEl.appendChild(item);
      });
      if (unidentifiedCount > 0) {
        const warn = document.createElement("p");
        warn.className = "metrics-note";
        warn.textContent = "Eventos recebidos sem origem identificada não sobrescrevem sessões confirmadas.";
        listEl.appendChild(warn);
      }
      listEl.querySelectorAll(`button[${removeAttr}]`).forEach(btn => {
        btn.addEventListener("click", async () => {
          const sourceId = btn.getAttribute(removeAttr);
          if (!removeFn) return;
          const res = await removeFn({ sourceId, uninstallHooks: true });
          if (res && res.state) render(res.state);
        });
      });
    }

    const diagState = state.diagnostics || {};
    renderProviderSourcesList(
      claudeSourcesList,
      diagState.claudeSources,
      diagState.unidentifiedClaudeEvents,
      "data-remove-claude-source",
      bridge.removeClaudeSource
    );
    renderProviderSourcesList(
      codexSourcesList,
      diagState.codexSources,
      diagState.unidentifiedCodexEvents,
      "data-remove-codex-source",
      bridge.removeCodexSource
    );
    renderProviderSourcesList(
      antigravitySourcesList,
      diagState.antigravitySources,
      diagState.unidentifiedAntigravityEvents,
      "data-remove-antigravity-source",
      bridge.removeAntigravitySource
    );

    // Diagnostics (superfícies Windows)
    if (diagnosticsGrid) {
      diagnosticsGrid.innerHTML = "";
      const diag = state.diagnostics || {};
      const diagKeys = ["claudeHook", "claudeDesktop", "codexHook", "codexRollout", "antigravityHook", "antigravityExtension"];
      
      diagKeys.forEach(key => {
        const val = diag[key];
        const label = surfaceNamesPTBR[key] || key;
        let isDetected = false;
        let badgeText = "Não encontrado";
        let titleAttr = "";
        if (typeof val === "boolean") {
          isDetected = val;
          badgeText = val ? "Detectado" : "Não encontrado";
        } else if (val && typeof val === "object") {
          if (val.supported === false || val.enabled === false) {
            isDetected = false;
            badgeText = "Desabilitada (sem suporte)";
            if (typeof val.reason === "string" && val.reason) {
              titleAttr = ` title="${escapeHtml(val.reason)}"`;
            }
          } else {
            isDetected = Boolean(val.detected || val.installed);
            badgeText = isDetected ? (val.installed ? "Hooks instalados" : "Detectado") : "Não encontrado";
          }
        }

        const item = document.createElement("div");
        item.className = "diagnostic-item";
        item.innerHTML = `
          <span class="diagnostic-name">${escapeHtml(label)}</span>
          <span class="diagnostic-status ${isDetected ? "detected" : ""}"${titleAttr}>${escapeHtml(badgeText)}</span>
        `;
        diagnosticsGrid.appendChild(item);
      });

      // Superfícies do Antigravity: habilitada só com prova de entrega por origem; senão o motivo aparece.
      for (const agySurface of Object.values(diag.antigravitySurfaces || {})) {
        if (!agySurface || typeof agySurface !== "object") continue;
        const item = document.createElement("div");
        item.className = "diagnostic-item";
        const enabled = agySurface.enabled === true;
        const tip = enabled ? (agySurface.proof || "") : (agySurface.reason || "");
        const tipAttr = tip ? ` title="${escapeHtml(tip)}"` : "";
        const status = enabled
          ? (agySurface.installed ? "Hooks instalados" : (agySurface.detected ? "Detectado" : "Habilitada (sem eventos)"))
          : "Desabilitada (sem prova)";
        item.innerHTML = `
          <span class="diagnostic-name">${escapeHtml(agySurface.label || agySurface.surface || "Antigravity")}</span>
          <span class="diagnostic-status ${enabled && (agySurface.installed || agySurface.detected) ? "detected" : ""}"${tipAttr}>${escapeHtml(status)}</span>
        `;
        diagnosticsGrid.appendChild(item);
      }

      const codexIde = diag.codexSurfaces && diag.codexSurfaces.codexIde;
      if (codexIde) {
        const item = document.createElement("div");
        item.className = "diagnostic-item";
        const reasonAttr = codexIde.reason ? ` title="${escapeHtml(codexIde.reason)}"` : "";
        item.innerHTML = `
          <span class="diagnostic-name">${escapeHtml(codexIde.label || "Codex IDE")}</span>
          <span class="diagnostic-status"${reasonAttr}>Desabilitada (sem suporte)</span>
        `;
        diagnosticsGrid.appendChild(item);
      }
    }
  }

const HISTORY_PROVIDER_NAMES = { claude: "Claude Code", codex: "Codex" };
  const HISTORY_REASONS = {
    "sessao-invalida": "Esta sessão do Codex não tem um id válido para retomar.",
    "pasta-desconhecida": "A pasta da sessão é desconhecida.",
    "pasta-ausente": "A pasta do projeto não existe mais.",
    "transcricao-ausente": "O Claude não guardou a transcrição desta sessão.",
    "em-andamento": "A sessão ainda está em andamento.",
    "falha-ao-abrir": "Não foi possível abrir o terminal.",
    "desconhecida": "Sessão não encontrada no histórico."
  };

  function renderDailyBoard(state) {
    const board = document.getElementById("daily-board");
    if (!board) return;
    const residents = state.residents || [];
    const active = residents.filter(resident => resident.state === "busy");
    const attention = residents.filter(resident => ["waiting_input", "needs_approval"].includes(resident.state));
    const completed = state.completedToday || [];
    const names = rows => rows.map(row => row.name).join(", ");
    const items = [
      ["Trabalhando", names(active) || "Nenhum morador"],
      ["Aguardando você", attention.map(row => row.name + (row.state === "needs_approval" ? " (permissão)" : " (resposta)")).join(", ") || "Nada pendente"],
      ["Concluído hoje", completed.map(row =>
        (HISTORY_PROVIDER_NAMES[row.provider] || row.provider) + " · " + row.project
      ).join(" / ") || "Nenhuma conclusão registrada"],
    ];
    board.replaceChildren(...items.map(([label, value]) => {
      const line = document.createElement("p");
      const title = document.createElement("strong");
      title.textContent = label + ": ";
      line.className = "metrics-note";
      line.append(title, value);
      return line;
    }));
  }

  function renderHistory(rows) {
    if (!historyList) return;
    if (!rows || !rows.length) {
      historyList.innerHTML = '<p class="metrics-note">Nenhuma sessão registrada ainda. Elas aparecem aqui conforme você usa o Claude e o Codex com os conectores ligados.</p>';
      return;
    }
    historyList.innerHTML = rows.map((r, i) => {
      const when = new Date(r.lastEventAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
      const action = r.canResume
        ? `<button class="action-btn" data-resume="${i}">Retomar</button>`
        : `<span class="metrics-note">${escapeHtml(HISTORY_REASONS[r.reason] || "Indisponível.")}</span>`;
      return `<div class="history-row"><div><strong>${escapeHtml(r.project)}</strong><span class="metrics-note"> · ${escapeHtml(HISTORY_PROVIDER_NAMES[r.provider] || r.provider)} · ${escapeHtml(when)}</span></div>${action}</div>`;
    }).join("");
    historyList.querySelectorAll("button[data-resume]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const row = rows[Number(btn.getAttribute("data-resume"))];
        btn.disabled = true;
        const res = await bridge.resumeSession({ provider: row.provider, sessionId: row.sessionId, ...(row.sourceId ? { sourceId: row.sourceId } : {}) });
        if (!res || !res.ok) {
          btn.disabled = false;
          btn.insertAdjacentHTML("afterend", `<span class="metrics-note">${escapeHtml(HISTORY_REASONS[res && res.reason] || "Não foi possível retomar.")}</span>`);
        }
      });
    });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // Demo presets
  document.querySelectorAll(".demo-btn[data-preset]").forEach(btn => {
    btn.addEventListener("click", () => {
      const presetId = btn.getAttribute("data-preset");
      bridge.triggerDemoPreset(presetId).then(newState => {
        if (newState) render(newState);
      });
    });
  });

  if (btnStopDemo) {
    btnStopDemo.addEventListener("click", () => {
      bridge.stopDemo().then(newState => {
        if (newState) render(newState);
      });
    });
  }

  // Prefs changes
  scaleRadios.forEach(r => {
    r.addEventListener("change", () => {
      if (r.checked) {
        const val = parseFloat(r.value);
        bridge.updatePref("scale", val).then(newState => {
          if (newState) render(newState);
        });
      }
    });
  });

  prefQuestionCardStyle?.addEventListener("change", () => {
    bridge.updatePref("questionCardStyle", prefQuestionCardStyle.value).then((s) => { if (s) render(s); });
  });

  const prefMap = [
    [prefAlwaysOnTop, "alwaysOnTop"],
    [prefFullscreenAutoHide, "fullscreenAutoHide"],
    [prefReducedMotion, "reducedMotion"],
    [prefClickThrough, "clickThrough"],
    [prefCardsEnabled, "cardsEnabled"],
    [prefOpenAtLogin, "openAtLogin"],
    [prefLumenBridge, "lumenBridge"],
    [prefUpdateNotice, "updateNotice"]
  ];

  if (updateLink) {
    updateLink.addEventListener("click", (ev) => {
      ev.preventDefault();
      if (bridge.openRelease) bridge.openRelease();
    });
  }

  prefMap.forEach(([el, key]) => {
    if (el) {
      el.addEventListener("change", () => {
        bridge.updatePref(key, el.checked).then(newState => {
          if (newState) render(newState);
        });
      });
    }
  });

  document.querySelectorAll("[data-garden]").forEach((el) => {
    el.addEventListener("change", () => {
      const garden = { ...(currentState.prefs.garden || {}) };
      document.querySelectorAll("[data-garden]").forEach((o) => { garden[o.dataset.garden] = o.checked; });
      bridge.updatePref("garden", garden).then((s) => { if (s) render(s); });
    });
  });
  document.querySelectorAll('input[name="light-mode"]').forEach((el) => {
    el.addEventListener("change", () => bridge.updatePref("lightMode", el.value).then((s) => { if (s) render(s); }));
  });

  // Diagnostics & Hooks buttons
  if (btnRefreshDiag) {
    btnRefreshDiag.addEventListener("click", () => {
      bridge.refreshDiagnostics().then(newState => {
        if (newState) render(newState);
      });
    });
  }

  function bindProviderSourceForm({
    dirInput,
    labelInput,
    btnPick,
    btnAdd,
    previewEl,
    pickFn,
    addFn,
    confirmIdPrefix,
  }) {
    if (btnPick && pickFn) {
      btnPick.addEventListener("click", async () => {
        const picked = await pickFn();
        if (!picked || picked.canceled) return;
        if (dirInput) dirInput.value = picked.dir || "";
      });
    }

    if (btnAdd && addFn) {
      btnAdd.addEventListener("click", async () => {
        const dir = dirInput ? dirInput.value.trim() : "";
        const label = labelInput ? labelInput.value.trim() : "";
        const prevRes = await addFn({ dir, label, previewOnly: true });
        if (!prevRes || !prevRes.ok) {
          if (previewEl) {
            previewEl.hidden = false;
            previewEl.textContent = (prevRes && prevRes.message) || "Não foi possível validar essa pasta.";
          }
          return;
        }
        const p = prevRes.preview;
        if (previewEl && p) {
          previewEl.hidden = false;
          const eventsList = Array.isArray(p.eventsToWrite) ? p.eventsToWrite.join(", ") : "";
          const confirmId = `btn-confirm-add-${confirmIdPrefix}`;
          const cancelId = `btn-cancel-add-${confirmIdPrefix}`;
          previewEl.innerHTML = `
            <p><strong>Perfil:</strong> ${escapeHtml(p.label)}</p>
            <p><strong>Arquivo:</strong> <code>${escapeHtml(p.targetFile)}</code></p>
            <p><strong>Eventos:</strong> ${escapeHtml(eventsList || "Nenhum pendente")}</p>
            <div class="modal-actions">
              <button type="button" class="action-btn primary" id="${confirmId}">Confirmar e gravar ganchos</button>
              <button type="button" class="action-btn secondary" id="${cancelId}">Cancelar</button>
            </div>
          `;
          const btnConfirm = document.getElementById(confirmId);
          const btnCancel = document.getElementById(cancelId);
          if (btnCancel) {
            btnCancel.addEventListener("click", () => {
              previewEl.hidden = true;
              previewEl.innerHTML = "";
            });
          }
          if (btnConfirm) {
            btnConfirm.addEventListener("click", async () => {
              const added = await addFn({ dir, label, confirmInstall: true });
              if (added && added.ok) {
                previewEl.hidden = true;
                previewEl.innerHTML = "";
                if (dirInput) dirInput.value = "";
                if (labelInput) labelInput.value = "";
                if (added.state) render(added.state);
              } else {
                previewEl.textContent = (added && added.message) || "Falha ao adicionar perfil.";
              }
            });
          }
        }
      });
    }
  }

  bindProviderSourceForm({
    dirInput: claudeSourceDirInput,
    labelInput: claudeSourceLabelInput,
    btnPick: btnPickClaudeDir,
    btnAdd: btnAddClaudeSource,
    previewEl: claudeSourcePreview,
    pickFn: bridge.pickClaudeSourceDir,
    addFn: bridge.addClaudeSource,
    confirmIdPrefix: "claude",
  });

  bindProviderSourceForm({
    dirInput: codexSourceDirInput,
    labelInput: codexSourceLabelInput,
    btnPick: btnPickCodexDir,
    btnAdd: btnAddCodexSource,
    previewEl: codexSourcePreview,
    pickFn: bridge.pickCodexSourceDir,
    addFn: bridge.addCodexSource,
    confirmIdPrefix: "codex",
  });

  bindProviderSourceForm({
    dirInput: antigravitySourceDirInput,
    labelInput: antigravitySourceLabelInput,
    btnPick: btnPickAntigravityDir,
    btnAdd: btnAddAntigravitySource,
    previewEl: antigravitySourcePreview,
    pickFn: bridge.pickAntigravitySourceDir,
    addFn: bridge.addAntigravitySource,
    confirmIdPrefix: "antigravity",
  });

  if (btnRequestSync) {
    btnRequestSync.addEventListener("click", async () => {
      if (hookConfirmPreview) {
        const lines = [];
        const appendPreview = (prefix, items) => {
          for (const item of items) {
            const extra = item.featureState === "disabled"
              ? " [hooks=false no config.toml]"
              : (item.trustState === "needs-review" ? " [requer /hooks no Codex]" : "");
            lines.push(
              `<p><strong>${escapeHtml(prefix)} · ${escapeHtml(item.label)}:</strong> <code>${escapeHtml(item.targetFile)}</code> (${item.invalidJson ? "JSON inválido — será preservado" : `${item.eventsToWrite.length} evento(s) a gravar`}${escapeHtml(extra)})</p>`
            );
          }
        };
        try {
          if (bridge.previewClaudeSources) {
            const prevClaude = await bridge.previewClaudeSources();
            if (prevClaude && prevClaude.ok && Array.isArray(prevClaude.preview)) {
              appendPreview("Claude", prevClaude.preview);
            }
          }
          if (bridge.previewCodexSources) {
            const prevCodex = await bridge.previewCodexSources();
            if (prevCodex && prevCodex.ok && Array.isArray(prevCodex.preview)) {
              appendPreview("Codex", prevCodex.preview);
            }
          }
          if (bridge.previewAntigravitySources) {
            const prevAgy = await bridge.previewAntigravitySources();
            if (prevAgy && prevAgy.ok && Array.isArray(prevAgy.preview)) {
              appendPreview("Antigravity", prevAgy.preview);
            }
          }
          if (lines.length) hookConfirmPreview.innerHTML = lines.join("");
        } catch {}
      }
      modalOverlay.hidden = false;
      const yesBtn = document.getElementById("modal-confirm-yes") || modalYes;
      if (yesBtn) yesBtn.focus();
    });
  }

  if (modalCancel) {
    modalCancel.addEventListener("click", () => {
      modalOverlay.hidden = true;
      if (btnRequestSync) btnRequestSync.focus();
    });
  }

  if (modalYes) {
    modalYes.addEventListener("click", () => {
      modalOverlay.hidden = true;
      bridge.requestHookSync({ confirm: true }).then(res => {
        if (res && res.state) render(res.state);
        alert(res && res.message ? res.message : "Sincronização de ganchos concluída com sucesso.");
      }).catch(err => {
        alert("Erro ao sincronizar ganchos: " + (err.message || err));
      });
    });
  }

  if (btnUninstallHooks) {
    btnUninstallHooks.addEventListener("click", () => {
      if (confirm("Deseja realmente remover os ganchos de integração do Habitat? (os demais hooks são preservados e um backup .bak é criado)")) {
        bridge.uninstallHooks().then(res => {
          if (res && res.state) render(res.state);
          alert(res && res.message ? res.message : "Ganchos removidos com sucesso.");
        }).catch(err => {
          alert("Erro ao remover ganchos: " + (err.message || err));
        });
      }
    });
  }

  // Initial state load
  bridge.getState().then(st => {
    render(st);
  }).catch(err => {
    console.error("Failed to get initial state:", err);
  });

  // Listen to state updates from main process
  if (typeof bridge.onState === "function") {
    bridge.onState(newState => {
      render(newState);
    });
  }
})();
