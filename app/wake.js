// Keeps a 16 kHz microphone open for the wake phrase while it's switched on.
// The sound goes to the main process, which checks it on this computer.
(() => {
  let wanted = false,
    version = 0,
    stream,
    context,
    retry;
  function stop() {
    version++;
    clearTimeout(retry);
    context?.close();
    stream?.getTracks().forEach((track) => track.stop());
    context = stream = null;
  }
  async function start() {
    stop();
    const mine = version;
    // A microphone that was unplugged may come back.
    const again = () => {
      if (mine !== version) return;
      stop();
      retry = setTimeout(start, 10000);
    };
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      if (mine !== version) return mic.getTracks().forEach((t) => t.stop());
      stream = mic;
      mic.getAudioTracks()[0].onended = again;
      context = new AudioContext({ sampleRate: 16000 });
      await context.audioWorklet.addModule("audio.js");
      if (mine !== version) return;
      const processor = new AudioWorkletNode(context, "pcm");
      processor.port.onmessage = ({ data }) => {
        if (mine === version) sky.send("wake", data);
      };
      context
        .createMediaStreamSource(mic)
        .connect(processor)
        .connect(context.destination);
      await context.resume();
    } catch {
      again();
    }
  }
  function apply(prefs) {
    const next = !!prefs?.wakeWord;
    if (next === wanted) return;
    wanted = next;
    if (wanted) start();
    else stop();
  }
  sky.on("ui", (name, data) => name === "prefs" && apply(data));
  sky.invoke("settings").then(apply);
})();
