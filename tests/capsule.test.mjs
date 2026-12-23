import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { byId, installFakeDom, loadPage, settle } from "./fake-dom.mjs";

const html = await readFile(new URL("../src/renderer/capsule.html", import.meta.url), "utf8");
let pages = 0;

// A página da cápsula de verdade, com o processo principal de mentira.
async function openCapsule({ still = false } = {}) {
  const { window, Event } = installFakeDom();
  loadPage(html);
  const calls = [];
  const moves = [];
  let publish;
  Object.assign(window, {
    performance,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    matchMedia: () => ({ matches: still }),
    localFlow: {
      onUiState: (listener) => { publish = listener; },
      getUiState: async () => ({ state: "idle" }),
      capsuleHover: (inside) => calls.push(["hover", inside]),
      capsuleAction: (action) => calls.push(["action", action]),
    },
  });
  const capsule = byId("capsule");
  byId("bars").getContext = () => ({});
  for (const node of [capsule, byId("bars")]) {
    node.animate = (frames) => {
      const move = { id: node.id, frames, cancel() { this.cancelled = true; } };
      moves.push(move);
      return move;
    };
  }
  const visible = () => capsule.children.filter((part) => !part.hidden).map((part) => part.id);
  // Cada parte à vista ocupa 50 px: basta para ver a cápsula mudar de tamanho.
  Object.defineProperty(capsule, "offsetWidth", { get: () => visible().length * 50 });
  await import(`../src/renderer/capsule.js?page=${pages += 1}`);
  await settle();
  return {
    capsule, visible, calls, moves,
    send: (state) => publish({ level: 0, elapsedMs: 0, remainingMs: 0, message: "", hint: null, locked: false, manualPaste: false, ...state }),
    mouse: (type) => capsule.dispatchEvent(new Event(type)),
  };
}

test("cada estado mostra as barras e só mais o que tem a dizer", async () => {
  const { send, visible } = await openCapsule();
  const cases = [
    [{ state: "recording" }, ["bars"]],
    [{ state: "recording", locked: true }, ["lock", "bars"]],
    [{ state: "recording", hint: "esc" }, ["bars", "hint"], "Esc cancela"],
    [{ state: "recording", hint: "esc", locked: true }, ["lock", "bars", "hint"], "Esc cancela"],
    [{ state: "recording", hint: "countdown", remainingMs: 6200 }, ["bars", "hint"], "7 s"],
    [{ state: "processing" }, ["bars"]],
    [{ state: "revising" }, ["bars"]],
    [{ state: "success" }, ["bars"]],
    [{ state: "meeting", elapsedMs: 761_000 }, ["recordingDot", "bars", "hint"], "12:41"],
    [{ state: "meeting", elapsedMs: 6_012_000 }, ["recordingDot", "bars", "hint"], "100:12"],
    // Avisos ficam no lugar das barras. Sem som, o cadeado não ajuda ninguém.
    [{ state: "recording", hint: "silent", locked: true }, ["silentNotice"]],
    [{ state: "success", manualPaste: true }, ["pasteNotice"]],
    [{ state: "error", message: "Nenhum áudio foi capturado." }, ["errorNotice"]],
  ];
  for (const [state, parts, hint] of cases) {
    send(state);
    assert.deepEqual(visible(), parts, JSON.stringify(state));
    if (hint) assert.equal(byId("hint").textContent, hint);
  }
  assert.equal(byId("errorLabel").textContent, "Nenhum áudio captado");
});

test("só a contagem final fica em âmbar", async () => {
  const { send } = await openCapsule();
  send({ state: "recording", hint: "countdown", remainingMs: 3000 });
  assert.ok(byId("hint").classList.contains("urgent"));
  send({ state: "recording", hint: "esc" });
  assert.ok(!byId("hint").classList.contains("urgent"));
});

test("a cápsula se apaga com o que estava nela", async () => {
  const { capsule, send, visible } = await openCapsule();
  send({ state: "meeting", elapsedMs: 65_000 });
  send({ state: "idle" });
  assert.equal(capsule.dataset.state, "idle");
  assert.deepEqual(visible(), ["recordingDot", "bars", "hint"]);
  assert.equal(byId("hint").textContent, "01:05");
});

test("muda de tamanho deslizando, e aparece já no tamanho certo", async () => {
  const { send, moves } = await openCapsule();
  send({ state: "recording", hint: "esc" });
  assert.deepEqual(moves, [], "ao aparecer não há de onde vir");
  send({ state: "recording", hint: "esc", level: 0.7 });
  assert.deepEqual(moves, [], "o nível do microfone não mexe no tamanho");
  send({ state: "recording" });
  assert.deepEqual(moves.map(({ id }) => id), ["bars", "capsule"]);
  assert.deepEqual(moves[1].frames, { width: ["100px", "50px"] });
  // Uma mudança no meio da outra parte de onde a cápsula está.
  send({ state: "recording", locked: true });
  assert.ok(moves[0].cancelled && moves[1].cancelled);
  assert.deepEqual(moves.at(-1).frames, { width: ["50px", "100px"] });
});

test("com as animações do Windows desligadas o tamanho muda na hora", async () => {
  const { send, moves, visible } = await openCapsule({ still: true });
  send({ state: "recording", hint: "esc" });
  send({ state: "recording" });
  assert.deepEqual(visible(), ["bars"]);
  assert.deepEqual(moves, []);
});

test("o clique abre o erro, dispensa o Ctrl+V e nada mais", async () => {
  const { capsule, send, calls } = await openCapsule();
  const clicked = (node) => {
    calls.length = 0;
    node.click();
    return calls;
  };
  for (const state of [{ state: "recording" }, { state: "processing" }, { state: "success" }, { state: "meeting" }]) {
    send(state);
    assert.deepEqual(clicked(capsule), [], state.state);
    assert.ok(!capsule.classList.contains("clickable"));
  }
  send({ state: "error", message: "boom" });
  assert.ok(capsule.classList.contains("clickable"));
  assert.deepEqual(clicked(capsule), [["action", "open"]]);
  assert.deepEqual(clicked(byId("discardButton")), [["action", "discard"]], "o X não abre o painel junto");
  send({ state: "success", manualPaste: true });
  assert.deepEqual(clicked(capsule), [["action", "confirm"]]);
});

// O principal esquece o mouse a cada estado novo, e um aviso que troca debaixo
// do cursor parado não dispara outra entrada.
test("avisa de novo que o mouse está em cima quando um aviso troca o outro", async () => {
  const { send, mouse, calls } = await openCapsule();
  send({ state: "error", message: "boom" });
  mouse("mouseenter");
  send({ state: "success", manualPaste: true });
  assert.deepEqual(calls, [["hover", true], ["hover", true]]);
  // Durante um ditado a janela não ouve o mouse: o que se sabia dele não vale.
  send({ state: "recording" });
  send({ state: "error", message: "boom" });
  assert.equal(calls.length, 2);
  mouse("mouseleave");
  assert.deepEqual(calls.at(-1), ["hover", false]);
});
