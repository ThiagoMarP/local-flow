const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const { mkdtemp, readdir, rename, rm, writeFile } = require("node:fs/promises");
const { MeetingCaptureStore } = require("../src/main/services/meeting-capture-store.cjs");

function wav(seconds) {
  const bytes = seconds * 32000;
  const buffer = Buffer.alloc(44 + bytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + bytes, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(bytes, 40);
  return buffer;
}

test("salva blocos em ordem e recupera gravação interrompida após reinício", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "lf-meeting-chunks-"));
  try {
    const store = new MeetingCaptureStore({ baseDir: base });
    const { id } = await store.start({ mode: "mic" });
    await store.append({ id, index: 0, micWav: wav(10), systemWav: wav(0) });
    await store.append({ id, index: 1, micWav: wav(10), systemWav: wav(0) });
    // Simula queda depois do rename atômico do segundo bloco, antes de atualizar meta.json.
    await store.writeMeta(id, { ...(await store.readMeta(id)), chunkCount: 1, durationSeconds: 10 });
    const resumed = new MeetingCaptureStore({ baseDir: base });
    const [pending] = await resumed.recoverPending();
    assert.equal(pending.id, id);
    assert.equal(pending.state, "processing");
    assert.equal(pending.interrupted, true);
    assert.equal(pending.chunkCount, 2);
    assert.equal(pending.durationSeconds, 20);
    assert.equal(pending.systemSeconds, 0);
    assert.deepEqual((await readdir(path.join(base, id, "chunks"))).sort(), ["000000", "000001"]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("bloco inválido não avança a captura; não salva par incompleto", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "lf-meeting-chunks-"));
  try {
    const store = new MeetingCaptureStore({ baseDir: base });
    const { id } = await store.start();
    await assert.rejects(store.append({ id, index: 0, micWav: wav(10), systemWav: Buffer.from("bad") }), /vazio|formato|incompleto/);
    assert.equal((await store.readMeta(id)).chunkCount, 0);
    assert.deepEqual(await readdir(path.join(base, id, "chunks")), []);
    await assert.rejects(store.append({ id, index: 1, micWav: wav(10), systemWav: wav(10) }), /fora de ordem/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

async function withBase(run) {
  const base = await mkdtemp(path.join(os.tmpdir(), "lf-meeting-chunks-"));
  try {
    await run(base);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("arquivo ocupado por outro programa não encerra a gravação", () => withBase(async (base) => {
  let calls = 0;
  const store = new MeetingCaptureStore({ baseDir: base, renameImpl: async (from, to) => {
    if (++calls % 3) throw Object.assign(new Error("EPERM: rename"), { code: "EPERM" });
    return rename(from, to);
  } });
  const { id } = await store.start();
  await store.append({ id, index: 0, micWav: wav(1), systemWav: wav(1) });
  assert.equal((await store.complete(id)).chunkCount, 1);
}));

test("o mesmo bloco pode ser reenviado quando só o meta falhou", () => withBase(async (base) => {
  let failMeta = false;
  const store = new MeetingCaptureStore({ baseDir: base, renameImpl: async (from, to) => {
    if (failMeta && to.endsWith("meta.json")) throw Object.assign(new Error("EIO"), { code: "EIO" });
    return rename(from, to);
  } });
  const { id } = await store.start();
  const block = { id, index: 0, micWav: wav(1), systemWav: wav(1) };
  failMeta = true;
  await assert.rejects(store.append(block));
  failMeta = false;
  assert.equal((await store.append(block)).chunkCount, 1);
}));

test("meta e bloco danificados não perdem a reunião", () => withBase(async (base) => {
  const store = new MeetingCaptureStore({ baseDir: base });
  const { id } = await store.start();
  for (let index = 0; index < 3; index++) {
    await store.append({ id, index, micWav: wav(1), systemWav: wav(1) });
  }
  await writeFile(path.join(base, id, "meta.json"), Buffer.alloc(200));
  await writeFile(path.join(base, id, "chunks", "000001", "mic.wav"), Buffer.alloc(0));
  await writeFile(path.join(base, id, "chunks", "000001", "system.wav"), Buffer.alloc(0));
  const [pending] = await store.recoverPending();
  assert.equal(pending.id, id);
  assert.equal(pending.chunkCount, 3);
  assert.ok(pending.at > 0);
}));

test("reabrir guarda a transcrição anterior e recusa pedido repetido", () => withBase(async (base) => {
  const store = new MeetingCaptureStore({ baseDir: base });
  const { id } = await store.start();
  await store.append({ id, index: 0, micWav: wav(1), systemWav: wav(1) });
  await store.complete(id);
  await store.finish(id, { state: "partial", failures: [{ speaker: "mic" }], turns: 4 });
  const reopened = await store.reopen(id);
  assert.equal(reopened.state, "processing");
  assert.equal(reopened.previous.turns, 4);
  await assert.rejects(store.reopen(id), /já está sendo processada/);
}));

test("descarta só a captura sem nenhum áudio", () => withBase(async (base) => {
  const store = new MeetingCaptureStore({ baseDir: base });
  const empty = await store.start();
  const recorded = await store.start();
  await store.append({ id: recorded.id, index: 0, micWav: wav(1), systemWav: wav(1) });
  assert.equal(await store.discardEmpty(empty.id), true);
  assert.equal(await store.discardEmpty(recorded.id), false);
  assert.deepEqual(await readdir(base), [recorded.id]);
}));
