const assert = require("node:assert/strict");
const test = require("node:test");
const {
  ToggleDictationController,
} = require("../src/main/shortcut-controller.cjs");

test("primeiro toque inicia e segundo encerra", async () => {
  let now = 1000;
  const events = [];
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "42" }),
    onStart: async (target) => events.push(["start", target.hwnd]),
    onStop: async (target) => events.push(["stop", target.hwnd]),
  });

  assert.equal((await controller.toggle()).action, "start");
  assert.equal(controller.state, "recording");
  now += 700;
  assert.equal((await controller.toggle()).action, "stop");
  assert.equal(controller.state, "processing");
  controller.complete();
  assert.equal(controller.state, "idle");
  assert.deepEqual(events, [
    ["start", "42"],
    ["stop", "42"],
  ]);
});

test("ignora repetição automática dentro do debounce", async () => {
  let now = 1000;
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "1" }),
    onStart: async () => {},
    onStop: async () => {},
  });

  await controller.toggle();
  now += 100;
  const result = await controller.toggle();
  assert.equal(result.accepted, false);
  assert.equal(result.reason, "debounce");
  assert.equal(controller.state, "recording");
});

test("não aceita terceiro toque durante processamento", async () => {
  let now = 1000;
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "1" }),
    onStart: async () => {},
    onStop: async () => {},
  });

  await controller.toggle();
  now += 700;
  await controller.toggle();
  now += 700;
  const result = await controller.toggle();
  assert.equal(result.accepted, false);
  assert.equal(result.reason, "busy");
});

test("destrava quando o renderer voltou ao repouso após uma falha", async () => {
  let now = 1000;
  const events = [];
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "7" }),
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
  });

  await controller.toggle(); // start -> recording
  controller.notifyRendererState("recording");
  now += 700;
  await controller.toggle(); // stop -> processing
  assert.equal(controller.state, "processing");

  // O ditado não gerou áudio: o renderer voltou ao repouso (erro), mas nenhum
  // complete() chegou. Sem a recuperação o controller ficaria preso.
  controller.notifyRendererState("error");
  now += 700;
  const result = await controller.toggle();
  assert.equal(result.action, "start");
  assert.equal(controller.state, "recording");
  assert.deepEqual(events, ["start", "stop", "start"]);
});

test("não destrava enquanto o renderer ainda transcreve", async () => {
  let now = 1000;
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "7" }),
    onStart: async () => {},
    onStop: async () => {},
  });

  await controller.toggle();
  controller.notifyRendererState("recording");
  now += 700;
  await controller.toggle(); // -> processing
  controller.notifyRendererState("processing");
  now += 700;
  const result = await controller.toggle();
  assert.equal(result.accepted, false);
  assert.equal(result.reason, "busy");
  assert.equal(controller.state, "processing");
});

test("recomeça quando o início nunca chegou ao renderer", async () => {
  let now = 1000;
  const events = [];
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "7" }),
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
  });

  await controller.toggle(); // start -> recording, mas o renderer ignorou
  controller.notifyRendererState("idle");
  now += 700;
  const result = await controller.toggle();
  assert.equal(result.action, "start");
  assert.equal(controller.state, "recording");
  assert.deepEqual(events, ["start", "start"]);
});

test("descarte solta o atalho e a liberação da tecla não transcreve", async () => {
  const events = [];
  const controller = new ToggleDictationController({
    captureTarget: async () => ({ hwnd: "7" }),
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
  });

  await controller.start();
  controller.fail(); // dictation:event cancelled, enviado pelo botão Descartar
  const release = await controller.stop(); // onHoldStop do Ctrl+Win

  assert.equal(controller.state, "idle");
  assert.equal(release.accepted, false);
  assert.deepEqual(events, ["start"]);
});

test("Escape durante busca da janela impede início tardio", async () => {
  let resolveTarget;
  const events = [];
  const controller = new ToggleDictationController({
    captureTarget: () => new Promise((resolve) => { resolveTarget = resolve; }),
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
  });

  const start = controller.start();
  assert.equal(controller.state, "starting");
  controller.fail();
  resolveTarget({ hwnd: "7" });
  const result = await start;
  assert.equal(result.accepted, false);
  assert.equal(result.reason, "cancelled");
  assert.equal(controller.state, "idle");
  assert.deepEqual(events, []);
});

test("resultado tardio do ditado A não assume o controle do ditado B", async () => {
  let nextTarget = 0;
  const controller = new ToggleDictationController({
    captureTarget: async () => ({ hwnd: String(++nextTarget) }),
    onStart: async () => {},
    onStop: async () => {},
  });

  await controller.start();
  await controller.stop();
  const generationA = controller.generation;
  const targetA = controller.target;
  assert.equal(controller.ownsProcessing(generationA, targetA), true);

  controller.fail(); // Escape cancelou A, mas o subprocesso ainda pode encerrar depois.
  await controller.start();
  assert.equal(controller.ownsProcessing(generationA, targetA), false);
  await controller.stop();
  assert.equal(controller.ownsProcessing(generationA, targetA), false);
  assert.equal(controller.ownsProcessing(controller.generation, controller.target), true);
});

// A bandeja tira o foco do app do usuário: a janela em primeiro plano naquele
// momento não é onde colar. Quem chama informa o destino e a captura é pulada.
test("toggle com destino informado não captura a janela em foco", async () => {
  let captures = 0;
  const events = [];
  const tray = { hwnd: null, isSelf: false };
  const controller = new ToggleDictationController({
    captureTarget: async () => { captures += 1; return { hwnd: "42" }; },
    onStart: async (target) => events.push(target),
    onStop: async () => {},
  });
  const result = await controller.toggle({ target: tray });
  assert.equal(result.action, "start");
  assert.equal(captures, 0);
  assert.equal(events[0], tray);
  assert.equal(controller.target, tray);
});

// A cápsula mostra um cadeado quando a gravação está travada (tocar 2×, atalho
// alternativo, bandeja) e nada quando o usuário está segurando o Ctrl+Win.
test("sabe se a gravação atual é de segurar ou travada", async () => {
  let now = 1000;
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "42" }),
    onStart: async () => {},
    onStop: async () => {},
  });
  assert.equal(controller.isHoldGesture(), false);
  await controller.start();
  assert.equal(controller.isHoldGesture(), true);
  await controller.stop();
  // O fim da última palavra ainda está sendo captado: sem piscar o cadeado.
  assert.equal(controller.isHoldGesture(), true);
  controller.complete();
  assert.equal(controller.isHoldGesture(), false);

  now += 1000;
  await controller.toggle();
  assert.equal(controller.state, "recording");
  assert.equal(controller.isHoldGesture(), false);
  controller.fail();
  assert.equal(controller.isHoldGesture(), false);
});

test("soltar as teclas durante a busca da janela encerra a gravação", async () => {
  let resolveTarget;
  const events = [];
  const controller = new ToggleDictationController({
    captureTarget: () => new Promise((resolve) => { resolveTarget = resolve; }),
    onStart: async (target) => events.push(["start", target.hwnd]),
    onStop: async (target) => events.push(["stop", target.hwnd]),
  });

  const start = controller.start();
  assert.equal((await controller.stop()).accepted, true);
  resolveTarget({ hwnd: "7" });
  assert.equal((await start).action, "stop");
  assert.deepEqual(events, [["start", "7"], ["stop", "7"]]);
  assert.equal(controller.state, "processing");

  // O pedido de parada vale só para aquele gesto.
  controller.complete();
  const next = controller.start();
  resolveTarget({ hwnd: "8" });
  await next;
  assert.equal(controller.state, "recording");
});

test("Escape depois de soltar durante a busca da janela descarta tudo", async () => {
  let resolveTarget;
  const events = [];
  const controller = new ToggleDictationController({
    captureTarget: () => new Promise((resolve) => { resolveTarget = resolve; }),
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
  });
  const start = controller.start();
  await controller.stop();
  controller.fail();
  resolveTarget({ hwnd: "7" });
  assert.equal((await start).reason, "cancelled");
  assert.deepEqual(events, []);
  assert.equal(controller.stopRequested, false);
});

// O renderer está em repouso enquanto a janela é procurada: isso não é um
// ditado perdido, e o segundo toque quer encerrar, não recomeçar.
test("toque durante a busca da janela encerra em vez de recomeçar", async () => {
  let now = 1000;
  let resolveTarget;
  let captures = 0;
  const events = [];
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: () => {
      captures += 1;
      return new Promise((resolve) => { resolveTarget = resolve; });
    },
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
  });
  controller.notifyRendererState("success");
  const start = controller.toggle();
  now += 1000;
  await controller.toggle();
  resolveTarget({ hwnd: "7" });
  await start;
  assert.equal(captures, 1);
  assert.deepEqual(events, ["start", "stop"]);
});

// Tecla presa: a primeira repetição chega depois do atraso do teclado (500 ms
// no padrão do Windows) e as outras a cada ~33 ms.
test("segurar o atalho alternativo conta como um toque só", async () => {
  let now = 0;
  const events = [];
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "1" }),
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
  });
  await controller.toggle();
  controller.notifyRendererState("recording");
  for (now = 500; now <= 5000; now += 33) await controller.toggle();
  assert.deepEqual(events, ["start"]);

  now += 700; // soltou e apertou de novo
  await controller.toggle();
  assert.deepEqual(events, ["start", "stop"]);
});

test("gravação encerrada pelo renderer passa a processamento com o mesmo destino", async () => {
  const target = { hwnd: "42" };
  const stops = [];
  const controller = new ToggleDictationController({
    captureTarget: async () => target,
    onStart: async () => {},
    onStop: async () => stops.push("stop"),
  });
  controller.markProcessing();
  assert.equal(controller.state, "idle");
  await controller.start();
  controller.markProcessing();
  assert.equal(controller.state, "processing");
  assert.equal(controller.ownsProcessing(controller.generation, target), true);
  // A liberação das teclas chega depois e não manda outra parada.
  assert.equal((await controller.stop()).accepted, false);
  assert.deepEqual(stops, []);
});

// A reunião e o ditado disputam o microfone: vale para todos os gestos.
test("não inicia quando canStart recusa, mas ainda encerra", async () => {
  let now = 1000;
  let allowed = false;
  let asked = 0;
  const events = [];
  const controller = new ToggleDictationController({
    clock: () => now,
    captureTarget: async () => ({ hwnd: "1" }),
    onStart: async () => events.push("start"),
    onStop: async () => events.push("stop"),
    canStart: () => { asked += 1; return allowed; },
  });
  assert.equal((await controller.start()).reason, "blocked");
  assert.equal((await controller.stop()).accepted, false);
  assert.equal((await controller.toggle()).reason, "blocked");
  assert.equal(controller.state, "idle");
  assert.deepEqual(events, []);

  // Tecla presa não repete o aviso ao usuário.
  now += 100;
  await controller.toggle();
  assert.equal(asked, 2);

  allowed = true;
  now += 1000;
  await controller.toggle();
  allowed = false;
  now += 1000;
  await controller.toggle();
  assert.deepEqual(events, ["start", "stop"]);
});

// "Parar e transcrever" da bandeja com a gravação iniciada pelo botão do painel.
test("primeiro toque encerra a gravação que o painel iniciou", async () => {
  const events = [];
  const tray = { hwnd: null, isSelf: false };
  const controller = new ToggleDictationController({
    captureTarget: async () => ({ hwnd: "42" }),
    onStart: async () => events.push("start"),
    onStop: async (target) => events.push(["stop", target]),
  });
  controller.notifyRendererState("recording");
  const result = await controller.toggle({ target: tray });
  assert.equal(result.action, "stop");
  assert.equal(controller.state, "processing");
  assert.deepEqual(events, [["stop", tray]]);
});
