/* OpenSaver: makes an MP3 from audio samples, on the user's own device.
   Uses lamejs 1.2.1 (LGPL-3.0, https://github.com/zhuker/lamejs), unmodified, in vendor/. */
importScripts('vendor/lame.min.js');

function toInt16(f) {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

self.onmessage = (e) => {
  const { channels, sampleRate, kbps } = e.data;
  try {
    const enc = new self.lamejs.Mp3Encoder(channels.length, sampleRate, kbps || 192);
    const L = toInt16(channels[0]);
    const R = channels[1] ? toInt16(channels[1]) : null;
    const block = 1152 * 32;
    const parts = [];
    let n = 0;
    for (let i = 0; i < L.length; i += block) {
      const buf = R ? enc.encodeBuffer(L.subarray(i, i + block), R.subarray(i, i + block)) : enc.encodeBuffer(L.subarray(i, i + block));
      if (buf.length) parts.push(buf);
      if (++n % 16 === 0) self.postMessage({ type: 'progress', value: i / L.length });
    }
    const end = enc.flush();
    if (end.length) parts.push(end);
    self.postMessage({ type: 'done', blob: new Blob(parts, { type: 'audio/mpeg' }) });
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
