import assert from "node:assert/strict";
import test from "node:test";
import { deferred, installFakeDom, settle } from "./fake-dom.mjs";
import {
  createMeetingsController, meetingTitle, progressText, summaryExcerpt,
} from "../src/renderer/meetings-controller.js";

const NOW = new Date(2026, 11, 22, 15).getTime();
const SUMMARY = [
  "# Orçamento do site",
  "",
  "A **Ana** aprovou o orçamento.",
  "",
  "## Próximos passos",
  "- [ ] Enviar o contrato",
  "- [x] Marcar a reunião",
].join("\n");
const DONE = {
  id: "m1", at: NOW, state: "done", durationSeconds: 2_520, turns: 2, profile: "parakeet", summary: SUMMARY,
  hasTranscript: true, failureCount: 0,
};
const FAILED = {
  id: "m2", at: NOW - 86_400_000, state: "failed", durationSeconds: 95, turns: 0, profile: "standard", summary: "",
  hasTranscript: false, failureCount: 0, error: "O modelo não respondeu.", canRetryTranscription: true,
};

async function open(t, meetings = [DONE, FAILED]) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const dom = installFakeDom();
  const make = (tag) => {
    const node = dom.document.createElement(tag);
    dom.document.body.append(node);
    return node;
  };
  const [listEl, countEl, searchEl] = [make("div"), make("span"), make("input")];
  const state = { meetings: structuredClone(meetings), copied: [], asked: [], said: [] };
  window.localFlow = {
    getMeetings: async () => structuredClone(state.meetings),
    async getMeeting(id) {
      state.asked.push(id);
      return {
        ...state.meetings.find((meeting) => meeting.id === id),
        transcript: "[Você] Bom dia\n[Chamada] Oi",
        transcriptTurns: [
          { speaker: "mic", label: "Você", text: "Bom dia", from: 1_200 },
          { speaker: "system", label: "Chamada", text: "Oi", from: 65_000 },
        ],
      };
    },
    async removeMeeting(id) {
      state.meetings = state.meetings.filter((meeting) => meeting.id !== id);
      return structuredClone(state.meetings);
    },
    async copyText(text) { state.copied.push(text); },
  };
  const controller = createMeetingsController({
    listEl, countEl, searchEl, onAnnounce: (text) => state.said.push(text),
  });
  await controller.refresh();
  const cards = () => listEl.querySelectorAll(".meeting-card");
  return {
    ...dom, listEl, countEl, searchEl, controller, state, cards,
    async click(node) { node.click(); await settle(); },
  };
}

test("o cartão fechado mostra o assunto, os números e a primeira frase", async (t) => {
  const { cards, countEl } = await open(t);
  const [card] = cards();
  assert.equal(card.querySelector(".meeting-title").textContent, "Orçamento do site");
  // A reunião só guarda o perfil, e o Parakeet de ontem pode não ser o de hoje.
  assert.match(card.querySelector(".meeting-meta").textContent, /^Hoje, 15:00 · 42 min · 2 falas · Parakeet$/);
  assert.equal(card.querySelector(".meeting-excerpt").textContent, "A Ana aprovou o orçamento.");
  assert.equal(card.querySelector(".meeting-body").hidden, true);
  assert.equal(countEl.textContent, "2");
});

test("abrir mostra o resumo, sem repetir o título, com as tarefas ditas em texto", async (t) => {
  const { cards, click } = await open(t);
  const [card] = cards();
  await click(card.querySelector(".meeting-toggle"));
  assert.equal(card.querySelector(".meeting-toggle").getAttribute("aria-expanded"), "true");
  assert.equal(card.querySelector(".meeting-body").hidden, false);
  assert.equal(card.querySelector(".meeting-excerpt").hidden, true);
  const summary = card.querySelector(".meeting-summary");
  assert.doesNotMatch(summary.textContent, /Orçamento do site/);
  assert.equal(summary.querySelector("strong").textContent, "Ana");
  assert.deepEqual(summary.querySelectorAll(".meeting-box").map((box) => box.getAttribute("aria-label")), [
    "A fazer:", "Feito:",
  ]);
});

test("uma atualização não fecha o cartão aberto nem troca o elemento", async (t) => {
  const { cards, click, controller, state } = await open(t);
  const [card] = cards();
  await click(card.querySelector(".meeting-toggle"));
  state.meetings.unshift({ ...DONE, id: "m3", summary: "# Outra" });
  await controller.refresh();
  assert.equal(cards()[1], card);
  assert.equal(card.classList.contains("is-open"), true);
});

test("a transcrição só é lida quando alguém abre", async (t) => {
  const { cards, state, Event, click } = await open(t);
  const [card] = cards();
  const transcript = card.querySelector(".meeting-transcript");
  assert.deepEqual(state.asked, []);
  transcript.open = true;
  transcript.dispatchEvent(new Event("toggle"));
  await settle();
  assert.deepEqual(state.asked, ["m1"]);
  assert.deepEqual(transcript.querySelectorAll(".meeting-turn-text").map((node) => node.textContent), ["Bom dia", "Oi"]);
  assert.deepEqual(transcript.querySelectorAll("time").map((node) => node.textContent), ["0:01", "1:05"]);
  await click(transcript.querySelector("button"));
  assert.deepEqual(state.copied, ["[Você] Bom dia\n[Chamada] Oi"]);
});

test("transcrição que não abriu pode ser aberta de novo", async (t) => {
  const { cards, Event } = await open(t);
  const transcript = cards()[0].querySelector(".meeting-transcript");
  const read = window.localFlow.getMeeting;
  window.localFlow.getMeeting = async () => { throw new Error("Error invoking remote method 'x': Error: Arquivo em uso."); };
  const toggle = async (open) => {
    transcript.open = open;
    transcript.dispatchEvent(new Event("toggle"));
    await settle();
  };
  await toggle(true);
  assert.match(transcript.textContent, /Arquivo em uso\./);
  window.localFlow.getMeeting = read;
  await toggle(false);
  await toggle(true);
  assert.equal(transcript.querySelectorAll(".meeting-turn").length, 2);
});

test("transcrição refeita troca o texto que está aberto, mesmo se a antiga chegar por último", async (t) => {
  const { cards, controller, state, Event } = await open(t);
  const transcript = cards()[0].querySelector(".meeting-transcript");
  const answers = [];
  window.localFlow.getMeeting = () => {
    const answer = deferred();
    answers.push(answer);
    return answer.promise;
  };
  const said = (text) => ({ ...DONE, transcript: text, transcriptTurns: [{ speaker: "mic", text, from: 0 }] });
  const shown = () => transcript.querySelectorAll(".meeting-turn-text").map((node) => node.textContent);
  transcript.open = true;
  transcript.dispatchEvent(new Event("toggle"));
  state.meetings[0].turns = 1;
  await controller.refresh();
  assert.equal(answers.length, 2);
  answers[1].resolve(said("Texto novo"));
  await settle();
  assert.deepEqual(shown(), ["Texto novo"]);
  answers[0].resolve(said("Texto velho"));
  await settle();
  assert.deepEqual(shown(), ["Texto novo"]);
});

test("uma lista pedida antes não apaga a mais nova", async (t) => {
  const { cards, controller } = await open(t);
  const slow = deferred();
  const read = window.localFlow.getMeetings;
  window.localFlow.getMeetings = () => slow.promise;
  const older = controller.refresh();
  window.localFlow.getMeetings = read;
  await controller.refresh();
  slow.resolve([]);
  await older;
  assert.equal(cards().length, 2);
});

test("reunião que falhou diz o motivo e pode ser transcrita de novo", async (t) => {
  const { cards, click, controller, document } = await open(t);
  const card = cards()[1];
  assert.equal(card.querySelector(".badge").textContent, "Não transcrita");
  assert.equal(card.querySelector(".meeting-problem p").textContent, "O modelo não respondeu.");
  const answer = deferred();
  window.localFlow.retryMeetingTranscription = () => answer.promise;
  card.querySelector(".meeting-problem button").focus();
  await click(card.querySelector(".meeting-problem button"));
  // O andamento tomou o lugar do botão: o foco sobe para o cartão.
  assert.equal(document.activeElement, card.querySelector(".meeting-toggle"));
  assert.equal(card.querySelector(".meeting-progress").hidden, false);
  assert.equal(card.querySelector(".meeting-problem").hidden, true);
  assert.equal(card.querySelector(".danger").disabled, true);

  controller.showProgress({ id: "m2", stage: "transcribing", part: 3, parts: 8 });
  assert.equal(card.querySelector(".meeting-progress").textContent, "Transcrevendo parte 3 de 8");
  assert.equal(card.querySelector(".cell-bar").style["--value"], String(3 / 8));

  answer.resolve({ ...FAILED, state: "done", error: null, canRetryTranscription: false, summary: "# Alinhamento" });
  await settle();
  assert.equal(card.querySelector(".meeting-title").textContent, "Alinhamento");
  assert.equal(card.querySelector(".meeting-problem").hidden, true);
  assert.equal(card.querySelector(".meeting-progress").hidden, true);
  assert.equal(card.querySelector(".danger").disabled, false);
});

test("resumo que não sai mostra o erro no próprio cartão e mantém o que havia", async (t) => {
  const { cards, click, document } = await open(t);
  const [card] = cards();
  const answer = deferred();
  let asked = 0;
  window.localFlow.regenerateMeetingSummary = () => {
    asked += 1;
    return answer.promise;
  };
  const summarize = card.querySelectorAll(".meeting-tools button")[1];
  assert.equal(summarize.textContent, "Refazer resumo");
  summarize.focus();
  await click(summarize);
  await click(summarize);
  assert.equal(asked, 1);
  assert.equal(summarize.getAttribute("aria-disabled"), "true");
  assert.equal(document.activeElement, summarize);
  answer.reject(new Error("Error invoking remote method 'x': Error: O Ollama está fechado."));
  await settle();
  assert.equal(card.querySelector(".meeting-problem p").textContent, "O Ollama está fechado.");
  assert.equal(card.querySelector(".meeting-title").textContent, "Orçamento do site");
  assert.equal(summarize.getAttribute("aria-disabled"), "false");
});

test("resumo refeito toma o lugar do anterior no cartão aberto", async (t) => {
  const { cards, click } = await open(t);
  const [card] = cards();
  await click(card.querySelector(".meeting-toggle"));
  window.localFlow.regenerateMeetingSummary = async () => ({ ...DONE, summary: "# Site novo\n\nO prazo mudou." });
  await click(card.querySelectorAll(".meeting-tools button")[1]);
  assert.equal(card.querySelector(".meeting-title").textContent, "Site novo");
  assert.equal(card.querySelector(".meeting-summary").textContent, "O prazo mudou.");
  assert.equal(card.classList.contains("is-open"), true);
});

test("gravando ou processando, a reunião não pode ser excluída", async (t) => {
  const { cards } = await open(t, [
    { ...DONE, state: "recording", summary: "", hasTranscript: false },
    { ...FAILED, state: "processing", error: null, canRetryTranscription: false },
  ]);
  for (const card of cards()) {
    assert.equal(card.querySelector(".danger").disabled, true);
    assert.match(card.querySelector(".danger").title, /Aguarde a reunião terminar/);
  }
  assert.equal(cards()[0].querySelector(".badge").textContent, "Gravando");
  assert.match(cards()[1].querySelector(".meeting-progress").textContent, /Transcrevendo e resumindo/);
});

test("excluir pergunta antes e leva o foco ao cartão vizinho", async (t) => {
  const { cards, click, document, searchEl, listEl } = await open(t);
  await click(cards()[0].querySelector(".danger"));
  assert.equal(cards().length, 2);
  await click(cards()[0].querySelector(".danger"));
  assert.equal(cards().length, 1);
  assert.equal(document.activeElement, cards()[0].querySelector(".meeting-toggle"));
  await click(cards()[0].querySelector(".danger"));
  await click(cards()[0].querySelector(".danger"));
  assert.equal(document.activeElement, searchEl);
  assert.match(listEl.textContent, /Nenhuma reunião gravada ainda/);
});

test("a busca olha o resumo, o título e a data", async (t) => {
  const { cards, searchEl, Event, countEl, state } = await open(t);
  const look = async (text) => {
    searchEl.value = text;
    searchEl.dispatchEvent(new Event("input"));
    t.mock.timers.tick(120);
    await settle();
    return cards().map((card) => card.querySelector(".meeting-title").textContent);
  };
  assert.deepEqual(await look("CONTRATO"), ["Orçamento do site"]);
  assert.equal(countEl.textContent, "1 de 2");
  assert.deepEqual(await look("ontem"), ["Reunião de 21/12"]);
  t.mock.timers.tick(1_000);
  assert.deepEqual(state.said, ["1 reunião encontrada"]);
  assert.deepEqual(await look(""), ["Orçamento do site", "Reunião de 21/12"]);
});

test("cada cartão tem o nome da reunião, e o botão de excluir diz qual é", async (t) => {
  const { cards, document, click } = await open(t);
  const [card] = cards();
  const name = document.body.querySelector(`#${card.getAttribute("aria-labelledby")}`);
  assert.equal(name.textContent, "Orçamento do site");
  const remove = card.querySelector(".danger");
  assert.equal(remove.getAttribute("aria-label"), "Excluir reunião de 22/12 às 15:00");
  await click(remove);
  assert.equal(remove.getAttribute("aria-label"), "Excluir reunião?");
});

test("o título vem do resumo, e o genérico dá lugar à data", () => {
  assert.equal(meetingTitle({ summary: "# **Plano de lançamento**.", at: NOW }), "Plano de lançamento");
  assert.equal(meetingTitle({ summary: "# [Contratação]", at: NOW }), "Contratação");
  // O último é o exemplo do pedido, que um modelo pequeno às vezes devolve.
  for (const summary of ["# Ata da reunião", "# Resumo", "Sem título", "", "# [assunto principal desta reunião, em até 6 palavras]"]) {
    assert.equal(meetingTitle({ summary, at: NOW }), "Reunião de 22/12", summary);
  }
  assert.equal(meetingTitle({ summary: "" }), "Reunião sem data");
});

test("a frase do cartão fechado sai sem as marcas do resumo", () => {
  assert.equal(summaryExcerpt("# T\n\n## Decisões\n- [ ] **Ana** envia o contrato"), "Ana envia o contrato");
  assert.equal(summaryExcerpt(""), "");
});

test("o andamento só conta partes quando há mais de uma", () => {
  assert.equal(progressText({ stage: "transcribing", part: 1, parts: 1 }), "Transcrevendo…");
  assert.equal(progressText({ stage: "summarizing", part: 2, parts: 3 }), "Resumindo parte 2 de 3");
});

test("reunião pronta pode ser transcrita de novo, só com o cartão aberto", async (t) => {
  const { cards, click } = await open(t, [{ ...DONE, canRetryTranscription: true }]);
  const [card] = cards();
  assert.equal(card.querySelector(".meeting-problem").hidden, true);
  await click(card.querySelector(".meeting-toggle"));
  const redo = card.querySelectorAll(".meeting-tools button")[2];
  assert.equal(redo.hidden, false);
  assert.equal(redo.textContent, "Transcrever de novo");
  let asked;
  window.localFlow.retryMeetingTranscription = async (id) => {
    asked = id;
    return { ...DONE, state: "processing", canRetryTranscription: false };
  };
  await click(redo);
  assert.equal(asked, DONE.id);
  assert.equal(card.querySelector(".meeting-progress").hidden, false);
});
