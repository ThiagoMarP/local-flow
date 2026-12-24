const { readFile, stat } = require("node:fs/promises");
const path = require("node:path");
const {
  preserveInvalidFile,
  readJsonObject,
  removeInvalidCopies,
  removeTempFiles,
  writeFileAtomic,
} = require("./atomic-file.cjs");

// Persists a local-only history of transcriptions so the dashboard can show
// them again after the app is reopened. Never transmitted — consistent with
// the app's local-first design. Newest first.
const MAX_TEXT_LENGTH = 20000;
const MAX_ITEMS = 200;

class TranscriptionHistoryStore {
  constructor({ filePath, maxItems = MAX_ITEMS } = {}) {
    if (!filePath) throw new Error("filePath é obrigatório.");
    this.filePath = filePath;
    this.maxItems = maxItems;
    this.pendingWrite = Promise.resolve();
    // Ready-made sentence for the dashboard when the file had to be set aside.
    this.notice = null;
  }

  // Returns the full list, newest first, sanitized. For display only: a file
  // that cannot be read shows as empty. Anything that writes the list back
  // must start from readItems() instead.
  async list() {
    try {
      const stored = await readJsonObject(this.filePath);
      return this.sanitize(stored?.value?.items);
    } catch {
      return [];
    }
  }

  // The list as the base of a write. Rejects when the file cannot be read,
  // because writing over it would erase the history. A damaged file is kept
  // as a copy and the history starts over.
  async readItems() {
    const stored = await readJsonObject(this.filePath);
    if (!stored) return [];
    if (Array.isArray(stored.value?.items)) return this.sanitize(stored.value.items);
    const copyPath = await preserveInvalidFile(this.filePath);
    this.notice =
      "O histórico não pôde ser lido e começou do zero. " +
      `O arquivo antigo foi preservado como ${path.basename(copyPath)}.`;
    return [];
  }

  sanitize(items) {
    if (!Array.isArray(items)) return [];
    return items
      .filter(
        (item) => item && typeof item.text === "string" && item.text.trim(),
      )
      .map((item) => ({
        id: String(item.id || ""),
        text: item.text,
        originalText: typeof item.originalText === "string" && item.originalText.trim()
          ? item.originalText.slice(0, MAX_TEXT_LENGTH)
          : null,
        correctedText: typeof item.correctedText === "string" && item.correctedText.trim()
          ? item.correctedText.slice(0, MAX_TEXT_LENGTH)
          : null,
        at: Number.isFinite(item.at) ? item.at : null,
      }))
      .slice(0, this.maxItems);
  }

  // Startup check, before anything reads or writes the history. Resolves to
  // the current items; rejects when the file cannot be read right now.
  async open(legacyFilePath) {
    await removeTempFiles(this.filePath);
    await this.migrateLegacyOnce(legacyFilePath);
    return this.enqueue(async () => {
      const items = await this.readItems();
      if (this.notice) await this.write(items);
      return items;
    });
  }

  // The most recent entry (used by the "last message" card), or null.
  async last() {
    const items = await this.list();
    return items[0] || null;
  }

  // The history file itself marks that migration has already been attempted.
  // An existing empty file means the user cleared history and must stay empty.
  async migrateLegacyOnce(legacyFilePath) {
    try {
      await stat(this.filePath);
      return false;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    let legacy = null;
    try {
      legacy = JSON.parse(await readFile(legacyFilePath, "utf8"));
    } catch {
      // Missing or invalid legacy data must not prevent an empty history.
    }
    if (typeof legacy?.text === "string" && legacy.text.trim()) {
      await this.add({ text: legacy.text, at: legacy.at || Date.now() });
      return true;
    }
    await this.write([]);
    return false;
  }

  // Prepends a new transcription. Returns the stored entry, or null if empty.
  async add({ text, originalText, at = Date.now() } = {}) {
    const clean = String(text || "").slice(0, MAX_TEXT_LENGTH);
    if (!clean.trim()) return null;
    const entry = {
      id: `${at}-${Math.random().toString(36).slice(2, 8)}`,
      text: clean,
      originalText: typeof originalText === "string" && originalText.trim()
        ? originalText.slice(0, MAX_TEXT_LENGTH)
        : null,
      correctedText: null,
      at,
    };
    return this.mutate((items) => ({
      items: [entry, ...items].slice(0, this.maxItems),
      result: entry,
    }));
  }

  // Keeps the delivered transcription intact. A manual correction is a
  // separate version that can be cleared by saving the delivered text again.
  async saveCorrection(id, text) {
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("A correção não pode ficar vazia.");
    }
    if (text.length > MAX_TEXT_LENGTH) {
      throw new Error(`A correção pode ter até ${MAX_TEXT_LENGTH} caracteres.`);
    }
    return this.mutate((items) => {
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) throw new Error("Ditado não encontrado no histórico.");
      const updated = {
        ...items[index],
        correctedText: text === items[index].text ? null : text,
      };
      items[index] = updated;
      return { items, result: updated };
    });
  }

  remove(id) {
    return this.mutate((items) => {
      const next = items.filter((item) => item.id !== id);
      return { items: next, result: next };
    });
  }

  // Does not read first, so it also works on a damaged file. Copies kept from
  // earlier problems hold the same text and go away too.
  clear() {
    return this.enqueue(async () => {
      await this.write([]);
      await removeTempFiles(this.filePath);
      await removeInvalidCopies(this.filePath);
      this.notice = null;
      return true;
    });
  }

  mutate(change) {
    return this.enqueue(async () => {
      const { items, result } = change(await this.readItems());
      await this.write(items);
      return result;
    });
  }

  enqueue(operation) {
    const task = this.pendingWrite.then(operation);
    this.pendingWrite = task.catch(() => {});
    return task;
  }

  write(items) {
    return writeFileAtomic(
      this.filePath,
      `${JSON.stringify({ items }, null, 2)}\n`,
    );
  }
}

module.exports = { TranscriptionHistoryStore };
