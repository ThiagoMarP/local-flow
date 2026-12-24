import { createFocusKeeper, element, pressOnce, setText } from "./dom.js";
import { shortModelName } from "./format.js";
import { ipcErrorMessage } from "./ipc-error.js";

const GIGABYTE = 1024 * 1024 * 1024;
const MEGABYTE = 1024 * 1024;

function formatBytes(bytes) {
  if (!bytes || bytes < 0) return "0 MB";
  if (bytes >= GIGABYTE) return `${(bytes / GIGABYTE).toFixed(2).replace(".", ",")} GB`;
  return `${Math.round(bytes / MEGABYTE)} MB`;
}

function percentOf(ratio) {
  return Math.round(Math.max(0, Math.min(1, ratio || 0)) * 100);
}

// Whisper and Parakeet run on separate engines shipped with the app. Without
// its engine a model cannot run, however many times it is downloaded.
// `installed` is how many models were downloaded.
export function engineMessage({ whisperReady, parakeetReady, installed }) {
  if (whisperReady && parakeetReady) {
    return installed === 0 ? "Falta só baixar um modelo para começar" : "Tudo pronto para transcrever";
  }
  if (whisperReady) {
    return "Falta a parte do aplicativo que roda o Parakeet. Os outros modelos funcionam. Para usar o Parakeet, reinstale o Local Flow.";
  }
  if (parakeetReady) {
    return "Falta a parte do aplicativo que roda os modelos Whisper. O Parakeet funciona. Para usar os outros, reinstale o Local Flow.";
  }
  return "Falta a parte do aplicativo que transforma a voz em texto. Reinstale o Local Flow.";
}

// Which buttons a model row shows. An installed model that is not the one in
// use offers "Usar este"; re-downloading an installed model is a rare repair,
// so it stays a quiet secondary action, unless a newer version replaces it.
// Nothing changes while the dashboard is busy recording or transcribing, one
// download runs at a time, and a model whose engine is missing can be neither
// used nor downloaded.
export function modelRowActions(
  model,
  { activeProfile, downloading, disabled, engineReady = true },
) {
  const isDownloading = Boolean(model.downloading) || downloading === model.profile;
  const otherDownloading = downloading !== null && downloading !== model.profile;
  const active = Boolean(model.available) && model.profile === activeProfile;
  if (isDownloading) {
    return { active, use: null, main: { role: "cancel", label: "Cancelar", disabled } };
  }
  if (!model.available) {
    return {
      active,
      use: null,
      main: { role: "download", label: "Baixar", disabled: disabled || otherDownloading || !engineReady },
    };
  }
  return {
    active,
    use: active ? null : { label: "Usar este", disabled: disabled || !engineReady },
    main: {
      role: model.update ? "download" : "redownload",
      label: model.update ? "Atualizar" : "Baixar novamente",
      disabled: disabled || otherDownloading || !engineReady,
    },
  };
}

// Drives the first-run setup panel: shows engine + model readiness and lets the
// user download each model into the writable models directory. Timing
// for downloads lives in the main process; this module only renders progress.
export function createSetupController({
  summaryStatus,
  whisperEngineStatus,
  modelsDirPath,
  modelList,
  onModelsChanged,
  onSetupRequired,
  onUseModel,
  // Short sentences for a live region: download started, finished, cancelled.
  onAnnounce,
}) {
  const items = new Map();
  const downloadErrors = new Map();
  let disabled = false;
  let autoDecided = false;
  let downloading = null;
  let activeProfile = null;
  let installed = 0;
  let engines = { whisperReady: true, parakeetReady: true, parakeetSupported: true };
  const lastModels = new Map();
  const engineLabel = whisperEngineStatus.querySelector("span:last-child");

  function ensureItem(model) {
    const existing = items.get(model.profile);
    if (existing) return existing;
    const li = element("li", "model-item");
    li.dataset.profile = model.profile;
    const info = element("div", "model-info");
    const title = element("strong");
    const meta = element("small", "model-meta");
    const note = element("p", "field-note");
    note.hidden = true;
    info.append(title, meta, note);

    const action = element("div", "model-action");
    const progress = element("div", "model-progress");
    progress.setAttribute("role", "progressbar");
    progress.setAttribute("aria-valuemin", "0");
    progress.setAttribute("aria-valuemax", "100");
    const bar = element("span");
    progress.append(bar);
    const button = element("button", "button secondary model-button");
    button.type = "button";
    button.addEventListener("click", () => {
      if (button.dataset.role === "cancel") {
        window.localFlow.cancelModelDownload(model.profile);
      } else {
        download(model.profile);
      }
    });
    pressOnce(button);
    const useButton = element("button", "button secondary model-use", "Usar este");
    useButton.type = "button";
    useButton.addEventListener("click", () => onUseModel?.(model.profile));
    action.append(progress, button, useButton);
    li.append(info, action);
    modelList.append(li);
    const focus = createFocusKeeper([button, useButton]);
    const entry = { li, title, meta, note, button, useButton, progress, bar, focus };
    items.set(model.profile, entry);
    showProgress(entry, 0);
    return entry;
  }

  function showProgress(entry, percent) {
    entry.bar.style.width = `${percent}%`;
    if (entry.progress.getAttribute("aria-valuenow") === String(percent)) return;
    entry.progress.setAttribute("aria-valuenow", String(percent));
    entry.progress.setAttribute("aria-valuetext", `${percent}%`);
  }

  function showNote(entry, tone, text) {
    entry.note.hidden = !text;
    if (entry.note.textContent === text) return;
    entry.note.dataset.tone = tone;
    if (tone === "error") entry.note.setAttribute("role", "alert");
    else entry.note.removeAttribute("role");
    entry.note.textContent = text;
  }

  function canRun(profile) {
    if (profile !== "parakeet") return engines.whisperReady;
    return engines.parakeetReady && engines.parakeetSupported;
  }

  function renderModel(model) {
    const entry = ensureItem(model);
    const engineReady = canRun(model.profile);
    // Where someone new should start. A computer that cannot run Parakeet starts
    // with the lightest Whisper.
    const recommended = !model.available && engineReady &&
      model.profile === (canRun("parakeet") ? "parakeet" : "fast");
    const actions = modelRowActions(model, {
      activeProfile,
      downloading,
      disabled,
      engineReady,
    });
    const isDownloading = actions.main.role === "cancel";
    // A download brings the newer version, when there is one.
    const update = model.available ? model.update : null;
    const target = shortModelName((update || model).name);
    setText(entry.title, model.name);
    entry.progress.setAttribute("aria-label", `Download do ${target}`);
    entry.useButton.setAttribute("aria-label", `Usar este: ${shortModelName(model.name)}`);
    entry.li.dataset.available = String(model.available);
    entry.li.dataset.active = String(actions.active);
    entry.li.dataset.recommended = String(recommended);
    entry.progress.classList.toggle("active", isDownloading);
    entry.progress.hidden = !isDownloading;
    if (!isDownloading) {
      showProgress(entry, 0);
      entry.meta.textContent = model.available
        ? `${formatBytes(model.bytes || model.approxBytes)} · instalado`
        : `≈ ${formatBytes(model.approxBytes)}${engineReady ? " · não baixado" : ""}`;
    }
    const error = downloadErrors.get(model.profile);
    // With no engine at all, the notice above the list says it once for all.
    const someEngine = engines.whisperReady || engines.parakeetReady;
    if (error) showNote(entry, "error", error);
    else if (model.profile === "parakeet" && !engines.parakeetSupported) {
      showNote(entry, "warning", "Este modelo precisa de um processador mais novo que o deste computador. Os outros funcionam.");
    }
    else if (!engineReady && someEngine) {
      showNote(entry, "warning", "Este modelo não roda nesta instalação. Reinstale o Local Flow.");
    }
    else if (update) {
      showNote(entry, "info",
        `Há uma versão melhor: ${target} (${formatBytes(update.approxBytes)}). Enquanto ela baixa, a atual continua funcionando.`);
    }
    else showNote(entry, "info", "");
    entry.focus.hold();
    setText(entry.button, actions.main.label);
    const link = isDownloading ? " download do" : update ? " para" : "";
    entry.button.setAttribute("aria-label", `${actions.main.label}${link} ${target}`);
    entry.button.dataset.role = actions.main.role;
    // With nothing installed, one of the "Baixar" stands out.
    const lead = recommended && !installed && !isDownloading;
    entry.button.classList.toggle("primary", lead);
    entry.button.classList.toggle("secondary", !lead);
    entry.button.disabled = actions.main.disabled;
    entry.useButton.hidden = !actions.use;
    entry.useButton.disabled = actions.use ? actions.use.disabled : true;
    // "Usar este" leaves the row it was pressed on, and a dictation locks both
    // for a moment: the focus stays on the row.
    entry.focus.release(actions.use ? undefined : entry.button);
  }

  function renderAll() {
    for (const model of lastModels.values()) renderModel(model);
  }

  function updateProgress(progress) {
    const entry = items.get(progress.profile);
    if (!entry) return;
    const percent = percentOf(progress.ratio);
    entry.progress.classList.add("active");
    entry.progress.hidden = false;
    showProgress(entry, percent);
    entry.meta.textContent = progress.done
      ? `${formatBytes(progress.received)} · concluído`
      : `${formatBytes(progress.received)} de ${formatBytes(progress.total)} · ${percent}%`;
  }

  async function refresh() {
    let status;
    try {
      status = await window.localFlow.getSetupStatus();
    } catch {
      summaryStatus.textContent = "Não foi possível verificar";
      return null;
    }

    const whisperReady = Boolean(status.whisperAvailable);
    const parakeetReady = Boolean(status.parakeetAvailable);
    engines = { whisperReady, parakeetReady, parakeetSupported: status.parakeetSupported !== false };
    modelsDirPath.textContent = `Pasta dos modelos: ${status.modelsDir}`;
    modelsDirPath.title = status.modelsDir;

    const models = Object.values(status.models);
    installed = models.filter((model) => model.available).length;
    for (const model of models) lastModels.set(model.profile, model);
    renderAll();
    summaryStatus.textContent = `${installed} de ${models.length} instalados`;
    const enginesReady = whisperReady && parakeetReady;
    whisperEngineStatus.classList.toggle("is-ready", enginesReady && installed > 0);
    whisperEngineStatus.classList.toggle("error", !enginesReady);
    whisperEngineStatus.classList.toggle("is-first-run", !installed);
    engineLabel.textContent = engineMessage({ whisperReady, parakeetReady, installed });

    if (!autoDecided) {
      autoDecided = true;
      const activeReady = status.models[status.activeProfile]?.available;
      if ((!whisperReady && !parakeetReady) || !activeReady) {
        onSetupRequired?.(status);
      }
    }
    onModelsChanged?.(status.models);
    return status;
  }

  async function download(profile) {
    if (downloading) return;
    downloading = profile;
    downloadErrors.delete(profile);
    const model = lastModels.get(profile);
    const name = (model?.update || model)?.name || "modelo";
    const entry = items.get(profile);
    if (entry) {
      showProgress(entry, 0);
      entry.meta.textContent = "Iniciando o download…";
    }
    renderAll();
    onAnnounce?.(`Baixando ${name}.`);
    let outcome = `${name} instalado.`;
    try {
      const result = await window.localFlow.downloadModel(profile);
      // Cancelling is what the person asked for, not a failure.
      if (result?.cancelled) outcome = `Download de ${name} cancelado.`;
    } catch (error) {
      // The row shows it as an alert, which already announces itself.
      outcome = "";
      downloadErrors.set(
        profile,
        ipcErrorMessage(error, "Não foi possível baixar. Tente de novo."),
      );
    } finally {
      downloading = null;
      const status = await refresh();
      // The list could not be read again: at least leave the "Cancelar" state.
      if (!status) renderAll();
    }
    if (outcome) onAnnounce?.(outcome);
  }

  function setDisabled(next) {
    disabled = next;
    renderAll();
  }

  // The dictation model currently selected in Settings.
  function setActiveProfile(profile) {
    activeProfile = profile;
    renderAll();
  }

  window.localFlow.onSetupProgress(updateProgress);

  return { refresh, setDisabled, setActiveProfile };
}
