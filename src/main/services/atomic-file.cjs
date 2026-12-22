const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

// Antivirus, backup and indexing tools open files for an instant right after
// they are written. On Windows that makes a read or a rename fail with one of
// these codes, and a moment later it works.
const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1000];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isBusyError(error) {
  return BUSY_CODES.has(error?.code);
}

async function retryBusy(operation, delays = RETRY_DELAYS_MS) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isBusyError(error) || attempt >= delays.length) throw error;
      await wait(delays[attempt]);
    }
  }
}

// Replaces a file in one step: readers see the old content or the new one,
// never half of it. The flush keeps a power cut from leaving a renamed file
// with no data in it. A failed write never leaves its temporary file behind,
// because that file holds user content.
async function writeFileAtomic(filePath, data, { delays } = {}) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(tempPath, "w");
    try {
      await handle.writeFile(data, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await retryBusy(() => fs.rename(tempPath, filePath), delays);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

// Parses a JSON file that must hold an object. Resolves to null when the file
// does not exist, and to { invalid: true } when its content is damaged. A file
// that could not be read at all rejects: that says nothing about its content.
async function readJsonObject(filePath, { delays } = {}) {
  let raw;
  try {
    raw = await retryBusy(() => fs.readFile(filePath, "utf8"), delays);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return { value };
    }
  } catch {
    // Fall through: same treatment as valid JSON of the wrong shape.
  }
  return { invalid: true };
}

// Moves a damaged file out of the way so it can still be recovered by hand.
async function preserveInvalidFile(filePath, { delays } = {}) {
  const copyPath = `${filePath}.invalid-${Date.now()}`;
  await retryBusy(() => fs.rename(filePath, copyPath), delays);
  return copyPath;
}

async function removeSiblings(filePath, matches) {
  const directory = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}.`;
  const names = await fs.readdir(directory).catch(() => []);
  await Promise.all(
    names
      .filter((name) => name.startsWith(prefix) && matches(name.slice(prefix.length)))
      .map((name) => fs.rm(path.join(directory, name), { force: true }).catch(() => {})),
  );
}

// Temporary files left by a crash, or by versions that did not clean up after
// a failed write. Only call it when no write of this file is in progress.
function removeTempFiles(filePath) {
  return removeSiblings(filePath, (suffix) => suffix.endsWith(".tmp"));
}

function removeInvalidCopies(filePath) {
  return removeSiblings(filePath, (suffix) => suffix.startsWith("invalid-"));
}

module.exports = {
  isBusyError,
  preserveInvalidFile,
  readJsonObject,
  removeInvalidCopies,
  removeTempFiles,
  retryBusy,
  writeFileAtomic,
};
