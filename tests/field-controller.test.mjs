import assert from "node:assert/strict";
import test from "node:test";
import { atomLook, createFieldController, createMotion, frameRate } from "../src/renderer/field-controller.js";

const run = (motion, seconds) => {
  for (let left = seconds; left > 0; left -= 0.04) motion.step(Math.min(0.04, left));
  return motion.values;
};

// A window with a clock that only moves when the test says so.
function fakeView({ reduced = false, focused = true } = {}) {
  let now = 1000;
  let lastId = 0;
  const timers = new Map();
  const frames = new Map();
  const listeners = {};
  const query = { matches: reduced, addEventListener: (type, handler) => { query.changed = handler; } };
  return {
    innerWidth: 200,
    innerHeight: 160,
    devicePixelRatio: 1,
    query,
    listeners,
    document: { hasFocus: () => focused },
    performance: { now: () => now },
    matchMedia: () => query,
    addEventListener: (type, handler) => { listeners[type] = handler; },
    setTimeout: (handler, wait) => { timers.set(++lastId, { handler, at: now + wait }); return lastId; },
    clearTimeout: (id) => timers.delete(id),
    requestAnimationFrame: (handler) => { frames.set(++lastId, handler); return lastId; },
    // The display shows a frame every 16 ms.
    advance(milliseconds) {
      for (const end = now + milliseconds; now < end; now += 1) {
        for (const [id, { handler, at }] of [...timers]) {
          if (at <= now && timers.delete(id)) handler();
        }
        if (now % 16) continue;
        for (const [id, handler] of [...frames]) {
          frames.delete(id);
          handler(now);
        }
      }
    },
  };
}

function fakeCanvas() {
  const canvas = {
    style: {},
    draws: 0,
    getContext: () => ({
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image) => { canvas.draws += 1; canvas.image = image; },
    }),
  };
  return canvas;
}

function start(options) {
  const view = fakeView(options);
  const [backdrop, atom, mark] = [fakeCanvas(), fakeCanvas(), fakeCanvas()];
  const field = createFieldController({ backdrop, atom, mark, view });
  const during = (milliseconds) => {
    const before = backdrop.draws;
    view.advance(milliseconds);
    return backdrop.draws - before;
  };
  field.setState("idle");
  view.advance(1500);
  return { field, view, backdrop, atom, mark, during };
}

test("o fundo só anima quando alguém pode ver", () => {
  const seen = { state: "idle", visible: true, focused: true, reducedMotion: false, settling: false };
  assert.equal(frameRate(seen), 15);
  assert.equal(frameRate({ ...seen, focused: false }), 0);
  assert.equal(frameRate({ ...seen, state: "recording" }), 24);
  assert.equal(frameRate({ ...seen, state: "processing", focused: false }), 12);
  assert.equal(frameRate({ ...seen, settling: true, focused: false }), 12);
  assert.equal(frameRate({ ...seen, state: "recording", visible: false }), 0);
  assert.equal(frameRate({ ...seen, state: "recording", reducedMotion: true }), 0);
});

test("o ritmo real acompanha o estado da janela", () => {
  const { field, during } = start();
  const idle = during(2000);
  assert.ok(idle >= 26 && idle <= 32, `${idle} quadros em 2 s parado`);

  field.setPresence({ focused: false });
  during(100);
  assert.equal(during(3000), 0, "janela atrás de outra não desenha");

  field.setState("recording");
  const behind = during(2000);
  assert.ok(behind >= 20 && behind <= 26, `${behind} quadros em 2 s ouvindo sem foco`);

  field.setPresence({ visible: false });
  during(100);
  assert.equal(during(3000), 0, "janela escondida não desenha");
  field.setState("processing");
  assert.equal(during(1000), 0);

  field.setPresence({ visible: true, focused: true });
  assert.ok(during(1000) >= 20, "volta a desenhar quando reaparece");
});

test("com movimento reduzido cada mudança vira uma imagem parada", () => {
  const { field, view, during } = start({ reduced: true });
  assert.equal(during(2000), 0);
  field.setState("recording");
  assert.equal(during(2000), 1);
  field.setLevel(1);
  assert.equal(during(500), 0);
  field.setScene(false);
  assert.equal(during(500), 1);

  view.query.matches = false;
  view.query.changed();
  assert.ok(during(1000) > 10, "ligar o movimento de novo não exige reabrir a janela");
});

test("fora do Início sobra a luz do canto e a logo grande para de ser desenhada", () => {
  const { field, atom, during } = start();
  field.setScene(false);
  during(1000);
  const before = atom.draws;
  assert.ok(during(1000) > 10);
  assert.equal(atom.draws, before);
  field.setScene(true);
  during(1000);
  assert.ok(atom.draws > before);
});

test("as células têm um número inteiro de pixels da tela em qualquer escala", () => {
  const { field, view, backdrop, atom, mark } = start();
  for (const ratio of [1, 1.25, 1.5, 1.75, 2]) {
    view.devicePixelRatio = ratio;
    view.listeners.resize();
    view.advance(50);
    for (const [canvas, least] of [[backdrop, 200], [atom, 130]]) {
      const cell = parseFloat(canvas.style.width) / canvas.width * ratio;
      assert.ok(Math.abs(cell - Math.round(cell)) < 1e-6, `${ratio}: célula de ${cell} px`);
      assert.ok(parseFloat(canvas.style.width) >= least);
    }
    assert.equal(mark.width, Math.round(20 * ratio));
  }
  field.setLayout({ focus: { x: 100, y: 60, rx: 90, ry: 80 }, fade: null, atom: 104 });
  view.advance(50);
  assert.ok(Math.abs(parseFloat(atom.style.width) - 104) <= 2);
  assert.equal(atom.width % 2, 0);
});

test("num monitor grande as células crescem em vez de se multiplicarem", () => {
  const { view, backdrop } = start();
  const at = (width, height) => {
    Object.assign(view, { innerWidth: width, innerHeight: height });
    view.listeners.resize();
    view.advance(50);
    return { cells: backdrop.width * backdrop.height, cell: parseFloat(backdrop.style.width) / backdrop.width };
  };
  assert.equal(at(880, 720).cell, 5);
  assert.equal(at(1440, 810).cell, 5);
  for (const [width, height] of [[2560, 1400], [3840, 2160]]) {
    const { cells, cell } = at(width, height);
    assert.ok(cells <= 62_000, `${width}: ${cells} células`);
    assert.ok(cell > 5);
    assert.ok(parseFloat(backdrop.style.width) >= width);
  }
});

test("a luz corre para dentro ao transcrever e nunca acumula", () => {
  const motion = createMotion();
  motion.setState("processing");
  assert.ok(run(motion, 0.5).pull > 3);
  assert.ok(Math.abs(run(motion, 60).pull - 36) < 0.5);
  motion.setState("revising");
  assert.ok(run(motion, 20).pull < -19);
  motion.setState("idle");
  assert.ok(Math.abs(run(motion, 20).pull) < 0.5);
  assert.equal(motion.settling, false);
});

test("a voz acende rápido, apaga devagar e só vale enquanto ouve", () => {
  const motion = createMotion();
  motion.setLevel(1);
  assert.equal(run(motion, 1).level, 0);
  motion.setState("recording");
  motion.setLevel(4);
  const loud = run(motion, 0.12).level;
  assert.ok(loud > 0.8 && loud <= 1);
  motion.setLevel(0);
  assert.ok(run(motion, 0.12).level > 0.4);
  motion.setLevel(1);
  motion.setState("processing");
  assert.ok(run(motion, 2).level < 0.01);
});

test("texto entregue solta um anel e o erro fica vermelho por pouco tempo", () => {
  const motion = createMotion();
  motion.setState("success");
  assert.equal(motion.values.ring, 1);
  assert.equal(run(motion, 1).ring, 0);
  motion.setState("error");
  assert.equal(run(motion, 1).red, true);
  assert.equal(run(motion, 1).red, false);
  assert.equal(motion.settling, false);
});

test("voltar de uma pausa longa não dá salto", () => {
  const motion = createMotion();
  motion.setState("idle");
  const { flow } = run(motion, 1);
  motion.step(3600);
  assert.ok(motion.values.flow - flow < 0.1);
});

test("a logo ganha o segundo elétron e o pulso só quando trabalha", () => {
  const values = { angle: 1, level: 0.5 };
  assert.equal(atomLook("idle", values).electrons, undefined);
  assert.equal(atomLook("recording", values).electrons, 2);
  assert.equal(atomLook("recording", values).pulse, 0.5);
  assert.equal(atomLook("error", values).red, true);
});
