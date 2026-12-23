let release = () => {},
  version = 0;
async function listen(v) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const context = new AudioContext({ sampleRate: 16000 });
  const stop = () => {
    stream.getTracks().forEach((track) => track.stop());
    context.close();
  };
  await context.audioWorklet.addModule("audio.js");
  if (v !== version) return stop();
  const processor = new AudioWorkletNode(context, "pcm");
  processor.port.onmessage = ({ data }) => {
    if (v === version) window.wake.audio(data);
  };
  context
    .createMediaStreamSource(stream)
    .connect(processor)
    .connect(context.destination);
  release = stop;
}
window.wake.onSwitch((on) => {
  version++;
  release();
  release = () => {};
  if (on) listen(version).catch((error) => console.warn(error.message));
});
