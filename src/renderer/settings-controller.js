import { setText } from "./dom.js";
import { ipcErrorMessage } from "./ipc-error.js";
import { createSelectPickers } from "./select-picker.js";
import { appendReplacementRule } from "./replacement-rule.js";
import { createRuleTable } from "./rule-table.js";

const NOT_INSTALLED = "não baixado";
// While someone types, every pause saves. One "Salvo" out loud is enough.
const SAVED_NEWS_MS = 1500;

// Under "Tratamento do texto": what the chosen mode does with the speech.
const MODE_HINTS = {
  literal: "Cola a transcrição como ela saiu, só com as suas substituições.",
  fast: "Arruma autocorreções, listas e repetições na hora, sem IA.",
  light: "Mudanças mínimas: pontuação e hesitações. Chama a IA só quando precisa.",
  clean: "A IA corrige a pontuação e tira hesitações e repetições.",
  smart: "A IA reorganiza a fala para o texto ficar claro e fluido.",
  prompt: "A IA transforma a fala em um pedido curto e direto para outra IA.",
};

// Beside each mode on the open list. The chosen one has the hint above.
const MODE_NEEDS = {
  literal: "sem IA",
  fast: "sem IA",
  light: "IA se precisar",
  clean: "com IA",
  smart: "com IA",
  prompt: "com IA",
};

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function buildOption(value, label) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  return option;
}

function setNote(option, note) {
  if (note) option.dataset.note = note;
  else delete option.dataset.note;
}

export function createSettingsController({
  profileSelect,
  vocabularyInput,
  microphoneSelect,
  shortcutSelect,
  meetingShortcutSelect,
  repasteShortcutSelect,
  callPromptInput,
  meetingCaptureModeSelect,
  meetingProfileSelect,
  meetingSummaryModelSelect,
  maxDurationSelect,
  revisionEnabledInput,
  revisionModeSelect,
  revisionModeHint,
  revisionModelSelect,
  writingProfileSelect,
  replacementRulesTable,
  snippetRulesTable,
  ruleTestInput,
  ruleTestOutput,
  autoPasteInput,
  restoreClipboardInput,
  soundCuesInput,
  launchAtLoginInput,
  startMinimizedInput,
  settingsSaveStatus,
  ollamaStatus,
  // Called with the public settings after each successful save.
  onSettingsSaved,
  // Short sentences for a screen reader.
  onAnnounce,
}) {
  const controls = [
    profileSelect,
    vocabularyInput,
    microphoneSelect,
    shortcutSelect,
    meetingShortcutSelect,
    repasteShortcutSelect,
    callPromptInput,
    meetingCaptureModeSelect,
    meetingProfileSelect,
    meetingSummaryModelSelect,
    maxDurationSelect,
    revisionEnabledInput,
    revisionModeSelect,
    revisionModelSelect,
    writingProfileSelect,
    autoPasteInput,
    restoreClipboardInput,
    soundCuesInput,
    launchAtLoginInput,
    startMinimizedInput,
  ];
  let current;
  let ready = false;
  let saveTimer;
  let saveInFlight = Promise.resolve();
  let pendingSaves = 0;
  let formFailure = "";
  let shortcutFailure = "";
  let savedNewsTimer;
  let voiceProfiles = null;
  let microphoneRequest = 0;
  let ollamaCheck = null;
  let revisionAvailable = false;
  let revisionModelCount = 0;
  // What a recording in progress depends on. Everything else stays editable
  // while dictating: the options of a dictation are read when it starts.
  const recordingControls = [
    profileSelect,
    microphoneSelect,
    shortcutSelect,
    meetingShortcutSelect,
    repasteShortcutSelect,
  ];
  // A shortcut can be refused by Windows, so each one is saved by itself: a
  // refusal must not hold back the rest of the form.
  const shortcutSelects = new Map([
    [shortcutSelect, "shortcut"],
    [meetingShortcutSelect, "meetingShortcut"],
    [repasteShortcutSelect, "repasteShortcut"],
  ]);
  const selectPickers = createSelectPickers(
    controls.filter((control) => control instanceof HTMLSelectElement),
  );

  const ollamaText = ollamaStatus.lastElementChild;
  ollamaText.setAttribute("aria-live", "polite");
  const ollamaRetry = document.createElement("button");
  ollamaRetry.type = "button";
  ollamaRetry.className = "button ghost tiny";
  ollamaRetry.textContent = "Verificar de novo";
  ollamaRetry.hidden = true;
  ollamaRetry.addEventListener("click", () => refreshOllama());
  ollamaStatus.append(ollamaRetry);

  const replacementTable = createRuleTable({
    container: replacementRulesTable,
    sourceKey: "from",
    targetKey: "to",
    sourceLabel: "Trecho dito",
    targetLabel: "Como escrever",
    sourcePlaceholder: "zap",
    targetPlaceholder: "vazio = apaga o trecho",
    addLabel: "Adicionar substituição",
    allowEmptyTarget: true,
    maxRows: 100,
    onChange: rulesChanged,
  });
  const snippetTable = createRuleTable({
    container: snippetRulesTable,
    sourceKey: "trigger",
    targetKey: "expansion",
    sourceLabel: "Frase falada",
    targetLabel: "Texto inserido",
    sourcePlaceholder: "minha assinatura",
    targetPlaceholder: "Atenciosamente, seu nome",
    addLabel: "Adicionar snippet",
    multilineTarget: true,
    maxRows: 50,
    onChange: rulesChanged,
  });

  function rulesChanged() {
    scheduleSave();
    schedulePreview();
  }

  // "Testar as regras": the main process applies the rules being edited with
  // the same service a dictation uses, so the preview matches the real paste.
  let previewTimer;
  let previewRequest = 0;
  function schedulePreview() {
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(updatePreview, 150);
  }

  async function updatePreview() {
    const text = ruleTestInput.value;
    const request = ++previewRequest;
    if (!text.trim()) {
      ruleTestOutput.hidden = true;
      return;
    }
    try {
      const result = await window.localFlow.previewPersonalization({
        text,
        replacements: replacementTable.get(),
        snippets: snippetTable.get(),
      });
      if (request !== previewRequest) return;
      const body = document.createElement("p");
      body.className = "rule-test-text";
      body.textContent = result.text;
      const meta = document.createElement("small");
      const replaced = result.replacementsApplied;
      const expanded = result.snippetsExpanded;
      meta.textContent =
        `${replaced} ${replaced === 1 ? "substituição" : "substituições"} · ` +
        `${expanded} ${expanded === 1 ? "snippet" : "snippets"}`;
      ruleTestOutput.replaceChildren(body, meta);
      ruleTestOutput.hidden = false;
    } catch {
      if (request !== previewRequest) return;
      ruleTestOutput.textContent = "Não foi possível testar agora.";
      ruleTestOutput.hidden = false;
    }
  }

  function readForm() {
    return {
      profile: profileSelect.value,
      vocabulary: vocabularyInput.value
        .split(",")
        .map((term) => term.trim())
        .filter(Boolean),
      microphoneId: microphoneSelect.value,
      shortcut: shortcutSelect.value,
      meetingShortcut: meetingShortcutSelect.value,
      repasteShortcut: repasteShortcutSelect.value,
      callPrompt: callPromptInput.checked,
      meetingCaptureMode: meetingCaptureModeSelect.value,
      meetingProfile: meetingProfileSelect.value,
      meetingSummaryModel: meetingSummaryModelSelect.value,
      maxRecordingSeconds: Number(maxDurationSelect.value),
      revisionEnabled: revisionEnabledInput.checked,
      revisionMode: revisionModeSelect.value,
      revisionModel: revisionModelSelect.value,
      writingProfile: writingProfileSelect.value,
      replacements: replacementTable.get(),
      snippets: snippetTable.get(),
      autoPaste: autoPasteInput.checked,
      // Ctrl+V being sent does not prove that the target field received text.
      // Keep the transcription available for manual paste in that case.
      restoreClipboard: false,
      soundCues: soundCuesInput.checked,
      launchAtLogin: launchAtLoginInput.checked,
      startMinimized: startMinimizedInput.checked,
    };
  }

  function apply(settings) {
    current = settings;
    profileSelect.value = settings.profile;
    vocabularyInput.value = settings.vocabulary.join(", ");
    shortcutSelect.replaceChildren(
      ...settings.allowedShortcuts.map((item) => buildOption(item.value, item.label)),
    );
    shortcutSelect.value = settings.shortcut;
    meetingShortcutSelect.replaceChildren(
      ...settings.allowedMeetingShortcuts.map((item) => buildOption(item.value, item.label)),
    );
    meetingShortcutSelect.value = settings.meetingShortcut;
    repasteShortcutSelect.replaceChildren(
      ...settings.allowedRepasteShortcuts.map((item) => buildOption(item.value, item.label)),
    );
    repasteShortcutSelect.value = settings.repasteShortcut;
    meetingCaptureModeSelect.replaceChildren(
      ...settings.allowedMeetingCaptureModes.map((item) => buildOption(item.value, item.label)),
    );
    meetingCaptureModeSelect.value = settings.meetingCaptureMode;
    meetingProfileSelect.value = settings.meetingProfile;
    maxDurationSelect.value = String(settings.maxRecordingSeconds);
    revisionModeSelect.replaceChildren(
      ...settings.allowedRevisionModes.map((item) => {
        const option = buildOption(item.value, item.label);
        option.dataset.detail = MODE_NEEDS[item.value] || "";
        return option;
      }),
    );
    revisionModeSelect.value = settings.revisionMode;
    revisionEnabledInput.checked = settings.revisionEnabled !== false;
    writingProfileSelect.replaceChildren(
      ...settings.allowedWritingProfiles.map((item) => buildOption(item.value, item.label)),
    );
    writingProfileSelect.value = settings.writingProfile;
    replacementTable.set(settings.replacements);
    snippetTable.set(settings.snippets);
    autoPasteInput.checked = settings.autoPaste;
    restoreClipboardInput.checked = false;
    soundCuesInput.checked = settings.soundCues !== false;
    callPromptInput.checked = settings.callPrompt !== false;
    launchAtLoginInput.checked = settings.launchAtLogin;
    startMinimizedInput.checked = settings.startMinimized;
    syncRevisionControls();
    selectPickers.sync();
  }

  function configureRevision(revision, selectedModel, meetingSummaryModel) {
    const installed = revision?.models || [];
    revisionAvailable = Boolean(revision?.available);
    revisionModelCount = installed.length;
    const models = [...new Set([
      selectedModel,
      meetingSummaryModel === "auto" ? "" : meetingSummaryModel,
      ...installed,
    ].filter(Boolean))];
    // Offline, nobody knows what is installed: say nothing about it.
    const isMissing = (model) =>
      revisionAvailable && !installed.includes(model) && !installed.includes(`${model}:latest`);
    const buildOptions = () =>
      models.map((model) => {
        const option = buildOption(model, model);
        setNote(option, isMissing(model) ? NOT_INSTALLED : "");
        return option;
      });
    revisionModelSelect.replaceChildren(...buildOptions());
    revisionModelSelect.value = selectedModel;
    meetingSummaryModelSelect.replaceChildren(
      buildOption("auto", "Automático · o melhor instalado"),
      ...buildOptions(),
    );
    meetingSummaryModelSelect.value = meetingSummaryModel;
    syncRevisionControls();
  }

  function syncRevisionControls() {
    const enabled = revisionEnabledInput.checked;
    // These never call the model: it does not matter whether Ollama is open.
    const withoutModel = ["literal", "fast"].includes(revisionModeSelect.value);
    const needsModel = enabled && !withoutModel;
    const offline = needsModel && !revisionAvailable;
    revisionModeHint.textContent = MODE_HINTS[revisionModeSelect.value] || "";
    revisionModeSelect.disabled = !enabled;
    revisionModelSelect.disabled = !enabled || withoutModel || !revisionAvailable;
    revisionEnabledInput.closest(".settings-group")?.classList.toggle("is-off", !enabled);
    const text = revisionAvailable
      ? `Ollama local · ${revisionModelCount} ${revisionModelCount === 1 ? "modelo" : "modelos"}`
      : "O Ollama não respondeu. Abra o Ollama para usar os modos com IA; até lá, o texto fica como foi transcrito.";
    setText(ollamaText, text);
    selectPickers.sync();
    const loseFocus = !offline && document.activeElement === ollamaRetry;
    ollamaStatus.hidden = !needsModel;
    ollamaStatus.classList.toggle("is-ready", revisionAvailable);
    ollamaStatus.classList.toggle("error", offline);
    ollamaRetry.hidden = !offline;
    if (loseFocus) {
      selectPickers.focus(revisionModelSelect.disabled ? revisionModeSelect : revisionModelSelect);
    }
  }

  // Ollama can be opened, closed or given a new model at any time. Asks again
  // and keeps what the person has chosen. Resolves to whether it answered.
  function refreshOllama() {
    if (!current) return Promise.resolve(false);
    ollamaCheck ||= (async () => {
      ollamaRetry.textContent = "Verificando…";
      ollamaRetry.setAttribute("aria-busy", "true");
      let revision = null;
      try {
        revision = (await window.localFlow.getSetupStatus()).ollama;
      } catch {
        // No answer is the same as offline.
      }
      ollamaCheck = null;
      ollamaRetry.textContent = "Verificar de novo";
      ollamaRetry.removeAttribute("aria-busy");
      configureRevision(
        revision,
        revisionModelSelect.value || current.revisionModel,
        meetingSummaryModelSelect.value || current.meetingSummaryModel,
      );
      return revisionAvailable;
    })();
    return ollamaCheck;
  }

  // Marks the voice models that are not installed. One that is not there cannot
  // be the chosen one, for dictation or for meetings: the first installed model
  // takes its place through the select, so it is saved like any other choice.
  // Returns how many models are installed.
  function applyProfileAvailability(profiles) {
    if (!profiles) return 0;
    voiceProfiles = profiles;
    const isAvailable = (option) => Boolean(profiles[option.value]?.available);
    for (const select of [profileSelect, meetingProfileSelect]) {
      for (const option of select.options) {
        option.disabled = !isAvailable(option);
        setNote(option, option.disabled ? NOT_INSTALLED : "");
        option.textContent = profiles[option.value]?.name || option.textContent;
      }
      if (!ready || profiles[select.value]?.available) continue;
      const firstAvailable = [...select.options].find(isAvailable);
      if (firstAvailable) {
        select.value = firstAvailable.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    selectPickers.sync();
    return Object.values(profiles).filter((profile) => profile?.available).length;
  }

  async function refreshMicrophones() {
    const request = ++microphoneRequest;
    let devices = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch {
      // The saved choice still has to be on the list below.
    }
    if (request !== microphoneRequest) return;
    const options = [buildOption("default", "Padrão do Windows")];
    devices
      .filter((device) => device.kind === "audioinput" && device.deviceId && device.deviceId !== "default")
      .forEach((device, index) => {
        options.push(buildOption(device.deviceId, device.label || `Microfone ${index + 1}`));
      });
    // An unplugged microphone stays chosen: falling back here would save
    // "default" with the next change, and plugging it in would not bring it back.
    const selected = (ready && microphoneSelect.value) || current?.microphoneId || "default";
    if (!options.some((option) => option.value === selected)) {
      options.push(buildOption(selected, "Microfone salvo (desconectado)"));
    }
    microphoneSelect.replaceChildren(...options);
    microphoneSelect.value = selected;
    selectPickers.sync();
  }

  function showSaveStatus(state, text) {
    settingsSaveStatus.dataset.state = state;
    settingsSaveStatus.textContent = text;
    window.clearTimeout(savedNewsTimer);
    if (state === "error") onAnnounce?.(text);
    if (state === "saved") savedNewsTimer = window.setTimeout(() => onAnnounce?.(text), SAVED_NEWS_MS);
  }

  // Saves run one at a time, in order. Resolves to the saved settings, or to
  // null after a failure. `onDone` receives the error text ("" when it saved).
  function enqueueSave(patch, onDone) {
    pendingSaves += 1;
    showSaveStatus("saving", "Salvando…");
    const saving = saveInFlight.then(async () => {
      let saved = null;
      let error = "";
      try {
        saved = await window.localFlow.updateSettings(patch);
        current = saved;
      } catch (reason) {
        error = ipcErrorMessage(reason);
      }
      onDone(error);
      pendingSaves -= 1;
      if (pendingSaves === 0) {
        const failure = formFailure || shortcutFailure;
        shortcutFailure = "";
        if (failure) showSaveStatus("error", failure);
        else showSaveStatus("saved", "Salvo");
      }
      if (saved) onSettingsSaved?.(saved);
      return saved;
    });
    saveInFlight = saving.catch(() => {});
    return saving;
  }

  // The form keeps what was typed when a save fails: the next change sends it
  // again, and an unfinished rule is not thrown away.
  function persist() {
    window.clearTimeout(saveTimer);
    if (!ready) return Promise.resolve(null);
    const patch = readForm();
    for (const key of shortcutSelects.values()) delete patch[key];
    return enqueueSave(patch, (error) => {
      // It stays until the form is saved: a shortcut saved meanwhile does not
      // mean the rest was.
      formFailure = error && `Não foi salvo. ${error}`;
    });
  }

  function showShortcutError(select, text) {
    const field = select.closest(".field");
    const trigger = field.querySelector(".select-trigger");
    const id = `${select.id}Error`;
    field.querySelector(`#${id}`)?.remove();
    trigger?.removeAttribute("aria-describedby");
    if (!text) return;
    const note = document.createElement("p");
    note.id = id;
    note.className = "field-note";
    note.dataset.tone = "error";
    note.setAttribute("role", "alert");
    note.textContent = text;
    field.append(note);
    trigger?.setAttribute("aria-describedby", id);
  }

  function saveShortcut(select, key) {
    showShortcutError(select, "");
    if (!ready) return;
    const chosen = select.value;
    enqueueSave({ [key]: chosen }, (error) => {
      if (!error) return;
      shortcutFailure = "Atalho não alterado.";
      // Someone may have picked another one while this was being refused.
      if (select.value === chosen) {
        select.value = current[key];
        selectPickers.sync();
        const label = select.selectedOptions[0]?.textContent.trim();
        showShortcutError(select, `${error} Voltou para "${label}".`);
      }
    });
  }

  async function addReplacementRule(from, to) {
    if (!ready) throw new Error("Configurações ainda indisponíveis.");
    // Validate before cancelling an unrelated pending settings save.
    appendReplacementRule(readForm().replacements, from, to);
    window.clearTimeout(saveTimer);
    await saveInFlight;
    const rules = appendReplacementRule(readForm().replacements, from, to);
    const added = rules[rules.length - 1];
    // Only this row changes: the others may still be half typed.
    const undo = replacementTable.add(added);
    if (!undo) throw new Error("Limite de 100 regras atingido.");
    const saved = await persist();
    if (!saved?.replacements.some((rule) =>
      rule.from === added.from && rule.to === added.to)) {
      undo();
      throw new Error("Não foi possível salvar a regra.");
    }
  }

  function scheduleSave() {
    if (!ready) return;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(persist, 350);
  }

  const liveInputs = new Set([vocabularyInput]);
  for (const [select, key] of shortcutSelects) {
    select.addEventListener("change", () => saveShortcut(select, key));
  }
  for (const control of controls) {
    if (shortcutSelects.has(control)) continue;
    control.addEventListener(
      liveInputs.has(control) ? "input" : "change",
      scheduleSave,
    );
  }
  revisionModeSelect.addEventListener("change", syncRevisionControls);
  ruleTestInput.addEventListener("input", schedulePreview);
  navigator.mediaDevices?.addEventListener(
    "devicechange",
    refreshMicrophones,
  );

  // The revision switch dims the mode and model fields right away.
  revisionEnabledInput.addEventListener("change", syncRevisionControls);

  return {
    closeRevisionPicker: selectPickers.close,
    syncSelectPickers: selectPickers.sync,
    get() {
      return current;
    },
    getDraft() {
      return { ...current, ...readForm() };
    },
    // What one dictation uses, as the form is now. Take it when the recording
    // starts: later edits belong to the next one.
    getDictationOptions() {
      const form = readForm();
      return deepFreeze({
        profile: form.profile,
        vocabulary: form.vocabulary,
        revisionEnabled: form.revisionEnabled,
        revisionMode: form.revisionMode,
        revisionModel: form.revisionModel,
        writingProfile: form.writingProfile,
        replacements: form.replacements,
        snippets: form.snippets,
      });
    },
    refreshOllama,
    applyProfileAvailability,
    addReplacementRule,
    // Switched from the tray and already saved by main: reflect it only.
    applyRevisionEnabled(enabled) {
      revisionEnabledInput.checked = enabled !== false;
      if (current) current = { ...current, revisionEnabled: revisionEnabledInput.checked };
      syncRevisionControls();
    },
    applyRevisionMode(mode) {
      if (![...revisionModeSelect.options].some((option) => option.value === mode)) return;
      revisionModeSelect.value = mode;
      if (current) current = { ...current, revisionMode: mode };
      syncRevisionControls();
    },
    async initialize(settings, revision) {
      apply(settings);
      configureRevision(
        revision,
        settings.revisionModel,
        settings.meetingSummaryModel,
      );
      await refreshMicrophones();
      if (settings.restoreClipboard) {
        try {
          current = await window.localFlow.updateSettings({
            restoreClipboard: false,
          });
        } catch {
          showSaveStatus("error", "Não foi possível atualizar a configuração da área de transferência.");
        }
      }
      ready = true;
      // The models may have been listed before the saved choice was known.
      applyProfileAvailability(voiceProfiles);
    },
    setDisabled(disabled) {
      for (const control of recordingControls) control.disabled = disabled;
      selectPickers.sync();
    },
  };
}
