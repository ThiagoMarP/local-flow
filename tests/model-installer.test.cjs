const assert = require("node:assert/strict");
const test = require("node:test");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");

const { lstat, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } = fs;
const {
  MODEL_CATALOG,
  ModelInstaller,
  ensureWritableModelsDir,
  fetchTransport,
  findInstalledModel,
  resolveModelEntry,
} = require("../src/main/services/model-installer.cjs");

async function withTempDir(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lf-models-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("resolveModelEntry rejeita perfil inválido", () => {
  assert.throws(() => resolveModelEntry("nope"), /Perfil de modelo inválido/);
});

test("o catálogo cobre Whisper e Parakeet", () => {
  assert.deepEqual(
    Object.keys(MODEL_CATALOG).sort(),
    ["accurate", "fast", "parakeet", "standard"],
  );
});

// Um erro aqui faria quem tem o v3 perder o ditado até baixar o Ultra.
test("o Parakeet Ultra substitui o v3 que as pessoas já baixaram", () => {
  assert.equal(MODEL_CATALOG.parakeet.name, "Parakeet Ultra · veloz e preciso");
  assert.deepEqual(MODEL_CATALOG.parakeet.replaces, {
    name: "Parakeet v3 · veloz e preciso",
    file: "parakeet-tdt-0.6b-v3.q8_0.gguf",
    approxBytes: 713975456,
  });
});

// Retomar um download só é seguro se o resultado puder ser conferido.
test("todo modelo tem revisão fixa, tamanho e hash", () => {
  for (const entry of Object.values(MODEL_CATALOG)) {
    assert.match(entry.url, /\/resolve\/[0-9a-f]{40}\//);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.ok(entry.approxBytes > 100_000_000);
  }
});

test("status reporta indisponível quando o arquivo não existe", async () => {
  await withTempDir(async (dir) => {
    const installer = new ModelInstaller({ modelsDir: dir });
    const status = await installer.status();
    assert.equal(Object.keys(status).length, 4);
    assert.equal(status.standard.available, false);
    assert.equal(status.standard.bytes, 0);
  });
});

test("repara junction quebrada da pasta de modelos", async () => {
  await withTempDir(async (dir) => {
    const modelsDir = path.join(dir, "models");
    const missingTarget = path.join(dir, "destino-removido");
    await symlink(missingTarget, modelsDir, "junction");

    await ensureWritableModelsDir(modelsDir);

    const info = await stat(modelsDir);
    assert.equal(info.isDirectory(), true);
    assert.equal((await lstat(modelsDir)).isSymbolicLink(), false);
  });
});

const PAYLOAD = Buffer.from("conteudo-falso-do-modelo-whisper".repeat(8));
const FILE = "fake.bin";
const CATALOG = {
  fast: {
    profile: "fast",
    name: "Falso",
    file: FILE,
    url: "https://example.test/fake.bin",
    approxBytes: PAYLOAD.length,
    sha256: createHash("sha256").update(PAYLOAD).digest("hex"),
  },
};

function reply(body, { status = 200, offset = 0, total = PAYLOAD.length } = {}) {
  return {
    ok: true,
    status,
    total,
    offset,
    stream: Buffer.isBuffer(body) ? Readable.from([body]) : body,
  };
}

const failure = (message, code) => Object.assign(new TypeError(message), { cause: { code } });

function createInstaller(modelsDir, transport, options = {}) {
  const requests = [];
  const installer = new ModelInstaller({
    modelsDir,
    catalog: CATALOG,
    freeBytes: async () => Number.MAX_SAFE_INTEGER,
    transport: async (url, request) => {
      requests.push(request.offset);
      return transport(request);
    },
    ...options,
  });
  return { installer, requests };
}

test("download grava o modelo, renomeia e emite progresso", async () => {
  await withTempDir(async (dir) => {
    const { installer } = createInstaller(dir, () => reply(PAYLOAD));
    const events = [];
    const result = await installer.download("fast", {
      onProgress: (progress) => events.push(progress),
    });
    assert.equal(result.bytes, PAYLOAD.length);
    assert.deepEqual(await readFile(path.join(dir, FILE)), PAYLOAD);
    assert.equal(events.at(-1).done, true);
    assert.equal(events.at(-1).ratio, 1);
    assert.equal(installer.isDownloading("fast"), false);
    assert.equal((await installer.status()).fast.available, true);
    assert.deepEqual(await readdir(dir), [FILE]);
  });
});

test("progresso passa no máximo dez vezes por segundo", async () => {
  await withTempDir(async (dir) => {
    let now = 0;
    const chunks = async function* () {
      for (const byte of PAYLOAD) {
        now += 5;
        yield Buffer.from([byte]);
      }
    };
    const { installer } = createInstaller(dir, () => reply(Readable.from(chunks())), {
      now: () => now,
    });
    const events = [];
    await installer.download("fast", { onProgress: (progress) => events.push(progress) });
    const seconds = (PAYLOAD.length * 5) / 1000;
    assert.ok(events.length <= seconds * 10 + 2, `${events.length} avisos`);
    assert.ok(events.length > 2);
    assert.equal(events.at(-1).done, true);
  });
});

test("resposta de erro do site propaga e não deixa parcial", async () => {
  await withTempDir(async (dir) => {
    const { installer } = createInstaller(dir, () => ({
      ok: false, status: 404, total: 0, stream: null,
    }));
    await assert.rejects(installer.download("fast"), /HTTP 404/);
    assert.deepEqual(await readdir(dir), []);
  });
});

test("arquivo incompleto ou diferente é recusado e apagado", async () => {
  await withTempDir(async (dir) => {
    const short = createInstaller(dir, () => reply(PAYLOAD.subarray(0, 5), { total: 0 }));
    await assert.rejects(short.installer.download("fast"), /incompleto/);
    const damaged = createInstaller(dir, () => reply(Buffer.alloc(PAYLOAD.length)));
    await assert.rejects(damaged.installer.download("fast"), /integridade/);
    assert.deepEqual(await readdir(dir), []);
  });
});

test("conexão que cai guarda o parcial e a próxima tentativa continua dele", async () => {
  await withTempDir(async (dir) => {
    let attempt = 0;
    const { installer, requests } = createInstaller(dir, ({ offset }) => {
      attempt += 1;
      if (attempt > 1) return reply(PAYLOAD.subarray(offset), { status: 206, offset });
      return reply(Readable.from((async function* () {
        yield PAYLOAD.subarray(0, 100);
        // Give the file stream time to write what arrived.
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw failure("terminated", "UND_ERR_SOCKET");
      })()));
    });
    await assert.rejects(installer.download("fast"), /A conexão caiu/);
    assert.equal((await stat(path.join(dir, `${FILE}.part`))).size, 100);
    const events = [];
    await installer.download("fast", { onProgress: (progress) => events.push(progress) });
    assert.deepEqual(requests, [0, 100]);
    assert.equal(events[0].received, 100);
    assert.deepEqual(await readFile(path.join(dir, FILE)), PAYLOAD);
  });
});

test("servidor sem retomada recomeça do zero", async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, `${FILE}.part`), "lixo antigo");
    const { installer, requests } = createInstaller(dir, () => reply(PAYLOAD));
    await installer.download("fast");
    assert.deepEqual(requests, [11]);
    assert.deepEqual(await readFile(path.join(dir, FILE)), PAYLOAD);
  });
});

test("retomada recusada com 416 pede o arquivo inteiro", async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, `${FILE}.part`), PAYLOAD.subarray(0, 20));
    const { installer, requests } = createInstaller(dir, ({ offset }) =>
      offset ? { ok: false, status: 416, total: 0, stream: null } : reply(PAYLOAD));
    await installer.download("fast");
    assert.deepEqual(requests, [20, 0]);
  });
});

test("parcial estragado é pego pelo hash e descartado", async () => {
  await withTempDir(async (dir) => {
    await writeFile(path.join(dir, `${FILE}.part`), Buffer.alloc(20));
    const { installer } = createInstaller(dir, ({ offset }) =>
      reply(PAYLOAD.subarray(offset), { status: 206, offset }));
    await assert.rejects(installer.download("fast"), /integridade/);
    assert.deepEqual(await readdir(dir), []);
  });
});

test("cancelar resolve como cancelado e apaga o parcial", async () => {
  await withTempDir(async (dir) => {
    const { installer } = createInstaller(dir, ({ signal }) =>
      reply(Readable.from((async function* () {
        yield PAYLOAD.subarray(0, 10);
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
      })())));
    const download = installer.download("fast", {
      onProgress: () => setImmediate(() => installer.cancel("fast")),
    });
    assert.deepEqual(await download, { profile: "fast", cancelled: true });
    assert.deepEqual(await readdir(dir), []);
    assert.equal(installer.isDownloading("fast"), false);
  });
});

test("sem internet vira uma frase em português", async () => {
  await withTempDir(async (dir) => {
    const { installer } = createInstaller(dir, () => {
      throw failure("fetch failed", "ENOTFOUND");
    });
    await assert.rejects(installer.download("fast"), (error) =>
      error.code === "MODEL_OFFLINE" && /Confira a internet/.test(error.message));
  });
});

test("falta de espaço é avisada antes e durante o download", async () => {
  await withTempDir(async (dir) => {
    const before = createInstaller(dir, () => reply(PAYLOAD), { freeBytes: async () => 0 });
    await assert.rejects(before.installer.download("fast"), /Libere mais 201 MB/);
    assert.deepEqual(before.requests, []);
    const during = createInstaller(dir, () => reply(Readable.from((async function* () {
      yield PAYLOAD.subarray(0, 10);
      throw Object.assign(new Error("write"), { code: "ENOSPC" });
    })())));
    await assert.rejects(during.installer.download("fast"), /espaço em disco acabou/);
    assert.deepEqual(await readdir(dir), []);
  });
});

// O antivírus abre o arquivo recém-baixado bem na hora de renomear.
test("modelo pronto não é baixado de novo quando a troca de nome falha", async () => {
  await withTempDir(async (dir) => {
    const target = path.join(dir, FILE);
    await fs.mkdir(target); // Renaming a file onto a directory fails as busy.
    const { installer, requests } = createInstaller(dir, () => reply(PAYLOAD));
    await assert.rejects(installer.download("fast"), (error) => error.code === "MODEL_FILE_BUSY");
    assert.equal((await stat(`${target}.part`)).size, PAYLOAD.length);
    // The lock ends during the retries of the second attempt.
    setTimeout(() => fs.rmdir(target), 120);
    await installer.download("fast");
    assert.deepEqual(requests, [0]);
    assert.deepEqual(await readFile(target), PAYLOAD);
  });
});

test("transporte pede e interpreta a faixa de bytes", async () => {
  const sent = [];
  const respond = (status, headers, body = "abc") => async (_url, options) => {
    sent.push(options.headers);
    return new Response(body, { status, headers });
  };
  const partial = await fetchTransport("https://example.test", {
    offset: 7,
    fetchImpl: respond(206, { "content-range": "bytes 7-9/10", "content-length": "3" }),
  });
  assert.deepEqual([partial.offset, partial.total, partial.status], [7, 10, 206]);
  partial.stream.destroy();
  const full = await fetchTransport("https://example.test", {
    fetchImpl: respond(200, { "content-length": "3" }),
  });
  assert.deepEqual([full.offset, full.total], [0, 3]);
  full.stream.destroy();
  const refused = await fetchTransport("https://example.test", {
    offset: 7, fetchImpl: respond(416, {}),
  });
  assert.deepEqual([refused.ok, refused.status], [false, 416]);
  assert.deepEqual(sent, [{ Range: "bytes=7-" }, {}, { Range: "bytes=7-" }]);
});

// ----- Um modelo que substitui outro -----

const OLD = { name: "Antigo", file: "old.bin", approxBytes: 3 };
const REPLACING = { fast: { ...CATALOG.fast, name: "Novo", replaces: OLD } };

test("o modelo antigo continua valendo até o novo chegar", async () => {
  await withTempDir(async (dir) => {
    const entry = REPLACING.fast;
    const { installer } = createInstaller(dir, () => reply(PAYLOAD), { catalog: REPLACING });
    assert.equal(await findInstalledModel(dir, entry), null);
    assert.equal((await installer.status()).fast.name, "Novo");

    await writeFile(path.join(dir, OLD.file), "abc");
    assert.equal((await findInstalledModel(dir, entry)).path, path.join(dir, OLD.file));
    const before = (await installer.status()).fast;
    assert.deepEqual(
      [before.name, before.available, before.bytes, before.approxBytes],
      ["Antigo", true, 3, 3],
    );
    assert.deepEqual(before.update, { name: "Novo", approxBytes: PAYLOAD.length });

    // Um arquivo pela metade não conta como instalado.
    await writeFile(path.join(dir, FILE), "abc");
    assert.equal((await findInstalledModel(dir, entry)).file, OLD.file);

    await installer.download("fast");
    assert.equal((await findInstalledModel(dir, entry)).path, path.join(dir, FILE));
    const after = (await installer.status()).fast;
    assert.deepEqual([after.name, after.available, after.update], ["Novo", true, null]);
  });
});

test("o arquivo antigo só sai do disco depois que o novo está lá", async () => {
  await withTempDir(async (dir) => {
    const { installer } = createInstaller(dir, () => reply(PAYLOAD), { catalog: REPLACING });
    await writeFile(path.join(dir, OLD.file), "abc");
    await writeFile(path.join(dir, "outro.bin"), "fica");
    await installer.removeReplaced();
    assert.deepEqual((await readdir(dir)).sort(), [OLD.file, "outro.bin"]);

    await installer.download("fast");
    // O motor ainda pode estar com o antigo aberto: baixar não apaga nada.
    assert.deepEqual((await readdir(dir)).sort(), [FILE, OLD.file, "outro.bin"]);
    await installer.removeReplaced();
    assert.deepEqual((await readdir(dir)).sort(), [FILE, "outro.bin"]);
    await installer.removeReplaced();
  });
});
