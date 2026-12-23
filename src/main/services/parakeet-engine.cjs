const { execFile } = require("node:child_process");
const path = require("node:path");

// The engine does not open without vulkan-1.dll, which Windows only has when
// the graphics driver brings it. Electron ships a copy: at the end of the PATH
// it is used only where Windows has none, and the engine then runs on the CPU.
// Node keeps PATH, in capitals, over the Path that Windows defines.
function engineEnv(extra = {}) {
  return {
    ...process.env,
    PATH: [process.env.PATH, path.dirname(process.execPath)].filter(Boolean).join(path.delimiter),
    ...extra,
  };
}

// The engine crashes on a processor without AVX2. Intel Core has it since 2013
// and AMD since 2015, but cheap Celeron and Pentium lacked it until about 2023.
// Node cannot ask the processor. whisper.cpp ships one library per processor
// generation and prints the one it picked, so its name gives the answer.
const LIBRARY_WITHOUT_AVX2 = /ggml-cpu-(x64|sse42|sandybridge|ivybridge|piledriver)\.dll/;

// Anything unexpected counts as yes: this only decides whether the download is
// offered, and a wrong no would keep the best model from someone.
function processorRunsParakeet(whisperCli, run = execFile) {
  return new Promise((resolve) => {
    run(whisperCli, ["--help"], { timeout: 5000, windowsHide: true }, (_error, stdout, stderr) => {
      resolve(!LIBRARY_WITHOUT_AVX2.test(`${stdout}${stderr}`));
    });
  });
}

// Whether the engine sees a graphics card it can use. No answer counts as yes.
function engineSeesGpu(executable, run = execFile) {
  return new Promise((resolve) => {
    run(executable, ["--json", "doctor"], { timeout: 5000, windowsHide: true, env: engineEnv() }, (_error, stdout) => {
      try {
        resolve(JSON.parse(stdout).accelerator_available !== false);
      } catch {
        resolve(true);
      }
    });
  });
}

module.exports = { engineEnv, engineSeesGpu, processorRunsParakeet };
