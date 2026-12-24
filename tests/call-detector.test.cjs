const assert = require("node:assert/strict");
const test = require("node:test");
const { CallDetector, identifyCall } = require("../src/main/call-detector.cjs");

const app = (name, options = {}) => ({ name, capture: true, render: false, titles: [], ...options });

function setup(context) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  const detector = new CallDetector({
    onStart: (call) => events.push(`início ${call.label}`),
    onEnd: (call) => events.push(`fim ${call.label}`),
    startMs: 3000,
    endMs: 10000,
  });
  return { detector, events, tick: (ms) => context.mock.timers.tick(ms) };
}

test("reconhece os programas de chamada e ignora quem só usa o microfone", () => {
  const label = (item) => identifyCall(item)?.label ?? null;
  assert.equal(label(app("discord")), "Discord");
  assert.equal(label(app("zoom")), "Zoom");
  assert.equal(label(app("ms-teams")), "Teams");
  for (const name of ["local flow", "electron", "wispr flow", "obs64", "claude", "soundrecorder"]) {
    assert.equal(label(app(name)), null, name);
  }
  assert.equal(label(app("discord", { capture: false, render: true })), null);
});

test("no navegador, a chamada sai do título da página", () => {
  const label = (...titles) => identifyCall(app("chrome", { titles }))?.label ?? null;
  assert.equal(label("Meet - abc-defg-hij - Google Chrome"), "Google Meet");
  assert.equal(label("Meet: Alinhamento – Perfil 1 - Microsoft Edge"), "Google Meet");
  assert.equal(label("Gmail - Google Chrome", "Google Meet - Google Chrome"), "Google Meet");
  assert.equal(label("Reunião | Microsoft Teams - Google Chrome"), "Teams");
  assert.equal(label("ChatGPT - Google Chrome"), null);
  assert.equal(label("Meetup de Node - Google Chrome"), null);
  assert.equal(label(), null);
});

test("mensagem de voz não é chamada: ninguém fala do outro lado", () => {
  assert.equal(identifyCall(app("whatsapp")), null);
  assert.equal(identifyCall(app("whatsapp", { render: true })).label, "WhatsApp");
  assert.equal(identifyCall(app("chrome", { titles: ["(2) WhatsApp - Google Chrome"] })), null);
});

test("só vale depois de alguns segundos com o microfone aberto", (context) => {
  const { detector, events, tick } = setup(context);
  detector.update([app("discord")]);
  tick(2000);
  detector.update([]);
  tick(20000);
  assert.deepEqual(events, []);
  detector.update([app("discord")]);
  tick(3000);
  assert.deepEqual(events, ["início Discord"]);
  assert.deepEqual(detector.current(), [{ key: "discord", label: "Discord" }]);
});

test("trocar de aba ou de fone não encerra a chamada nem pergunta de novo", (context) => {
  const { detector, events, tick } = setup(context);
  detector.update([app("chrome", { titles: ["Meet - abc - Google Chrome"] })]);
  tick(3000);
  detector.update([app("chrome", { titles: ["Planilha - Google Chrome"] })]);
  tick(60000);
  detector.update([]);
  tick(9000);
  detector.update([app("chrome", { titles: ["Meet - abc - Google Chrome"] })]);
  tick(60000);
  assert.deepEqual(events, ["início Google Meet"]);
  detector.update([]);
  tick(10000);
  assert.deepEqual(events, ["início Google Meet", "fim Google Meet"]);
  assert.deepEqual(detector.current(), []);
});

test("mudo no programa, com o outro lado tocando, ainda é chamada", (context) => {
  const { detector, events, tick } = setup(context);
  detector.update([app("discord", { render: true })]);
  tick(3000);
  detector.update([app("discord", { capture: false, render: true })]);
  tick(60000);
  assert.deepEqual(events, ["início Discord"]);
  // No navegador o som pode ser de qualquer aba, então só o microfone conta.
  detector.reset();
  detector.update([app("chrome", { render: true, titles: ["Google Meet"] })]);
  tick(3000);
  detector.update([app("chrome", { capture: false, render: true })]);
  tick(10000);
  assert.deepEqual(events.slice(1), ["início Google Meet", "fim Google Meet"]);
});

test("duas chamadas são acompanhadas em separado, e reset esquece tudo", (context) => {
  const { detector, events, tick } = setup(context);
  detector.update([app("discord"), app("zoom")]);
  tick(3000);
  detector.update([app("zoom")]);
  tick(10000);
  assert.deepEqual(events, ["início Discord", "início Zoom", "fim Discord"]);
  detector.update([]);
  detector.reset();
  tick(10000);
  assert.equal(events.length, 3);
});
