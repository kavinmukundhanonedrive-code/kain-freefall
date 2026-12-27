// Connects the agent to the app: where the folders are, how to ask the person
// and how Stop reaches a task.
const fs = require("node:fs");
const path = require("node:path");
const { Files } = require("./files");
const { runTask, isAgentTask, dictation } = require("./agent");

function folders(app) {
  const found = {};
  for (const name of [
    "desktop",
    "documents",
    "downloads",
    "pictures",
    "music",
    "videos",
  ])
    try {
      found[name] = app.getPath(name);
    } catch {
      // This system has no such folder.
    }
  return found;
}
function drives() {
  if (process.platform !== "win32") return [];
  const system = (process.env.SystemDrive || "C:").toUpperCase();
  return [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"]
    .map((letter) => letter + ":")
    .filter((drive) => drive !== system && fs.existsSync(drive + "\\"))
    .map((drive) => drive + "\\");
}

class Titan {
  dictating = false;
  // `model` returns a Google key and model, or nothing when Gemini is off.
  constructor({ app, shell, dialog, model, status, type, mode }) {
    Object.assign(this, { app, shell, dialog, model, status, type, mode });
  }
  stop({ dictation: end = false } = {}) {
    this.running?.abort();
    if (end) this.dictating = false;
  }
  async confirm(title, detail, signal) {
    const { response } = await this.dialog.showMessageBox({
      type: "warning",
      title: "KAIN TITAN",
      message: title,
      detail,
      buttons: ["Allow", "Don’t allow"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      // No answer within 24 seconds means no.
      signal: AbortSignal.any([signal, AbortSignal.timeout(24_000)]),
    });
    return response === 0 && !signal.aborted;
  }
  // Returns a promise for requests TITAN handles, and nothing for the rest.
  handle(text) {
    const said = dictation(text);
    if (said?.stop && this.dictating) {
      this.dictating = false;
      return Promise.resolve("Dictation off");
    }
    if (said?.start) {
      this.dictating = true;
      return Promise.resolve("Dictation on");
    }
    if (this.dictating || said?.text) {
      // Line breaks would press Enter, which can send a message.
      const words = (said?.text ?? text).replace(/\s+/g, " ").trim();
      return this.type(words + " ").then(() => "Typed");
    }
    if (!isAgentTask(text)) return undefined;
    const chosen = this.model();
    if (!chosen) return undefined;
    this.running?.abort();
    const { signal } = (this.running = new AbortController());
    const files = new Files({
      home: this.app.getPath("home"),
      folders: folders(this.app),
      drives: drives(),
      backups: path.join(this.app.getPath("userData"), "backups"),
    });
    return runTask(text, {
      ...chosen,
      files,
      signal,
      mode: this.mode(),
      status: this.status,
      confirm: (title, detail) => this.confirm(title, detail, signal),
      open: async (file) => {
        const error = await this.shell.openPath(file);
        if (error) throw Error("Windows couldn’t open it.");
      },
      trash: (file) => this.shell.trashItem(file),
    });
  }
}
module.exports = { Titan };
