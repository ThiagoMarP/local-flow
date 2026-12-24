import assert from "node:assert/strict";
import test from "node:test";
import { deferred, installFakeDom, settle } from "./fake-dom.mjs";
import { createSetupController, engineMessage, modelRowActions } from "../src/renderer/setup-controller.js";

const idle = { activeProfile: "standard", downloading: null, disabled: false };
const model = (profile, extra = {}) => ({ profile, available: true, ...extra });

test("modelo instalado fora de uso oferece Usar este", () => {
  const actions = modelRowActions(model("parakeet"), idle);
  assert.equal(actions.active, false);
  assert.deepEqual(actions.use, { label: "Usar este", disabled: false });
  assert.deepEqual(actions.main, { role: "redownload", label: "Baixar novamente", disabled: false });
});

test("modelo em uso não oferece Usar este", () => {
  const actions = modelRowActions(model("standard"), idle);
  assert.equal(actions.active, true);
  assert.equal(actions.use, null);
  assert.equal(actions.main.role, "redownload");
});

test("modelo não baixado só oferece Baixar", () => {
  const actions = modelRowActions(model("accurate", { available: false }), idle);
  assert.equal(actions.use, null);
  assert.deepEqual(actions.main, { role: "download", label: "Baixar", disabled: false });
});

test("modelo com versão mais nova oferece Atualizar e continua podendo ser usado", () => {
  const model = { profile: "parakeet", available: true, update: { name: "Parakeet Ultra", approxBytes: 7e8 } };
  const actions = modelRowActions(model, idle);
  assert.deepEqual(actions.main, { role: "download", label: "Atualizar", disabled: false });
  assert.equal(actions.use.disabled, false);
  assert.equal(modelRowActions({ ...model, update: null }, idle).main.label, "Baixar novamente");
});

test("durante o download: Cancelar no modelo e demais downloads bloqueados", () => {
  const busyDownload = { ...idle, downloading: "accurate" };
  assert.deepEqual(
    modelRowActions(model("accurate", { available: false }), busyDownload).main,
    { role: "cancel", label: "Cancelar", disabled: false },
  );
  const other = modelRowActions(model("parakeet"), busyDownload);
  assert.equal(other.main.disabled, true);
  // Trocar o modelo em uso não depende do download de outro.
  assert.equal(other.use.disabled, false);
});

// Gravando ou transcrevendo, nada muda o modelo no meio do caminho.
test("com o painel ocupado tudo fica desativado", () => {
  const actions = modelRowActions(model("parakeet"), { ...idle, disabled: true });
  assert.equal(actions.use.disabled, true);
  assert.equal(actions.main.disabled, true);
});

test("sem o mecanismo do modelo, não dá para baixar nem usar", () => {
  const options = { activeProfile: "parakeet", downloading: null, disabled: false, engineReady: false };
  assert.equal(modelRowActions({ profile: "fast", available: false }, options).main.disabled, true);
  const installed = modelRowActions({ profile: "fast", available: true }, options);
  assert.equal(installed.use.disabled, true);
  assert.equal(installed.main.disabled, true);
});

test("explica o mecanismo que falta e o que ainda funciona", () => {
  assert.match(engineMessage({ whisperReady: true, parakeetReady: false }), /Parakeet.*Os outros modelos funcionam/);
  assert.match(engineMessage({ whisperReady: false, parakeetReady: true }), /O Parakeet funciona/);
  assert.match(engineMessage({ whisperReady: false, parakeetReady: false }), /Reinstale/);
  for (const whisperReady of [true, false]) {
    for (const parakeetReady of [true, false]) {
      assert.doesNotMatch(engineMessage({ whisperReady, parakeetReady }), /[\u2013\u2014]|::/);
    }
  }
});

async function setup(status = {}) {
  const dom = installFakeDom();
  const make = (tag) => {
    const node = dom.document.createElement(tag);
    dom.document.body.append(node);
    return node;
  };
  const engine = make("div");
  engine.append(dom.document.createElement("span"), dom.document.createElement("span"));
  const modelList = make("ul");
  const models = {
    fast: { profile: "fast", name: "Small · rápido", available: false, approxBytes: 5e8, update: null },
    parakeet: {
      profile: "parakeet", name: "Parakeet Ultra · veloz e preciso", available: false, approxBytes: 2e9, update: null,
    },
  };
  let onProgress;
  const request = deferred();
  window.localFlow = {
    getSetupStatus: async () => ({
      whisperAvailable: true, parakeetAvailable: true, modelsDir: "C:/modelos", activeProfile: "fast", models, ...status,
    }),
    downloadModel: () => request.promise,
    cancelModelDownload() {},
    onSetupProgress: (handler) => { onProgress = handler; },
  };
  const said = [];
  const controller = createSetupController({
    summaryStatus: make("span"),
    whisperEngineStatus: engine,
    modelsDirPath: make("p"),
    modelList,
    onAnnounce: (text) => said.push(text),
  });
  await controller.refresh();
  const row = (index) => ({
    node: modelList.children[index],
    title: modelList.children[index].querySelector("strong"),
    main: modelList.children[index].querySelector(".model-button"),
    use: modelList.children[index].querySelector(".model-use"),
    bar: modelList.children[index].querySelector(".model-progress"),
    meta: modelList.children[index].querySelector(".model-meta"),
    note: modelList.children[index].querySelector(".field-note"),
  });
  return { ...dom, controller, engine, modelList, models, request, said, row, progress: (value) => onProgress(value) };
}

test("o download é uma barra de progresso com valor", async () => {
  const { row, progress } = await setup();
  assert.equal(row(0).bar.hidden, true);
  row(0).main.click();
  progress({ profile: "fast", ratio: 0.426, received: 2e8, total: 5e8 });
  const { bar } = row(0);
  assert.equal(bar.hidden, false);
  assert.equal(bar.getAttribute("role"), "progressbar");
  assert.equal(bar.getAttribute("aria-label"), "Download do Small");
  assert.equal(bar.getAttribute("aria-valuenow"), "43");
  assert.equal(row(0).main.textContent, "Cancelar");
});

test("os botões dizem de qual modelo são", async () => {
  const { row, models, controller } = await setup();
  const names = (index) => [row(index).main, row(index).use].map((node) => node.getAttribute("aria-label"));
  assert.deepEqual(names(1), ["Baixar Parakeet Ultra", "Usar este: Parakeet Ultra"]);
  models.parakeet.available = true;
  await controller.refresh();
  assert.equal(names(1)[0], "Baixar novamente Parakeet Ultra");
  row(0).main.click();
  assert.equal(names(0)[0], "Cancelar download do Small");
});

test("quem tem o modelo antigo vê o novo, e a linha muda de nome quando ele chega", async () => {
  const { row, models, controller, request, said } = await setup();
  const { title, note, main, bar } = row(1);
  Object.assign(models.parakeet, {
    name: "Parakeet v3 · veloz e preciso",
    available: true,
    update: { name: "Parakeet Ultra · veloz e preciso", approxBytes: 714_456_704 },
  });
  await controller.refresh();
  assert.equal(title.textContent, "Parakeet v3 · veloz e preciso");
  assert.equal(note.textContent,
    "Há uma versão melhor: Parakeet Ultra (681 MB). Enquanto ela baixa, a atual continua funcionando.");
  assert.equal(note.dataset.tone, "info");
  assert.equal(note.getAttribute("role"), null);
  assert.equal(main.textContent, "Atualizar");
  assert.equal(main.getAttribute("aria-label"), "Atualizar para Parakeet Ultra");

  main.click();
  assert.equal(said.at(-1), "Baixando Parakeet Ultra · veloz e preciso.");
  assert.equal(main.getAttribute("aria-label"), "Cancelar download do Parakeet Ultra");
  assert.equal(bar.getAttribute("aria-label"), "Download do Parakeet Ultra");
  assert.equal(note.hidden, false);

  Object.assign(models.parakeet, { name: "Parakeet Ultra · veloz e preciso", update: null });
  request.resolve({ profile: "parakeet" });
  await settle();
  assert.equal(title.textContent, "Parakeet Ultra · veloz e preciso");
  assert.equal(note.hidden, true);
  assert.equal(main.textContent, "Baixar novamente");
  assert.equal(said.at(-1), "Parakeet Ultra · veloz e preciso instalado.");
});

test("cancelar não é erro: a linha volta a não baixado", async () => {
  const { row, request, said } = await setup();
  row(0).main.click();
  request.resolve({ cancelled: true });
  await settle();
  assert.equal(row(0).note.hidden, true);
  assert.match(row(0).meta.textContent, /não baixado/);
  assert.equal(row(0).main.textContent, "Baixar");
  assert.equal(said.at(-1), "Download de Small · rápido cancelado.");
});

test("falha aparece na linha, sem o prefixo do Electron, e some na nova tentativa", async () => {
  const { row, request } = await setup();
  row(0).main.click();
  request.reject(new Error("Error invoking remote method 'setup:download': Error: Sem internet."));
  await settle();
  const { note } = row(0);
  assert.equal(note.textContent, "Sem internet.");
  assert.equal(note.dataset.tone, "error");
  assert.equal(note.getAttribute("role"), "alert");
  row(0).main.click();
  assert.equal(note.hidden, true);
});

test("mecanismo ausente avisa só nas linhas que dependem dele", async () => {
  const { row } = await setup({ parakeetAvailable: false });
  assert.equal(row(0).note.hidden, true);
  assert.equal(row(0).main.disabled, false);
  assert.equal(row(1).note.dataset.tone, "warning");
  assert.equal(row(1).main.disabled, true);
});

// Quem abre pela primeira vez vê quatro modelos e não tem como saber qual baixar.
test("o Parakeet é o recomendado até ser baixado", async () => {
  const { row, models, controller } = await setup();
  const marks = () => [row(0), row(1)].map(({ node, main }) => [node.dataset.recommended, main.classList.contains("primary")]);
  assert.deepEqual(marks(), [["false", false], ["true", true]]);
  row(1).main.click();
  assert.equal(row(1).main.textContent, "Cancelar");
  assert.equal(row(1).main.classList.contains("primary"), false, "cancelar não se destaca");
  models.fast.available = true;
  await controller.refresh();
  assert.deepEqual(marks()[1], ["true", false], "quem já tem um modelo só vê a etiqueta");
  models.parakeet.available = true;
  await controller.refresh();
  assert.deepEqual(marks(), [["false", false], ["false", false]]);
});

test("num processador que não roda o Parakeet, avisa antes de baixar e recomenda o Small", async () => {
  const { row, engine } = await setup({ parakeetSupported: false });
  assert.equal(row(1).main.disabled, true);
  assert.equal(row(1).note.dataset.tone, "warning");
  assert.match(row(1).note.textContent, /processador mais novo.*Os outros funcionam/);
  assert.equal(row(1).node.dataset.recommended, "false");
  assert.equal(row(0).node.dataset.recommended, "true");
  assert.equal(row(0).main.disabled, false);
  // Reinstalar não resolveria.
  assert.equal(engine.textContent, "Falta só baixar um modelo para começar");
});

test("usar um modelo não perde o foco quando o botão some", async () => {
  const { row, models, controller, document } = await setup();
  models.fast.available = true;
  await controller.refresh();
  assert.equal(row(0).use.hidden, false);
  row(0).use.focus();
  controller.setActiveProfile("fast");
  assert.equal(row(0).use.hidden, true);
  assert.equal(document.activeElement, row(0).main);
});

test("um ditado trava as linhas, e depois o foco volta ao botão que o tinha", async () => {
  const { row, controller, document } = await setup();
  row(0).main.focus();
  controller.setDisabled(true);
  assert.equal(row(0).main.disabled, true);
  controller.setDisabled(false);
  assert.equal(document.activeElement, row(0).main);
});

test("clique duplo em Baixar não cancela o download que começou", async () => {
  const { row, Event } = await setup();
  let cancelled = 0;
  window.localFlow.cancelModelDownload = () => { cancelled += 1; };
  for (const detail of [1, 2]) row(0).main.dispatchEvent(new Event("click", { bubbles: true, detail }));
  assert.equal(row(0).main.textContent, "Cancelar");
  assert.equal(cancelled, 0);
});

test("na primeira vez o aviso do mecanismo vira o convite para baixar", async () => {
  assert.equal(engineMessage({ whisperReady: true, parakeetReady: true, installed: 0 }),
    "Falta só baixar um modelo para começar");
  assert.equal(engineMessage({ whisperReady: true, parakeetReady: true, installed: 1 }),
    "Tudo pronto para transcrever");
  const { engine, models, controller } = await setup();
  assert.equal(engine.classList.contains("is-first-run"), true);
  assert.equal(engine.classList.contains("error"), false);
  models.parakeet.available = true;
  await controller.refresh();
  assert.equal(engine.classList.contains("is-first-run"), false);
});

test("o sinal do mecanismo é verde só quando já dá para transcrever com tudo", async () => {
  const { engine, models, controller } = await setup();
  assert.equal(engine.classList.contains("is-ready"), false, "nenhum modelo baixado");
  models.parakeet.available = true;
  await controller.refresh();
  assert.equal(engine.classList.contains("is-ready"), true);
  const broken = await setup({ parakeetAvailable: false });
  broken.models.fast.available = true;
  await broken.controller.refresh();
  assert.equal(broken.engine.classList.contains("is-ready"), false, "falta uma parte");
  assert.equal(broken.engine.classList.contains("error"), true);
});

test("sem mecanismo nenhum, o aviso de cima fala por todas as linhas", async () => {
  const { engine, modelList } = await setup({ whisperAvailable: false, parakeetAvailable: false });
  assert.equal(engine.classList.contains("error"), true);
  assert.match(engine.textContent, /Reinstale o Local Flow/);
  assert.equal(modelList.querySelectorAll(".field-note").every((note) => note.hidden), true);
  assert.equal(modelList.querySelectorAll(".model-button").every((button) => button.disabled), true);
});
