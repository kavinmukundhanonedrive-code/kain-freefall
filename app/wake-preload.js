const { contextBridge, ipcRenderer: ipc } = require("electron");
contextBridge.exposeInMainWorld("wake", {
  onSwitch: (run) => ipc.on("wake", (_, on) => run(on === true)),
  audio: (data) => ipc.send("wake-audio", data),
});
