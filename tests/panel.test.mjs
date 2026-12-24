import assert from "node:assert/strict";
import test from "node:test";
import { byId, deferred } from "./fake-dom.mjs";
import { dayKey, NOW, openPanel } from "./fake-panel.mjs";

const DAY_MS = 86_400_000;
const text = (id) => byId(id).textContent;
const openPage = () =>
  document.querySelectorAll(".page").filter((page) => !page.hidden).map((page) => page.dataset.page).join();
const pageTitle = (page) => document.querySelector(`.page[data-page="${page}"] h1`);
const navItem = (page) => document.querySelector(`.nav-item[data-page="${page}"]`);
const modelRow = (profile) => document.querySelector(`.model-item[data-profile="${profile}"]`);

// ----- Abrir -----

test("abre em Início, pronto para gravar, com o modelo em uso na barra", async (t) => {
  const panel = await openPanel(t, { history: [{ id: "a", text: "Oi, tudo bem?", at: NOW }] });
  assert.equal(openPage(), "home");
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(byId("recordButton").disabled, false);
  assert.equal(text("statModel"), "Parakeet Ultra");
  assert.equal(text("lastMessageText"), "Oi, tudo bem?");
  assert.equal(byId("modelsNavAlert").hidden, true);
  assert.equal(byId("appNotice").hidden, true);
  assert.equal(panel.capsule.state, "idle");
});

test("enquanto abre, nada que se perderia ao trocar pode ser usado", async (t) => {
  const history = deferred();
  const panel = await openPanel(t, {
    models: ["parakeet", "fast"],
    answers: { "history:list": () => history.promise },
  });
  const useFast = modelRow("fast").querySelector(".model-use");
  assert.equal(byId("hero").dataset.state, "booting");
  assert.equal(byId("settingsBody").inert, true);
  assert.equal(useFast.disabled, true);
  // Nem um modelo que ninguém escolheu aparece na barra.
  assert.equal(text("statModel"), "verificando…");

  history.resolve([]);
  await panel.pass(1);
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(text("statModel"), "Parakeet Ultra");
  assert.equal(byId("settingsBody").inert, false);
  assert.equal(useFast.disabled, false);
  await panel.change("soundCuesInput", true);
  await panel.pass(400);
  assert.equal(panel.calls("settings:update").at(-1).soundCues, true);
});

test("sem nenhum modelo, abre em Modelos, e o primeiro que chega libera o ditado", async (t) => {
  const models = [];
  const panel = await openPanel(t, {
    models,
    answers: { "setup:download": (profile) => { models.push(profile); return { profile }; } },
  });
  assert.equal(openPage(), "models");
  assert.equal(byId("modelsNavAlert").hidden, false);
  assert.equal(byId("whisperEngineStatus").classList.contains("is-first-run"), true);
  assert.match(text("whisperEngineStatus"), /Falta só baixar um modelo/);
  assert.equal(text("statModel"), "nenhum instalado");

  await panel.click(navItem("home"));
  assert.equal(text("status"), "Baixe um modelo de voz para começar");
  assert.equal(byId("recordButton").hidden, true);
  await panel.click("heroSetupButton");
  assert.equal(openPage(), "models");

  await panel.click(modelRow("parakeet").querySelector(".model-button"));
  assert.equal(byId("modelsNavAlert").hidden, true);
  assert.equal(text("statModel"), "Parakeet Ultra");
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(byId("recordButton").disabled, false);
  assert.equal(text("announcer"), "Parakeet Ultra · veloz e preciso instalado.");
});

test("quem só tem o Parakeet v3 dita com ele, e o painel troca de nome ao atualizar", async (t) => {
  const outdated = ["parakeet"];
  const panel = await openPanel(t, {
    outdated,
    answers: { "setup:download": (profile) => { outdated.pop(); return { profile }; } },
  });
  assert.equal(openPage(), "home");
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(text("statModel"), "Parakeet v3");
  assert.equal(text("profileSelectValue"), "Parakeet v3 · veloz e preciso");
  assert.match(text("meetingModelHint"), /^Transcrição com Parakeet v3, /);

  await panel.click(modelRow("parakeet").querySelector(".model-button"));
  assert.equal(text("statModel"), "Parakeet Ultra");
  assert.equal(text("profileSelectValue"), "Parakeet Ultra · veloz e preciso");
  assert.match(text("meetingModelHint"), /^Transcrição com Parakeet Ultra, /);
});

test("sem a parte que transcreve, diz para reinstalar e não deixa gravar", async (t) => {
  await openPanel(t, { engines: [], models: ["fast"] });
  assert.equal(byId("hero").dataset.state, "error");
  assert.match(text("statusDetail"), /Reinstale o Local Flow/);
  assert.equal(byId("recordButton").disabled, true);
  assert.equal(byId("whisperEngineStatus").classList.contains("error"), true);
  // Há um modelo: baixar outro não resolve.
  assert.equal(byId("modelsNavAlert").hidden, true);
});

test("o que foi recuperado ao abrir aparece e pode ser dispensado", async (t) => {
  const panel = await openPanel(t, { notices: ["O histórico estava danificado.", "Nada foi apagado."] });
  assert.equal(byId("appNotice").hidden, false);
  assert.match(text("appNotice"), /O histórico estava danificado. Nada foi apagado./);
  const dismiss = byId("appNotice").querySelector("button");
  dismiss.focus();
  await panel.click(dismiss);
  assert.equal(byId("appNotice").hidden, true);
  assert.equal(document.activeElement, pageTitle("home"));
});

test("falha ao abrir aparece na tela", async (t) => {
  await openPanel(t, { answers: { "runtime:inspect": () => { throw new Error("O disco não respondeu."); } } });
  assert.equal(text("status"), "Falha ao iniciar");
  assert.equal(text("statusDetail"), "O disco não respondeu.");
});

test("histórico ilegível não impede ditar", async (t) => {
  await openPanel(t, { answers: { "history:getLast": () => { throw new Error("EACCES"); } } });
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(byId("recordButton").disabled, false);
});

// ----- Andar pelo painel -----

test("a barra lateral troca de página e o foco fica nela", async (t) => {
  const panel = await openPanel(t);
  for (const page of ["history", "meetings", "settings", "models", "home"]) {
    navItem(page).focus();
    await panel.click(navItem(page));
    assert.equal(openPage(), page);
    assert.equal(document.activeElement, navItem(page));
    assert.deepEqual(
      document.querySelectorAll(".nav-item").filter((item) => item.getAttribute("aria-current") === "page"),
      [navItem(page)],
    );
  }
});

test("atalho do painel e pedido da bandeja levam o foco ao título da página", async (t) => {
  const panel = await openPanel(t);
  await panel.press("5", { ctrlKey: true });
  assert.equal(openPage(), "models");
  assert.equal(document.activeElement.tagName, "H1");
  assert.equal(document.activeElement.textContent, "Modelos de voz");
  await panel.send("app:navigate", "history");
  assert.equal(document.activeElement.textContent, "Histórico");
});

test("Ctrl + F leva à busca da lista que está aberta", async (t) => {
  const panel = await openPanel(t);
  await panel.press("f", { ctrlKey: true });
  assert.equal(document.activeElement, byId("historySearch"));
  await panel.click(navItem("meetings"));
  await panel.press("f", { ctrlKey: true });
  assert.equal(document.activeElement, byId("meetingsSearch"));
});

test("um dia da semana abre aquele dia no histórico", async (t) => {
  const panel = await openPanel(t, {
    week: [0, 0, 0, 0, 0, 120, 30],
    history: [
      { id: "hoje", text: "De hoje", at: NOW },
      { id: "ontem", text: "De ontem", at: NOW - DAY_MS },
    ],
  });
  assert.equal(text("statWords"), "150");
  assert.equal(text("statTotal"), "2");
  await panel.click(byId("weekChart").children[5].children[0]);
  assert.equal(openPage(), "history");
  assert.equal(document.activeElement.textContent, "Ontem");
});

test("Alterar, em Reuniões, abre a aba das reuniões nas configurações", async (t) => {
  const panel = await openPanel(t);
  await panel.click(navItem("meetings"));
  assert.match(text("meetingModelHint"), /^Transcrição com Parakeet Ultra, /);
  await panel.click("meetingSettingsLink");
  assert.equal(openPage(), "settings");
  assert.equal(byId("settingsMeetings").hidden, false);
  assert.equal(byId("settingsDictation").hidden, true);
  assert.equal(document.activeElement, byId("tabMeetings"));
});

// ----- O que uma parte muda nas outras -----

test("Usar este, em Modelos, salva a troca e atualiza a barra", async (t) => {
  const panel = await openPanel(t, { models: ["parakeet", "fast"] });
  await panel.click(modelRow("fast").querySelector(".model-use"));
  assert.equal(text("statModel"), "Small");
  assert.equal(modelRow("fast").dataset.active, "true");
  assert.equal(modelRow("parakeet").dataset.active, "false");
  await panel.pass(500);
  assert.equal(panel.calls("settings:update").at(-1).profile, "fast");
});

test("um ditado que termina entra no histórico e na semana", async (t) => {
  const history = [];
  const week = [0, 0, 0, 0, 0, 0, 0];
  const panel = await openPanel(t, {
    history,
    week,
    answers: {
      "transcription:run": () => {
        history.unshift({ id: "novo", text: "Três palavras novas", at: Date.now() });
        week[6] = 3;
        return { historyId: "novo", text: "Três palavras novas", autoPasted: true };
      },
    },
  });
  assert.equal(text("historyCount"), "0");
  await panel.click("recordButton");
  panel.speak();
  await panel.click("stopButton");
  await panel.pass(100);
  assert.equal(text("historyCount"), "1");
  assert.equal(text("statWords"), "3");
  assert.match(byId("weekChart").children[6].children[0].getAttribute("aria-label"), /^Hoje: 3 palavras/);
});

test("excluir ou corrigir a última transcrição chega ao cartão de Início", async (t) => {
  const panel = await openPanel(t, {
    history: [
      { id: "nova", text: "Texto novo", at: NOW },
      { id: "velha", text: "Texto velho", at: NOW - 1000 },
    ],
  });
  const [first] = byId("historyList").querySelectorAll(".history-row");
  await panel.click(first.querySelector('[title="Editar"]'));
  first.querySelector(".history-editor-text").value = "Texto corrigido";
  await panel.click(first.querySelector(".history-editor-actions .primary"));
  assert.equal(text("lastMessageText"), "Texto corrigido");

  await panel.click(first.querySelector(".danger"));
  await panel.click(first.querySelector(".danger"));
  assert.equal(text("lastMessageText"), "Texto velho");
});

test("limpar o histórico leva o foco ao título, porque o botão não serve mais", async (t) => {
  const panel = await openPanel(t, { history: [{ id: "a", text: "Um texto", at: NOW }] });
  await panel.click(navItem("history"));
  const clear = byId("historyClearButton");
  clear.focus();
  await panel.click(clear);
  assert.equal(document.activeElement, clear);
  await panel.click(clear);
  assert.equal(clear.disabled, true);
  assert.equal(document.activeElement, pageTitle("history"));
});

test("durante a reunião, Início mostra a reunião e o ditado espera", async (t) => {
  const panel = await openPanel(t, { settings: { meetingCaptureMode: "mic" } });
  await panel.click(navItem("meetings"));
  await panel.click("meetingStartButton");
  assert.deepEqual(panel.calls("meeting:toggle"), ["start"]);
  await panel.send("meeting:command", { action: "start" });
  assert.equal(byId("meetingStartButton").hidden, true);
  assert.equal(byId("meetingStopButton").disabled, false);
  await panel.pass(2_000);
  assert.equal(text("meetingTimer"), "00:02");
  assert.equal(byId("meetingsNavLive").hidden, false);
  assert.equal(text("meetingsNavTime"), "00:02");

  await panel.click(navItem("home"));
  assert.equal(text("status"), "Gravando reunião");
  assert.equal(text("timer"), "00:02");
  assert.equal(byId("voiceWave").hidden, true);
  assert.equal(byId("recordButton").hidden, true);
  await panel.click("heroMeetingStop");
  assert.deepEqual(panel.calls("meeting:toggle"), ["start", "stop"]);
  await panel.send("meeting:command", { action: "stop" });
  assert.equal(byId("meetingsNavLive").hidden, true);
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(byId("recordButton").disabled, false);
  assert.match(text("meetingStatus"), /Gravação salva/);
});

test("enquanto a reunião é salva, não há o que parar em nenhuma das páginas", async (t) => {
  const saving = deferred();
  const panel = await openPanel(t, {
    settings: { meetingCaptureMode: "mic" },
    answers: { "meeting:capture-complete": () => saving.promise },
  });
  await panel.send("meeting:command", { action: "start" });
  const stop = byId("heroMeetingStop");
  assert.equal(stop.disabled, false);
  stop.focus();
  await panel.click(stop);
  await panel.send("meeting:command", { action: "stop" });
  await panel.pass(100);
  assert.equal(text("status"), "Salvando a gravação…");
  assert.equal(stop.disabled, true);
  assert.equal(byId("meetingStopButton").disabled, true);
  assert.equal(document.activeElement, byId("hero"));

  saving.resolve({ chunkCount: 1 });
  await panel.pass(100);
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(document.activeElement, byId("recordButton"));
});

// O aplicativo passa dias aberto na bandeja, sem nenhum ditado.
test("a virada do dia chega a todas as datas da tela", async (t) => {
  const panel = await openPanel(t, {
    history: [{ id: "a", text: "Um texto", at: NOW }],
    meetings: [{ id: "m", at: NOW, state: "done", durationSeconds: 60, turns: 1, hasTranscript: true, summary: "# Site" }],
  });
  await panel.click(navItem("meetings"));
  const days = () => [
    byId("lastMessageMeta"),
    byId("historyList").querySelector("h2"),
    byId("meetingsList").querySelector(".meeting-meta"),
  ].map((node) => node.textContent.split(",")[0]);
  const weeksRead = () => panel.calls("usage:summary").length;
  assert.deepEqual(days(), ["Hoje", "Hoje", "Hoje"]);
  const before = weeksRead();

  // Com a janela escondida, quando ela volta a aparecer.
  t.mock.timers.setTime(NOW + DAY_MS);
  await panel.send("window:state", { visible: false });
  assert.deepEqual(days(), ["Hoje", "Hoje", "Hoje"]);
  await panel.send("window:state", { visible: true });
  assert.deepEqual(days(), ["Ontem", "Ontem", "Ontem"]);
  assert.equal(weeksRead(), before + 1);
  await panel.send("window:state", { visible: true });
  assert.equal(weeksRead(), before + 1);

  // Com a janela aberta, em até um minuto.
  t.mock.timers.setTime(NOW + 2 * DAY_MS);
  await panel.pass(60_000);
  assert.deepEqual(days(), ["Terça-feira", "Terça-feira", "Terça-feira"]);
});

test("ditar trava só o que mudaria a gravação", async (t) => {
  const panel = await openPanel(t, { models: ["parakeet", "fast"] });
  await panel.click("recordButton");
  assert.equal(byId("profileSelect").disabled, true);
  assert.equal(modelRow("fast").querySelector(".model-use").disabled, true);
  assert.equal(byId("meetingStartButton").disabled, true);
  assert.equal(byId("vocabularyInput").disabled, false);
  await panel.press("Escape");
  assert.equal(byId("profileSelect").disabled, false);
  assert.equal(modelRow("fast").querySelector(".model-use").disabled, false);
  assert.equal(byId("meetingStartButton").disabled, false);
});

test("a semana conta os dias que o arnês usa", () => {
  assert.equal(dayKey(0), "2026-12-22");
  assert.equal(dayKey(6), "2026-12-16");
});
