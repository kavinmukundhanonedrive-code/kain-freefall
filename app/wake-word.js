// Optional hands-free wake-up: "Hey TITAN", "Hey KAIN" or "Hey FreeFall". Audio is turned
// into text by the Whisper server on this computer and then thrown away.
const path = require("node:path");
const { Room, wave } = require("./speech");

const rate = 16000;
// Whisper spells "KAIN" the way it hears it.
const phrase =
  /^(hey|hay) (free ?fall|titan|titen|tighten|kain titan|kain|cain|kane|cane|kayne)$/;
function isWakeWord(text = "") {
  const words = text
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
  return phrase.test(words);
}

// Cuts 20 ms PCM16 blocks into short utterances. Long speech is ignored.
class Utterances {
  room = new Room();
  constructor(heard) {
    this.heard = heard;
    this.reset();
  }
  reset() {
    this.parts = [];
    this.active = false;
    this.loud = this.quiet = 0;
  }
  push(bytes) {
    const data = Buffer.from(bytes);
    if (data.length !== rate / 25) return;
    const loud = this.room.loud(data, !this.active);
    this.parts.push(data);
    if (!this.active) {
      if (this.parts.length > 15) this.parts.shift();
      this.loud = loud ? this.loud + 1 : 0;
      this.active = this.loud >= 4;
      return;
    }
    this.quiet = loud ? 0 : this.quiet + 1;
    // 3 seconds is plenty for two words. Wait for a pause before starting over.
    if (this.quiet >= 25) {
      if (this.parts.length <= 150)
        this.heard(wave(Buffer.concat(this.parts), rate));
      this.reset();
    } else if (this.parts.length > 150) this.parts = this.parts.slice(-151);
  }
}

// `idle` says whether the microphone is free. It's released whenever it isn't.
function watchWakeWord({ idle, transcribe, wake }) {
  const { BrowserWindow, ipcMain } = require("electron");
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "wake-preload.js"),
      backgroundThrottling: false,
    },
  });
  let on = false,
    request = null;
  const utterances = new Utterances(async (audio) => {
    if (request) return;
    const controller = (request = new AbortController());
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(10000),
      ]);
      const text = await transcribe(audio, signal);
      if (on && idle() && isWakeWord(text)) {
        set(false);
        await wake();
      }
    } catch {
      // Whisper isn't ready or the clip had no words. Keep listening.
    } finally {
      if (request === controller) request = null;
    }
  });
  function set(next) {
    if (next === on || win.isDestroyed()) return;
    on = next;
    if (!on) request?.abort();
    utterances.reset();
    win.webContents.send("wake", on);
  }
  const audio = (event, data) => {
    if (on && event.sender === win.webContents) utterances.push(data);
  };
  ipcMain.on("wake-audio", audio);
  let timer;
  win.loadFile(path.join(__dirname, "wake.html")).then(() => {
    timer = setInterval(() => set(idle()), 500);
  });
  return () => {
    clearInterval(timer);
    request?.abort();
    ipcMain.removeListener("wake-audio", audio);
    if (!win.isDestroyed()) win.destroy();
  };
}
module.exports = { watchWakeWord, isWakeWord, Utterances };
