const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { createHotkeyTrigger } = require("../src/main/hotkey-listener.cjs");

const hookPath = path.join(__dirname, "..", "native", "windows", "hotkey-listener.ps1");

function setup() {
  const hooks = [];
  const calls = [];
  const statuses = [];
  const trigger = createHotkeyTrigger({
    scriptPath: "x.ps1",
    holdThresholdMs: 20,
    shortcutController: {
      start: async () => calls.push("start"),
      stop: async () => calls.push("stop"),
      toggle: async () => calls.push("toggle"),
      fail: () => calls.push("fail"),
    },
    windowManager: { setHotkeyStatus: () => {} },
    onStatus: ({ ready }) => statuses.push(ready),
    onRelease: () => calls.push("release"),
    onEscape: () => calls.push("escape"),
    spawnProcess: () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.killed = false;
      child.kill = () => { child.killed = true; };
      hooks.push(child);
      return child;
    },
  });
  const say = (event) => trigger.listener.handleLine(JSON.stringify({ event }));
  trigger.listener.start();
  return { ...trigger, hooks, calls, statuses, say };
}

test("hook que cai com as teclas seguradas encerra a gravação", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { hooks, calls, statuses, say, listener } = setup();
  say("ready");
  say("down");
  context.mock.timers.tick(20);
  assert.deepEqual(calls, ["start"]);
  hooks[0].emit("exit", 1);
  assert.deepEqual(calls, ["start", "stop"]);
  assert.deepEqual(statuses, [true, false]);

  context.mock.timers.tick(1000);
  assert.equal(hooks.length, 2);
  say("ready");
  assert.deepEqual(statuses, [true, false, true]);
  listener.dispose();
});

test("Esc antes de as teclas virarem um gesto também devolve o microfone", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, say, listener } = setup();
  say("ready");
  say("down");
  say("escape");
  assert.deepEqual(calls, ["release", "escape"]);
  say("up");
  context.mock.timers.tick(1000);
  assert.deepEqual(calls, ["release", "escape"]);
  listener.dispose();
});

test("hook que morre antes de ficar pronto é tentado de novo, sem insistir para sempre", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { hooks, statuses, listener } = setup();
  for (const delay of [1000, 2000, 4000, 8000, 16000]) {
    const count = hooks.length;
    hooks.at(-1).emit("exit", 1);
    context.mock.timers.tick(delay - 1);
    assert.equal(hooks.length, count);
    context.mock.timers.tick(1);
    assert.equal(hooks.length, count + 1);
  }
  hooks.at(-1).emit("exit", 1);
  context.mock.timers.tick(600_000);
  assert.equal(hooks.length, 6);
  assert.deepEqual(statuses, Array(6).fill(false));

  // Desbloquear a tela ou acordar o computador tenta outra vez.
  listener.resetKeys();
  assert.equal(hooks.length, 7);
  listener.dispose();
});

test("encerrar o app não reinicia o hook", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { hooks, statuses, say, listener } = setup();
  say("ready");
  listener.dispose();
  assert.equal(hooks[0].killed, true);
  hooks[0].emit("exit", null);
  context.mock.timers.tick(60_000);
  assert.equal(hooks.length, 1);
  assert.deepEqual(statuses, [true]);
});

test("bloqueio de tela esquece as teclas no gesto e no hook", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { hooks, calls, say, listener } = setup();
  say("ready");
  say("down");
  listener.resetKeys();
  context.mock.timers.tick(1000);
  assert.deepEqual(calls, []);
  assert.equal(hooks[0].stdin.read().toString(), "reset\n");
  listener.dispose();
});

test("Ctrl+Win+Seta repetido não abre gravação travada", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, say, listener } = setup();
  for (let index = 0; index < 2; index += 1) {
    say("down");
    say("cancel");
  }
  context.mock.timers.tick(1000);
  assert.deepEqual(calls, ["release", "release"]);
  listener.dispose();
});

// Compiles the hook's real C# with the Windows calls replaced by stubs: it
// installs no hook and sends no keys, only feeds transitions to the callback.
const HARNESS = String.raw`
$raw = [IO.File]::ReadAllText($env:LOCAL_FLOW_HOOK_SOURCE)
$code = [regex]::Match($raw, '(?s)Add-Type -TypeDefinition @"\r?\n(.*?)\r?\n"@').Groups[1].Value
$stubs = @(
  @('void keybd_event', 'public static void keybd_event(byte a, byte b, uint c, UIntPtr d) { }'),
  @('IntPtr CallNextHookEx', 'public static IntPtr CallNextHookEx(IntPtr a, int b, IntPtr c, IntPtr d) { return IntPtr.Zero; }'),
  @('IntPtr SetWindowsHookEx', 'public static IntPtr SetWindowsHookEx(int a, LowLevelKeyboardProc b, IntPtr c, uint d) { return IntPtr.Zero; }')
)
foreach ($stub in $stubs) {
  $pattern = '\[DllImport\("user32\.dll"[^\]]*\)\]\s*public static extern ' + $stub[0] + '\([^;]*;'
  if (-not [regex]::IsMatch($code, $pattern)) { throw "stub: $($stub[0])" }
  $code = [regex]::Replace($code, $pattern, $stub[1])
}
$code = $code.Replace('static IntPtr HookCallback', @'
public static void Key(uint vk, bool down) {
  KBDLLHOOKSTRUCT d = new KBDLLHOOKSTRUCT(); d.vkCode = vk;
  IntPtr p = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(KBDLLHOOKSTRUCT)));
  Marshal.StructureToPtr(d, p, false);
  HookCallback(0, new IntPtr(down ? 0x100 : 0x101), p);
  Marshal.FreeHGlobal(p);
}
public static bool ResetPending { get { return _resetRequested; } }
static IntPtr HookCallback
'@.Trim())
Add-Type -TypeDefinition $code
$keys = @{ ctrl = 0xA2; win = 0x5B; l = 0x4C; right = 0x27 }
foreach ($step in $env:LOCAL_FLOW_HOOK_STEPS.Split(' ')) {
  if ($step[0] -eq '#') { [Console]::Out.WriteLine($step) }
  elseif ($step -eq 'listen') {
    # The app's request arrives through the standard input, as in production.
    [LocalFlowHotkey]::ListenForCommands()
    for ($i = 0; $i -lt 500 -and -not [LocalFlowHotkey]::ResetPending; $i++) { Start-Sleep -Milliseconds 10 }
  }
  else { [LocalFlowHotkey]::Key($keys[$step.Substring(1)], $step[0] -eq '+') }
}
`;

test("hook real: Win+L não deixa o Ctrl sozinho valer por Ctrl+Win", {
  skip: process.platform !== "win32",
}, () => {
  const steps = [
    "#normal +ctrl +win -win -ctrl",
    // The lock screen swallows both releases.
    "#lock +win +l listen +ctrl -ctrl",
    "#after +ctrl +win -win -ctrl",
    "#arrow +ctrl +win +right -right -win -ctrl",
  ].join(" ");
  const encoded = Buffer.from(HARNESS, "utf16le").toString("base64");
  const run = spawnSync(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    {
      encoding: "utf8",
      input: "reset\n",
      windowsHide: true,
      timeout: 60_000,
      env: { ...process.env, LOCAL_FLOW_HOOK_SOURCE: hookPath, LOCAL_FLOW_HOOK_STEPS: steps },
    },
  );
  assert.equal(run.status, 0, run.stderr);
  const sections = {};
  let current;
  for (const line of run.stdout.split(/\r?\n/).filter(Boolean)) {
    if (line.startsWith("#")) sections[current = line.slice(1)] = [];
    else sections[current].push(JSON.parse(line).event);
  }
  assert.deepEqual(sections, {
    normal: ["down", "up"],
    lock: [],
    after: ["down", "up"],
    arrow: ["down", "cancel"],
  });
});

test("hook só atende o app depois de instalado", () => {
  const source = fs.readFileSync(hookPath, "utf8");
  assert.match(source, /Install\(\)\) \{\s*\[LocalFlowHotkey\]::ListenForCommands\(\)/);
});
