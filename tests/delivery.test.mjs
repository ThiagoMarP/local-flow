import assert from "node:assert/strict";
import test from "node:test";
import { capsuleErrorLabel } from "../src/renderer/capsule-labels.js";
import { describeDelivery } from "../src/renderer/delivery.js";

test("texto colado não deixa recado", () => {
  const delivery = describeDelivery({ autoPasted: true });
  assert.equal(delivery.state, "success");
  assert.equal(delivery.manualPaste, false);
});

test("texto que ficou só na área de transferência pede Ctrl+V", () => {
  for (const reason of ["target-focus-lost", "auto-paste-disabled", "manual-recording", "screen-locked", undefined]) {
    const delivery = describeDelivery({ autoPasted: false, reason });
    assert.equal(delivery.state, "success", String(reason));
    assert.equal(delivery.manualPaste, true, String(reason));
  }
});

// Sem o texto na área de transferência, mandar dar Ctrl+V colaria outra coisa.
test("área de transferência ocupada vira erro, sem mandar colar", () => {
  const delivery = describeDelivery({ autoPasted: false, reason: "clipboard-busy" });
  assert.equal(delivery.state, "error");
  assert.equal(delivery.manualPaste, false);
  assert.doesNotMatch(delivery.message, /Ctrl/);
  // A cápsula é estreita: o recado dela precisa caber.
  assert.equal(capsuleErrorLabel(delivery.capsule.message), delivery.capsule.message);
});
