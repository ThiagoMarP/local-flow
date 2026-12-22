// Durable, bounded meeting capture. A committed chunk is one renamed directory
// containing both channels, so a crash cannot leave a half-pair in the queue.
const { randomUUID } = require("node:crypto");
const { access, mkdir, readdir, rename, rm, stat, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { validateWav } = require("../whisper-service.cjs");
const {
  parseFolderDate,
  readJsonObject,
  withFileRetry,
  writeFileAtomic,
} = require("./meeting-files.cjs");

const MAX_CHUNK_BYTES = 2 * 1024 * 1024; // comfortably above a 10-second 16 kHz WAV
const CAPTURE_ID = /^[\dTZ-]+-[a-f0-9]{8}$/;

function chunkName(index) {
  return String(index).padStart(6, "0");
}

function validChunk(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_CHUNK_BYTES) {
    throw new Error("Bloco de reunião inválido ou grande demais.");
  }
  if (buffer.length === 44) {
    if (buffer.toString("ascii", 0, 4) !== "RIFF" ||
      buffer.toString("ascii", 8, 12) !== "WAVE" ||
      buffer.toString("ascii", 36, 40) !== "data" ||
      buffer.readUInt32LE(24) !== 16000 ||
      buffer.readUInt16LE(22) !== 1 ||
      buffer.readUInt16LE(34) !== 16 ||
      buffer.readUInt32LE(40) !== 0) {
      throw new Error("Bloco de reunião vazio inválido.");
    }
    return 0;
  }
  return validateWav(buffer).durationSeconds;
}

function exists(target) {
  return access(target).then(() => true, () => false);
}

class MeetingCaptureStore {
  constructor({ baseDir, renameImpl = rename }) {
    if (!baseDir) throw new Error("baseDir é obrigatório.");
    this.baseDir = baseDir;
    this.rename = renameImpl;
  }

  dir(id) {
    if (!CAPTURE_ID.test(String(id || ""))) {
      throw new Error("Identificador de captura inválido.");
    }
    return path.join(this.baseDir, id);
  }

  async readMeta(id) {
    const meta = await readJsonObject(path.join(this.dir(id), "meta.json"));
    if (!meta) throw new Error("Os dados desta reunião estão danificados.");
    return meta;
  }

  async writeMeta(id, meta) {
    await writeFileAtomic(path.join(this.dir(id), "meta.json"), JSON.stringify(meta), {
      renameImpl: this.rename,
    });
    return meta;
  }

  async start({ mode = "both", at = Date.now() } = {}) {
    await mkdir(this.baseDir, { recursive: true });
    const id = `${new Date(at).toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    await mkdir(path.join(this.dir(id), "chunks"), { recursive: true });
    const meta = {
      at,
      mode,
      state: "recording",
      interrupted: false,
      chunkCount: 0,
      durationSeconds: 0,
      micSeconds: 0,
      systemSeconds: 0,
      turns: null,
      summarized: false,
    };
    await this.writeMeta(id, meta);
    return { id, ...meta };
  }

  async append({ id, index, micWav, systemWav }) {
    const meta = await this.readMeta(id);
    if (meta.state !== "recording" || !Number.isInteger(index) || index !== meta.chunkCount) {
      throw new Error("Bloco fora de ordem ou reunião não está gravando.");
    }
    const mic = Buffer.from(micWav || []);
    const system = Buffer.from(systemWav || []);
    const micSeconds = validChunk(mic);
    const systemSeconds = validChunk(system);
    if (micSeconds === 0 && systemSeconds === 0) return { id, index, skipped: true };
    const chunksDir = path.join(this.dir(id), "chunks");
    const finalDir = path.join(chunksDir, chunkName(index));
    // The renderer sends the same chunk again after a failure. If only the
    // metadata write failed, the audio is already committed: keep it.
    if (!(await exists(finalDir))) {
      const temporary = path.join(chunksDir, `.${chunkName(index)}-${randomUUID()}.tmp`);
      await mkdir(temporary);
      try {
        await Promise.all([
          writeFile(path.join(temporary, "mic.wav"), mic),
          writeFile(path.join(temporary, "system.wav"), system),
        ]);
        await withFileRetry(() => this.rename(temporary, finalDir));
      } catch (error) {
        await rm(temporary, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }
    const next = {
      ...meta,
      chunkCount: index + 1,
      durationSeconds: meta.durationSeconds + Math.max(micSeconds, systemSeconds),
      micSeconds: meta.micSeconds + micSeconds,
      systemSeconds: meta.systemSeconds + systemSeconds,
    };
    await this.writeMeta(id, next);
    return { id, index, chunkCount: next.chunkCount, durationSeconds: next.durationSeconds };
  }

  async chunkNames(id) {
    const entries = await readdir(path.join(this.dir(id), "chunks"), { withFileTypes: true })
      .catch((error) => {
        if (error?.code === "ENOENT") return [];
        throw error;
      });
    return new Set(entries
      .filter((entry) => entry.isDirectory() && /^\d{6}$/.test(entry.name))
      .map((entry) => entry.name));
  }

  // Reconcile committed directories after a crash between atomic directory
  // rename and metadata update. Ignore .tmp directories and any gap. A damaged
  // chunk still counts, so the ones after it are not lost: transcription
  // replaces it with silence and reports it.
  async reconcile(id, knownMeta) {
    const meta = knownMeta || await this.readMeta(id);
    const chunksDir = path.join(this.dir(id), "chunks");
    const names = await this.chunkNames(id);
    let chunkCount = 0;
    let usable = 0;
    let micSeconds = 0;
    let systemSeconds = 0;
    let durationSeconds = 0;
    while (names.has(chunkName(chunkCount))) {
      const dir = path.join(chunksDir, chunkName(chunkCount));
      const [mic, system] = await Promise.all(["mic.wav", "system.wav"].map((name) =>
        stat(path.join(dir, name)).then(({ size }) =>
          size >= 44 && size <= MAX_CHUNK_BYTES ? (size - 44) / 32000 : null, () => null)));
      if (mic !== null || system !== null) usable += 1;
      micSeconds += mic || 0;
      systemSeconds += system || 0;
      durationSeconds += Math.max(mic || 0, system || 0);
      chunkCount += 1;
    }
    if (!usable) chunkCount = 0;
    return { ...meta, chunkCount, micSeconds, systemSeconds, durationSeconds };
  }

  async complete(id, { interrupted = false } = {}) {
    const meta = await this.reconcile(id);
    if (meta.state !== "recording" && meta.state !== "processing") {
      throw new Error("Reunião já foi finalizada.");
    }
    const next = {
      ...meta,
      state: meta.chunkCount ? "processing" : "failed",
      interrupted: Boolean(meta.interrupted || interrupted),
      error: meta.chunkCount ? null : "A gravação terminou sem áudio salvo.",
    };
    await this.writeMeta(id, next);
    return { id, dir: this.dir(id), ...next };
  }

  async finish(id, patch) {
    const meta = await this.readMeta(id);
    return this.writeMeta(id, { ...meta, ...patch });
  }

  // A capture cancelled before any audio leaves only an empty folder. Anything
  // inside chunks/ (even a partial write) keeps it on disk.
  async discardEmpty(id) {
    const dir = this.dir(id);
    if ((await readdir(path.join(dir, "chunks"))).length) return false;
    await rm(dir, { recursive: true, force: true });
    return true;
  }

  // Metadata lost to a power cut, rebuilt from the folder name and the chunks.
  // A folder that already has a transcript needs no recovery.
  async rebuildMeta(id) {
    if (!(await this.chunkNames(id)).size) return null;
    if (await exists(path.join(this.dir(id), "transcript.txt"))) return null;
    return this.writeMeta(id, {
      at: parseFolderDate(id) || Date.now(),
      mode: "both",
      state: "recording",
      interrupted: true,
      chunkCount: 0,
      turns: null,
      summarized: false,
    });
  }

  // "Tentar transcrever de novo": put a failed or partial meeting back in
  // processing. What it had is kept in `previous`, so a worse second attempt
  // (even after a restart) never replaces a better first one.
  async reopen(id) {
    const stored = await readJsonObject(path.join(this.dir(id), "meta.json")) ||
      await this.rebuildMeta(id);
    if (!stored) throw new Error("O áudio desta reunião não está mais no disco.");
    if (stored.state === "processing") {
      throw new Error("Esta reunião já está sendo processada.");
    }
    const meta = await this.reconcile(id, stored);
    if (!meta.chunkCount) throw new Error("O áudio desta reunião não está mais no disco.");
    const next = {
      ...meta,
      state: "processing",
      error: null,
      interrupted: Boolean(meta.interrupted || stored.state === "recording"),
      transcribed: false,
      previous: stored.state === "partial" || stored.state === "done"
        ? {
            state: stored.state,
            error: stored.error ?? null,
            failures: Array.isArray(stored.failures) ? stored.failures : [],
            turns: stored.turns ?? null,
            profile: stored.profile ?? null,
          }
        : null,
    };
    await this.writeMeta(id, next);
    return { id, dir: this.dir(id), ...next };
  }

  async recoverPending() {
    await mkdir(this.baseDir, { recursive: true });
    const entries = await readdir(this.baseDir, { withFileTypes: true });
    const pending = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !CAPTURE_ID.test(entry.name)) continue;
      try {
        const meta = await readJsonObject(path.join(this.baseDir, entry.name, "meta.json")) ||
          await this.rebuildMeta(entry.name);
        if (meta?.state !== "recording" && meta?.state !== "processing") continue;
        const capture = await this.complete(entry.name, { interrupted: meta.state === "recording" });
        if (capture.chunkCount) pending.push(capture);
      } catch {
        // A damaged capture is left on disk for inspection; other meetings recover.
      }
    }
    return pending;
  }
}

module.exports = { MAX_CHUNK_BYTES, MeetingCaptureStore, chunkName, validChunk };
