// Decisions of the app start that main.cjs only wires, kept here so they can be
// tested without Electron.

// Windows files the Start menu entry and the notifications of an app under this
// id. Electron adds an "Electron" shortcut to the Start menu when a development
// run uses notifications: with the installed app's id, that shortcut took its
// place there and opened an empty Electron instead of the app.
function windowsAppId({ isPackaged }) {
  return isPackaged ? "com.localflow.desktop" : "com.localflow.desktop.dev";
}

// The login item always passes --hidden, so the flag means "started by
// Windows". A deliberate launch always shows the dashboard.
function shouldStartHidden(argv, settings) {
  return argv.includes("--hidden") && settings.startMinimized === true;
}

// Cleanup and similar chores: a locked file or a full disk must not keep the
// app from opening. Resolves to the step's result, or undefined if it failed.
async function runOptionalStep(logger, name, step) {
  try {
    return await step();
  } catch (error) {
    await logger?.error("startup_step_failed", error, { step: name });
    return undefined;
  }
}

// Without a window and a tray icon the process would stay alive, invisible and
// holding the single-instance lock, so opening the app again would do nothing.
async function handleStartupFailure(error, { app, dialog, logger, windowManager, automatedRun }) {
  await logger?.error("startup_failed", error);
  if (automatedRun) {
    console.error(`LOCAL_FLOW_STARTUP_FAILED=${error?.message || error}`);
    app.exit(1);
    return;
  }
  if (windowManager?.dashboardWindow) {
    windowManager.showDashboard();
    return;
  }
  dialog.showErrorBox(
    "O Local Flow não conseguiu abrir",
    "Algum arquivo do aplicativo pode estar bloqueado por outro programa, ou o disco pode estar cheio. " +
      "Espere um pouco e abra de novo. Suas configurações e seu histórico não foram apagados.",
  );
  app.exit(1);
}

module.exports = { handleStartupFailure, runOptionalStep, shouldStartHidden, windowsAppId };
