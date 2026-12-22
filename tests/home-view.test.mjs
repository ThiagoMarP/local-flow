import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { byId, installFakeDom, loadPage } from "./fake-dom.mjs";
import { createHomeView, describeHero } from "../src/renderer/home-view.js";

const PAGE = readFileSync(new URL("../src/renderer/index.html", import.meta.url), "utf8");
const actionsOf = (situation) => describeHero({ message: "", ...situation }).actions;
const slotOf = (situation) => describeHero({ message: "", ...situation }).slot;

test("cada situação oferece só os botões que fazem sentido, o principal primeiro", () => {
  assert.deepEqual(actionsOf({ state: "idle" }), ["record"]);
  assert.deepEqual(actionsOf({ state: "requesting" }), ["stop", "discard"]);
  assert.deepEqual(actionsOf({ state: "recording" }), ["stop", "discard"]);
  assert.deepEqual(actionsOf({ state: "processing" }), ["discard"]);
  assert.deepEqual(actionsOf({ state: "processing", committed: true }), []);
  assert.deepEqual(actionsOf({ state: "discarding" }), []);
  assert.deepEqual(actionsOf({ state: "success" }), ["record"]);
  assert.deepEqual(actionsOf({ state: "error" }), ["record"]);
  assert.deepEqual(actionsOf({ state: "error", canRetry: true }), ["retry", "record"]);
  assert.deepEqual(actionsOf({ state: "setup-required" }), ["setup"]);
});

test("a faixa do meio mostra o atalho, a gravação ou as etapas", () => {
  assert.equal(slotOf({ state: "idle" }), "hint");
  assert.equal(slotOf({ state: "recording" }), "live");
  assert.equal(slotOf({ state: "revising" }), "steps");
  assert.equal(slotOf({ state: "success", hasSteps: true }), "steps");
  assert.equal(slotOf({ state: "error" }), "hint");
  // Descartar não troca a faixa que estava na tela.
  assert.equal(slotOf({ state: "discarding" }), "live");
  assert.equal(slotOf({ state: "discarding", hasSteps: true }), "steps");
  // Sem modelo não há o que ditar: o atalho só confundiria.
  assert.equal(slotOf({ state: "setup-required" }), "none");
});

test("a reunião toma o lugar do ditado, mas não de um ditado em andamento", () => {
  const meeting = describeHero({ state: "idle", message: "Pronto para gravar.", meeting: "recording" });
  assert.equal(meeting.title, "Gravando reunião");
  assert.equal(meeting.slot, "meeting");
  assert.deepEqual(meeting.actions, ["stopMeeting", "openMeetings"]);
  assert.equal(describeHero({ state: "processing", message: "Transcrevendo…", meeting: "starting" }).title, "Transcrevendo…");
  // Transcrever a reunião em segundo plano não prende o ditado.
  assert.equal(describeHero({ state: "idle", message: "Pronto para gravar.", meeting: "processing" }).slot, "hint");
});

test("a frase vira título e detalhe", () => {
  const view = describeHero({ state: "error", message: "Falha na transcrição: O disco está cheio." });
  assert.equal(view.title, "Falha na transcrição");
  assert.equal(view.detail, "O disco está cheio.");
});

function open(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dom = installFakeDom();
  loadPage(PAGE);
  const moods = [];
  const home = createHomeView({ onMood: (mood) => moods.push(mood), now: () => 0 });
  const enable = (...ids) => { for (const id of ids) byId(id).disabled = false; };
  return { ...dom, home, moods, enable, title: () => byId("status").textContent };
}

for (const [state, message] of [
  ["success", "Texto enviado."],
  ["idle", "Gravação descartada."],
  ["idle", "Nada detectado. Fale algo."],
]) {
  test(`"${message}" fica seis segundos e dá lugar ao repouso`, (t) => {
    const { home, moods, title } = open(t);
    home.show({ state: "requesting", message: "" });
    home.steps.begin({ speechMs: 1000 });
    home.show({ state, message });
    t.mock.timers.tick(5_900);
    assert.notEqual(title(), "Pronto para gravar");
    t.mock.timers.tick(200);
    assert.equal(title(), "Pronto para gravar");
    assert.equal(byId("statusDetail").textContent, "");
    assert.equal(byId("shortcutHint").hidden, false);
    assert.equal(byId("steps").hidden, true);
    assert.equal(moods.at(-1), "idle");
  });
}

test("um erro fica na tela até o próximo ditado", (t) => {
  const { home, title } = open(t);
  home.show({ state: "error", message: "Falha na transcrição: sem memória." });
  t.mock.timers.tick(60_000);
  assert.equal(title(), "Falha na transcrição");
});

test("o repouso de um ditado não apaga o que começou depois dele", (t) => {
  const { home, title } = open(t);
  home.show({ state: "success", message: "Pronto." });
  t.mock.timers.tick(5_000);
  home.show({ state: "recording", message: "Ouvindo…" });
  t.mock.timers.tick(5_000);
  assert.equal(title(), "Ouvindo…");
  assert.equal(byId("live").hidden, false);
});

test("o foco segue para o botão que tomou o lugar do anterior", (t) => {
  const { document, home, enable } = open(t);
  const focused = () => document.activeElement.id;
  enable("recordButton");
  home.show({ state: "idle", message: "Pronto para gravar." });
  byId("recordButton").focus();
  // O botão de parar só pode ser usado quando o microfone abre.
  home.show({ state: "requesting", message: "Abrindo…" });
  assert.equal(focused(), "hero");
  enable("stopButton");
  home.show({ state: "recording", message: "Ouvindo…" });
  assert.equal(focused(), "stopButton");
  // Cancelar não ganha o foco sozinho: um Enter a mais jogaria o ditado fora.
  enable("discardRecordingButton");
  home.show({ state: "processing", message: "Transcrevendo…" });
  assert.equal(focused(), "hero");
  home.show({ state: "success", message: "Texto enviado." });
  assert.equal(focused(), "recordButton");
});

test("quem está em outro lugar da página não perde o foco", (t) => {
  const { document, home, enable } = open(t);
  enable("recordButton", "stopButton");
  home.show({ state: "idle", message: "Pronto para gravar." });
  byId("copyLastButton").disabled = false;
  byId("copyLastButton").focus();
  home.show({ state: "recording", message: "Ouvindo…" });
  assert.equal(document.activeElement, byId("copyLastButton"));
});

test("tentar de novo é o botão principal, e gravar fica em segundo", (t) => {
  const { home } = open(t);
  home.show({ state: "error", message: "Falha na transcrição: x", canRetry: true });
  assert.equal(byId("retryButton").hidden, false);
  assert.equal(byId("recordButton").classList.contains("primary"), false);
  home.show({ state: "idle", message: "Pronto para gravar.", canRetry: false });
  assert.equal(byId("retryButton").hidden, true);
  assert.equal(byId("recordButton").classList.contains("primary"), true);
});

test("o atalho aparece como teclas e é lido como texto", (t) => {
  const { home } = open(t);
  home.setShortcut({ keys: "Ctrl + Win", description: "Segure para ditar.", status: "Ativo" });
  assert.equal(byId("shortcutKey").textContent, "Ctrl + Win");
  assert.deepEqual(byId("shortcutKey").querySelectorAll("kbd").map((key) => key.textContent), ["Ctrl", "Win"]);
});

// O verde só diz que está funcionando: enquanto ninguém sabe, fica cinza.
test("o sinal do atalho é verde só quando ele responde", (t) => {
  const { home } = open(t);
  const signal = (situation) => {
    home.setShortcut({ keys: "Ctrl + Win", description: "", status: "", ...situation });
    const { classList } = byId("shortcutStatus");
    return [classList.contains("is-ready"), classList.contains("error")];
  };
  assert.deepEqual(signal({}), [false, false]);
  assert.deepEqual(signal({ ready: true }), [true, false]);
  assert.deepEqual(signal({ failed: true }), [false, true]);
  assert.deepEqual(signal({}), [false, false]);
});

// Um leitor de tela repete a região viva que é reescrita, mesmo igual.
test("republicar a mesma situação não reescreve o que já está na tela", (t) => {
  const { home } = open(t);
  home.show({ state: "error", message: "Falha na transcrição: sem memória." });
  const [title, detail] = [byId("status").firstChild, byId("statusDetail").firstChild];
  home.show({ state: "error", message: "Falha na transcrição: sem memória.", meeting: "processing" });
  assert.equal(byId("status").firstChild, title);
  assert.equal(byId("statusDetail").firstChild, detail);
});

test("o aviso da gravação aparece no detalhe e some com ela", (t) => {
  const { home } = open(t);
  home.show({ state: "recording", message: "Ouvindo…" });
  home.setHint("O microfone não está captando som.");
  assert.equal(byId("statusDetail").textContent, "O microfone não está captando som.");
  home.setElapsed(61_000, { urgent: true });
  assert.equal(byId("timer").textContent, "01:01");
  assert.equal(byId("timer").classList.contains("is-urgent"), true);
  home.show({ state: "processing", message: "Transcrevendo…" });
  assert.equal(byId("statusDetail").textContent, "");
});
