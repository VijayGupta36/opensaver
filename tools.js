/* OpenSaver all-in-one tools: open any file, Video to MP3, video/audio to text, image converter.
   Everything runs on the user's own device. Files are never uploaded anywhere. */
'use strict';
(() => {
  const { h, toast, saveBlob, fmtBytes, fileName, isTouch } = window.OpenSaverKit;
  const $ = (s, root = document) => root.querySelector(s);
  const MAX_MEDIA = 600 * 1024 * 1024;

  const LANGS = [
    ['hindi', 'Hindi'], ['english', 'English'], ['urdu', 'Urdu'], ['bengali', 'Bengali'],
    ['marathi', 'Marathi'], ['gujarati', 'Gujarati'], ['punjabi', 'Punjabi'], ['tamil', 'Tamil'], ['telugu', 'Telugu'],
    ['kannada', 'Kannada'], ['malayalam', 'Malayalam'], ['nepali', 'Nepali'], ['arabic', 'Arabic'], ['spanish', 'Spanish'],
    ['french', 'French'], ['german', 'German'], ['portuguese', 'Portuguese'], ['russian', 'Russian'], ['indonesian', 'Indonesian'],
    ['turkish', 'Turkish'], ['chinese', 'Chinese'], ['japanese', 'Japanese'], ['korean', 'Korean'], ['italian', 'Italian'],
  ];
  const SMALL = 'Xenova/whisper-small';
  const MODELS = [
    [SMALL, 'Best quality: about 250 MB, one-time download'],
    ['Xenova/whisper-base', 'Quick: about 80 MB (not for Indian languages)'],
  ];
  // The quick model writes Hindi and other Indian languages in the wrong script, so these always use the better model.
  const INDIAN = new Set(['hindi', 'marathi', 'nepali', 'punjabi', 'gujarati', 'bengali', 'tamil', 'telugu', 'kannada', 'malayalam', 'urdu']);

  function kindOf(file) {
    const t = file.type || '';
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (t.startsWith('video/') || ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp'].includes(ext)) return 'video';
    if (t.startsWith('audio/') || ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'amr'].includes(ext)) return 'audio';
    if (t.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'heic', 'heif'].includes(ext)) return 'image';
    if (t === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (t.startsWith('text/') || ['txt', 'srt', 'vtt', 'csv', 'json', 'md', 'log', 'xml', 'html', 'css', 'js'].includes(ext)) return 'text';
    return 'other';
  }
  const KIND_WORD = { video: 'Video', audio: 'Audio', image: 'Photo', pdf: 'PDF', text: 'Text', other: 'File' };
  const baseName = (f) => f.name.replace(/\.[^.]+$/, '') || 'file';

  function progressBox() {
    const box = h('div', { class: 'status' });
    return {
      el: box,
      set(msg, p) {
        box.replaceChildren(h('div', { text: msg }));
        const bar = h('div', { class: `bar${p == null ? ' indet' : ''}` }, h('i'));
        if (p != null) bar.firstChild.style.width = `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
        box.append(bar);
      },
      text(msg) { box.replaceChildren(h('div', { text: msg })); },
      clear() { box.replaceChildren(); },
    };
  }

  async function decodeAudio(file) {
    if (file.size > MAX_MEDIA) {
      const e = new Error('big'); e.big = true; throw e;
    }
    const buf = await file.arrayBuffer();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    try {
      return await new Promise((res, rej) => {
        const p = ctx.decodeAudioData(buf, res, rej);
        if (p && typeof p.then === 'function') p.then(res, rej);
      });
    } finally {
      if (ctx.close) ctx.close().catch(() => {});
    }
  }
  async function to16kMono(buffer) {
    const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const off = new Off(1, Math.max(1, Math.ceil(buffer.duration * 16000)), 16000);
    const src = off.createBufferSource();
    src.buffer = buffer;
    src.connect(off.destination);
    src.start();
    const r = await off.startRendering();
    return r.getChannelData(0);
  }
  function decodeError(e) {
    if (e && e.big) return 'This file is too big for your device to open here (over 600 MB). Try a shorter clip.';
    return 'Your browser could not read the sound in this file. Try another file, or try in Chrome.';
  }
  function shareButton(blob, name, label) {
    if (!isTouch() || !navigator.canShare) return null;
    const file = new File([blob], name, { type: blob.type });
    if (!navigator.canShare({ files: [file] })) return null;
    const b = h('button', { class: 'btn btn-ghost', type: 'button', text: label || 'Share / save to phone' });
    b.addEventListener('click', async () => {
      try { await navigator.share({ files: [file], title: name }); } catch (e) { if (e.name !== 'AbortError') toast('Sharing is not available here'); }
    });
    return b;
  }

  /* ---------- Video / audio to MP3 ---------- */
  let mp3Worker = null;
  async function toMp3(file, area) {
    const prog = progressBox();
    const out = h('div', { class: 'tool-out' });
    area.replaceChildren(prog.el, out);
    prog.set('Reading the sound from your file…', null);
    let buffer;
    try { buffer = await decodeAudio(file); } catch (e) { prog.clear(); out.append(h('div', { class: 'notice', text: decodeError(e) })); return; }
    prog.set('Making your MP3…', 0);
    if (!mp3Worker) mp3Worker = new Worker('mp3-worker.js');
    const channels = [buffer.getChannelData(0).slice()];
    if (buffer.numberOfChannels > 1) channels.push(buffer.getChannelData(1).slice());
    const sampleRate = [48000, 44100, 32000, 24000, 22050, 16000].includes(buffer.sampleRate) ? buffer.sampleRate : 44100;
    const blob = await new Promise((resolve, reject) => {
      mp3Worker.onmessage = (e) => {
        if (e.data.type === 'progress') prog.set('Making your MP3…', e.data.value);
        else if (e.data.type === 'done') resolve(e.data.blob);
        else if (e.data.type === 'error') reject(new Error(e.data.message));
      };
      mp3Worker.onerror = (e) => reject(new Error(e.message || 'MP3 maker failed'));
      mp3Worker.postMessage({ channels, sampleRate, kbps: 192 }, channels.map((c) => c.buffer));
    }).catch((e) => { prog.clear(); out.append(h('div', { class: 'notice', text: `Sorry, the MP3 could not be made (${e.message}).` })); return null; });
    if (!blob) return;
    const name = fileName(baseName(file), 'mp3');
    prog.text(`Your MP3 is ready: ${name} (${fmtBytes(blob.size)}, ${Math.round(buffer.duration)} seconds, 192 kbps)`);
    const url = URL.createObjectURL(blob);
    const dl = h('button', { class: 'btn btn-primary', type: 'button', text: '⬇ Download MP3' });
    dl.addEventListener('click', () => { saveBlob(blob, name); toast('Saved to your downloads'); });
    out.append(h('audio', { controls: true, src: url }), h('div', { class: 'dl-list' }, dl, shareButton(blob, name, 'Share MP3')));
  }

  /* ---------- Video / audio to text ---------- */
  let asrWorker = null;
  function srtTime(s) {
    const ms = Math.max(0, Math.round((s || 0) * 1000));
    const hh = String(Math.floor(ms / 3600000)).padStart(2, '0');
    const mm = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
    const ss = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
    return `${hh}:${mm}:${ss},${String(ms % 1000).padStart(3, '0')}`;
  }
  function toSrt(chunks, duration) {
    return chunks.filter((c) => c.text && c.text.trim()).map((c, i) => {
      const [a, b] = c.timestamp || [0, null];
      return `${i + 1}\n${srtTime(a)} --> ${srtTime(b == null ? Math.min((a || 0) + 5, duration) : b)}\n${c.text.trim()}\n`;
    }).join('\n');
  }
  function transcribeForm(file, area) {
    const lang = h('select', { id: 'tLang' }, LANGS.map(([v, t]) => h('option', { value: v, text: t })));
    const model = h('select', { id: 'tModel' }, MODELS.map(([v, t]) => h('option', { value: v, text: t })));
    const task = h('select', { id: 'tTask' },
      h('option', { value: 'transcribe', text: 'The same language that is spoken' }),
      h('option', { value: 'translate', text: 'English (translate it)' }));
    const go = h('button', { class: 'btn btn-primary', type: 'button', text: 'Start: get the text' });
    const box = h('div', { class: 'tool-form' },
      h('label', { class: 'field' }, h('span', { text: 'Language spoken in the video' }), lang),
      h('label', { class: 'field' }, h('span', { text: 'Write the text in' }), task),
      h('label', { class: 'field' }, h('span', { text: 'Speed or quality' }), model),
      h('p', { class: 'small', text: 'The free speech model downloads once to your device, then works offline. It takes a few minutes for a 1-minute video, so keep this page open. Your video is never uploaded.' }),
      h('div', { class: 'dl-list' }, go));
    area.replaceChildren(box);
    const syncModel = () => {
      const indian = INDIAN.has(lang.value) && task.value === 'transcribe';
      if (indian) model.value = SMALL;
      model.disabled = indian;
    };
    lang.addEventListener('change', syncModel);
    task.addEventListener('change', syncModel);
    syncModel();
    go.addEventListener('click', () => transcribe(file, area, lang.value, model.value, task.value));
  }
  async function transcribe(file, area, language, model, task) {
    const prog = progressBox();
    const live = h('p', { class: 'live-text' });
    const out = h('div', { class: 'tool-out' });
    area.replaceChildren(prog.el, live, out);
    prog.set('Reading the sound from your file…', null);
    let buffer, audio;
    try { buffer = await decodeAudio(file); audio = await to16kMono(buffer); } catch (e) { prog.clear(); out.append(h('div', { class: 'notice', text: decodeError(e) })); return; }
    if (!asrWorker) asrWorker = new Worker('transcribe-worker.js', { type: 'module' });
    const started = Date.now();
    let timer = null;
    const result = await new Promise((resolve, reject) => {
      asrWorker.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'download') {
          prog.set(`Getting the free speech model (one time only)… ${fmtBytes(d.loaded)}${d.total ? ` of ${fmtBytes(d.total)}` : ''}`, d.total ? d.loaded / d.total : null);
        } else if (d.type === 'listening') {
          const tick = () => {
            const s = Math.round((Date.now() - started) / 1000);
            prog.set(`Listening and writing… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} (a ${Math.round(buffer.duration)}-second file)`, null);
          };
          tick();
          timer = setInterval(tick, 1000);
        } else if (d.type === 'partial') {
          live.textContent += d.text;
        } else if (d.type === 'partial-reset') {
          live.textContent = '';
        } else if (d.type === 'done') {
          resolve(d);
        } else if (d.type === 'error') {
          reject(new Error(d.message));
        }
      };
      asrWorker.onerror = (e) => {
        if (e.preventDefault) e.preventDefault();
        asrWorker.terminate();
        asrWorker = null; // start fresh next time
        reject(new Error(e.message || 'Speech tool failed to start'));
      };
      asrWorker.postMessage({ audio, model, language, task }, [audio.buffer]);
    }).catch((e) => {
      prog.clear();
      out.append(h('div', { class: 'notice', text: `Sorry, the text could not be made. Check your internet for the first download and try again. (${e.message})` }));
      return null;
    });
    clearInterval(timer);
    live.remove();
    if (!result) return;
    // Remove "no speech" markers and the stuck letters the model sometimes repeats (like "एएएएए").
    const clean = (s) => (s || '').replace(/\[BLANK_AUDIO\]/gi, '').replace(/(\p{L})\1{3,}/gu, '$1').replace(/\s+/g, ' ').trim();
    const text = clean(result.text);
    result.chunks = (result.chunks || []).map((c) => ({ ...c, text: clean(c.text) }));
    const srt = toSrt(result.chunks || [], buffer.duration);
    prog.text(text ? `Done in ${Math.round((Date.now() - started) / 1000)} seconds.` : 'No speech was found in this file.');
    if (!text) return;
    const ta = h('textarea', { class: 'transcript', readonly: true, rows: '10' });
    ta.value = text;
    const copy = h('button', { class: 'btn btn-primary', type: 'button', text: 'Copy text' });
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(text); } catch { ta.select(); try { document.execCommand('copy'); } catch { /* ignore */ } }
      toast('Text copied');
    });
    const txt = h('button', { class: 'btn btn-ghost', type: 'button', text: '⬇ Text file (.txt)' });
    txt.addEventListener('click', () => saveBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), fileName(baseName(file), 'txt')));
    const sub = h('button', { class: 'btn btn-ghost', type: 'button', text: '⬇ Subtitles (.srt)' });
    sub.addEventListener('click', () => saveBlob(new Blob([srt], { type: 'application/x-subrip;charset=utf-8' }), fileName(baseName(file), 'srt')));
    out.append(ta, h('div', { class: 'dl-list' }, copy, txt, srt ? sub : null));
  }

  /* ---------- Image converter ---------- */
  async function convertImage(file, type, area) {
    const prog = progressBox();
    area.replaceChildren(prog.el);
    prog.set('Converting…', null);
    try {
      let src;
      if (window.createImageBitmap) src = await createImageBitmap(file);
      else {
        src = new Image();
        src.src = URL.createObjectURL(file);
        await src.decode();
      }
      const c = document.createElement('canvas');
      c.width = src.width; c.height = src.height;
      const g = c.getContext('2d');
      if (type === 'image/jpeg') { g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); }
      g.drawImage(src, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, type, 0.92));
      if (!blob || blob.type !== type) throw new Error('not supported');
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
      const name = fileName(baseName(file), ext);
      saveBlob(blob, name);
      prog.text(`Saved ${name} (${c.width}×${c.height}, ${fmtBytes(blob.size)})`);
      const sh = shareButton(blob, name, 'Save to Photos / share');
      if (sh) area.append(h('div', { class: 'dl-list' }, sh));
      toast('Saved to your downloads');
    } catch {
      prog.text('Your browser cannot convert this picture to that format. Try another format.');
    }
  }

  /* ---------- open any file ---------- */
  let lastUrl = null;
  function showFile(file) {
    const panel = $('#toolPanel');
    if (lastUrl) URL.revokeObjectURL(lastUrl);
    const kind = kindOf(file);
    const url = URL.createObjectURL(file);
    lastUrl = url;
    let preview;
    if (kind === 'video') preview = h('video', { controls: true, playsinline: true, preload: 'metadata', src: url });
    else if (kind === 'audio') preview = h('audio', { controls: true, preload: 'metadata', src: url });
    else if (kind === 'image') preview = h('img', { src: url, alt: file.name });
    else if (kind === 'pdf') preview = h('iframe', { src: url, title: file.name, class: 'pdf-frame' });
    else if (kind === 'text') {
      preview = h('pre', { class: 'text-preview', text: 'Opening…' });
      file.slice(0, 200000).text().then((t) => {
        const words = (t.match(/\S+/g) || []).length;
        preview.textContent = t.slice(0, 20000) + (t.length > 20000 ? '\n…' : '');
        info.append(h('span', { class: 'src-tag', text: `${words.toLocaleString()} words` }));
      }).catch(() => { preview.textContent = 'This text file could not be opened.'; });
    } else preview = h('div', { class: 'file-ico', text: (file.name.split('.').pop() || 'FILE').slice(0, 5).toUpperCase() });

    const info = h('div', null,
      h('span', { class: 'src-tag', text: KIND_WORD[kind] }),
      h('span', { class: 'src-tag', text: fmtBytes(file.size) || '0 B' }));
    const area = h('div', { class: 'tool-area' });
    const actions = h('div', { class: 'dl-list' });
    const add = (label, fn, primary) => {
      const b = h('button', { class: `btn ${primary ? 'btn-primary' : 'btn-ghost'}`, type: 'button', text: label });
      b.addEventListener('click', fn);
      actions.append(b);
    };
    if (kind === 'video' || kind === 'audio') {
      add(kind === 'video' ? '🎵 Video to MP3' : '🎵 Convert to MP3', () => toMp3(file, area), true);
      add('📝 Get the text (any language)', () => transcribeForm(file, area));
    } else if (kind === 'image') {
      add('Save as JPG', () => convertImage(file, 'image/jpeg', area), true);
      add('Save as PNG', () => convertImage(file, 'image/png', area));
      add('Save as WebP', () => convertImage(file, 'image/webp', area));
    } else if (kind === 'text') {
      add('Copy all text', async () => {
        try { await navigator.clipboard.writeText(await file.text()); toast('Text copied'); } catch { toast('Copy is not available here'); }
      }, true);
    }
    const card = h('div', { class: 'card media-card' },
      h('div', { class: `preview${kind === 'audio' || kind === 'other' ? ' audio' : ''}${kind === 'text' || kind === 'pdf' ? ' doc' : ''}` }, preview),
      h('div', { class: 'info' },
        info,
        h('h3', { text: file.name }),
        h('p', { class: 'small', text: '🔒 Your file stays on your device. Nothing is uploaded.' }),
        kind === 'other' ? h('p', { class: 'small', text: 'OpenSaver can\'t open this kind of file yet, but it stays safe on your device.' }) : null,
        actions,
        area));
    panel.replaceChildren(card);
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function init() {
    const input = $('#fileInput');
    const drop = $('#dropZone');
    if (!input || !drop) return;
    drop.addEventListener('click', () => input.removeAttribute('accept'));
    input.addEventListener('change', () => { if (input.files && input.files[0]) showFile(input.files[0]); input.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) showFile(f); });
    document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => {
      input.setAttribute('accept', b.getAttribute('data-accept') || '');
      input.click();
    }));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
