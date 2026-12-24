const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createProcessor() {
  const messages = [];
  let Processor;
  const context = vm.createContext({
    Float32Array,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { onmessage: null, postMessage: (message) => messages.push(message) };
      }
    },
    registerProcessor: (_name, implementation) => { Processor = implementation; },
  });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../src/renderer/capture-worklet.js"), "utf8"),
    context,
  );
  const processor = new Processor();
  return {
    messages,
    feed: (blocks) => {
      for (let index = 0; index < blocks; index += 1) {
        processor.process([[new Float32Array(128).fill(0.5)]]);
      }
    },
    ask: (message) => processor.port.onmessage({ data: message }),
  };
}

test("flush entrega o quadro parcial e depois confirma", () => {
  const { messages, feed, ask } = createProcessor();
  feed(11); // um quadro de 1024 amostras e mais 3 blocos de 128
  assert.equal(messages.length, 1);
  ask("flush");
  assert.equal(messages.length, 3);
  assert.equal(messages[1].samples.length, 384);
  assert.equal(messages[1].peak, 0.5);
  assert.equal(messages[2].flushed, true);

  // Nada pendente: só a confirmação.
  ask("flush");
  assert.equal(messages.length, 4);
  assert.equal(messages[3].flushed, true);
});

test("reset descarta o quadro parcial sem responder", () => {
  const { messages, feed, ask } = createProcessor();
  feed(3);
  ask("reset");
  assert.equal(messages.length, 0);
  feed(8);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].samples.length, 1024);
});
