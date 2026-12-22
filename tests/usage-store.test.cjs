const assert = require("node:assert/strict");
const test = require("node:test");
const { mkdir, mkdtemp, readFile, readdir, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { UsageStore, countWords } = require("../src/main/services/usage-store.cjs");

const NOW = new Date(2026, 9, 25, 12, 0);
const day = (date, hour = 12) => new Date(2026, 9, date, hour).getTime();

async function withStore(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lf-usage-"));
  const filePath = path.join(dir, "usage-stats.json");
  const open = () => new UsageStore({ filePath, clock: () => NOW });
  try {
    await run({ store: open(), open, filePath, dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("conta palavras sem os vazios", () => {
  assert.equal(countWords("  um  dois\n três "), 3);
  assert.equal(countWords("   "), 0);
  assert.equal(countWords(undefined), 0);
});

test("resume sete dias em ordem, com zeros, semana e total", async () => {
  await withStore(async ({ store }) => {
    await store.record({ text: "um dois três", at: day(25, 0), durationSeconds: 1.4 });
    await store.record({ text: "quatro", at: day(25, 23), durationSeconds: 1.4 });
    await store.record({ text: "cinco seis", at: day(19), durationSeconds: 10 });
    await store.record({ text: "fora da semana", at: day(18), durationSeconds: 5 });
    const summary = await store.summary();
    assert.deepEqual(summary.days.map((item) => item.date), [
      "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22",
      "2026-10-23", "2026-10-24", "2026-10-25",
    ]);
    assert.deepEqual(summary.days[6], {
      date: "2026-10-25", transcriptions: 2, words: 4, seconds: 3,
    });
    assert.deepEqual(summary.days[3], {
      date: "2026-10-22", transcriptions: 0, words: 0, seconds: 0,
    });
    assert.deepEqual(summary.week, { transcriptions: 3, words: 6, seconds: 13 });
    assert.deepEqual(summary.total, { transcriptions: 4, words: 9, seconds: 18 });
  });
});

test("guarda só números e continua a contagem ao reabrir", async () => {
  await withStore(async ({ store, open, filePath }) => {
    await Promise.all(Array.from({ length: 10 }, () =>
      store.record({ text: "segredo ditado", at: day(25), durationSeconds: 1 })));
    assert.equal((await readFile(filePath, "utf8")).includes("segredo"), false);
    const next = open();
    await next.record({ text: "mais um", at: day(25) });
    assert.deepEqual((await next.summary()).total, { transcriptions: 11, words: 22, seconds: 10 });
  });
});

test("ignora texto vazio e duração inválida", async () => {
  await withStore(async ({ store }) => {
    assert.equal(await store.record({ text: "  ", at: day(25), durationSeconds: 9 }), false);
    await store.record({ text: "ok", at: day(25), durationSeconds: Number.NaN });
    assert.deepEqual((await store.summary()).total, { transcriptions: 1, words: 1, seconds: 0 });
  });
});

test("semeia com o histórico uma única vez", async () => {
  await withStore(async ({ store, open }) => {
    const items = [{ text: "um dois", at: day(24) }, { text: "sem data", at: null }];
    assert.equal(await store.seedFromHistory(items), true);
    assert.equal(await store.seedFromHistory(items), false);
    assert.equal(await open().seedFromHistory(items), false);
    assert.deepEqual((await open().summary()).total, { transcriptions: 1, words: 2, seconds: 0 });
  });
});

test("arquivo danificado vira cópia; arquivo ilegível não é sobrescrito", async () => {
  await withStore(async ({ store, open, filePath, dir }) => {
    await writeFile(filePath, "{quebrado");
    await store.record({ text: "um", at: day(25) });
    const copy = (await readdir(dir)).find((name) => name.includes(".invalid-"));
    assert.equal(await readFile(path.join(dir, copy), "utf8"), "{quebrado");
    await rm(filePath);
    await mkdir(filePath);
    await assert.rejects(open().record({ text: "um", at: day(25) }));
    // The failure does not block the queue of a store that already loaded.
    assert.equal((await store.summary()).total.transcriptions, 1);
  });
});
