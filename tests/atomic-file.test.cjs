const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  readJsonObject,
  removeInvalidCopies,
  removeTempFiles,
  retryBusy,
  writeFileAtomic,
} = require("../src/main/services/atomic-file.cjs");

async function withDir(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lf-atomic-"));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const busy = (code = "EPERM") => Object.assign(new Error(code), { code });

test("insiste quando outro programa segura o arquivo por um instante", async () => {
  let calls = 0;
  const result = await retryBusy(async () => {
    calls += 1;
    if (calls < 3) throw busy(calls === 1 ? "EPERM" : "EBUSY");
    return "ok";
  }, [1, 1, 1]);
  assert.equal(result, "ok");
  assert.equal(calls, 3);
});

test("desiste depois das tentativas e não insiste em outros erros", async () => {
  let calls = 0;
  await assert.rejects(
    retryBusy(async () => { calls += 1; throw busy(); }, [1, 1]),
    { code: "EPERM" },
  );
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(
    retryBusy(async () => { calls += 1; throw busy("ENOSPC"); }, [1, 1]),
    { code: "ENOSPC" },
  );
  assert.equal(calls, 1);
});

test("gravações simultâneas nunca misturam conteúdo nem deixam temporário", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "nested", "data.json");
    const contents = Array.from({ length: 8 }, (_, index) => String(index).repeat(5000));
    await Promise.all(contents.map((content) => writeFileAtomic(file, content)));
    assert.ok(contents.includes(await fs.readFile(file, "utf8")));
    assert.deepEqual(await fs.readdir(path.dirname(file)), ["data.json"]);
  });
});

test("gravação que falha preserva o arquivo e apaga o temporário", async (t) => {
  await withDir(async (dir) => {
    const file = path.join(dir, "data.json");
    await fs.writeFile(file, "antigo");
    t.mock.method(fs, "rename", async () => { throw busy(); });
    await assert.rejects(writeFileAtomic(file, "novo", { delays: [1] }), { code: "EPERM" });
    assert.equal(await fs.readFile(file, "utf8"), "antigo");
    assert.deepEqual(await fs.readdir(dir), ["data.json"]);
  });
});

test("separa arquivo ausente, danificado e ilegível", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "data.json");
    assert.equal(await readJsonObject(file), null);
    for (const content of ["{quebrado", "", "[]", "null", "3"]) {
      await fs.writeFile(file, content);
      assert.deepEqual(await readJsonObject(file), { invalid: true });
    }
    await fs.writeFile(file, '{"a":1}');
    assert.deepEqual(await readJsonObject(file), { value: { a: 1 } });
    // A directory in the file's place cannot be read.
    await assert.rejects(readJsonObject(dir));
  });
});

test("limpezas só alcançam os arquivos irmãos certos", async () => {
  await withDir(async (dir) => {
    const file = path.join(dir, "data.json");
    for (const name of [
      "data.json",
      "data.json.1.tmp",
      "data.json.invalid-1",
      "other.json.1.tmp",
    ]) await fs.writeFile(path.join(dir, name), "x");
    await removeTempFiles(file);
    assert.deepEqual((await fs.readdir(dir)).sort(), [
      "data.json", "data.json.invalid-1", "other.json.1.tmp",
    ]);
    await removeInvalidCopies(file);
    assert.deepEqual((await fs.readdir(dir)).sort(), ["data.json", "other.json.1.tmp"]);
  });
});
