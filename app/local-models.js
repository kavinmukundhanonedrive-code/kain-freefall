// The two downloads behind “Set up local AI”: the vision model, through the
// person's own Ollama, and a more accurate Whisper model for the speech server.
const fs = require("node:fs");
const path = require("node:path");
const { download } = require("./download");
const { endpoint } = require("./local-services");

const visionModel = "qwen3-vl:4b-instruct";
// Multilingual and about 190 MB. Pinned to the same revision as the built-in one.
const speechModel = {
  name: "ggml-small-q5_1.bin",
  size: 190085487,
  digest: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
};
const speechSource =
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/";

// Ollama reports one JSON object per line, with byte counts for each layer.
async function pull(model, { request = fetch, signal, progress } = {}) {
  const response = await request(endpoint("ollama") + "/api/pull", {
    method: "POST",
    redirect: "error",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: true }),
  }).catch((error) => {
    if (signal?.aborted) throw error;
    throw Object.assign(Error("Ollama isn’t running."), { kind: "ollama" });
  });
  if (!response.ok) throw Error("Ollama returned " + response.status);
  const layers = new Map();
  const decoder = new TextDecoder();
  let buffer = "";
  let success = false;
  const read = (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.error) throw Error("Ollama couldn’t download the model.");
    if (event.status === "success") success = true;
    if (event.digest && event.total)
      layers.set(event.digest, [event.completed || 0, event.total]);
    let done = 0,
      total = 0;
    for (const [part, whole] of layers.values()) {
      done += part;
      total += whole;
    }
    if (total) progress?.(done, total);
  };
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    lines.forEach(read);
  }
  read(buffer);
  if (!success) throw Error("The download stopped before it finished.");
}

class LocalModels {
  constructor({ folder, changed = () => {}, ready = () => {}, request }) {
    Object.assign(this, { folder, changed, ready, request });
    this.current = { phase: "idle", done: 0, total: 0 };
  }
  speechFile() {
    return path.join(this.folder, speechModel.name);
  }
  hasSpeech() {
    try {
      return fs.statSync(this.speechFile()).size === speechModel.size;
    } catch {
      return false;
    }
  }
  state() {
    return { ...this.current };
  }
  report(phase, done = 0, total = 0) {
    this.current = { phase, done, total };
    this.changed(this.state());
  }
  // `speech` is false where there is no speech server of ours to give it to.
  start({ speech = true } = {}) {
    if (this.job) return this.job;
    const controller = (this.controller = new AbortController());
    const { signal } = controller;
    let last = 0;
    const progress = (phase) => (done, total) => {
      if (done < total && Date.now() - last < 250) return;
      last = Date.now();
      this.report(phase, done, total);
    };
    this.report("vision");
    this.job = (async () => {
      await pull(visionModel, {
        request: this.request,
        signal,
        progress: progress("vision"),
      });
      if (speech) {
        this.report("speech", 0, speechModel.size);
        await download(
          { ...speechModel, url: speechSource + speechModel.name },
          this.speechFile(),
          { signal, request: this.request, progress: progress("speech") },
        );
        this.ready(this.speechFile());
      }
    })()
      .then(
        () => "ready",
        (error) => {
          if (signal.aborted) return "idle";
          return ["ollama", "space", "changed"].includes(error.kind)
            ? error.kind
            : "failed";
        },
      )
      .then((phase) => {
        this.job = null;
        this.report(phase);
      });
    return this.job;
  }
  cancel() {
    this.controller?.abort();
    return this.job;
  }
}
module.exports = { LocalModels, pull, visionModel, speechModel };
