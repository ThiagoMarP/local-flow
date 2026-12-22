const {
  preserveInvalidFile,
  readJsonObject,
  writeFileAtomic,
} = require("./atomic-file.cjs");

const USAGE_VERSION = 1;
const WEEK_DAYS = 7;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

const emptyCount = () => ({ transcriptions: 0, words: 0, seconds: 0 });

function countWords(text) {
  return String(text ?? "").trim().split(/\s+/).filter(Boolean).length;
}

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

// Local calendar day, so "today" matches the user's clock and not UTC.
function dayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function addCount(target, count) {
  target.transcriptions += count.transcriptions;
  target.words += count.words;
  target.seconds += count.seconds;
}

function rounded(count) {
  return { ...count, seconds: Math.round(count.seconds) };
}

function normalizeDays(value) {
  const days = new Map();
  for (const [key, count] of Object.entries(value || {})) {
    if (!DAY_KEY.test(key)) continue;
    days.set(key, {
      transcriptions: Math.round(positive(count?.transcriptions)),
      words: Math.round(positive(count?.words)),
      seconds: positive(count?.seconds),
    });
  }
  return days;
}

// How much was dictated per day. Numbers only, never the text: the history
// keeps 200 items and can be cleared, and these totals outlive both.
class UsageStore {
  constructor({ filePath, clock = () => new Date() } = {}) {
    if (!filePath) throw new Error("filePath é obrigatório.");
    this.filePath = filePath;
    this.clock = clock;
    // Loaded once: this process is the only writer of the file.
    this.days = null;
    this.queue = Promise.resolve();
  }

  // Fills the counts from the existing history, only while the file does not
  // exist yet. Resolves to whether it did.
  seedFromHistory(items) {
    return this.enqueue(async () => {
      if (await this.load()) return false;
      for (const item of Array.isArray(items) ? items : []) {
        if (Number.isFinite(item?.at)) this.count(item);
      }
      await this.save();
      return true;
    });
  }

  record({ text, at, durationSeconds } = {}) {
    return this.enqueue(async () => {
      await this.load();
      if (!this.count({ text, at, durationSeconds })) return false;
      await this.save();
      return true;
    });
  }

  summary() {
    return this.enqueue(async () => {
      await this.load();
      const today = this.clock();
      const week = emptyCount();
      const total = emptyCount();
      const days = [];
      for (let offset = WEEK_DAYS - 1; offset >= 0; offset -= 1) {
        // Built from calendar parts: subtracting 24 h skips or repeats a day
        // when daylight saving time changes.
        const date = dayKey(
          new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset),
        );
        const count = this.days.get(date) || emptyCount();
        addCount(week, count);
        days.push({ date, ...rounded(count) });
      }
      for (const count of this.days.values()) addCount(total, count);
      return { days, week: rounded(week), total: rounded(total) };
    });
  }

  count({ text, at, durationSeconds }) {
    const words = countWords(text);
    if (!words) return false;
    const key = dayKey(Number.isFinite(at) ? new Date(at) : this.clock());
    const day = this.days.get(key) || emptyCount();
    addCount(day, { transcriptions: 1, words, seconds: positive(durationSeconds) });
    this.days.set(key, day);
    return true;
  }

  // Resolves to whether there were saved counts. A damaged file is kept as a
  // copy and counting starts over; a file that cannot be read rejects, so it
  // is never overwritten.
  async load() {
    if (this.days) return true;
    const stored = await readJsonObject(this.filePath);
    if (stored?.invalid) await preserveInvalidFile(this.filePath);
    this.days = normalizeDays(stored?.value?.days);
    return Boolean(stored?.value);
  }

  save() {
    const content = { version: USAGE_VERSION, days: Object.fromEntries(this.days) };
    return writeFileAtomic(this.filePath, `${JSON.stringify(content, null, 2)}\n`);
  }

  enqueue(operation) {
    const task = this.queue.then(operation);
    this.queue = task.catch(() => {});
    return task;
  }
}

module.exports = { UsageStore, countWords };
