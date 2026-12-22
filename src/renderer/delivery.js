// What happened to the text of a finished dictation, in the words used by the
// status line, the "Última transcrição" card and the capsule.
//
// `capsuleMessage` is for when the capsule, which has no card below, cannot use
// the panel's sentence.
export function describeDelivery(result) {
  if (result.autoPasted) {
    return {
      state: "success",
      message: "Texto enviado.",
      note: result.clipboardRestored ? "Não apareceu? Use Copiar." : "Não apareceu? Use Ctrl+V.",
      manualPaste: false,
      capsuleMessage: "Colagem enviada; confira o campo.",
    };
  }
  if (result.reason === "clipboard-busy") {
    return {
      state: "error",
      message: "Não consegui copiar: outro programa está usando a área de transferência. O texto está salvo; tente Copiar daqui a pouco.",
      note: "Ainda não copiada.",
      manualPaste: false,
      capsuleMessage: "Área de cópia ocupada",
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
    note: "Use Ctrl+V para inserir.",
    manualPaste: true,
  };
}
