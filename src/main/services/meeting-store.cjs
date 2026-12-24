// Meeting history (Fase E). Each capture is a folder under userData/
// meeting-captures/<timestamp>/ holding mic.wav, system.wav, transcript.txt,
// resumo.md and meta.json. This store lists and reads them for the "Reuniões"
// page — no separate index file; the folders on disk are the source of truth.

const { readdir, readFile, rm, stat } = require("node:fs/promises");
const path = require("node:path");
const {
  parseFolderDate,
  readJsonObject,
  withFileRetry,
  writeFileAtomic,
} = require("./meeting-files.cjs");

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

// "" when the file does not exist. A read error throws, so the page can say
// so instead of showing an empty transcript.
async function readText(filePath) {
  try {
    return await withFileRetry(() => readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

async function hasChunks(dir) {
  const names = await readdir(path.join(dir, "chunks")).catch(() => []);
  return names.some((name) => /^\d{6}$/.test(name));
}

class MeetingStore {
  constructor({ baseDir }) {
    if (!baseDir) throw new Error("baseDir é obrigatório.");
    this.baseDir = baseDir;
  }

  // Reject anything that isn't a plain folder name, so a crafted id can't walk
  // out of the captures directory.
  safeId(id) {
    const name = path.basename(String(id || ""));
    if (!name || name === "." || name === "..") {
      throw new Error("Identificador de reunião inválido.");
    }
    return name;
  }

  // Light record for the list: metadata plus the summary markdown (small), so
  // the page can render and search without a second call per meeting. The full
  // transcript is loaded lazily by get().
  async summary(id) {
    const dir = path.join(this.baseDir, id);
    const meta = await readJsonObject(path.join(dir, "meta.json")).catch(() => null) || {};
    const summaryText = await readText(path.join(dir, "resumo.md")).catch(() => "");
    const hasTranscript = await exists(path.join(dir, "transcript.txt"));
    const state = typeof meta.state === "string" ? meta.state : hasTranscript ? "done" : "failed";
    const hasAudio = await hasChunks(dir);
    return {
      id,
      at: Number(meta.at) || parseFolderDate(id) || 0,
      durationSeconds: Number(meta.durationSeconds) || 0,
      turns: Number.isFinite(meta.turns) ? meta.turns : null,
      summarized: Boolean(meta.summarized),
      state,
      interrupted: Boolean(meta.interrupted),
      error: typeof meta.error === "string" ? meta.error : null,
      failureCount: Array.isArray(meta.failures) ? meta.failures.length : 0,
      profile: typeof meta.profile === "string" ? meta.profile : null,
      hasTranscript,
      hasAudio,
      canRetryTranscription: hasAudio && ["failed", "partial", "done"].includes(state),
      summaryError: !summaryText && typeof meta.summaryError === "string" ? meta.summaryError : null,
      hasSummary: Boolean(summaryText),
      summary: summaryText,
    };
  }

  async list() {
    let entries;
    try {
      entries = await readdir(this.baseDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const meetings = [];
    for (const entry of entries) {
      if (entry.isDirectory()) meetings.push(await this.summary(entry.name));
    }
    return meetings.sort((a, b) => b.at - a.at);
  }

  // One light record, for actions on a single meeting.
  async record(id) {
    const safe = this.safeId(id);
    if (!(await exists(path.join(this.baseDir, safe)))) {
      throw new Error("Reunião não encontrada.");
    }
    return this.summary(safe);
  }

  async get(id) {
    const safe = this.safeId(id);
    const dir = path.join(this.baseDir, safe);
    const base = await this.summary(safe);
    const [transcript, summary, turnsJson] = await Promise.all([
      readText(path.join(dir, "transcript.txt")),
      readText(path.join(dir, "resumo.md")),
      readText(path.join(dir, "turns.json")).catch(() => ""),
    ]);
    // Speech turns with timestamps (turns.json). Meetings saved before it
    // existed have only the labeled transcript text: null.
    let transcriptTurns = null;
    try {
      const parsed = JSON.parse(turnsJson);
      if (Array.isArray(parsed)) transcriptTurns = parsed;
    } catch {
      transcriptTurns = null;
    }
    return { ...base, transcript, summary, transcriptTurns };
  }

  // A summary generated later (Ollama was closed when the meeting was
  // processed): write resumo.md and mark the meeting as summarized.
  async saveSummary(id, markdown) {
    const safe = this.safeId(id);
    const dir = path.join(this.baseDir, safe);
    if (!(await exists(path.join(dir, "transcript.txt")))) {
      throw new Error("Reunião não encontrada.");
    }
    await writeFileAtomic(path.join(dir, "resumo.md"), markdown);
    const metaPath = path.join(dir, "meta.json");
    const meta = await readJsonObject(metaPath) || {};
    await writeFileAtomic(metaPath, JSON.stringify({ ...meta, summarized: true, summaryError: null }));
    return this.summary(safe);
  }

  async remove(id) {
    const safe = this.safeId(id);
    const current = await this.summary(safe);
    if (current.state === "recording" || current.state === "processing") {
      throw new Error("Aguarde a reunião terminar antes de excluí-la.");
    }
    await rm(path.join(this.baseDir, safe), { recursive: true, force: true });
    return this.list();
  }
}

module.exports = { MeetingStore, parseFolderDate };
