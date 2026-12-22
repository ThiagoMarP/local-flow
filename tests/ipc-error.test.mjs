import assert from "node:assert/strict";
import test from "node:test";
import { ipcErrorMessage } from "../src/renderer/ipc-error.js";

test("tira o prefixo do Electron e deixa a frase escrita para o usuário", () => {
  assert.equal(
    ipcErrorMessage(new Error("Error invoking remote method 'settings:update': Error: Ctrl+Alt+D já está em uso.")),
    "Ctrl+Alt+D já está em uso.",
  );
  assert.equal(
    ipcErrorMessage(new Error("Error invoking remote method 'setup:download': TypeError [ERR_X]: falhou")),
    "falhou",
  );
});

test("mensagem comum passa inteira", () => {
  assert.equal(ipcErrorMessage(new Error("Erro: disco cheio")), "Erro: disco cheio");
  assert.equal(ipcErrorMessage("texto solto"), "texto solto");
});

test("sem mensagem, usa a frase reserva", () => {
  assert.equal(ipcErrorMessage(new Error("")), "Não foi possível concluir. Tente de novo.");
  assert.equal(ipcErrorMessage(null, "Falhou aqui."), "Falhou aqui.");
});
