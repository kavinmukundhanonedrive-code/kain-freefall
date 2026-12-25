// Local first. The model on this computer takes every request, and Gemini gets
// only the ones that need more: multi-step tasks, coding, or a request
// the local model couldn't make sense of before it touched anything.
const LocalVision = require("./local-vision");
const { Google } = require("./openai");
const { defaults } = require("./providers");

const coding =
  /\b(code|coding|debug|refactor|compile|compiler|python|javascript|typescript|java|kotlin|rust|golang|c\+\+|c#|html|css|sql|regex|algorithm|stack ?trace|traceback|exception|syntax error|unit tests?)\b|\b(write|fix|build|create|make|explain|review|optimi[sz]e)\b.{0,40}\b(script|function|program|app|class|api|bug|query|component|website)\b/i;
// Opening an editor is a simple desktop step, even when it has “code” in its name.
const simple = /^\s*(open|launch|start|close|switch to)\b[^,.]{0,40}$/i;
const demanding =
  /\b(essay|report|proposal|analy[sz]e|compare|prove|derive|step[- ]by[- ]step|in detail|architecture)\b/i;
const asked = /\b(use|ask)\s+(gemini|the cloud)\b/i;

// A task with more than one step, which the small model often leaves half done.
const chained =
  /(\band\b|\bthen\b|,)\s*(then\s+)?(writ|typ|work|search|click|send|sav|fill|creat|mak|edit|add|go|open|copy|paste|play|repl|clos|format|check)(e|ing|ting|ning|y|ying)?\b/i;
const work =
  /^\s*((please|can you|could you)\s+)?(write|draft|compose|fill|edit|format|prepare|organi[sz]e|set ?up|send|reply|email|message|work on)\b/i;

function needsCloud(text) {
  if (typeof text !== "string") return false;
  if (asked.test(text) || chained.test(text) || work.test(text)) return true;
  if (simple.test(text)) return false;
  return (
    coding.test(text) || demanding.test(text) || text.split(/\s+/).length > 60
  );
}

class Tiered extends LocalVision {
  constructor(key, callbacks, request = fetch) {
    super(key, callbacks, request);
    this.callbacks = callbacks;
  }
  // `struggled` is set when the local model already tried and failed.
  async escalate(text, signal, struggled = false) {
    if (!struggled && !needsCloud(text)) return false;
    const key = this.cloudKey?.();
    if (!key) return false;
    const say = (value) => this.tr?.(value) ?? value;
    const cloud = (this.cloud = new Google(
      key,
      {
        ...this.callbacks,
        model: this.cloudModel || defaults.google,
        provider: "google",
        // Permission to send button names was given to the local model only.
        controlRefs: false,
        observe: (frame) => this.observe?.(frame, false),
        // Name who receives the request for as long as it is there.
        status: (value) =>
          this.status(
            value === "Thinking…" || value === "Looking…"
              ? say("Asking Gemini…")
              : value,
          ),
        done: (message) => {
          this.history = cloud.history;
          this.done(
            message.startsWith("Paused · ")
              ? message
              : message + "\n\n" + say("Answered by Gemini"),
          );
        },
        error: (message) => this.fail(message),
      },
      this.request,
    ));
    cloud.history = [...this.history];
    this.status(say("Asking Gemini…"));
    if (!signal.aborted) await cloud.ask(text);
    return true;
  }
  interrupt() {
    this.cloud?.turn?.abort();
    super.interrupt();
  }
  close() {
    this.cloud?.close();
    super.close();
  }
}
module.exports = { Tiered, needsCloud };
