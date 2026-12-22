// What happened to the text of a finished dictation, in the words used by the
// status line, the "Última transcrição" card and the capsule.
//
// `capsule` replaces fields of what the capsule gets, when its few words must
// differ from the panel's sentence.
export function describeDelivery(result) {
  if (result.autoPasted) {
    return {
      state: "success",
      message: "Colagem enviada; confira o campo.",
      note: result.clipboardRestored
        ? "Se faltar, clique em Copiar e use Ctrl+V."
        : "Texto também copiado; use Ctrl+V se faltar.",
      manualPaste: false,
    };
  }
  if (result.reason === "clipboard-busy") {
    return {
      state: "error",
      message: "Não consegui copiar: outro programa está usando a área de transferência. O texto está salvo; tente Copiar daqui a pouco.",
      note: "Ainda não foi copiado.",
      manualPaste: false,
      capsule: { message: "Área de cópia ocupada" },
    };
  }
  if (result.reason === "screen-locked") {
    return {
      state: "success",
      message: "Tela bloqueada; texto copiado.",
      note: "Use Ctrl+V para inserir.",
      manualPaste: true,
    };
  }
  if (result.reason === "auto-paste-disabled" || result.reason === "manual-recording") {
    return {
      state: "success",
      message: "Transcrição concluída e copiada.",
      note: "Use Ctrl+V para inserir.",
      manualPaste: true,
    };
  }
  return {
    state: "success",
    message: "Não consegui colar; use Ctrl+V.",
    note: "Texto copiado; use Ctrl+V para inserir.",
    manualPaste: true,
  };
}
