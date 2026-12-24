import test from "node:test";
import assert from "node:assert/strict";
import { createDictationSteps } from "../src/renderer/dictation-steps.js";

function clock() {
  let time = 0;
  return { now: () => time, wait: (ms) => { time += ms; } };
}
const summary = (steps) => steps.list.map(({ id, status, note }) => `${id} ${status} ${note}`.trim());

test("cada etapa mostra o tempo que levou de verdade", () => {
  const time = clock();
  const steps = createDictationSteps(time);
  steps.begin({ speechMs: 6_400, revise: true });
  assert.deepEqual(summary(steps), [
    "speech done 6,4 s", "transcription active", "revision todo", "delivery todo",
  ]);
  time.wait(800);
  steps.advance("revising");
  time.wait(1_900);
  steps.advance("delivering");
  assert.deepEqual(summary(steps), [
    "speech done 6,4 s", "transcription done 0,8 s", "revision done 1,9 s", "delivery active",
  ]);
  steps.finish("colado");
  assert.equal(steps.list.at(-1).status, "done");
  assert.equal(steps.list.at(-1).note, "colado");
});

test("sem revisão, a etapa nem aparece", () => {
  const steps = createDictationSteps(clock());
  steps.begin({ speechMs: 1_000 });
  assert.deepEqual(steps.list.map((step) => step.id), ["speech", "transcription", "delivery"]);
  // O motor avisou de uma revisão que não estava prevista: nada muda.
  steps.advance("revising");
  assert.equal(steps.list[1].status, "active");
});

test("revisão prevista que não aconteceu fica marcada como dispensada", () => {
  const steps = createDictationSteps(clock());
  steps.begin({ revise: true });
  steps.advance("delivering");
  assert.equal(steps.list[2].status, "skipped");
  assert.equal(steps.list[2].note, "não foi preciso");
});

test("um aviso atrasado não faz o ditado voltar", () => {
  const steps = createDictationSteps(clock());
  steps.begin({ revise: true });
  steps.advance("delivering");
  steps.advance("transcribing");
  steps.advance("revising");
  assert.equal(steps.list.at(-1).status, "active");
});

test("a falha fica na etapa em que aconteceu", () => {
  const steps = createDictationSteps(clock());
  steps.begin({ revise: true });
  steps.fail();
  assert.deepEqual(steps.list.map((step) => step.status), ["done", "failed", "todo", "todo"]);
  steps.clear();
  assert.deepEqual(steps.list, []);
});
