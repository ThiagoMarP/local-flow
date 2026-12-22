const assert = require("node:assert/strict");
const test = require("node:test");
const {
  LoginItemService,
} = require("../src/main/services/login-item-service.cjs");

test("configura inicialização de desenvolvimento com projeto", () => {
  let received;
  const app = {
    isPackaged: false,
    setLoginItemSettings: (settings) => {
      received = settings;
    },
    getLoginItemSettings: () => ({ openAtLogin: true }),
  };
  const service = new LoginItemService({
    app,
    projectRoot: "C:\\projeto",
  });
  const result = service.apply(true);
  assert.deepEqual(received, {
    openAtLogin: true,
    path: process.execPath,
    args: ["C:\\projeto", "--hidden"],
  });
  assert.equal(result.openAtLogin, true);
});

// Regravar a cada abertura religava o que o usuário desligou no Gerenciador
// de Tarefas.
test("abertura só grava quando a entrada difere da configuração", () => {
  let openAtLogin = true;
  const writes = [];
  const service = new LoginItemService({
    app: {
      isPackaged: true,
      setLoginItemSettings: (settings) => {
        writes.push(settings.openAtLogin);
        openAtLogin = settings.openAtLogin;
      },
      getLoginItemSettings: () => ({ openAtLogin }),
    },
  });
  service.sync(true);
  assert.deepEqual(writes, []);
  assert.equal(service.sync(false).openAtLogin, false);
  service.sync(false);
  assert.deepEqual(writes, [false]);
});
