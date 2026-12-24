// A model as the app sees it before opening it: a file with the right name and
// the right size. Windows reserves the space without writing it, so even 700 MB
// take about a millisecond. Not a test file.
const { truncate, writeFile } = require("node:fs/promises");
const path = require("node:path");

async function fakeModel(dir, { file, approxBytes }) {
  const target = path.join(dir, file);
  await writeFile(target, "");
  await truncate(target, approxBytes);
  return target;
}

module.exports = { fakeModel };
