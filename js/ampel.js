// Noise light: the microphone level as green / yellow / red. The sound is only measured in this
// browser; nothing is recorded, stored or sent.
export const WORDS = { green: 'ruhig', yellow: 'etwas laut', red: 'zu laut' };

// db: level in dB below full scale (0 = loudest). Sensitivity 1–10: higher turns yellow and red sooner.
export function color(db, sensitivity) {
  const yellow = -20 - 3 * sensitivity;
  return db >= yellow + 10 ? 'red' : db >= yellow ? 'yellow' : 'green';
}

export function initAmpel({ sensitivity, onChange }) {
  let stream = null;
  let ctx = null;
  let timer = null;
  let level = 0;
  let current = null;

  async function start() {
    try {
      // Without the browser's voice processing, so the level follows the real noise in the room.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch {
      throw new Error('Das Mikrofon ist nicht freigegeben. Erlaube es in Chrome über das Symbol links in der Adressleiste.');
    }
    ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += x * x;
      const rms = Math.sqrt(sum / buf.length);
      level = rms > level ? rms : level * 0.9 + rms * 0.1; // up at once, calms down over about a second
      const c = color(20 * Math.log10(level + 1e-9), sensitivity());
      if (c !== current) onChange((current = c));
    }, 100);
  }

  function stop() {
    clearInterval(timer);
    for (const t of stream?.getTracks() ?? []) t.stop();
    ctx?.close();
    stream = ctx = null;
    level = 0;
    onChange((current = null));
  }

  return { start, stop, get on() { return stream !== null; }, get color() { return current; } };
}
