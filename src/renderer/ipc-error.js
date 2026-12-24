// Electron wraps a rejection from the main process as "Error invoking remote
// method 'channel': Error: <message>". Only <message> was written for the user.
export function ipcErrorMessage(error, fallback = "Não foi possível concluir. Tente de novo.") {
  const message = String(error?.message ?? error ?? "")
    .replace(/^Error invoking remote method '[^']*':\s*/i, "")
    .replace(/^(?:Uncaught )?(?:[A-Z][A-Za-z]*)?Error(?: \[[^\]]+\])?(?::\s*|$)/, "")
    .trim();
  return message || fallback;
}
