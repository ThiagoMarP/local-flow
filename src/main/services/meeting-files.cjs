// File helpers for meeting folders. On Windows a rename or read fails with
// EPERM/EACCES/EBUSY while any other process (antivirus, indexer, or our own
// "Reuniões" list) holds the file open. That lasts milliseconds, so retry
// briefly instead of ending a recording over it.
const { randomUUID } = require("node:crypto");
const { readFile, rename, rm, writeFile } = require("node:fs/promises");

const TRANSIENT_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_ATTEMPTS = 6; // 20 + 40 + … + 640 ms: about 1.3 s at most

async function withFileRetry(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!TRANSIENT_CODES.has(error?.code) || attempt >= RETRY_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt));
    }
  }
}

// Write to a sibling file and swap it in, so a reader never sees half a file.
async function writeFileAtomic(target, content, { renameImpl = rename } = {}) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, "utf8");
    await withFileRetry(() => renameImpl(temporary, target));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

// null when the file is missing or damaged (a power cut can leave it filled
// with zeros). Any other failure throws: the file may be fine, just locked.
async function readJsonObject(file) {
  let text;
  try {
    text = await withFileRetry(() => readFile(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Folder names come from new Date().toISOString().replace(/[:.]/g, "-"), e.g.
// "2026-06-30T19-11-05-350Z", followed by a random suffix since captures are
// written in chunks ("2026-06-30T19-11-05-350Z-1a2b3c4d").
function parseFolderDate(name) {
  const match = String(name).match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-[a-f0-9]{8})?$/,
  );
  if (!match) return null;
  const value = Date.parse(
    `${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`,
  );
  return Number.isFinite(value) ? value : null;
}

module.exports = { parseFolderDate, readJsonObject, withFileRetry, writeFileAtomic };
