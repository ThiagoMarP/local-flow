const { createReadStream, createWriteStream } = require("node:fs");
const { createHash } = require("node:crypto");
const { lstat, mkdir, rename, rm, stat, statfs } = require("node:fs/promises");
const path = require("node:path");
const { Readable, Transform, Writable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { isBusyError, retryBusy } = require("./atomic-file.cjs");

const PROGRESS_INTERVAL_MS = 100;
// Left free after the download, so the system disk is never filled up.
const FREE_SPACE_MARGIN = 200 * 1024 * 1024;

// Whisper profiles match MODEL_FILES in whisper-service.cjs. Parakeet uses a
// separate engine. Every file is pinned to a revision, a size and a hash: a
// resumed download is only safe when the result can be verified. `replaces` is
// the file an earlier version of the app downloaded for the same profile. The
// panel lists the models in this order.
const MODEL_CATALOG = Object.freeze({
  parakeet: {
    profile: "parakeet",
    name: "Parakeet Ultra · veloz e preciso",
    file: "parakeet-ultra.q8_0.gguf",
    url: "https://huggingface.co/meaningwork/parakeet-ultra-gguf/resolve/bb2ab0a6c9ba509e28abb1d258bb74e65ec93512/parakeet-ultra.q8_0.gguf",
    approxBytes: 714456704,
    sha256: "e59fc6d24bfc07c904311c53f46accd51dbbbab25ec9f1faebbf89e9e3825322",
    replaces: {
      name: "Parakeet v3 · veloz e preciso",
      file: "parakeet-tdt-0.6b-v3.q8_0.gguf",
      approxBytes: 713975456,
    },
  },
  fast: {
    profile: "fast",
    name: "Small · rápido",
    file: "ggml-small-q5_1.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin",
    approxBytes: 190085487,
    sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
  },
  standard: {
    profile: "standard",
    name: "Medium · equilibrado",
    file: "ggml-medium-q5_0.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-medium-q5_0.bin",
    approxBytes: 539212467,
    sha256: "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",
  },
  accurate: {
    profile: "accurate",
    name: "Large V3 Turbo · precisão",
    file: "ggml-large-v3-turbo-q5_0.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin",
    approxBytes: 574041195,
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
  },
});

function resolveModelEntry(profile, catalog = MODEL_CATALOG) {
  const entry = Object.hasOwn(catalog, profile) ? catalog[profile] : null;
  if (!entry) {
    throw new Error(`Perfil de modelo inválido: ${profile}`);
  }
  return entry;
}

// What runs for this entry right now: its own file, or the one it replaces for
// as long as the new one is not here. Null when neither is complete.
async function findInstalledModel(modelsDir, entry) {
  for (const model of [entry, entry.replaces]) {
    if (!model) continue;
    const filePath = path.join(modelsDir, model.file);
    const info = await stat(filePath).catch(() => null);
    if (info?.isFile() && info.size === model.approxBytes) return { ...model, path: filePath };
  }
  return null;
}

function downloadError(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

// Turns a transport or disk failure into a sentence for the user. `started`
// tells a connection that never opened from one that dropped midway.
function describeFailure(error, { started }) {
  if (error?.code?.startsWith?.("MODEL_")) return error;
  if (error?.code === "ENOSPC") {
    return downloadError(
      "MODEL_NO_SPACE",
      "O espaço em disco acabou durante o download. Libere espaço e tente de novo.",
      error,
    );
  }
  if (isBusyError(error)) {
    return downloadError(
      "MODEL_FILE_BUSY",
      "Outro programa está usando o arquivo do modelo. Espere um pouco e tente de novo: o que já foi baixado será aproveitado.",
      error,
    );
  }
  // Disk errors carry a syscall of their own; network ones arrive from fetch
  // as a TypeError ("fetch failed", "terminated") or as a socket error.
  const networkError = /^(fetch failed|terminated)$/.test(error?.message || "") ||
    /^(UND_ERR|ECONN|ENET|EHOST|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_)/.test(error?.code || "");
  if (!networkError) return error;
  return started
    ? downloadError(
        "MODEL_CONNECTION_LOST",
        "A conexão caiu durante o download. Tente de novo para continuar de onde parou.",
        error,
      )
    : downloadError(
        "MODEL_OFFLINE",
        "Não foi possível conectar ao site do modelo. Confira a internet e tente de novo.",
        error,
      );
}

// Default network transport. Returns a Node Readable so the installer never has
// to know whether bytes came from fetch, a file, or a test fake. `offset` asks
// for the rest of a partial download; the reply says where its bytes start,
// which is 0 when the server ignored the request and sent the whole file.
async function fetchTransport(url, { signal, offset = 0, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    signal,
    redirect: "follow",
    headers: offset > 0 ? { Range: `bytes=${offset}-` } : {},
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, status: response.status, total: 0, offset: 0, stream: null };
  }
  let start = 0;
  let total = Number(response.headers.get("content-length")) || 0;
  if (response.status === 206) {
    const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(response.headers.get("content-range") || "");
    if (!range) {
      await response.body.cancel().catch(() => {});
      return { ok: false, status: 206, total: 0, offset: 0, stream: null };
    }
    start = Number(range[1]);
    total = Number(range[2]);
  }
  return {
    ok: true,
    status: response.status,
    total,
    offset: start,
    stream: Readable.fromWeb(response.body),
  };
}

async function freeDiskBytes(directory) {
  const info = await statfs(directory);
  return info.bavail * info.bsize;
}

async function fileSize(filePath) {
  try {
    return (await stat(filePath)).size;
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
}

// Old development builds could leave `models` as a Windows junction. If its
// target was later removed, mkdir sees the junction but downloads cannot open
// a file through it. Heal only that precise case: a valid directory (including
// a valid junction) is preserved, and a normal file still raises an error.
async function ensureWritableModelsDir(modelsDir) {
  try {
    const info = await stat(modelsDir);
    if (!info.isDirectory()) {
      throw new Error(`A pasta de modelos não é um diretório: ${modelsDir}`);
    }
    return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  try {
    const link = await lstat(modelsDir);
    if (!link.isSymbolicLink()) {
      throw new Error(`A pasta de modelos não pôde ser acessada: ${modelsDir}`);
    }
    await rm(modelsDir, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  await mkdir(modelsDir, { recursive: true });
}

class ModelInstaller {
  constructor({
    modelsDir,
    transport = fetchTransport,
    catalog = MODEL_CATALOG,
    freeBytes = freeDiskBytes,
    now = Date.now,
  } = {}) {
    if (!modelsDir) {
      throw new Error("modelsDir é obrigatório.");
    }
    this.modelsDir = modelsDir;
    this.transport = transport;
    this.catalog = catalog;
    this.freeBytes = freeBytes;
    this.now = now;
    this.active = new Map();
  }

  list() {
    return Object.values(this.catalog);
  }

  isDownloading(profile) {
    return this.active.has(profile);
  }

  async status() {
    const profiles = {};
    for (const entry of Object.values(this.catalog)) {
      const installed = await findInstalledModel(this.modelsDir, entry);
      const { name, file, approxBytes } = installed || entry;
      profiles[entry.profile] = {
        profile: entry.profile,
        name,
        file,
        approxBytes,
        available: Boolean(installed),
        bytes: installed ? approxBytes : 0,
        // What a download would bring while the replaced file is the one here.
        update: installed && file !== entry.file
          ? { name: entry.name, approxBytes: entry.approxBytes }
          : null,
        downloading: this.active.has(entry.profile),
      };
    }
    return profiles;
  }

  // Deletes the files that are no longer needed because the model that replaces
  // them was downloaded. For the start of the app: later, the engine may still
  // have one open.
  async removeReplaced() {
    for (const entry of Object.values(this.catalog)) {
      if (!entry.replaces) continue;
      const installed = await findInstalledModel(this.modelsDir, entry);
      if (installed?.file !== entry.file) continue;
      await rm(path.join(this.modelsDir, entry.replaces.file), { force: true });
    }
  }

  cancel(profile) {
    const controller = this.active.get(profile);
    if (controller) controller.abort();
    return Boolean(controller);
  }

  // Resolves to the installed file, or to { cancelled: true }. A connection
  // that drops leaves the `.part` file for the next attempt to continue; a
  // cancelled or damaged download removes it.
  async download(profile, { onProgress } = {}) {
    const entry = resolveModelEntry(profile, this.catalog);
    if (this.active.has(profile)) {
      throw new Error(`O modelo ${entry.name} já está sendo baixado.`);
    }
    const controller = new AbortController();
    this.active.set(profile, controller);
    const { signal } = controller;
    const target = path.join(this.modelsDir, entry.file);
    const temp = `${target}.part`;
    const report = this.progressReporter(entry, onProgress);
    const state = { started: false };

    try {
      await ensureWritableModelsDir(this.modelsDir);
      await this.fetchInto(temp, entry, { signal, report, state });
      signal.throwIfAborted();
      // An antivirus scanning the new file, or an engine that still has the
      // old one open, blocks this for a moment.
      await retryBusy(() => rename(temp, target));
      report(entry.approxBytes, { done: true });
      return { profile, file: entry.file, bytes: entry.approxBytes, path: target };
    } catch (error) {
      if (signal.aborted) {
        await rm(temp, { force: true }).catch(() => {});
        return { profile, cancelled: true };
      }
      const failure = describeFailure(error, state);
      if (["MODEL_NO_SPACE", "MODEL_DAMAGED"].includes(failure.code)) {
        await rm(temp, { force: true }).catch(() => {});
      }
      throw failure;
    } finally {
      this.active.delete(profile);
    }
  }

  // Leaves the complete, verified file at `temp`.
  async fetchInto(temp, entry, { signal, report, state }) {
    let offset = await fileSize(temp);
    if (offset > entry.approxBytes) offset = 0;
    let hash = createHash("sha256");
    if (offset > 0) {
      await pipeline(
        createReadStream(temp),
        new Writable({
          write(chunk, _encoding, callback) {
            hash.update(chunk);
            callback();
          },
        }),
        { signal },
      );
    }

    if (offset < entry.approxBytes) {
      await this.assertFreeSpace(entry, offset);
      signal.throwIfAborted();
      let response = await this.transport(entry.url, { signal, offset });
      if (offset > 0 && response.status === 416) {
        offset = 0;
        response = await this.transport(entry.url, { signal, offset });
      }
      const { ok, status, total, stream, offset: start = 0 } = response;
      if (!ok || !stream) {
        throw downloadError(
          "MODEL_HTTP",
          `Falha ao baixar ${entry.name}: resposta HTTP ${status || "desconhecida"}.`,
        );
      }
      // A login page of a public Wi-Fi also answers 200. Checked before the
      // partial file is touched.
      if ((total && total !== entry.approxBytes) || (start !== 0 && start !== offset)) {
        stream.destroy();
        throw downloadError(
          "MODEL_UNEXPECTED",
          `O site enviou um arquivo diferente do esperado para ${entry.name}. Confira a internet e tente de novo.`,
        );
      }
      if (start === 0) hash = createHash("sha256");
      let received = start;
      state.started = true;
      report(received);
      const counter = new Transform({
        transform: (chunk, _encoding, callback) => {
          received += chunk.length;
          hash.update(chunk);
          report(received);
          callback(null, chunk);
        },
      });
      await pipeline(
        stream,
        counter,
        createWriteStream(temp, { flags: start > 0 ? "a" : "w" }),
        { signal },
      );
      if (received !== entry.approxBytes) {
        throw downloadError(
          "MODEL_DAMAGED",
          `O download de ${entry.name} ficou incompleto (${received} bytes).`,
        );
      }
    }

    if (hash.digest("hex") !== entry.sha256) {
      throw downloadError(
        "MODEL_DAMAGED",
        `O download de ${entry.name} não passou na verificação de integridade. Tente de novo.`,
      );
    }
  }

  async assertFreeSpace(entry, offset) {
    let free;
    try {
      free = await this.freeBytes(this.modelsDir);
    } catch {
      return; // Unknown free space is no reason to refuse the download.
    }
    const missing = entry.approxBytes - offset + FREE_SPACE_MARGIN - free;
    if (missing > 0) {
      throw downloadError(
        "MODEL_LOW_SPACE",
        `Não há espaço em disco para baixar ${entry.name}. Libere mais ${Math.ceil(missing / 1024 / 1024)} MB e tente de novo.`,
      );
    }
  }

  // Chunks arrive hundreds of times a second and each report crosses to the
  // dashboard, so only ten a second go through. The final one always does.
  progressReporter(entry, onProgress) {
    let lastAt = -Infinity;
    return (received, { done = false } = {}) => {
      const now = this.now();
      if (!onProgress || (!done && now - lastAt < PROGRESS_INTERVAL_MS)) return;
      lastAt = now;
      onProgress({
        profile: entry.profile,
        name: entry.name,
        received,
        total: entry.approxBytes,
        ratio: Math.min(1, received / entry.approxBytes),
        done,
      });
    };
  }
}

module.exports = {
  MODEL_CATALOG,
  ModelInstaller,
  ensureWritableModelsDir,
  fetchTransport,
  findInstalledModel,
  resolveModelEntry,
};
