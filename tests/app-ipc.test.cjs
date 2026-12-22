const assert = require("node:assert/strict");
const test = require("node:test");
const { registerAppIpc } = require("../src/main/app-ipc.cjs");
const { ShortcutRegistry } = require("../src/main/shortcut-registry.cjs");
const {
  DEFAULT_SETTINGS,
  normalizeSettings,
  publicSettings,
} = require("../src/main/services/settings-store.cjs");

function setup(t, { taken = [], saveError = null, notices = {}, capsuleMessage = "" } = {}) {
  t.mock.method(console, "log", () => {});
  const opened = [];
  let settings = { ...DEFAULT_SETTINGS };
  const saves = [];
  const registered = new Set();
  const globalShortcut = {
    register: (accelerator) => {
      if (taken.includes(accelerator)) return false;
      registered.add(accelerator);
      return true;
    },
    unregister: (accelerator) => registered.delete(accelerator),
    unregisterAll: () => registered.clear(),
  };
  const settingsStore = {
    notice: notices.settings || null,
    get: () => ({ ...settings }),
    getPublic: () => publicSettings(settings),
    update: async (patch) => {
      if (saveError) throw saveError;
      saves.push(patch);
      settings = normalizeSettings({ ...settings, ...patch });
      return { ...settings };
    },
  };
  const shortcuts = new ShortcutRegistry({
    app: {},
    globalShortcut,
    settingsStore,
    onDictation: () => {},
    onMeeting: () => {},
    onRepaste: () => {},
    disableEscape: () => {},
    syncEscape: () => {},
  });
  shortcuts.registerDictation();
  const handlers = new Map();
  registerAppIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: () => {} },
    appPaths: {},
    inspectRuntime: async () => ({}),
    revisionService: { inspect: async () => ({}) },
    settingsStore,
    historyStore: { notice: notices.history || null },
    usageStore: { summary: async () => ({ total: { words: 3 } }) },
    canManageLoginItem: false,
    windowManager: {
      currentUiState: { message: capsuleMessage },
      dismissCapsule: () => {},
      openDashboardPage: (page) => opened.push(page),
      setProfile: () => {},
      setRevisionMode: () => {},
      setRevisionEnabled: () => {},
    },
    shortcuts,
    logger: { info: async () => {} },
    getHotkeyTrigger: () => null,
    applyUiState: () => {},
    getActiveProfile: () => settings.profile,
    setActiveProfile: () => {},
  });
  return {
    handlers,
    opened,
    saves,
    active: () => [...registered].sort(),
    update: (patch) => handlers.get("settings:update")({}, patch),
  };
}

const DEFAULT_ACTIVE = [
  "CommandOrControl+Alt+R",
  "CommandOrControl+Alt+V",
  "CommandOrControl+Shift+Space",
];

test("atalho de reunião ocupado recusa tudo e volta os atalhos anteriores", async (t) => {
  const { update, saves, active } = setup(t, { taken: ["CommandOrControl+Alt+M"] });
  await assert.rejects(
    update({
      shortcut: "CommandOrControl+Alt+D",
      repasteShortcut: "CommandOrControl+Alt+B",
      meetingShortcut: "CommandOrControl+Alt+M",
      profile: "fast",
    }),
    { message: "Ctrl+Alt+M já está em uso." },
  );
  assert.deepEqual(saves, []);
  assert.deepEqual(active(), DEFAULT_ACTIVE);
});

test("falha ao salvar também desfaz a troca de atalhos", async (t) => {
  const { update, active } = setup(t, { saveError: new Error("disco cheio") });
  await assert.rejects(
    update({ shortcut: "CommandOrControl+Alt+D", meetingShortcut: "CommandOrControl+Alt+G" }),
    /disco cheio/,
  );
  assert.deepEqual(active(), DEFAULT_ACTIVE);
});

test("troca os três atalhos e salva uma vez", async (t) => {
  const { update, saves, active } = setup(t);
  const result = await update({
    shortcut: "CommandOrControl+Alt+D",
    repasteShortcut: "off",
    meetingShortcut: "CommandOrControl+Alt+G",
  });
  assert.equal(saves.length, 1);
  assert.equal(result.meetingShortcutDisplay, "Ctrl+Alt+G");
  assert.deepEqual(active(), ["CommandOrControl+Alt+D", "CommandOrControl+Alt+G"]);
});

test("runtime:inspect traz os avisos de recuperação, vazio no caso normal", async (t) => {
  const normal = setup(t);
  assert.deepEqual((await normal.handlers.get("runtime:inspect")()).notices, []);
  const recovered = setup(t, { notices: { settings: "a", history: "b" } });
  assert.deepEqual((await recovered.handlers.get("runtime:inspect")()).notices, ["a", "b"]);
});

test("expõe o resumo de uso e não oferece mais o reset", async (t) => {
  const { handlers } = setup(t);
  assert.deepEqual(await handlers.get("usage:summary")(), { total: { words: 3 } });
  assert.equal(handlers.has("settings:reset"), false);
});

test("clicar num erro da cápsula abre a página que resolve", async (t) => {
  for (const [capsuleMessage, page] of [
    ["Não foi possível acessar o microfone: ocupado", "home"],
    ["Baixe um modelo de voz", "models"],
    ["O modelo Parakeet v3 ainda não foi baixado.", "models"],
    ["A transcrição da reunião falhou", "meetings"],
  ]) {
    const { handlers, opened } = setup(t, { capsuleMessage });
    handlers.get("capsule:action")({}, "open");
    assert.deepEqual(opened, [page], capsuleMessage);
  }
});
