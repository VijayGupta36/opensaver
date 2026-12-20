/* OpenSaver: speech to text, on the user's own device.
   Uses Transformers.js (Apache-2.0) with OpenAI Whisper models (MIT). The model downloads once
   from Hugging Face and is then kept by the browser; the audio itself never leaves the device. */
// Loaded with a dynamic import: the page's security policy blocks static imports from another site in workers.
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/transformers.min.js';
let T = null;

let asr = null;
let loaded = '';

async function getPipe(model) {
  if (!T) {
    T = await import(LIB);
    T.env.allowLocalModels = false;
  }
  const { pipeline } = T;
  if (asr && loaded === model) return asr;
  const files = {};
  let lastSent = 0;
  asr = await pipeline('automatic-speech-recognition', model, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.file) return;
      files[p.file] = { loaded: p.loaded || 0, total: p.total || 0 };
      const now = Date.now();
      if (now - lastSent < 250) return;
      lastSent = now;
      const all = Object.values(files);
      self.postMessage({
        type: 'download',
        loaded: all.reduce((a, b) => a + b.loaded, 0),
        total: all.reduce((a, b) => a + b.total, 0),
      });
    },
  });
  loaded = model;
  return asr;
}

// Whisper often writes Hindi (and other Indian languages) in Urdu letters. For those languages we block every
// token that contains Arabic-script bytes, so the model has to write in the language's own script.
const NO_ARABIC = new Set(['hindi', 'marathi', 'nepali', 'punjabi', 'gujarati', 'bengali', 'tamil', 'telugu', 'kannada', 'malayalam']);
const ARABIC_LEAD_BYTES = new Set([0xd8, 0xd9, 0xda, 0xdb, 0xdd]);
let arabicIds = null;
function byteDecoder() {
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++; }
  const map = new Map();
  bs.forEach((b, i) => map.set(String.fromCharCode(cs[i]), b));
  return map;
}
function arabicTokenIds(tokenizer) {
  if (arabicIds) return arabicIds;
  const dec = byteDecoder();
  const m = tokenizer.model || {};
  let vocab = m.vocab;
  if (!Array.isArray(vocab) && m.tokens_to_ids) {
    vocab = [];
    for (const [tok, id] of m.tokens_to_ids) vocab[id] = tok;
  }
  const ids = [];
  (vocab || []).forEach((tok, id) => {
    if (typeof tok !== 'string' || tok.startsWith('<|')) return;
    for (const ch of tok) {
      if (ARABIC_LEAD_BYTES.has(dec.get(ch))) { ids.push([id]); return; }
    }
  });
  arabicIds = ids;
  return ids;
}

self.onmessage = async (e) => {
  const { audio, model, language, task } = e.data;
  try {
    const pipe = await getPipe(model);
    self.postMessage({ type: 'listening' });
    const opts = { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: task === 'translate' ? 'translate' : 'transcribe' };
    if (language) opts.language = language;
    if (NO_ARABIC.has(language) && opts.task === 'transcribe') {
      const bad = arabicTokenIds(pipe.tokenizer);
      if (bad.length) opts.bad_words_ids = bad;
    }
    let out;
    try {
      const streamer = new T.WhisperTextStreamer(pipe.tokenizer, {
        skip_prompt: true,
        callback_function: (t) => self.postMessage({ type: 'partial', text: t }),
      });
      out = await pipe(audio, { ...opts, streamer });
    } catch (streamErr) {
      // Some versions don't allow live text with long audio: run again without it.
      self.postMessage({ type: 'partial-reset' });
      out = await pipe(audio, opts);
    }
    self.postMessage({ type: 'done', text: out.text || '', chunks: out.chunks || [] });
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
