import { api } from './api.js';

// ---------- recording (for Sarvam STT, and offline capture) ----------
export const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

export async function startRecording({ maxSeconds = 28, silenceMs = 1800, onLevel } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
    .find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  audioCtx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  const started = performance.now();
  let lastLoud = started;
  let spoke = false;
  let noiseFloor = 0.01;
  let raf = 0;
  let stopped = false;

  const result = new Promise((resolve, reject) => {
    rec.onstop = async () => {
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((tr) => tr.stop());
      audioCtx.close().catch(() => {});
      const blob = new Blob(chunks, { type: (rec.mimeType || mime || 'audio/webm').split(';')[0] });
      let out = blob;
      try { out = await toWav16k(blob); } catch { /* send the original container */ }
      resolve({ blob: out, spoke });
    };
    rec.onerror = (e) => reject(e.error || e);
  });

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (rec.state !== 'inactive') rec.stop();
  };

  const tick = () => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    // Learn the room's noise level in the first 400 ms, then detect speech above it.
    if (now - started < 400) noiseFloor = Math.max(noiseFloor, rms);
    const threshold = Math.max(0.015, noiseFloor * 2.2);
    if (rms > threshold) { spoke = true; lastLoud = now; }
    onLevel?.(Math.min(1, rms / (threshold * 3)));
    const silentTooLong = spoke && now - lastLoud > silenceMs;
    const nothingSaid = !spoke && now - started > 8000;
    if (silentTooLong || nothingSaid || now - started > maxSeconds * 1000) stop();
    else raf = requestAnimationFrame(tick);
  };
  rec.start(250);
  tick();
  return { stop, result };
}

// Long recording (roll-call listening). Speech-to-text takes short clips, so the
// recording is cut into pieces at natural pauses (or at chunkMaxSeconds) and each
// piece is handed to onChunk as it is ready. Pauses never stop it; it ends on stop(),
// after endSilenceMs of silence, or at maxSeconds.
export async function startLongRecording({ maxSeconds = 300, endSilenceMs = 20000, chunkMaxSeconds = 25, onLevel, onChunk } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
    .find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  audioCtx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  const started = performance.now();
  let lastLoud = started;
  let spoke = false;
  let noiseFloor = 0.01;
  let raf = 0;
  let finished = false;
  let index = 0;
  let current = null;
  const pending = [];
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });

  function startPiece() {
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const parts = [];
    const piece = { rec, began: performance.now(), loud: false, n: index++ };
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    piece.closed = new Promise((resolve) => {
      rec.onstop = async () => {
        if (piece.loud && parts.length) {
          const blob = new Blob(parts, { type: (rec.mimeType || mime || 'audio/webm').split(';')[0] });
          let out = blob;
          try { out = await toWav16k(blob); } catch { /* keep original */ }
          pending.push(Promise.resolve(onChunk?.(out, piece.n)).catch(() => {}));
        }
        resolve();
      };
    });
    rec.start(250);
    current = piece;
  }

  async function rotate(final) {
    const old = current;
    if (!final) startPiece();
    if (old && old.rec.state !== 'inactive') old.rec.stop();
    await old?.closed;
  }

  async function finish() {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    await rotate(true);
    stream.getTracks().forEach((tr) => tr.stop());
    audioCtx.close().catch(() => {});
    await Promise.all(pending);
    resolveDone({ spoke, pieces: index });
  }

  const tick = () => {
    if (finished) return;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    if (now - started < 400) noiseFloor = Math.max(noiseFloor, rms);
    const threshold = Math.max(0.015, noiseFloor * 2.2);
    if (rms > threshold) { spoke = true; lastLoud = now; current.loud = true; }
    onLevel?.(Math.min(1, rms / (threshold * 3)));
    const pieceAge = now - current.began;
    // Cut at a short pause once the piece is long enough, or when it reaches the limit.
    if ((pieceAge > 6000 && now - lastLoud > 600) || pieceAge > chunkMaxSeconds * 1000) rotate(false);
    if ((spoke && now - lastLoud > endSilenceMs) || now - started > maxSeconds * 1000) { finish(); return; }
    raf = requestAnimationFrame(tick);
  };
  startPiece();
  tick();
  return { stop: finish, result: done, elapsed: () => (performance.now() - started) / 1000 };
}

// Continuous browser recognition (no key needed): keeps listening across pauses until stopped.
export function recognizeContinuous({ language, onText }) {
  const r = new Recognition();
  r.lang = language && language !== 'auto' ? language : 'hi-IN';
  r.interimResults = true;
  r.continuous = true;
  let finalText = '';
  let stopped = false;
  const result = new Promise((resolve) => {
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += `${res[0].transcript} `;
        else interim += res[0].transcript;
      }
      onText?.(finalText + interim);
    };
    r.onerror = () => {};
    r.onend = () => { if (stopped) resolve(finalText.trim()); else try { r.start(); } catch { resolve(finalText.trim()); } };
  });
  r.start();
  return { stop: () => { stopped = true; r.stop(); }, result };
}

async function toWav16k(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close().catch(() => {});
  const rate = 16000;
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start();
  const samples = (await offline.startRendering()).getChannelData(0);

  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const write = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}

export async function transcribe(blob, language) {
  const q = language && language !== 'auto' ? `?language=${encodeURIComponent(language)}` : '';
  return api.upload(`/api/stt${q}`, blob);
}

// ---------- browser speech recognition (no key needed) ----------
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
export const canRecognize = () => Boolean(Recognition);

export function recognizeOnce({ language, onInterim }) {
  const r = new Recognition();
  r.lang = language && language !== 'auto' ? language : 'hi-IN';
  r.interimResults = true;
  r.continuous = false;
  r.maxAlternatives = 1;
  let finalText = '';
  const result = new Promise((resolve, reject) => {
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript;
        else interim += res[0].transcript;
      }
      onInterim?.(finalText + interim);
    };
    r.onerror = (e) => (e.error === 'no-speech' || e.error === 'aborted' ? resolve('') : reject(new Error(e.error)));
    r.onend = () => resolve(finalText.trim());
  });
  r.start();
  return { stop: () => r.stop(), result };
}

// ---------- speaking the read-back ----------
let currentAudio = null;

export function stopSpeaking() {
  currentAudio?.pause();
  currentAudio = null;
  window.speechSynthesis?.cancel();
}

export async function speak(text, language, { useSarvam }) {
  stopSpeaking();
  if (!text) return;
  if (useSarvam) {
    try {
      const { audio } = await api.post('/api/tts', { text, language });
      if (audio) {
        currentAudio = new Audio(`data:audio/wav;base64,${audio}`);
        await new Promise((resolve) => {
          currentAudio.onended = resolve;
          currentAudio.onerror = resolve;
          currentAudio.play().catch(resolve);
        });
        return;
      }
    } catch { /* fall back to the browser voice */ }
  }
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  const lang = language && language !== 'auto' ? language : 'hi-IN';
  const voices = speechSynthesis.getVoices();
  u.voice = voices.find((v) => v.lang === lang) || voices.find((v) => v.lang.startsWith(lang.slice(0, 2)))
    || voices.find((v) => v.lang.startsWith('hi')) || null;
  u.lang = u.voice?.lang || lang;
  u.rate = 1;
  await new Promise((resolve) => {
    u.onend = resolve;
    u.onerror = resolve;
    speechSynthesis.speak(u);
    setTimeout(resolve, 2000 + text.length * 120); // safety net: some browsers never fire onend
  });
}
