const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("callPrompt", {
  onQuestion: (listener) =>
    ipcRenderer.on("call-prompt:question", (_event, question) => listener(question)),
  answer: (accepted) => ipcRenderer.send("call-prompt:answer", accepted),
  hover: (hovering) => ipcRenderer.send("call-prompt:hover", hovering),
});
