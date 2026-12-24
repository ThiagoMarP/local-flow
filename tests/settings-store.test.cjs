const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { mkdir, mkdtemp, readFile, readdir, rm, writeFile } = fs;
const {
  DEFAULT_SETTINGS,
  SettingsStore,
  normalizeSettings,
} = require("../src/main/services/settings-store.cjs");
const { MODEL_CATALOG } = require("../src/main/services/model-installer.cjs");

test("normaliza configurações fora do schema", () => {
  const settings = normalizeSettings({
    profile: "invalid",
    vocabulary: ["  Ollama  ", "Ollama", "", 42],
    maxRecordingSeconds: 9999,
    autoPaste: "yes",
    revisionMode: "invalid",
    revisionModel: "../../bad model",
    revisionTimeoutMs: 999999,
    writingProfile: "invalid",
    replacements: [
      { from: "  zap ", to: "WhatsApp" },
      { from: "ZAP", to: "duplicado" },
    ],
    snippets: [
      { trigger: "assinatura", expansion: "Atenciosamente,\nMarcos" },
    ],
  });
  assert.equal(settings.profile, "parakeet");
  assert.deepEqual(settings.vocabulary, ["Ollama", "42"]);
  assert.equal(settings.maxRecordingSeconds, 600);
  assert.equal(settings.autoPaste, true);
  assert.equal(settings.revisionMode, "literal");
  assert.equal(settings.revisionModel, "qwen2.5:3b");
  assert.equal(settings.revisionTimeoutMs, 60000);
  assert.equal(settings.writingProfile, "neutral");
  assert.deepEqual(settings.replacements, [
    { from: "zap", to: "WhatsApp" },
  ]);
  assert.equal(settings.snippets.length, 1);
});

test("persiste atualização parcial", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "lf-settings-"));
  const filePath = path.join(directory, "settings.json");
  const store = new SettingsStore({ filePath });
  await store.load();
  await store.update({ profile: "fast", autoPaste: false });

  const next = new SettingsStore({ filePath });
  await next.load();
  assert.equal(next.get().profile, "fast");
  assert.equal(next.get().autoPaste, false);
  assert.equal(next.get().restoreClipboard, false);
  assert.equal(next.get().revisionMode, "literal");
  assert.equal(next.get().writingProfile, "neutral");
});

// O Parakeet agora devolve horário por palavra, que a reunião precisa para
// intercalar as falas; por isso passou a valer também nas reuniões.
test("aceita Parakeet no ditado e nas reuniões", () => {
  const settings = normalizeSettings({ profile: "parakeet", meetingProfile: "parakeet" });
  assert.equal(settings.profile, "parakeet");
  assert.equal(settings.meetingProfile, "parakeet");
  assert.equal(normalizeSettings({ meetingProfile: "outro" }).meetingProfile, DEFAULT_SETTINGS.meetingProfile);
});

// Um padrão diferente nas reuniões pediria um segundo download para gravar.
test("quem instala começa com um modelo só, no ditado e nas reuniões", () => {
  assert.equal(DEFAULT_SETTINGS.profile, "parakeet");
  assert.equal(DEFAULT_SETTINGS.meetingProfile, DEFAULT_SETTINGS.profile);
  assert.equal(Object.keys(MODEL_CATALOG)[0], DEFAULT_SETTINGS.profile, "é o primeiro da lista");
});

// O padrão mudou do Medium para o Parakeet em 23/12/2026.
test("quem já usava outro modelo continua nele", async () => {
  const { filePath } = await settingsFile({ version: 9, profile: "standard", meetingProfile: "fast" });
  const settings = await new SettingsStore({ filePath }).load();
  assert.equal(settings.profile, "standard");
  assert.equal(settings.meetingProfile, "fast");
});

test("aceita o modo experimental sem alterar o padrão literal", () => {
  assert.equal(normalizeSettings({ revisionMode: "light" }).revisionMode, "light");
  assert.equal(normalizeSettings({ revisionMode: "fast" }).revisionMode, "fast");
  assert.equal(DEFAULT_SETTINGS.revisionMode, "literal");
});

test("recupera JSON inválido e cria backup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "lf-settings-"));
  const filePath = path.join(directory, "settings.json");
  await writeFile(filePath, "{invalid", "utf8");
  const store = new SettingsStore({ filePath });
  const value = await store.load();
  assert.deepEqual(value, DEFAULT_SETTINGS);
  const saved = JSON.parse(await readFile(filePath, "utf8"));
  assert.equal(saved.version, 10);
});

test("migra configurações da versão anterior", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "lf-settings-"));
  const filePath = path.join(directory, "settings.json");
  await writeFile(
    filePath,
    JSON.stringify({ version: 1, profile: "fast" }),
    "utf8",
  );
  const store = new SettingsStore({ filePath });
  await store.load();
  const saved = JSON.parse(await readFile(filePath, "utf8"));
  assert.equal(saved.version, 10);
  assert.equal(saved.profile, "fast");
  assert.equal(saved.revisionMode, "literal");
  assert.equal(saved.writingProfile, "neutral");
});

// O atalho global de colar a última pode brigar com outro app (Colar Especial
// do Word, Extract Variable da JetBrains), então dá para trocar ou desligar.
test("atalho de colar a última aceita só a lista conhecida ou desativado", () => {
  assert.equal(DEFAULT_SETTINGS.repasteShortcut, "CommandOrControl+Alt+V");
  assert.equal(normalizeSettings({}).repasteShortcut, "CommandOrControl+Alt+V");
  assert.equal(
    normalizeSettings({ repasteShortcut: "CommandOrControl+Alt+B" }).repasteShortcut,
    "CommandOrControl+Alt+B",
  );
  assert.equal(normalizeSettings({ repasteShortcut: "off" }).repasteShortcut, "off");
  assert.equal(
    normalizeSettings({ repasteShortcut: "Alt+F4" }).repasteShortcut,
    "CommandOrControl+Alt+V",
  );
});

test("expõe as opções e o rótulo do atalho de colar a última", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "lf-settings-"));
  const store = new SettingsStore({ filePath: path.join(directory, "settings.json") });
  await store.load();
  await store.update({ repasteShortcut: "off" });
  const settings = store.getPublic();
  assert.equal(settings.repasteShortcutDisplay, "Desativado");
  assert.deepEqual(
    settings.allowedRepasteShortcuts.map((item) => item.label),
    ["Ctrl+Alt+V", "Ctrl+Alt+B", "Ctrl+Alt+Shift+V", "Desativado"],
  );
});

// Switch da Revisão local: desligado cola o texto como foi transcrito, sem IA,
// e o modo escolhido fica guardado para quando religar.
test("revisão local vem ligada e só aceita booleano", () => {
  assert.equal(DEFAULT_SETTINGS.revisionEnabled, true);
  assert.equal(normalizeSettings({}).revisionEnabled, true);
  assert.equal(normalizeSettings({ revisionEnabled: false }).revisionEnabled, false);
  assert.equal(normalizeSettings({ revisionEnabled: "não" }).revisionEnabled, true);
  const off = normalizeSettings({ revisionEnabled: false, revisionMode: "prompt" });
  assert.equal(off.revisionMode, "prompt");
});

async function settingsFile(content) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "lf-settings-"));
  const filePath = path.join(directory, "settings.json");
  if (content !== undefined) {
    await writeFile(filePath, typeof content === "string" ? content : JSON.stringify(content));
  }
  return { directory, filePath };
}

test("arquivo danificado gera aviso e a cópia guarda o conteúdo", async () => {
  const { directory, filePath } = await settingsFile("{invalid");
  const store = new SettingsStore({ filePath });
  await store.load();
  const copy = (await readdir(directory)).find((name) => name.includes(".invalid-"));
  assert.equal(await readFile(path.join(directory, copy), "utf8"), "{invalid");
  assert.match(store.notice, /voltaram ao padrão/);
  assert.ok(store.notice.includes(copy));
});

test("abertura normal não gera aviso", async () => {
  const { filePath } = await settingsFile();
  const store = new SettingsStore({ filePath });
  await store.load();
  assert.equal(store.notice, null);
  await store.load();
  assert.equal(store.notice, null);
});

// O antivírus segura o arquivo por um instante logo depois de gravado.
test("bloqueio passageiro na leitura não perde as configurações", async (t) => {
  const { directory, filePath } = await settingsFile({ version: 9, profile: "fast" });
  const original = fs.readFile;
  let failures = 2;
  t.mock.method(fs, "readFile", (...args) => {
    if (failures > 0) {
      failures -= 1;
      return Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" }));
    }
    return original(...args);
  });
  const store = new SettingsStore({ filePath });
  assert.equal((await store.load()).profile, "fast");
  assert.equal(store.notice, null);
  assert.deepEqual(await readdir(directory), ["settings.json"]);
});

test("arquivo ilegível abre no padrão, avisa e nunca é sobrescrito", async () => {
  const { directory, filePath } = await settingsFile();
  await mkdir(filePath); // A directory in its place cannot be read as a file.
  const store = new SettingsStore({ filePath });
  assert.deepEqual(await store.load(), DEFAULT_SETTINGS);
  assert.equal(store.unreadable, true);
  assert.match(store.notice, /Nada foi apagado/);
  await assert.rejects(store.update({ profile: "fast" }), /nada foi salvo/);
  assert.equal(store.get().profile, "parakeet");
  assert.deepEqual(await readdir(directory), ["settings.json"]);

  await rm(filePath, { recursive: true });
  await writeFile(filePath, JSON.stringify({ version: 9, profile: "fast" }));
  const reopened = new SettingsStore({ filePath });
  assert.equal((await reopened.load()).profile, "fast");
});

test("migração que não consegue gravar mantém os valores do usuário", async (t) => {
  const { directory, filePath } = await settingsFile({ version: 8, profile: "fast" });
  t.mock.method(fs, "rename", async () => {
    throw Object.assign(new Error("cheio"), { code: "ENOSPC" });
  });
  const store = new SettingsStore({ filePath });
  assert.equal((await store.load()).profile, "fast");
  assert.equal(JSON.parse(await readFile(filePath, "utf8")).profile, "fast");
  assert.deepEqual(await readdir(directory), ["settings.json"]);
});

test("salvamentos simultâneos somam as mudanças", async () => {
  const { directory, filePath } = await settingsFile();
  const store = new SettingsStore({ filePath });
  await store.load();
  await Promise.all([
    store.update({ profile: "fast" }),
    store.update({ revisionEnabled: false }),
    store.update({ soundCues: false }),
  ]);
  const saved = JSON.parse(await readFile(filePath, "utf8"));
  assert.equal(saved.profile, "fast");
  assert.equal(saved.revisionEnabled, false);
  assert.equal(saved.soundCues, false);
  assert.deepEqual(await readdir(directory), ["settings.json"]);
});

test("um salvamento que falha não muda a memória nem trava o próximo", async (t) => {
  const { filePath } = await settingsFile();
  const store = new SettingsStore({ filePath });
  await store.load();
  const mock = t.mock.method(fs, "rename", async () => {
    throw Object.assign(new Error("cheio"), { code: "ENOSPC" });
  });
  await assert.rejects(store.update({ profile: "fast" }), { code: "ENOSPC" });
  assert.equal(store.get().profile, "parakeet");
  mock.mock.restore();
  assert.equal((await store.update({ autoPaste: false })).autoPaste, false);
});

test("quem já iniciava com o Windows continua iniciando oculto", async () => {
  const cases = [
    [{ version: 8, launchAtLogin: true, startMinimized: false }, true],
    [{ version: 8, launchAtLogin: false, startMinimized: false }, false],
    [{ version: 9, launchAtLogin: true, startMinimized: false }, false],
  ];
  for (const [stored, expected] of cases) {
    const { filePath } = await settingsFile(stored);
    const store = new SettingsStore({ filePath });
    assert.equal((await store.load()).startMinimized, expected);
  }
});

test("o modelo de resumo que era o padrão antigo vira automático", async () => {
  const cases = [
    [{ version: 9, meetingSummaryModel: "qwen2.5:3b" }, "auto"],
    [{ version: 9, meetingSummaryModel: "qwen3.5:4b" }, "qwen3.5:4b"],
    [{ version: 10, meetingSummaryModel: "qwen2.5:3b" }, "qwen2.5:3b"],
    [{ version: 9 }, "auto"],
  ];
  for (const [stored, expected] of cases) {
    const { filePath } = await settingsFile(stored);
    assert.equal((await new SettingsStore({ filePath }).load()).meetingSummaryModel, expected);
  }
});
