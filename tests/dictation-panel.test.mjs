import assert from "node:assert/strict";
import test from "node:test";
import { byId, deferred } from "./fake-dom.mjs";
import { openPanel } from "./fake-panel.mjs";

const text = (id) => byId(id).textContent;
const events = (panel, type) => panel.calls("dictation:event").filter((event) => event.type === type);
const runs = (panel) => panel.calls("transcription:run");

async function record(panel) {
  await panel.click("recordButton");
  panel.speak();
}

// Parar ainda capta o fim da última palavra antes de transcrever.
async function stop(panel) {
  await panel.click("stopButton");
  await panel.pass(100);
}

async function dictate(panel) {
  await record(panel);
  await stop(panel);
}

test("controle: stop global de gravação ativa invoca a transcrição", async (t) => {
  const panel = await openPanel(t);
  await record(panel);
  await panel.send("dictation:command", { action: "stop" });
  await panel.pass(100);
  assert.equal(runs(panel).length, 1);
});

test("stop global que chega durante o descarte não transcreve", async (t) => {
  const panel = await openPanel(t);
  await record(panel);

  byId("discardRecordingButton").click();
  assert.match(text("status"), /Descartando/);
  await panel.send("dictation:command", { action: "stop" });
  await panel.pass(200);

  assert.equal(runs(panel).length, 0);
  assert.match(text("status"), /descartada/i);
  assert.equal(events(panel, "completed").length, 0);
  assert.equal(events(panel, "cancelled").some(({ source }) => source === "manual"), true);
});

test("Esc descarta a gravação ativa antes da transcrição", async (t) => {
  const panel = await openPanel(t);
  await record(panel);

  assert.equal((await panel.press("Escape")).defaultPrevented, true);
  assert.equal(runs(panel).length, 0);
  assert.match(text("status"), /descartada/i);
  assert.deepEqual(events(panel, "cancelled").map(({ source }) => source), ["escape"]);
});

test("Esc enquanto o microfone abre descarta a captura que chegar atrasada", async (t) => {
  const microphone = deferred();
  const panel = await openPanel(t, {
    getUserMedia: async (_constraints, openTrack) => {
      await microphone.promise;
      return openTrack();
    },
  });
  await panel.click("recordButton");
  assert.equal((await panel.press("Escape")).defaultPrevented, true);
  microphone.resolve();
  await panel.pass(100);

  assert.deepEqual(panel.tracks.map(({ stopped }) => stopped), [true]);
  assert.equal(runs(panel).length, 0);
  assert.match(text("status"), /descartada/i);
});

test("Esc após parar, enquanto o fim da fala é captado, impede iniciar o modelo", async (t) => {
  const panel = await openPanel(t);
  await record(panel);
  await panel.click("stopButton");
  const { runId } = panel.capsule;

  assert.equal((await panel.press("Escape")).defaultPrevented, true);
  assert.equal(panel.calls("transcription:cancel").length, 0);
  assert.match(text("status"), /descartada/i);
  assert.equal(panel.capsule.runId, runId);
  await panel.pass(300);
  assert.equal(runs(panel).length, 0);
  assert.equal(events(panel, "completed").length, 0);
});

test("Esc durante transcrição aceita abort e ignora resultado tardio", async (t) => {
  const response = deferred();
  const panel = await openPanel(t, { answers: { "transcription:run": () => response.promise } });
  await dictate(panel);

  const [{ runId }] = runs(panel);
  assert.equal(typeof runId, "string");
  assert.equal(panel.calls("ui:update-state").some((state) =>
    state.source === "dictation" && state.state === "processing" && state.runId === runId), true);
  assert.equal((await panel.press("Escape")).defaultPrevented, true);
  assert.deepEqual(panel.calls("transcription:cancel"), [runId]);
  assert.match(text("status"), /cancelado/i);

  response.resolve({ text: "NÃO PODE APARECER", autoPasted: false });
  await panel.pass(50);
  assert.equal(text("lastMessageText"), "");
  assert.equal(events(panel, "completed").length, 0);
  assert.equal(events(panel, "cancelled").length, 1);
  assert.equal(panel.capsule.runId, runId);
});

test("comando de Esc global confirmado cancela ditado em processamento", async (t) => {
  const response = deferred();
  const panel = await openPanel(t, { answers: { "transcription:run": () => response.promise } });
  await dictate(panel);

  await panel.send("dictation:command", { action: "cancel", source: "escape" });
  assert.equal(panel.calls("transcription:cancel").length, 0);
  assert.match(text("status"), /cancelado/i);
  response.reject(Object.assign(new Error("Cancelado"), { name: "AbortError" }));
  await panel.pass(50);
  assert.equal(events(panel, "cancelled").length, 1);
  assert.equal(events(panel, "error").length, 0);
});

test("comando global tardio do ditado A não cancela o ditado B", async (t) => {
  const panel = await openPanel(t);
  await record(panel);
  const runA = panel.capsule.runId;
  await panel.send("dictation:command", { action: "cancel", source: "escape", runId: runA });

  await record(panel);
  const runB = panel.capsule.runId;
  assert.notEqual(runA, runB);
  await panel.send("dictation:command", { action: "cancel", source: "escape", runId: runA });
  assert.match(text("status"), /Ouvindo/);
  assert.equal(events(panel, "cancelled").length, 1);

  await panel.send("dictation:command", { action: "cancel", source: "escape", runId: runB });
  assert.equal(events(panel, "cancelled").length, 2);
});

test("Esc após início da entrega preserva o resultado concluído", async (t) => {
  const response = deferred();
  const panel = await openPanel(t, {
    answers: {
      "transcription:run": () => response.promise,
      "transcription:cancel": () => ({ accepted: false, reason: "already-delivering" }),
    },
  });
  await dictate(panel);
  const [{ runId }] = runs(panel);

  assert.equal((await panel.press("Escape")).defaultPrevented, true);
  assert.match(text("status"), /Finalizando a colagem/);
  assert.equal(events(panel, "cancelled").length, 0);
  await panel.send("transcription:progress", { stage: "delivering", runId });
  assert.equal((await panel.press("Escape")).defaultPrevented, false);

  response.resolve({ text: "Texto entregue", autoPasted: true });
  await panel.pass(50);
  assert.equal(text("lastMessageText"), "Texto entregue");
  assert.equal(events(panel, "completed").length, 1);
  assert.equal(panel.capsule.runId, runId);
});

test("limpar histórico também limpa o cartão da última mensagem", async (t) => {
  const panel = await openPanel(t, { history: [{ id: "antigo", text: "Texto salvo", at: Date.now() }] });
  assert.equal(text("lastMessageText"), "Texto salvo");
  await panel.click("historyClearButton");
  assert.equal(text("lastMessageText"), "Texto salvo", "o primeiro clique só pergunta");
  await panel.click("historyClearButton");
  assert.equal(text("lastMessageText"), "");
  assert.equal(byId("copyLastButton").disabled, true);
  assert.equal(text("lastMessageMeta"), "Nenhuma transcrição ainda.");
});

test("correção antiga concluída depois de ditado novo não substitui o cartão", async (t) => {
  const saving = deferred();
  const old = { id: "antigo", text: "Texto antigo", at: Date.now() };
  const panel = await openPanel(t, {
    history: [old],
    answers: {
      "history:saveCorrection": () => saving.promise,
      "transcription:run": () => ({ historyId: "novo", text: "Texto novo", autoPasted: false }),
    },
  });
  const list = byId("historyList");
  await panel.click(list.querySelector('[title="Editar"]'));
  list.querySelector(".history-editor-text").value = "Texto antigo corrigido";
  await panel.click(list.querySelector(".history-editor-actions .primary"));

  await dictate(panel);
  saving.resolve({ ...old, correctedText: "Texto antigo corrigido" });
  await panel.pass(50);
  assert.equal(list.querySelector(".history-text").textContent, "Texto antigo corrigido");
  assert.equal(text("lastMessageText"), "Texto novo");
});

// A cápsula só avisa "Ctrl+V" quando o texto ficou apenas na área de
// transferência; um ditado colado de fato mantém o pulso normal, e o aviso
// não vaza para o estado seguinte.
for (const [autoPasted, manualPaste] of [[false, true], [true, false]]) {
  test(`aviso de colagem manual na cápsula: ${manualPaste ? "quando não colou" : "nunca quando colou"}`, async (t) => {
    const panel = await openPanel(t, {
      models: ["parakeet", "fast"],
      answers: {
        "transcription:run": () =>
          ({ text: "Oi", autoPasted, reason: autoPasted ? null : "target-focus-lost" }),
      },
    });
    await dictate(panel);
    assert.equal(panel.capsule.state, "success");
    assert.equal(panel.capsule.manualPaste, manualPaste);

    // Republicar o mesmo sucesso (trocar o modelo) não repete o aviso.
    await panel.change("profileSelect", "fast");
    assert.equal(panel.capsule.state, "success");
    assert.equal(panel.capsule.manualPaste, false);

    await panel.click("recordButton");
    assert.equal(panel.capsule.manualPaste, false);
  });
}

// Quem olha o painel tem o cartão com o texto logo abaixo; a cápsula não tem, e
// por isso é ela que pede para conferir.
test("o painel diz que o texto foi enviado e a cápsula pede para conferir", async (t) => {
  const panel = await openPanel(t, {
    models: ["parakeet", "fast"],
    answers: { "transcription:run": () => ({ text: "Oi", autoPasted: true }) },
  });
  await dictate(panel);
  assert.equal(text("status"), "Texto enviado");
  assert.equal(panel.capsule.message, "Colagem enviada; confira o campo.");
  await panel.change("profileSelect", "fast");
  assert.equal(panel.capsule.message, "Colagem enviada; confira o campo.");
});

// Nas primeiras gravações a cápsula ensina que Esc cancela; depois de 20, não.
test("ensina o Esc nas primeiras gravações", async (t) => {
  const panel = await openPanel(t);
  await panel.click("recordButton");
  assert.equal(panel.capsule.state, "recording");
  assert.equal(panel.capsule.hint, "esc");
  assert.equal(panel.storage["localFlow.escHintsShown"], "1");
});

test("para de ensinar o Esc depois do limite", async (t) => {
  const panel = await openPanel(t, { storage: { "localFlow.escHintsShown": "20" } });
  await panel.click("recordButton");
  assert.equal(panel.capsule.state, "recording");
  assert.equal(panel.capsule.hint, null);
});

// O relógio de 250 ms publicava nível 0 entre as amostras do microfone e as
// barras da cápsula despencavam quatro vezes por segundo.
test("publicação do relógio mantém o último nível do microfone", async (t) => {
  const panel = await openPanel(t);
  await record(panel);
  const { level } = panel.capsule;
  assert.ok(level > 0);
  const before = panel.calls("ui:update-state").length;
  await panel.pass(250);
  assert.ok(panel.calls("ui:update-state").length > before);
  assert.equal(panel.capsule.level, level);
  assert.equal(panel.capsule.elapsedMs, 250);
});

// Desligar a revisão vale no próximo ditado, mesmo antes do salvamento
// automático: o painel manda o estado do switch junto com o áudio.
test("ditado leva o estado do switch da revisão", async (t) => {
  const panel = await openPanel(t);
  for (const enabled of [false, true]) {
    byId("revisionEnabledInput").checked = enabled;
    await dictate(panel);
    assert.equal(runs(panel).at(-1).revisionEnabled, enabled);
  }
});

// Soltar o atalho no fim da palavra cortava a última sílaba: a captura continua
// por um instante e só então o ditado passa a processar.
test("a fala que chega logo após parar entra no ditado", async (t) => {
  const panel = await openPanel(t);
  await record(panel);
  await panel.send("dictation:command", { action: "stop" });
  panel.speak();
  // Uma segunda parada enquanto isso não repete a transcrição.
  await panel.send("dictation:command", { action: "stop" });
  await panel.pass(100);
  assert.equal(runs(panel).length, 1);
  // Dez quadros de 10 ms a 16 kHz, dois bytes por amostra e o cabeçalho.
  assert.equal(runs(panel)[0].audio.byteLength, 10 * 160 * 2 + 44);
});

test("microfone removido no meio transcreve o que já foi dito e avisa", async (t) => {
  const answer = deferred();
  const panel = await openPanel(t, { answers: { "transcription:run": () => answer.promise } });
  await record(panel);
  panel.tracks.at(-1).onended();
  await panel.pass(100);
  await panel.send("transcription:progress", { stage: "transcribing", runId: runs(panel)[0].runId });
  assert.equal(text("status"), "O microfone desconectou");
  assert.equal(text("statusDetail"), "Transcrevendo o que foi gravado…");
  answer.resolve({ text: "Metade", autoPasted: true });
  await panel.pass(50);
  assert.equal(byId("hero").dataset.state, "success");
  assert.equal(runs(panel).length, 1);
  assert.equal(text("lastMessageText"), "Metade");
  assert.match(text("lastMessageMeta"), /microfone desconectou/);
});

// Um start que falhou com a parada pendente encerrava o ditado seguinte sozinho.
test("parada pedida num início que falhou não encerra o próximo ditado", async (t) => {
  const blocked = deferred();
  let attempts = 0;
  const panel = await openPanel(t, {
    getUserMedia: async (_constraints, openTrack) => {
      attempts += 1;
      if (attempts === 1) await blocked.promise;
      return openTrack();
    },
  });
  await panel.send("dictation:command", { action: "start" });
  await panel.send("dictation:command", { action: "stop" });
  blocked.reject(Object.assign(new Error("bloqueado"), { name: "NotAllowedError" }));
  await panel.pass(50);
  assert.equal(byId("hero").dataset.state, "error");
  assert.match(text("statusDetail"), /Configurações do Windows/);

  await panel.send("dictation:command", { action: "start" });
  await panel.pass(300);
  assert.equal(byId("hero").dataset.state, "recording");
});

test("sem modelo instalado, o atalho tira a cápsula do ouvindo e diz o que falta", async (t) => {
  const panel = await openPanel(t, { models: [] });
  await panel.send("dictation:command", { action: "start" });
  assert.equal(events(panel, "cancelled").length, 1);
  assert.equal(panel.capsule.state, "error");
  assert.equal(panel.capsule.message, "Baixe um modelo de voz");
});

test("Ctrl + Win que parou de responder aparece no painel com a alternativa", async (t) => {
  const panel = await openPanel(t);
  const hotkey = { enabled: true, display: "Ctrl + Win" };
  assert.equal(text("shortcutKey"), "Ctrl + Win");
  assert.match(text("shortcutDescription"), /Alternativa: Ctrl\+Shift\+Espaço/);
  assert.equal(text("shortcutStatus"), "Ativo");

  await panel.send("hotkey:status", { ...hotkey, ready: false });
  assert.equal(text("shortcutKey"), "Ctrl + Shift + Espaço");
  assert.match(text("shortcutDescription"), /não está respondendo/);

  await panel.send("hotkey:status", { ...hotkey, ready: true });
  assert.equal(text("shortcutKey"), "Ctrl + Win");
});

test("as teclas acendem ao apertar e apagam quando nada começa", async (t) => {
  const panel = await openPanel(t);
  const pressed = () => byId("shortcutKey").classList.contains("is-pressed");
  await panel.send("dictation:command", { action: "prepare" });
  assert.equal(pressed(), true);
  assert.equal(panel.tracks.length, 1, "o microfone já abre ao apertar");
  await panel.send("dictation:command", { action: "release" });
  assert.equal(pressed(), false);
  assert.equal(panel.tracks[0].stopped, true);

  // Mesmo que ninguém avise que as teclas subiram: acesas é microfone aberto.
  await panel.send("dictation:command", { action: "prepare" });
  await panel.pass(2_400);
  assert.equal(pressed(), true);
  await panel.pass(100);
  assert.equal(pressed(), false);
  assert.equal(panel.tracks[1].stopped, true);
});

// O que foi dito antes de o painel saber que era um ditado também conta.
test("o que o microfone ouve entre apertar e começar entra no ditado", async (t) => {
  const panel = await openPanel(t);
  await panel.send("dictation:command", { action: "prepare" });
  panel.speak(6);
  await panel.send("dictation:command", { action: "start" });
  await panel.send("dictation:command", { action: "stop" });
  await panel.pass(100);
  assert.equal(runs(panel)[0].audio.byteLength, 6 * 160 * 2 + 44);
});

test("a gravação que chega ao limite avisa, para sozinha e é transcrita", async (t) => {
  const panel = await openPanel(t, { settings: { maxRecordingSeconds: 60 } });
  await record(panel);
  await panel.pass(51_000);
  assert.match(text("statusDetail"), /O limite de 1 minuto está chegando/);
  assert.equal(byId("timer").classList.contains("is-urgent"), true);
  assert.equal(panel.capsule.hint, "countdown");
  await panel.pass(9_500);
  assert.equal(runs(panel).length, 1);
  assert.equal(byId("hero").dataset.state, "success");
});

test("gravação sem fala não chama o modelo", async (t) => {
  const panel = await openPanel(t);
  await panel.click("recordButton");
  panel.speak(40, 0.001);
  await panel.pass(3_250);
  assert.match(text("statusDetail"), /não está captando som/);
  await stop(panel);
  assert.equal(runs(panel).length, 0);
  assert.equal(text("status"), "Nada detectado");
  assert.equal(events(panel, "cancelled").at(-1).reason, "no-speech");
});

// ----- Tentar de novo -----

const failsOnce = (then) => {
  let failed = false;
  return () => {
    if (failed) return then;
    failed = true;
    throw new Error("O Parakeet não respondeu.");
  };
};

test("transcrição que falhou se repete com a mesma fala", async (t) => {
  const panel = await openPanel(t, {
    models: ["parakeet", "fast"],
    answers: { "transcription:run": failsOnce({ text: "Agora foi", autoPasted: false, reason: "manual-recording" }) },
  });
  assert.equal(byId("retryButton").hidden, true);
  await dictate(panel);
  assert.equal(byId("hero").dataset.state, "error");
  assert.equal(text("status"), "Falha na transcrição");
  assert.equal(text("statusDetail"), "O Parakeet não respondeu.");
  assert.equal(byId("retryButton").hidden, false);

  // A falha pode ter sido do modelo: a nova tentativa usa o que está escolhido.
  await panel.change("profileSelect", "fast");
  await panel.click("retryButton");
  const [first, second] = runs(panel);
  assert.deepEqual(second.audio, first.audio);
  assert.notEqual(second.runId, first.runId);
  assert.equal(second.profile, "fast");
  assert.equal(text("lastMessageText"), "Agora foi");
  assert.equal(byId("hero").dataset.state, "success");
  assert.equal(byId("retryButton").hidden, true);
  assert.equal(events(panel, "completed").length, 1);
});

test("a nova tentativa lembra que o microfone caiu no meio; o ditado seguinte, não", async (t) => {
  const panel = await openPanel(t, { answers: { "transcription:run": failsOnce({ text: "Metade", autoPasted: true }) } });
  await record(panel);
  panel.tracks.at(-1).onended();
  await panel.pass(100);
  await panel.click("retryButton");
  assert.equal(text("lastMessageText"), "Metade");
  assert.match(text("lastMessageMeta"), /microfone desconectou/);
  await dictate(panel);
  assert.doesNotMatch(text("lastMessageMeta"), /microfone desconectou/);
});

test("um ditado novo joga fora a fala da transcrição que falhou", async (t) => {
  const panel = await openPanel(t, { answers: { "transcription:run": failsOnce({ text: "Outro", autoPasted: true }) } });
  await dictate(panel);
  assert.equal(byId("retryButton").hidden, false);
  await record(panel);
  assert.equal(byId("retryButton").hidden, true);
  await panel.press("Escape");
  assert.equal(byId("retryButton").hidden, true);
  assert.equal(byId("recordButton").hidden, false);
});

test("Esc cancela a nova tentativa", async (t) => {
  const second = deferred();
  let attempts = 0;
  const panel = await openPanel(t, {
    answers: {
      "transcription:run": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("falhou");
        return second.promise;
      },
    },
  });
  await dictate(panel);
  await panel.click("retryButton");
  assert.equal(byId("hero").dataset.state, "processing");
  await panel.press("Escape");
  assert.deepEqual(panel.calls("transcription:cancel"), [runs(panel)[1].runId]);
  assert.match(text("status"), /cancelado/i);
  second.resolve({ text: "TARDE DEMAIS", autoPasted: true });
  await panel.pass(50);
  assert.equal(text("lastMessageText"), "");
});

test("sem espaço para o microfone de uma reunião e o ditado: a nova tentativa espera", async (t) => {
  const panel = await openPanel(t, {
    settings: { meetingCaptureMode: "mic" },
    answers: { "transcription:run": failsOnce({ text: "Agora foi", autoPasted: true }) },
  });
  await dictate(panel);
  await panel.send("meeting:command", { action: "start" });
  assert.equal(byId("retryButton").disabled, true);
  assert.equal(byId("recordButton").disabled, true);
  await panel.send("meeting:command", { action: "stop" });
  assert.equal(byId("retryButton").disabled, false);
  assert.equal(byId("retryButton").hidden, false);
  await panel.click("retryButton");
  assert.equal(text("lastMessageText"), "Agora foi");
});

// ----- Pelo teclado -----

// Um botão desativado perde o foco na hora: sem alguém cuidando disso, quem dita
// pelo teclado volta ao começo da página a cada ditado.
test("o foco acompanha o ditado, e Cancelar nunca o ganha sozinho", async (t) => {
  let answer = deferred();
  const panel = await openPanel(t, { answers: { "transcription:run": () => answer.promise } });
  const focused = () => document.activeElement.id;
  byId("recordButton").focus();
  await record(panel);
  assert.equal(focused(), "stopButton");
  await stop(panel);
  assert.equal(byId("discardRecordingButton").hidden, false);
  assert.equal(focused(), "hero");
  answer.reject(new Error("O Parakeet não respondeu."));
  await panel.pass(50);
  assert.equal(focused(), "retryButton");

  answer = deferred();
  await panel.click("retryButton");
  assert.equal(focused(), "hero");
  answer.resolve({ text: "Agora foi", autoPasted: true });
  await panel.pass(50);
  assert.equal(focused(), "recordButton");

  await record(panel);
  byId("discardRecordingButton").focus();
  await panel.click("discardRecordingButton");
  assert.equal(focused(), "recordButton");
});

// ----- As etapas na tela -----

test("as etapas do ditado acompanham o que main informa", async (t) => {
  const response = deferred();
  const panel = await openPanel(t, {
    settings: { revisionEnabled: true, revisionMode: "clean" },
    answers: { "transcription:run": () => response.promise },
  });
  const steps = () => byId("steps").children.map((step) =>
    `${step.querySelector(".step-label").textContent}: ${step.dataset.status}`);
  await dictate(panel);
  const [{ runId }] = runs(panel);
  assert.deepEqual(steps(), ["Fala: done", "Transcrição: active", "Revisão: todo", "Entrega: todo"]);
  await panel.send("transcription:progress", { stage: "revising", runId, mode: "clean" });
  assert.equal(text("status"), "Revisando com o Ollama local…");
  assert.deepEqual(steps(), ["Fala: done", "Transcrição: done", "Revisão: active", "Entrega: todo"]);
  // Um aviso atrasado, ou de outro ditado, não volta atrás.
  await panel.send("transcription:progress", { stage: "transcribing", runId });
  await panel.send("transcription:progress", { stage: "delivering", runId: "outro" });
  assert.equal(byId("hero").dataset.state, "revising");
  await panel.send("transcription:progress", { stage: "delivering", runId });
  assert.equal(byId("discardRecordingButton").hidden, true, "a colagem não se cancela");
  response.resolve({ text: "Oi", autoPasted: true });
  await panel.pass(50);
  assert.deepEqual(steps(), ["Fala: done", "Transcrição: done", "Revisão: done", "Entrega: done"]);
  await panel.pass(6_000);
  assert.equal(text("status"), "Pronto para gravar");
  assert.equal(byId("shortcutHint").hidden, false);
});

test("o descanso do ditado anterior não apaga as etapas do seguinte", async (t) => {
  const second = deferred();
  let asked = 0;
  const panel = await openPanel(t, {
    answers: { "transcription:run": () => (++asked === 1 ? { text: "Oi", autoPasted: true } : second.promise) },
  });
  await dictate(panel);
  await panel.pass(3_000);
  await dictate(panel);
  const shown = byId("steps").children.length;
  assert.notEqual(shown, 0);
  await panel.pass(4_000);
  assert.equal(byId("steps").children.length, shown);
  assert.equal(byId("hero").dataset.slot, "steps");
});
