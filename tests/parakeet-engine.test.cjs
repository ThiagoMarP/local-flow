const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { engineEnv, engineSeesGpu, processorRunsParakeet } = require("../src/main/services/parakeet-engine.cjs");
const { runParakeetCli } = require("../src/main/services/parakeet-service.cjs");

// Sem o vulkan-1.dll do driver de vídeo, o motor nem abre. O Electron traz uma
// cópia na pasta dele, que só pode valer depois de tudo o que o Windows já tem.
test("o motor acha a cópia do Vulkan que vem com o aplicativo, por último", async () => {
  const own = path.dirname(process.execPath);
  const seen = await runParakeetCli(process.execPath, ["-e", "process.stdout.write(process.env.PATH)"]);
  assert.equal(seen, `${process.env.PATH}${path.delimiter}${own}`);
  assert.equal(engineEnv({ CHAVE: "1" }).CHAVE, "1");
});

test("o motor diz se há placa de vídeo, e sem resposta vale que há", async () => {
  const answer = (stdout) => engineSeesGpu("nemo-speech.exe", (_exe, _args, _options, done) => done(null, stdout, ""));
  assert.equal(await answer('{"accelerator_available": false}'), false);
  assert.equal(await answer('{"accelerator_available": true}'), true);
  assert.equal(await answer(""), true);
});

test("o nome da biblioteca que o whisper.cpp escolheu diz se o processador roda o Parakeet", async () => {
  const answer = (stderr, error = null) =>
    processorRunsParakeet("whisper-cli.exe", (_cli, _args, _options, done) => done(error, "", stderr));
  const loaded = (name) => `load_backend: loaded CPU backend from C:\\app\\whisper\\ggml-cpu-${name}.dll\nusage: ...`;
  for (const name of ["x64", "sse42", "sandybridge"]) assert.equal(await answer(loaded(name)), false, name);
  for (const name of ["haswell", "alderlake", "skylakex", "cascadelake"]) assert.equal(await answer(loaded(name)), true, name);
  // Sem resposta, o download continua sendo oferecido.
  assert.equal(await answer(""), true);
  assert.equal(await answer("", Object.assign(new Error("ENOENT"), { code: "ENOENT" })), true);
});
