import assert from "node:assert/strict";
import test from "node:test";
import { byId, deferred, installFakeDom, settle } from "./fake-dom.mjs";
import { createSettingsController } from "../src/renderer/settings-controller.js";

const item = (value, label = value) => ({ value, label });
const SETTINGS = {
  profile: "standard",
  vocabulary: ["Supabase"],
  microphoneId: "usb-1",
  shortcut: "A",
  allowedShortcuts: [item("A", "Ctrl+Shift+Espaço"), item("B", "Ctrl+Alt+D")],
  meetingShortcut: "M",
  allowedMeetingShortcuts: [item("M", "Ctrl+Alt+R"), item("N", "Ctrl+Alt+G")],
  repasteShortcut: "off",
  allowedRepasteShortcuts: [item("off", "Desligado"), item("P", "Ctrl+Alt+V")],
  meetingCaptureMode: "both",
  allowedMeetingCaptureModes: [item("both")],
  meetingProfile: "standard",
  meetingSummaryModel: "qwen2.5:3b",
  maxRecordingSeconds: 600,
  revisionEnabled: true,
  revisionMode: "clean",
  allowedRevisionModes: [item("literal"), item("fast"), item("clean")],
  revisionModel: "qwen2.5:3b",
  writingProfile: "neutral",
  allowedWritingProfiles: [item("neutral")],
  replacements: [{ from: "zap", to: "WhatsApp" }],
  snippets: [],
  autoPaste: true,
  restoreClipboard: false,
};
const PROFILES = [["fast", "Rápido"], ["standard", "Padrão"], ["parakeet", "Parakeet"]];
const MIC = { kind: "audioinput", deviceId: "usb-1", label: "Microfone USB" };
const OFFLINE = { available: false, models: [] };
const ONLINE = { available: true, models: ["qwen2.5:3b", "llama3:latest"] };

async function setup(t, { settings = {}, devices = [MIC], revision = ONLINE, profiles } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dom = installFakeDom();
  const { document, field, mediaDevices } = dom;
  let connected = devices;
  mediaDevices.enumerateDevices = async () => connected;
  const make = (tag, id) => {
    const node = document.createElement(tag);
    if (id) node.id = id;
    document.body.append(node);
    return node;
  };
  const elements = {};
  for (const name of [
    "shortcutSelect", "meetingShortcutSelect", "repasteShortcutSelect", "meetingCaptureModeSelect",
    "meetingSummaryModelSelect", "microphoneSelect", "revisionModeSelect", "revisionModelSelect",
    "writingProfileSelect",
  ]) elements[name] = field(name);
  elements.profileSelect = field("profileSelect", PROFILES);
  elements.meetingProfileSelect = field("meetingProfileSelect", PROFILES);
  elements.maxDurationSelect = field("maxDurationSelect", [["600", "10 minutos"]]);
  for (const name of [
    "vocabularyInput", "revisionEnabledInput", "ruleTestInput", "autoPasteInput", "restoreClipboardInput",
    "soundCuesInput", "callPromptInput", "launchAtLoginInput", "startMinimizedInput",
  ]) elements[name] = make("input", name);
  for (const name of [
    "replacementRulesTable", "snippetRulesTable", "ruleTestOutput", "settingsSaveStatus", "ollamaStatus",
    "revisionModeHint",
  ]) {
    elements[name] = make("div", name);
  }
  elements.ollamaStatus.append(document.createElement("span"), document.createElement("span"));

  const stored = { ...SETTINGS, ...settings };
  const patches = [];
  const saved = [];
  const api = {
    fail: null,
    gate: null,
    ollama: revision,
    checks: 0,
  };
  window.localFlow = {
    async updateSettings(patch) {
      patches.push(patch);
      await api.gate?.promise;
      const error = api.fail?.(patch);
      if (error) throw new Error(`Error invoking remote method 'settings:update': Error: ${error}`);
      Object.assign(stored, patch);
      return { ...stored };
    },
    async getSetupStatus() {
      api.checks += 1;
      return { ollama: api.ollama };
    },
  };
  const said = [];
  const controller = createSettingsController({
    ...elements,
    onSettingsSaved: (value) => saved.push(value),
    onAnnounce: (text) => said.push(text),
  });
  if (profiles) controller.applyProfileAvailability(profiles);
  await controller.initialize({ ...stored }, revision);
  const change = (node, value) => {
    if (value !== undefined) node.value = value;
    node.dispatchEvent(new dom.Event("change", { bubbles: true }));
  };
  const type = (node, value) => {
    node.value = value;
    node.dispatchEvent(new dom.Event("input", { bubbles: true }));
  };
  const flush = async () => {
    t.mock.timers.tick(400);
    await settle();
  };
  return {
    ...dom, ...elements, api, change, controller, flush, patches, said, saved, stored, type,
    plug: async (list) => {
      connected = list;
      mediaDevices.dispatchEvent(new dom.Event("devicechange"));
      await settle();
    },
    retry: elements.ollamaStatus.querySelector("button"),
  };
}

// Achado 4
test("ditar não trava os textos nem tira o foco de quem está escrevendo", async (t) => {
  const { document, controller, vocabularyInput, replacementRulesTable, profileSelect, shortcutSelect, revisionModeSelect } = await setup(t);
  const target = replacementRulesTable.querySelector(".rule-target");
  target.focus();
  controller.setDisabled(true);
  assert.equal(document.activeElement, target);
  assert.equal(target.disabled, false);
  assert.equal(vocabularyInput.disabled, false);
  assert.equal(revisionModeSelect.disabled, false);
  assert.equal(profileSelect.disabled, true);
  assert.equal(shortcutSelect.disabled, true);
  controller.setDisabled(false);
  assert.equal(profileSelect.disabled, false);
});

test("as opções do ditado são uma cópia que edições posteriores não mudam", async (t) => {
  const { controller, vocabularyInput, type, replacementRulesTable } = await setup(t);
  const options = controller.getDictationOptions();
  type(vocabularyInput, "Vercel, Stripe");
  type(replacementRulesTable.querySelector(".rule-target"), "outro");
  assert.deepEqual(options, {
    profile: "standard",
    vocabulary: ["Supabase"],
    revisionEnabled: true,
    revisionMode: "clean",
    revisionModel: "qwen2.5:3b",
    writingProfile: "neutral",
    replacements: [{ from: "zap", to: "WhatsApp" }],
    snippets: [],
  });
  assert.ok(Object.isFrozen(options) && Object.isFrozen(options.replacements[0]) && Object.isFrozen(options.vocabulary));
  assert.deepEqual(controller.getDictationOptions().vocabulary, ["Vercel", "Stripe"]);
});

// Achado 6
test("microfone desconectado continua escolhido e não vira o padrão ao salvar", async (t) => {
  const { microphoneSelect, plug, change, autoPasteInput, flush, patches } = await setup(t);
  await plug([]);
  assert.equal(microphoneSelect.value, "usb-1");
  assert.equal(byId("microphoneSelectValue").textContent, "Microfone salvo (desconectado)");
  change(autoPasteInput);
  await flush();
  assert.equal(patches.at(-1).microphoneId, "usb-1");
  await plug([MIC]);
  assert.equal(byId("microphoneSelectValue").textContent, "Microfone USB");
  assert.equal(microphoneSelect.options.length, 2);
});

test("falha ao listar microfones mantém o salvo", async (t) => {
  const { microphoneSelect, mediaDevices, Event } = await setup(t);
  mediaDevices.enumerateDevices = async () => { throw new Error("NotAllowed"); };
  mediaDevices.dispatchEvent(new Event("devicechange"));
  await settle();
  assert.equal(microphoneSelect.value, "usb-1");
});

// Achado 7
test("Verificar de novo só aparece offline e refaz a consulta", async (t) => {
  const { document, retry, api, revisionModelSelect, ollamaStatus, revisionEnabledInput, change } = await setup(t, { revision: OFFLINE });
  revisionEnabledInput.checked = true;
  assert.equal(retry.hidden, false);
  assert.equal(revisionModelSelect.disabled, true);
  retry.focus();
  retry.click();
  retry.click();
  await settle();
  assert.equal(api.checks, 1, "uma consulta por vez");
  assert.equal(retry.hidden, false);
  api.ollama = ONLINE;
  retry.click();
  await settle();
  assert.equal(retry.hidden, true);
  assert.equal(revisionModelSelect.disabled, false);
  assert.match(ollamaStatus.textContent, /2 modelos/);
  assert.equal(document.activeElement, byId("revisionModelSelectTrigger"));
  api.ollama = OFFLINE;
  revisionEnabledInput.checked = false;
  change(revisionEnabledInput);
  assert.equal(retry.hidden, true);
});

test("com o Ollama fechado, só reclama se o tratamento escolhido usa a IA", async (t) => {
  const { retry, revisionModeSelect, ollamaStatus, change } = await setup(t, {
    settings: { revisionMode: "literal" },
    revision: OFFLINE,
  });
  assert.equal(ollamaStatus.hidden, true);
  change(revisionModeSelect, "clean");
  assert.equal(ollamaStatus.hidden, false);
  assert.equal(retry.hidden, false);
  assert.match(ollamaStatus.textContent, /O Ollama não respondeu/);
  change(revisionModeSelect, "fast");
  assert.equal(ollamaStatus.hidden, true);
});

test("o sinal do Ollama é verde só quando ele responde e vai ser usado", async (t) => {
  const { api, controller, revisionEnabledInput, revisionModeSelect, ollamaStatus, change } = await setup(t);
  const isReady = () => !ollamaStatus.hidden && ollamaStatus.classList.contains("is-ready");
  assert.equal(isReady(), true);
  change(revisionModeSelect, "fast");
  assert.equal(isReady(), false);
  change(revisionModeSelect, "clean");
  assert.equal(isReady(), true);
  revisionEnabledInput.checked = false;
  change(revisionEnabledInput);
  assert.equal(isReady(), false);
  revisionEnabledInput.checked = true;
  change(revisionEnabledInput);
  api.ollama = OFFLINE;
  await controller.refreshOllama();
  assert.equal(isReady(), false);
  assert.equal(ollamaStatus.classList.contains("error"), true);
});

test("refreshOllama mantém a escolha ainda não salva e marca o que falta baixar", async (t) => {
  const { controller, api, revisionModelSelect } = await setup(t);
  revisionModelSelect.value = "llama3:latest";
  api.ollama = { available: true, models: ["llama3:latest"] };
  assert.equal(await controller.refreshOllama(), true);
  assert.equal(revisionModelSelect.value, "llama3:latest");
  const old = revisionModelSelect.options.find((option) => option.value === "qwen2.5:3b");
  assert.equal(old.dataset.note, "não baixado");
});

// Achado 8
test("atalho recusado volta ao anterior, avisa no campo e não leva o resto junto", async (t) => {
  const { api, shortcutSelect, change, flush, settingsSaveStatus, patches, saved, replacementRulesTable, type } = await setup(t);
  type(replacementRulesTable.querySelector(".rule-source"), "");
  api.fail = (patch) => patch.shortcut === "B" && "Ctrl+Alt+D já está em uso.";
  change(shortcutSelect, "B");
  await flush();
  assert.equal(shortcutSelect.value, "A");
  const note = byId("shortcutSelectError");
  assert.equal(note.textContent, 'Ctrl+Alt+D já está em uso. Voltou para "Ctrl+Shift+Espaço".');
  assert.equal(note.dataset.tone, "error");
  assert.equal(byId("shortcutSelectTrigger").getAttribute("aria-describedby"), note.id);
  assert.equal(settingsSaveStatus.dataset.state, "error");
  assert.equal(replacementRulesTable.querySelector(".rule-target").value, "WhatsApp", "a regra pela metade fica");
  assert.deepEqual(patches[0], { shortcut: "B" });
  assert.ok(patches.slice(1).every((patch) => !("shortcut" in patch)));
  assert.ok(saved.every((settings) => settings.shortcut === "A"));
  api.fail = null;
  change(shortcutSelect, "B");
  assert.equal(byId("shortcutSelectError"), null);
  await flush();
  assert.equal(saved.at(-1).shortcut, "B");
});

test("salvar que falha mantém o que foi digitado, e a próxima mudança tenta de novo", async (t) => {
  const { api, vocabularyInput, type, flush, settingsSaveStatus, stored, change, meetingShortcutSelect } = await setup(t);
  api.fail = (patch) => "vocabulary" in patch && "disco cheio";
  type(vocabularyInput, "Vercel");
  await flush();
  assert.equal(vocabularyInput.value, "Vercel");
  assert.equal(settingsSaveStatus.dataset.state, "error");
  assert.equal(settingsSaveStatus.textContent, "Não foi salvo. disco cheio");
  change(meetingShortcutSelect, "N");
  await flush();
  assert.equal(settingsSaveStatus.dataset.state, "error", "um atalho salvo não esconde o resto que falhou");
  api.fail = null;
  type(vocabularyInput, "Vercel, Stripe");
  await flush();
  assert.equal(settingsSaveStatus.dataset.state, "saved");
  assert.deepEqual(stored.vocabulary, ["Vercel", "Stripe"]);
});

test("quem ouve a tela sabe do erro na hora e de um Salvo só no fim", async (t) => {
  const { api, vocabularyInput, type, flush, said } = await setup(t);
  for (const text of ["V", "Ver", "Vercel"]) {
    type(vocabularyInput, text);
    await flush();
  }
  assert.deepEqual(said, []);
  t.mock.timers.tick(1_500);
  assert.deepEqual(said, ["Salvo"]);
  api.fail = () => "disco cheio";
  type(vocabularyInput, "Vercel, Stripe");
  await flush();
  assert.deepEqual(said, ["Salvo", "Não foi salvo. disco cheio"]);
});

test("o status só diz Salvo quando a fila acaba", async (t) => {
  const { api, shortcutSelect, meetingShortcutSelect, change, settingsSaveStatus } = await setup(t);
  api.gate = deferred();
  change(shortcutSelect, "B");
  change(meetingShortcutSelect, "N");
  await settle();
  assert.equal(settingsSaveStatus.dataset.state, "saving");
  assert.equal(settingsSaveStatus.textContent, "Salvando…");
  api.gate.resolve();
  await settle();
  assert.equal(settingsSaveStatus.dataset.state, "saved");
  assert.equal(settingsSaveStatus.textContent, "Salvo");
});

// Achado 9
test("o primeiro modelo baixado vira o escolhido, no ditado e nas reuniões, e é salvo", async (t) => {
  const { controller, profileSelect, meetingProfileSelect, flush, stored, patches } = await setup(t, { profiles: {} });
  await flush();
  assert.equal(patches.length, 0, "sem modelo nenhum, nada muda");
  assert.equal(controller.applyProfileAvailability({ parakeet: { available: true }, standard: { available: false } }), 1);
  assert.equal(profileSelect.value, "parakeet");
  assert.equal(meetingProfileSelect.value, "parakeet");
  assert.equal(profileSelect.options[0].dataset.note, "não baixado");
  await flush();
  assert.equal(stored.profile, "parakeet");
  assert.equal(stored.meetingProfile, "parakeet");
  controller.applyProfileAvailability({ parakeet: { available: true }, standard: { available: true } });
  assert.equal(profileSelect.value, "parakeet", "um segundo modelo não troca a escolha");
});

test("a lista mostra o nome do modelo que está instalado", async (t) => {
  const { controller, profileSelect } = await setup(t);
  const option = profileSelect.options.find(({ value }) => value === "parakeet");
  controller.applyProfileAvailability({ parakeet: { available: true, name: "Parakeet v3 · veloz e preciso" } });
  assert.equal(option.textContent, "Parakeet v3 · veloz e preciso");
  controller.applyProfileAvailability({ parakeet: { available: true, name: "Parakeet Ultra · veloz e preciso" } });
  assert.equal(option.textContent, "Parakeet Ultra · veloz e preciso");
  assert.equal(document.querySelector("#profileSelectValue").textContent, "Parakeet Ultra · veloz e preciso");
});

test("modelos conhecidos antes das configurações valem depois que elas chegam", async (t) => {
  const { profileSelect, flush, stored } = await setup(t, { profiles: { fast: { available: true } } });
  assert.equal(profileSelect.value, "fast");
  await flush();
  assert.equal(stored.profile, "fast");
});

test("regra criada pelo Histórico não apaga linhas pela metade e volta atrás se falhar", async (t) => {
  const { controller, api, replacementRulesTable, type, stored } = await setup(t);
  type(replacementRulesTable.querySelector(".rule-source"), "");
  await controller.addReplacementRule("vc", "você");
  assert.deepEqual(stored.replacements, [{ from: "vc", to: "você" }]);
  assert.equal(replacementRulesTable.querySelector(".rule-target").value, "WhatsApp");
  api.fail = () => "disco cheio";
  await assert.rejects(controller.addReplacementRule("tb", "também"), /Não foi possível salvar a regra/);
  assert.equal(replacementRulesTable.querySelectorAll(".rule-row").length, 2);
});

test("cada modo de revisão explica o que faz", async (t) => {
  const { revisionModeSelect, revisionModeHint, change, flush } = await setup(t);
  const seen = new Set();
  for (const mode of ["clean", "literal", "fast"]) {
    change(revisionModeSelect, mode);
    await flush();
    assert.ok(revisionModeHint.textContent.length > 20, mode);
    seen.add(revisionModeHint.textContent);
  }
  assert.equal(seen.size, 3);
});
