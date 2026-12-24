const { PersonalizationService } = require("./services/personalization-service.cjs");
const { normalizeSettings } = require("./services/settings-store.cjs");

// The page that explains, or solves, the error the capsule was showing.
function pageForError(message) {
  if (/reunião/i.test(message)) return "meetings";
  if (/modelo de voz|ainda não foi baixado/i.test(message)) return "models";
  return "home";
}

// IPC for the dashboard that is not dictation or meetings: runtime status,
// history, settings, clipboard and window visibility.
function registerAppIpc({
  ipcMain,
  app,
  clipboard,
  projectRoot,
  appPaths,
  inspectRuntime,
  revisionService,
  settingsStore,
  historyStore,
  usageStore,
  loginItemService,
  canManageLoginItem,
  windowManager,
  shortcuts,
  logger,
  getHotkeyTrigger,
  applyUiState,
  getActiveProfile,
  setActiveProfile,
  onSettingsChange = () => {},
}) {
  ipcMain.handle("runtime:inspect", async () => {
    const [runtime, revision] = await Promise.all([
      inspectRuntime(projectRoot, {
        whisperCli: appPaths.whisperCli,
        parakeetCli: appPaths.parakeetCli,
        modelsDir: appPaths.modelsDir,
      }),
      revisionService.inspect(),
    ]);
    return {
      ...runtime,
      revision,
      shortcut: shortcuts.status(),
      hotkey: {
        enabled: settingsStore.get().nativeHotkey,
        ready: Boolean(getHotkeyTrigger()?.listener.ready),
        display: "Ctrl + Win",
      },
      settings: settingsStore.getPublic(),
      loginItem: canManageLoginItem ? loginItemService.get() : null,
      // What had to be recovered, in sentences ready to show. Usually empty.
      notices: [settingsStore.notice, historyStore?.notice].filter(Boolean),
    };
  });

  ipcMain.handle("clipboard:write", (_event, text) => {
    clipboard.writeText(String(text));
    return true;
  });

  ipcMain.handle("history:getLast", () =>
    historyStore ? historyStore.last() : null,
  );
  ipcMain.handle("history:list", () =>
    historyStore ? historyStore.list() : [],
  );
  ipcMain.handle("history:saveCorrection", (_event, id, text) =>
    historyStore
      ? historyStore.saveCorrection(String(id), text)
      : Promise.reject(new Error("Histórico indisponível.")),
  );
  ipcMain.handle("history:remove", (_event, id) =>
    historyStore ? historyStore.remove(String(id)) : [],
  );
  ipcMain.handle("history:clear", () =>
    historyStore ? historyStore.clear() : false,
  );

  ipcMain.handle("usage:summary", () => usageStore.summary());

  ipcMain.handle("settings:get", () => settingsStore.getPublic());
  // In the order they are applied. Each update() puts the previous shortcut
  // back by itself when the new one is taken.
  const shortcutSettings = [
    {
      key: "shortcut",
      update: (value) => shortcuts.update(value),
      format: (value) => shortcuts.format(value),
    },
    {
      key: "repasteShortcut",
      update: (value) => shortcuts.updateRepaste(value),
      format: (value) => shortcuts.formatRepaste(value),
    },
    {
      key: "meetingShortcut",
      update: (value) => shortcuts.updateMeeting(value),
      format: (value) => shortcuts.formatMeeting(value),
    },
  ];

  ipcMain.handle("settings:update", async (_event, patch) => {
    const previous = settingsStore.get();
    const desired = normalizeSettings({ ...previous, ...patch });
    // All or nothing: a shortcut that cannot be registered, or a save that
    // fails, undoes the shortcuts already changed.
    const changed = [];
    let next;
    try {
      for (const item of shortcutSettings) {
        if (desired[item.key] === previous[item.key]) continue;
        if (!item.update(desired[item.key])) {
          throw new Error(`${item.format(desired[item.key])} já está em uso.`);
        }
        changed.push(item);
      }
      next = await settingsStore.update(patch || {});
    } catch (error) {
      for (const item of changed.reverse()) item.update(previous[item.key]);
      throw error;
    }

    setActiveProfile(next.profile);
    onSettingsChange(next);
    if (next.launchAtLogin !== previous.launchAtLogin && canManageLoginItem) {
      loginItemService.apply(next.launchAtLogin);
    }
    windowManager.setProfile(getActiveProfile());
    windowManager.setRevisionMode(next.revisionMode);
    windowManager.setRevisionEnabled(next.revisionEnabled);
    applyUiState({
      ...windowManager.currentUiState,
      profile: getActiveProfile(),
    });
    await logger.info("settings_updated", {
      changedKeys: Object.keys(patch || {}),
    });
    return settingsStore.getPublic();
  });

  // Settings "Testar as regras": same service a dictation uses.
  const personalization = new PersonalizationService();
  ipcMain.handle("personalization:preview", (_event, payload) =>
    personalization.preview({
      text: payload?.text,
      replacements: payload?.replacements,
      snippets: payload?.snippets,
    }),
  );

  ipcMain.handle("selftest:report", (_event, result) => {
    if (process.env.LOCAL_FLOW_MIC_SELF_TEST !== "1") {
      throw new Error("O autoteste do microfone não está habilitado.");
    }
    console.log(`LOCAL_FLOW_MIC_OK=${JSON.stringify(result)}`);
    setTimeout(() => app.quit(), 100);
    return true;
  });

  ipcMain.handle("ui:get-state", () => windowManager.currentUiState);
  ipcMain.handle("capsule:action", (_event, action) => {
    const message = windowManager.currentUiState.message;
    windowManager.dismissCapsule();
    if (action === "open") windowManager.openDashboardPage(pageForError(message));
    logger.info("capsule_dismissed", {
      action: ["discard", "open"].includes(action) ? action : "confirm",
    });
    return true;
  });
  ipcMain.on("capsule:hover", (_event, hovering) => {
    windowManager.setCapsuleHover(hovering === true);
  });
  ipcMain.handle("app:show-dashboard", () => {
    windowManager.showDashboard();
    return true;
  });
  ipcMain.handle("app:hide-dashboard", () => {
    windowManager.hideDashboard();
    return true;
  });
}

module.exports = { registerAppIpc };
