const path = require("node:path");
const {
  preserveInvalidFile,
  readJsonObject,
  removeTempFiles,
  writeFileAtomic,
} = require("./atomic-file.cjs");
const {
  WRITING_PROFILES,
  normalizeReplacements,
  normalizeSnippets,
} = require("./personalization-service.cjs");
const {
  DEFAULT_MODEL,
  DEFAULT_TIMEOUT_MS,
  REVISION_MODES,
  normalizeModel,
} = require("./revision-service.cjs");
const { AUTO_MODEL } = require("./meeting-summary-service.cjs");

const SETTINGS_VERSION = 10;
const ALLOWED_PROFILES = new Set(["fast", "standard", "accurate", "parakeet"]);
// Parakeet reports per-word timestamps (verbose_json / --json), which meetings
// need to interleave the two speakers, so it is valid here too.
const ALLOWED_MEETING_PROFILES = new Set(["fast", "standard", "accurate", "parakeet"]);
const ALLOWED_MEETING_CAPTURE_MODES = new Map([
  ["both", "Microfone e áudio do sistema"],
  ["mic", "Só o meu microfone"],
  ["system", "Só o áudio do sistema"],
]);
const ALLOWED_SHORTCUTS = new Map([
  ["CommandOrControl+Shift+Space", "Ctrl+Shift+Espaço"],
  ["CommandOrControl+Alt+D", "Ctrl+Alt+D"],
  ["CommandOrControl+Shift+D", "Ctrl+Shift+D"],
]);
// Separate list for the meeting shortcut. All Ctrl+Alt+… to dodge the browser's
// Ctrl+Shift+R (reload) and Ctrl+Shift+J/I/C (devtools), and never overlapping
// the dictation accelerators above.
const ALLOWED_MEETING_SHORTCUTS = new Map([
  ["CommandOrControl+Alt+R", "Ctrl+Alt+R"],
  ["CommandOrControl+Alt+M", "Ctrl+Alt+M"],
  ["CommandOrControl+Alt+G", "Ctrl+Alt+G"],
  ["CommandOrControl+Alt+L", "Ctrl+Alt+L"],
]);

// Global "paste the last transcription again". Every option is Ctrl+Alt+… so
// none overlaps the dictation or meeting lists; "off" frees the combo for an
// app that needs it (Word's Paste Special, JetBrains' Extract Variable).
const REPASTE_SHORTCUT_OFF = "off";
const ALLOWED_REPASTE_SHORTCUTS = new Map([
  ["CommandOrControl+Alt+V", "Ctrl+Alt+V"],
  ["CommandOrControl+Alt+B", "Ctrl+Alt+B"],
  ["CommandOrControl+Alt+Shift+V", "Ctrl+Alt+Shift+V"],
  [REPASTE_SHORTCUT_OFF, "Desativado"],
]);

const DEFAULT_SETTINGS = Object.freeze({
  version: SETTINGS_VERSION,
  profile: "parakeet",
  vocabulary: ["Electron", "TypeScript", "Whisper", "Ollama"],
  shortcut: "CommandOrControl+Shift+Space",
  meetingShortcut: "CommandOrControl+Alt+R",
  repasteShortcut: "CommandOrControl+Alt+V",
  meetingCaptureMode: "both",
  // Reunião tem modelo próprio (independente do ditado) e o LLM do resumo
  // separado. O padrão é o mesmo do ditado: um download só apronta os dois.
  meetingProfile: "parakeet",
  meetingSummaryModel: AUTO_MODEL,
  // Notices a call by the open microphone and offers to record it.
  callPrompt: true,
  nativeHotkey: true,
  microphoneId: "default",
  autoPaste: true,
  // Off by default: restoring the previous clipboard after pasting would push
  // the transcription to the penultimate spot in the Windows clipboard history,
  // so a plain Ctrl+V wouldn't paste it. Keep the transcription as the current
  // clipboard entry instead.
  restoreClipboard: false,
  // Short tones when the microphone opens and closes, like Discord's.
  soundCues: true,
  maxRecordingSeconds: 120,
  // Switch in Settings → Revisão local. Off pastes the text as transcribed,
  // without the AI step; revisionMode is kept for when it is turned back on.
  revisionEnabled: true,
  revisionMode: "literal",
  revisionModel: DEFAULT_MODEL,
  revisionTimeoutMs: DEFAULT_TIMEOUT_MS,
  writingProfile: "neutral",
  replacements: [],
  snippets: [],
  launchAtLogin: false,
  startMinimized: false,
});

function normalizeVocabulary(value) {
  if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.vocabulary];
  const unique = [];
  for (const item of value) {
    const term = String(item || "").trim().slice(0, 80);
    if (term && !unique.includes(term)) unique.push(term);
    if (unique.length >= 100) break;
  }
  return unique;
}

function normalizeSettings(value = {}) {
  const profile = ALLOWED_PROFILES.has(value.profile)
    ? value.profile
    : DEFAULT_SETTINGS.profile;
  const shortcut = ALLOWED_SHORTCUTS.has(value.shortcut)
    ? value.shortcut
    : DEFAULT_SETTINGS.shortcut;
  const meetingShortcut = ALLOWED_MEETING_SHORTCUTS.has(value.meetingShortcut)
    ? value.meetingShortcut
    : DEFAULT_SETTINGS.meetingShortcut;
  const repasteShortcut = ALLOWED_REPASTE_SHORTCUTS.has(value.repasteShortcut)
    ? value.repasteShortcut
    : DEFAULT_SETTINGS.repasteShortcut;
  const meetingCaptureMode = ALLOWED_MEETING_CAPTURE_MODES.has(
    value.meetingCaptureMode,
  )
    ? value.meetingCaptureMode
    : DEFAULT_SETTINGS.meetingCaptureMode;
  const meetingProfile = ALLOWED_MEETING_PROFILES.has(value.meetingProfile)
    ? value.meetingProfile
    : DEFAULT_SETTINGS.meetingProfile;
  const maxRecordingSeconds = Math.round(
    Math.max(
      10,
      Math.min(
        600,
        Number(value.maxRecordingSeconds) ||
          DEFAULT_SETTINGS.maxRecordingSeconds,
      ),
    ),
  );

  return {
    version: SETTINGS_VERSION,
    profile,
    vocabulary: normalizeVocabulary(value.vocabulary),
    shortcut,
    meetingShortcut,
    repasteShortcut,
    meetingCaptureMode,
    meetingProfile,
    meetingSummaryModel: normalizeModel(
      value.meetingSummaryModel,
      DEFAULT_SETTINGS.meetingSummaryModel,
    ),
    callPrompt:
      typeof value.callPrompt === "boolean"
        ? value.callPrompt
        : DEFAULT_SETTINGS.callPrompt,
    nativeHotkey:
      typeof value.nativeHotkey === "boolean"
        ? value.nativeHotkey
        : DEFAULT_SETTINGS.nativeHotkey,
    microphoneId:
      String(value.microphoneId || DEFAULT_SETTINGS.microphoneId)
        .trim()
        .slice(0, 256) || DEFAULT_SETTINGS.microphoneId,
    autoPaste:
      typeof value.autoPaste === "boolean"
        ? value.autoPaste
        : DEFAULT_SETTINGS.autoPaste,
    restoreClipboard:
      typeof value.restoreClipboard === "boolean"
        ? value.restoreClipboard
        : DEFAULT_SETTINGS.restoreClipboard,
    maxRecordingSeconds,
    revisionEnabled:
      typeof value.revisionEnabled === "boolean"
        ? value.revisionEnabled
        : DEFAULT_SETTINGS.revisionEnabled,
    revisionMode: REVISION_MODES.has(value.revisionMode)
      ? value.revisionMode
      : DEFAULT_SETTINGS.revisionMode,
    revisionModel: normalizeModel(
      value.revisionModel,
      DEFAULT_SETTINGS.revisionModel,
    ),
    revisionTimeoutMs: Math.round(
      Math.max(
        3000,
        Math.min(
          60000,
          Number(value.revisionTimeoutMs) ||
            DEFAULT_SETTINGS.revisionTimeoutMs,
        ),
      ),
    ),
    writingProfile: WRITING_PROFILES.has(value.writingProfile)
      ? value.writingProfile
      : DEFAULT_SETTINGS.writingProfile,
    replacements: normalizeReplacements(value.replacements),
    snippets: normalizeSnippets(value.snippets),
    soundCues:
      typeof value.soundCues === "boolean"
        ? value.soundCues
        : DEFAULT_SETTINGS.soundCues,
    launchAtLogin:
      typeof value.launchAtLogin === "boolean"
        ? value.launchAtLogin
        : DEFAULT_SETTINGS.launchAtLogin,
    startMinimized:
      typeof value.startMinimized === "boolean"
        ? value.startMinimized
        : DEFAULT_SETTINGS.startMinimized,
  };
}

// Until version 8 "Iniciar minimizado" had no effect: starting with Windows was
// always hidden. Whoever relies on that keeps it now that the switch works.
//
// Until version 9 the summary used the small default model unless another one
// was picked, even with a much better one installed. "auto" picks the best.
function migrateSettings(stored) {
  const version = Number(stored.version) || 0;
  const next = { ...stored };
  if (version < 9 && stored.launchAtLogin === true) next.startMinimized = true;
  if (version < 10 && stored.meetingSummaryModel === DEFAULT_MODEL) {
    next.meetingSummaryModel = AUTO_MODEL;
  }
  return next;
}

function publicSettings(settings) {
  return {
    ...settings,
    shortcutDisplay:
      ALLOWED_SHORTCUTS.get(settings.shortcut) ||
      ALLOWED_SHORTCUTS.get(DEFAULT_SETTINGS.shortcut),
    allowedShortcuts: [...ALLOWED_SHORTCUTS.entries()].map(
      ([value, label]) => ({ value, label }),
    ),
    meetingShortcutDisplay:
      ALLOWED_MEETING_SHORTCUTS.get(settings.meetingShortcut) ||
      ALLOWED_MEETING_SHORTCUTS.get(DEFAULT_SETTINGS.meetingShortcut),
    allowedMeetingShortcuts: [...ALLOWED_MEETING_SHORTCUTS.entries()].map(
      ([value, label]) => ({ value, label }),
    ),
    repasteShortcutDisplay:
      ALLOWED_REPASTE_SHORTCUTS.get(settings.repasteShortcut) ||
      ALLOWED_REPASTE_SHORTCUTS.get(DEFAULT_SETTINGS.repasteShortcut),
    allowedRepasteShortcuts: [...ALLOWED_REPASTE_SHORTCUTS.entries()].map(
      ([value, label]) => ({ value, label }),
    ),
    allowedMeetingCaptureModes: [
      ...ALLOWED_MEETING_CAPTURE_MODES.entries(),
    ].map(([value, label]) => ({ value, label })),
    allowedRevisionModes: [...REVISION_MODES.entries()].map(
      ([value, label]) => ({ value, label }),
    ),
    allowedWritingProfiles: [...WRITING_PROFILES.entries()].map(
      ([value, profile]) => ({ value, label: profile.label }),
    ),
  };
}

class SettingsStore {
  constructor({ filePath, logger } = {}) {
    if (!filePath) throw new Error("filePath é obrigatório.");
    this.filePath = filePath;
    this.logger = logger;
    this.value = { ...DEFAULT_SETTINGS };
    this.pendingWrite = Promise.resolve();
    // The file exists but could not be read, so its content is unknown and
    // must not be replaced by the defaults in memory.
    this.unreadable = false;
    // Ready-made sentence for the dashboard when opening did not go normally.
    this.notice = null;
  }

  // Never rejects: with a disk problem the app still opens, on the defaults.
  async load() {
    await removeTempFiles(this.filePath);
    let stored;
    try {
      stored = await readJsonObject(this.filePath);
      if (stored?.invalid) {
        const copyPath = await preserveInvalidFile(this.filePath);
        this.notice =
          "As configurações estavam danificadas e voltaram ao padrão. " +
          `A cópia antiga ficou guardada em ${path.basename(copyPath)}.`;
        await this.logger?.warn("settings_recovered", { reason: "invalid" });
      }
    } catch (error) {
      this.unreadable = true;
      this.value = { ...DEFAULT_SETTINGS };
      this.notice =
        "Não foi possível ler as suas configurações, então o Local Flow abriu com o padrão. " +
        "Nada foi apagado: feche e abra o aplicativo para tentar de novo.";
      await this.logger?.warn("settings_unreadable", {
        reason: error.code || error.name,
      });
      return this.get();
    }

    this.unreadable = false;
    this.value = stored?.value
      ? normalizeSettings(migrateSettings(stored.value))
      : { ...DEFAULT_SETTINGS };
    if (stored?.value?.version !== SETTINGS_VERSION) {
      // The values in memory are right either way; the next save or the next
      // start writes them.
      await this.writeAtomic(this.value).catch((error) =>
        this.logger?.warn("settings_write_failed", {
          reason: error.code || error.name,
        }),
      );
    }
    return this.get();
  }

  get() {
    return structuredClone(this.value);
  }

  getPublic() {
    return publicSettings(this.value);
  }

  // One at a time, each on top of the previous result: the dashboard and the
  // tray can save at the same moment.
  update(patch) {
    const task = this.pendingWrite.then(async () => {
      if (this.unreadable) {
        throw new Error(
          "As configurações não puderam ser lidas ao abrir, por isso nada foi salvo. " +
            "Feche e abra o Local Flow.",
        );
      }
      const next = normalizeSettings({ ...this.value, ...patch });
      await this.writeAtomic(next);
      this.value = next;
      return this.get();
    });
    this.pendingWrite = task.catch(() => {});
    return task;
  }

  writeAtomic(value) {
    return writeFileAtomic(this.filePath, `${JSON.stringify(value, null, 2)}\n`);
  }
}

module.exports = {
  ALLOWED_SHORTCUTS,
  ALLOWED_MEETING_SHORTCUTS,
  ALLOWED_MEETING_CAPTURE_MODES,
  ALLOWED_REPASTE_SHORTCUTS,
  REPASTE_SHORTCUT_OFF,
  DEFAULT_SETTINGS,
  SettingsStore,
  normalizeSettings,
  publicSettings,
};
