// “Hey KAIN” and “Hey FreeFall”. Speech is turned into text by Whisper on this
// computer, and anything that isn't a wake phrase is dropped at once.
const { Speech } = require("./speech");

// The extra spellings are how Whisper tends to write the name.
const phrase =
  /^\W*(?:hey|hay|hi|okay|ok)\b[\s,.!-]*(?:kain|kaine|kane|kayne|cain|caine|cane|free[\s-]*fall)\b[\s,.!?:-]*(.*)$/is;

// Null when nobody called. Otherwise, what they said after the name.
function wakeCommand(text) {
  const match = typeof text === "string" && phrase.exec(text.trim());
  return match ? match[1].trim() : null;
}

class WakeWord {
  constructor({ recognize, active, woke }) {
    Object.assign(this, { recognize, active, woke });
    this.speech = new Speech(
      () => {},
      (audio, pending) => this.check(audio, pending),
      undefined,
      16000,
      () => false,
    );
    this.speech.useLocalTranscription(recognize);
  }
  audio(bytes) {
    // Deaf while a request or a conversation is already under way.
    if (!this.active()) return this.speech.reset();
    this.speech.push(bytes);
  }
  async check(audio, pending) {
    const controller = pending?.controller ?? new AbortController();
    try {
      const text = await this.speech.transcript(
        audio,
        controller.signal,
        pending,
      );
      const command = wakeCommand(text);
      if (command !== null && this.active()) this.woke(command);
    } catch {
      // A clip that couldn't be read was never a call. Wait for the next one.
    }
  }
}
module.exports = { WakeWord, wakeCommand };
