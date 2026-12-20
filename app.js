/* OpenSaver: paste a link, download it the right way.
   Free, no ads, no tracking. Runs fully in the browser; no server.
   Sources: Wikimedia Commons, NASA Image and Video Library, Openverse.
   Untrusted text from APIs is only ever set with textContent, never innerHTML. */
'use strict';
(() => {
  const APP_NAME = 'OpenSaver';
  const COMMONS = 'https://commons.wikimedia.org/w/api.php';
  const NASA = 'https://images-api.nasa.gov';
  const OPENVERSE = 'https://api.openverse.org/v1';
  const PAGE = 20;
  const MAX_FETCH_BYTES = 250 * 1024 * 1024;

  const $ = (s, root = document) => root.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- tiny safe DOM builder ---------- */
  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }
  function svg(paths, cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    if (cls) s.setAttribute('class', cls);
    for (const d of paths) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '1.8');
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
      s.append(p);
    }
    return s;
  }
  const ICON_AUDIO = ['M9 18V5l12-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'];
  const ICON_FILE = ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6'];

  /* ---------- helpers ---------- */
  const parser = new DOMParser();
  function stripHtml(s) {
    if (!s) return '';
    return (parser.parseFromString(String(s), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function clean(s) { return stripHtml(s).slice(0, 300); }
  function fmtBytes(n) {
    if (!n || n < 0) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
  }
  function fmtDuration(ms) {
    if (!ms) return '';
    const s = Math.round(ms / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  function safeHref(u) {
    try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : '#'; } catch { return '#'; }
  }
  function toHttps(u) { return String(u || '').replace(/^http:\/\//i, 'https://'); }
  function noQuery(u) { return String(u || '').split('?')[0]; }
  function nasaUrl(u) { return toHttps(u).replace(/ /g, '%20'); }
  function extOf(u) {
    try { const p = new URL(u).pathname; const m = p.match(/\.([a-z0-9]{2,5})$/i); return m ? m[1].toLowerCase() : ''; } catch { return ''; }
  }
  function fileName(title, ext) {
    const base = String(title || 'download').replace(/[\\/:*?"<>|#%{}~&]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'download';
    return ext ? `${base}.${ext}` : base;
  }
  const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

  async function getJSON(url, { timeout = 20000 } = {}) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'strict-origin-when-cross-origin' });
      if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
      return await res.json();
    } finally { clearTimeout(t); }
  }

  /* ---------- toast + status ---------- */
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }
  function setStatus(msg, { progress = null, indet = false } = {}) {
    const s = $('#status');
    s.replaceChildren();
    if (!msg) return;
    s.append(h('div', { text: msg }));
    if (indet || progress != null) {
      const bar = h('div', { class: `bar${indet ? ' indet' : ''}` }, h('i'));
      if (progress != null) bar.firstChild.style.width = `${Math.round(progress * 100)}%`;
      s.append(bar);
    }
  }

  /* ---------- licences in plain words ---------- */
  const BADGE = { ok: 'No credit needed', credit: 'Free · give credit', limit: 'Free · conditions', nc: 'Non-commercial' };
  function lic(cls, short, title, meaning, extra = {}) {
    return { cls, short, title, meaning, business: cls !== 'nc', badge: BADGE[cls], ...extra };
  }
  const PD = (short) => lic('ok', short || 'Public domain', 'Public domain: free for anything', 'Use it any way you like, even for business. A credit is kind but not required.', { pd: true });
  const NASA_LIC = lic('ok', 'NASA media', 'NASA media: free to use', "Generally free, even for business. Don't use NASA's logo or suggest NASA backs you. Credit: NASA.", { badge: 'Free · credit NASA' });
  const UNKNOWN_LIC = lic('limit', 'Licence unknown', 'Licence unknown', "We can't see who owns this file. Only use it if it's yours or the owner allows it.", { badge: 'Licence unknown' });

  function licenceFromCode(code, ver) {
    const c = String(code || '').toLowerCase().trim();
    if (!c) return lic('limit', 'Free licence', 'Free licence: check the source', 'Open the source page to see the exact terms before you use it.');
    if (c === 'cc0') return PD('CC0');
    if (c === 'pdm' || c === 'pd') return PD('Public domain');
    if (c.includes('sampling')) return lic('limit', `CC ${c.toUpperCase()}`, 'Sampling licence', 'You may sample or remix parts of it, with credit. Check the source page before you use it.');
    const nc = /(^|-)nc(-|$)/.test(c), sa = /(^|-)sa(-|$)/.test(c), nd = /(^|-)nd(-|$)/.test(c);
    const short = `CC ${c.toUpperCase()}${ver ? ` ${ver}` : ''}`;
    if (nc) {
      const t = nd ? 'credit, no changes' : sa ? 'credit + share alike' : 'give credit';
      return lic('nc', short, `Non-commercial only: ${t}`, `Not for business, ads or paid work. Add the credit line${nd ? ' and don\'t edit it' : sa ? ', and share any changes under the same licence' : ''}.`);
    }
    if (nd) return lic('limit', short, 'Free, even for business: credit, no changes', "Add the credit line. Don't edit, crop or remix it.");
    if (sa) return lic('limit', short, 'Free, even for business: credit + share alike', 'Add the credit line. If you change it, share your version under the same licence.');
    return lic('credit', short, 'Free, even for business: give credit', 'Use and change it freely. Just add the credit line below.');
  }
  function licenceFromText(short, url) {
    const s = String(short || '').toLowerCase();
    const u = String(url || '').toLowerCase();
    if (/\bcc0\b/.test(s) || u.includes('/zero/')) return PD('CC0');
    if (/public domain|^pd\b|no restrictions|copyrighted free use/.test(s) || u.includes('publicdomain')) return PD(short || 'Public domain');
    const m = s.match(/cc[\s-]*(by(?:[\s-]+(?:nc|sa|nd))*)(?:[\s-]+([\d.]+))?/);
    if (m) return licenceFromCode(m[1].replace(/\s+/g, '-'), m[2]);
    if (/gfdl|gnu free/.test(s)) return lic('limit', 'GFDL', 'Free, even for business: credit + share alike', 'Add the credit line, and share changed versions under the same licence.');
    if (/attribution/.test(s)) return lic('credit', short, 'Free, even for business: give credit', 'Use and change it freely. Just add the credit line below.');
    return lic('limit', short || 'Free licence', 'Free licence: check the source', 'Open the source page to see the exact terms before you use it.');
  }
  function makeCredit(title, creator, l, via) {
    const who = creator && creator !== 'Unknown' ? ` by ${creator}` : '';
    const what = l.pd ? 'public domain' : l.short;
    return `"${title}"${who}, ${what}, via ${via}`;
  }
  const SOURCE_NAMES = {
    flickr: 'Flickr', wikimedia: 'Wikimedia Commons', freesound: 'Freesound', jamendo: 'Jamendo',
    wikimedia_audio: 'Wikimedia Commons', ccmixter: 'ccMixter', smithsonian: 'Smithsonian', nappy: 'Nappy',
    rawpixel: 'rawpixel', stocksnap: 'StockSnap', europeana: 'Europeana', nasa: 'NASA', met: 'The Met',
    clevelandmuseum: 'Cleveland Museum of Art', brooklynmuseum: 'Brooklyn Museum', sciencemuseum: 'Science Museum',
  };
  const prettySource = (s) => SOURCE_NAMES[s] || (s ? s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '');

  /* ---------- Wikimedia Commons ---------- */
  const COMMONS_META = 'LicenseShortName|LicenseUrl|Artist|ObjectName|AttributionRequired|UsageTerms';
  function commonsInfo(prefix) {
    const p = {};
    p.prop = prefix === 'vi' ? 'videoinfo' : 'imageinfo';
    p[`${prefix}prop`] = prefix === 'vi' ? 'url|mime|size|extmetadata|derivatives' : 'url|mime|size|extmetadata';
    p[`${prefix}urlwidth`] = '500';
    p[`${prefix}extmetadatafilter`] = COMMONS_META;
    p[`${prefix}extmetadatalanguage`] = 'en';
    return p;
  }
  async function commonsQuery(params) {
    const qs = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', ...params });
    for (let attempt = 0; attempt < 3; attempt++) {
      const data = await getJSON(`${COMMONS}?${qs}`);
      if (data.error) {
        if (attempt < 2 && /busy|lag|ratelimit|timeout/i.test(`${data.error.code} ${data.error.info}`)) { await sleep(900 * (attempt + 1)); continue; }
        throw new Error(data.error.info || 'Wikimedia error');
      }
      return data;
    }
    throw new Error('Wikimedia is busy');
  }
  function derivLabel(d) {
    const key = String(d.transcodekey || '');
    if (/mp3$/.test(key)) return 'MP3';
    if (/^ogg$|\.ogg$/.test(key)) return 'OGG';
    if (/\.mov$/.test(key)) return `${d.height || parseInt(key, 10)}p MOV (plays on iPhone)`;
    if (/\.webm$/.test(key)) return `${d.height || parseInt(key, 10)}p WEBM`;
    if (/\.mp4$/.test(key)) return `${d.height || parseInt(key, 10)}p MP4`;
    return key.toUpperCase();
  }
  function normCommons(p) {
    const ii = (p.videoinfo || p.imageinfo || [])[0];
    if (!ii || !ii.url) return null;
    const em = ii.extmetadata || {};
    const val = (k) => (em[k] && em[k].value) || '';
    const mime = ii.mime || '';
    let kind = 'file';
    if (mime.startsWith('image/')) kind = 'image';
    else if (mime.startsWith('video/')) kind = 'video';
    else if (mime.startsWith('audio/')) kind = 'audio';
    else if (mime === 'application/ogg') kind = ii.width > 0 ? 'video' : 'audio';
    const fname = String(p.title || '').replace(/^File:/, '');
    const ext = (fname.split('.').pop() || '').toLowerCase();
    const title = clean(val('ObjectName')) || fname.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
    const creator = clean(val('Artist')) || 'Unknown';
    const l = licenceFromText(val('LicenseShortName'), val('LicenseUrl'));
    const orig = noQuery(ii.url);
    const files = [{ label: `Original ${ext.toUpperCase()}${ii.size ? ` · ${fmtBytes(ii.size)}` : ''}`, url: `${orig}?download`, mode: 'direct' }];
    const sources = [];
    const derivs = (ii.derivatives || []).filter((d) => d.transcodekey && d.src);
    const keep = derivs.filter((d) => {
      const k = d.transcodekey;
      if (kind === 'audio') return /mp3/.test(k);
      return /^(2160|1440|1080|720|480)p\.vp9\.webm$|^360p\.mpeg4\.mov$|\.mp4$/.test(k);
    }).sort((a, b) => (b.height || 0) - (a.height || 0));
    for (const d of keep) files.push({ label: derivLabel(d), url: `${noQuery(d.src)}?download`, mode: 'direct' });
    if (kind === 'video') {
      const pick = (re) => derivs.find((d) => re.test(d.transcodekey));
      const w480 = pick(/^480p\.vp9\.webm$/), mov = pick(/^360p\.mpeg4\.mov$/), w720 = pick(/^720p\.vp9\.webm$/);
      for (const d of [w480 || w720, mov]) if (d) sources.push({ src: noQuery(d.src), type: d.type || '' });
      sources.push({ src: orig, type: mime });
    }
    const mp3 = derivs.find((d) => /mp3/.test(d.transcodekey));
    const thumb = ii.thumburl ? noQuery(ii.thumburl) : null;
    let preview = orig;
    if (kind === 'image' && thumb && ii.width > 1280 && /\/\d+px-/.test(thumb)) preview = thumb.replace(/\/\d+px-/, '/1280px-');
    if (kind === 'audio' && mp3) preview = noQuery(mp3.src);
    return {
      id: `commons:${p.pageid || fname}`,
      source: 'commons', sourceName: 'Wikimedia Commons', kind, title, creator,
      thumb: kind === 'audio' ? null : thumb,
      preview,
      previewFallback: ii.thumburl ? noQuery(ii.thumburl) : null,
      sources, files, licence: l, credit: makeCredit(title, creator, l, 'Wikimedia Commons'),
      page: ii.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
      ext,
    };
  }
  async function searchCommons(q, type, offset) {
    const ft = { photos: 'bitmap', videos: 'video', audio: 'audio' }[type];
    const data = await commonsQuery({
      generator: 'search', gsrsearch: `${q} filetype:${ft}`, gsrnamespace: '6', gsrlimit: String(PAGE), gsroffset: String(offset || 0),
      ...commonsInfo(type === 'photos' ? 'ii' : 'vi'),
    });
    const pages = ((data.query && data.query.pages) || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
    return { items: pages.map(normCommons).filter(Boolean), next: data.continue && data.continue.gsroffset != null ? data.continue.gsroffset : null };
  }
  async function commonsByTitle(fileTitle) {
    const t = fileTitle.startsWith('File:') ? fileTitle : `File:${fileTitle}`;
    const data = await commonsQuery({ titles: t, ...commonsInfo('vi') });
    const p = ((data.query && data.query.pages) || [])[0];
    if (!p || p.missing || p.invalid) return null;
    return normCommons(p);
  }

  /* ---------- NASA ---------- */
  function normNasa(it) {
    const d = it.data && it.data[0];
    if (!d) return null;
    const links = it.links || [];
    const prev = links.find((l) => l.rel === 'preview') || links[0];
    const kind = d.media_type === 'video' ? 'video' : d.media_type === 'audio' ? 'audio' : 'image';
    const title = clean(d.title) || d.nasa_id;
    const who = [`NASA${d.center ? `/${clean(d.center)}` : ''}`, clean(d.photographer) || clean(d.secondary_creator)].filter(Boolean).join(' / ');
    return {
      id: `nasa:${d.nasa_id}`, source: 'nasa', sourceName: 'NASA Image and Video Library', kind, nasaId: d.nasa_id,
      title, creator: who, thumb: prev ? nasaUrl(prev.href) : null, files: null, licence: NASA_LIC,
      credit: `"${title}". Credit: ${who}`,
      page: `https://images.nasa.gov/details/${encodeURIComponent(d.nasa_id)}`,
    };
  }
  async function searchNasa(q, type, page) {
    const mt = { photos: 'image', videos: 'video', audio: 'audio' }[type];
    const data = await getJSON(`${NASA}/search?${new URLSearchParams({ q, media_type: mt, page: String(page || 1), page_size: String(PAGE) })}`);
    const items = ((data.collection && data.collection.items) || []).map(normNasa).filter(Boolean);
    const hasNext = ((data.collection && data.collection.links) || []).some((l) => l.rel === 'next');
    return { items, next: hasNext ? (page || 1) + 1 : null };
  }
  const NASA_ORDER = ['orig', 'large', 'medium', 'mobile', 'small', '128k'];
  const NASA_NAMES = { orig: 'Original', large: 'Large', medium: 'Medium', mobile: 'Mobile', small: 'Small', '128k': '128k' };
  async function loadNasaFiles(item) {
    const data = await getJSON(`${NASA}/asset/${encodeURIComponent(item.nasaId)}`);
    const hrefs = ((data.collection && data.collection.items) || []).map((i) => nasaUrl(i.href));
    const want = item.kind === 'video' ? /(mp4|mov)$/i : item.kind === 'audio' ? /(mp3|wav|m4a)$/i : /(jpe?g|png|tiff?|gif)$/i;
    const files = [];
    for (const size of NASA_ORDER) {
      const hit = hrefs.find((u) => new RegExp(`~${size}\\.[a-z0-9]+$`, 'i').test(u) && want.test(u));
      if (hit) files.push({ label: `${NASA_NAMES[size]} ${extOf(hit).toUpperCase()}`, url: hit, mode: 'open', key: size });
    }
    item.files = files;
    const by = (k) => (files.find((f) => f.key === k) || {}).url;
    if (item.kind === 'image') item.preview = by('large') || by('medium') || by('orig') || item.thumb;
    if (item.kind === 'video') item.sources = [by('mobile') || by('small') || by('medium') || by('orig')].filter(Boolean).map((src) => ({ src, type: 'video/mp4' }));
    if (item.kind === 'audio') item.preview = by('128k') || by('orig');
    return item;
  }
  async function nasaById(id) {
    const data = await getJSON(`${NASA}/search?${new URLSearchParams({ nasa_id: id })}`);
    const it = data.collection && data.collection.items && data.collection.items[0];
    if (!it) return null;
    return loadNasaFiles(normNasa(it));
  }

  /* ---------- Openverse (10 anonymous searches a day per person) ---------- */
  const OV_KEY = 'ss-ov-limited';
  function ovLimited() {
    try { return localStorage.getItem(OV_KEY) === new Date().toISOString().slice(0, 10); } catch { return false; }
  }
  function setOvLimited() {
    try { localStorage.setItem(OV_KEY, new Date().toISOString().slice(0, 10)); } catch { /* private mode */ }
  }
  function normOV(r, kind) {
    const l = licenceFromCode(r.license, r.license_version);
    const src = prettySource(r.source || r.provider);
    const title = clean(r.title) || 'Untitled';
    const creator = clean(r.creator) || 'Unknown';
    const ext = String(r.filetype || extOf(r.url) || (kind === 'audio' ? 'mp3' : 'jpg')).toLowerCase();
    const files = [{ label: `Download ${ext.toUpperCase()}${r.filesize ? ` · ${fmtBytes(r.filesize)}` : ''}`, url: r.url, mode: 'fetch', ext }];
    for (const f of r.alt_files || []) {
      if (f && f.url && !/\/apiv2\//.test(f.url)) files.push({ label: `${String(f.filetype || extOf(f.url)).toUpperCase()}${f.filesize ? ` · ${fmtBytes(f.filesize)}` : ''}`, url: f.url, mode: 'fetch', ext: f.filetype || extOf(f.url) });
    }
    return {
      id: `ov:${r.id}`, source: 'openverse', sourceName: src ? `${src} (via Openverse)` : 'Openverse',
      kind: kind === 'audio' ? 'audio' : 'image', title, creator,
      thumb: r.thumbnail || null, preview: r.url, previewFallback: r.thumbnail || null,
      files, licence: l, credit: makeCredit(title, creator, l, src || 'Openverse'),
      page: r.foreign_landing_url || `https://openverse.org/${kind}/${r.id}`, duration: r.duration, ext,
    };
  }
  async function searchOpenverse(q, type, page, biz) {
    const kind = type === 'audio' ? 'audio' : 'images';
    const p = new URLSearchParams({ q, page_size: String(PAGE), page: String(page || 1) });
    if (biz) p.set('license_type', 'commercial');
    try {
      const data = await getJSON(`${OPENVERSE}/${kind}/?${p}`);
      const items = (data.results || []).map((r) => normOV(r, type === 'audio' ? 'audio' : 'image'));
      return { items, next: data.page_count && (page || 1) < Math.min(data.page_count, 12) ? (page || 1) + 1 : null };
    } catch (e) {
      if (e.status === 429) setOvLimited();
      throw e;
    }
  }
  async function openverseById(kind, id) {
    const data = await getJSON(`${OPENVERSE}/${kind === 'audio' ? 'audio' : 'images'}/${encodeURIComponent(id)}/`);
    return normOV(data, kind === 'audio' ? 'audio' : 'image');
  }

  /* ---------- downloading ---------- */
  async function fetchBlob(url, onProgress) {
    const res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    if (total > MAX_FETCH_BYTES) { const e = new Error('too big'); e.tooBig = true; throw e; }
    const type = res.headers.get('content-type') || '';
    if (!res.body || !res.body.getReader) return res.blob();
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (got > MAX_FETCH_BYTES) { reader.cancel(); const e = new Error('too big'); e.tooBig = true; throw e; }
      onProgress(total ? got / total : null, got);
    }
    return new Blob(chunks, { type });
  }
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function openHint() {
    return h('p', { class: 'small' },
      'Opens the file in a new tab. To save it: ',
      h('strong', { text: 'iPhone' }), ' tap Share → Save to Files (or Save Image). ',
      h('strong', { text: 'Android' }), ' tap ⋮ → Download. ',
      h('strong', { text: 'Computer' }), ' right-click → Save as.');
  }
  function downloadArea(item) {
    const wrap = h('div', { class: 'dl-area' });
    const prog = h('div', { class: 'status' });
    const list = h('div', { class: 'dl-list' });
    const files = item.files || [];
    if (!files.length) {
      list.append(h('p', { class: 'small', text: 'Getting the download links…' }));
    }
    let needsOpenHint = false;
    files.forEach((f, i) => {
      const cls = `btn ${i === 0 ? 'btn-primary' : 'btn-ghost'}`;
      if (f.mode === 'direct') {
        list.append(h('a', { class: cls, href: safeHref(f.url), rel: 'noopener', onclick: () => toast('Download started') }, '⬇ ', f.label));
      } else if (f.mode === 'open') {
        needsOpenHint = true;
        list.append(h('a', { class: cls, href: safeHref(f.url), target: '_blank', rel: 'noopener noreferrer' }, '⬇ ', f.label));
      } else {
        const b = h('button', { class: cls, type: 'button' }, '⬇ ', f.label);
        b.addEventListener('click', () => fetchDownload(item, f, b, wrap, prog));
        list.append(b);
      }
    });
    wrap.append(list, prog);
    if (needsOpenHint) wrap.append(openHint());
    return wrap;
  }
  async function fetchDownload(item, f, btn, wrap, prog) {
    const ext = f.ext || extOf(f.url) || item.ext || '';
    const name = fileName(item.title, ext);
    btn.disabled = true;
    const show = (msg, p) => {
      prog.replaceChildren(h('div', { text: msg }));
      const bar = h('div', { class: `bar${p == null ? ' indet' : ''}` }, h('i'));
      if (p != null) bar.firstChild.style.width = `${Math.round(p * 100)}%`;
      prog.append(bar);
    };
    show('Downloading…', null);
    try {
      let url = f.url;
      if (location.protocol === 'https:') url = toHttps(url);
      const blob = await fetchBlob(url, (p, got) => show(`Downloading… ${p != null ? `${Math.round(p * 100)}%` : fmtBytes(got)}`, p));
      saveBlob(blob, name);
      prog.replaceChildren(h('div', { text: `Saved: ${name} (${fmtBytes(blob.size)})` }));
      toast('Saved to your downloads');
      const file = new File([blob], name, { type: blob.type || '' });
      if (isTouch() && navigator.canShare && navigator.canShare({ files: [file] }) && /^(image|video)/.test(blob.type)) {
        const share = h('button', { class: 'btn btn-ghost', type: 'button', text: item.kind === 'video' ? 'Save to Photos' : 'Save to Photos / share' });
        share.addEventListener('click', async () => {
          try { await navigator.share({ files: [file], title: item.title }); } catch (e) { if (e.name !== 'AbortError') toast('Sharing is not available here'); }
        });
        prog.append(h('div', { class: 'dl-list' }, share));
      }
    } catch (e) {
      prog.replaceChildren(
        h('div', { class: 'notice' },
          h('strong', { text: e.tooBig ? 'This file is very big. ' : "This site doesn't let other pages save its files directly. " },),
          'Tap Open file, then save it from there.'),
        h('div', { class: 'dl-list' }, h('a', { class: 'btn btn-primary', href: safeHref(f.url), target: '_blank', rel: 'noopener noreferrer', text: 'Open file' })),
        openHint());
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- rendering a media item ---------- */
  function previewEl(item) {
    if (item.kind === 'image') {
      const img = h('img', { src: safeHref(item.preview || item.thumb), alt: item.title, decoding: 'async' });
      if (item.previewFallback) img.addEventListener('error', () => { if (img.src !== item.previewFallback) img.src = safeHref(item.previewFallback); }, { once: true });
      return h('div', { class: 'preview' }, img);
    }
    if (item.kind === 'video') {
      const v = h('video', { controls: true, preload: 'metadata', playsinline: true, poster: item.thumb ? safeHref(item.thumb) : null });
      for (const s of item.sources || []) v.append(h('source', { src: safeHref(s.src), type: s.type ? s.type.split(';')[0] : null }));
      if (!(item.sources || []).length && item.preview) v.src = safeHref(item.preview);
      return h('div', { class: 'preview' }, v);
    }
    if (item.kind === 'audio') {
      const src = item.preview || (item.files && item.files[0] && item.files[0].url.replace(/\?download$/, ''));
      return h('div', { class: 'preview audio' }, src ? h('audio', { controls: true, preload: 'none', src: safeHref(src) }) : h('p', { class: 'small', text: 'Loading…' }));
    }
    return h('div', { class: 'preview audio' }, svg(ICON_FILE, 'big-ico'));
  }
  function renderMedia(item, inSheet) {
    const l = item.licence || UNKNOWN_LIC;
    const kindWord = { image: 'Photo', video: 'Video', audio: 'Audio', file: 'File' }[item.kind] || 'File';
    const info = h('div', { class: 'info' },
      h('div', null, h('span', { class: 'src-tag', text: item.sourceName }), h('span', { class: 'src-tag', text: kindWord })),
      h('h3', { id: inSheet ? 'sheetTitle' : null, text: item.title }),
      item.creator && item.creator !== 'Unknown' ? h('p', { class: 'by', text: `by ${item.creator}` }) : null,
      h('div', { class: `lic ${l.cls}` }, h('strong', { text: l.title }), h('span', { text: l.meaning }), l.short && !l.title.toLowerCase().startsWith(l.short.toLowerCase()) ? h('span', { class: 'small', text: ` (${l.short})` }) : null),
      item.credit ? creditBox(item.credit) : null,
      downloadArea(item),
      item.page ? h('p', { class: 'small' }, h('a', { href: safeHref(item.page), target: '_blank', rel: 'noopener noreferrer', text: 'Open the source page ↗' })) : null,
    );
    return h('div', { class: 'card media-card' }, previewEl(item), info);
  }
  function creditBox(text) {
    const out = h('output', { text });
    const btn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Copy' });
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(text); }
      catch {
        const r = document.createRange(); r.selectNodeContents(out);
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
        try { document.execCommand('copy'); } catch { /* ignore */ }
      }
      btn.textContent = 'Copied';
      toast('Credit line copied');
      setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
    });
    return h('div', null, h('div', { class: 'small', text: 'Credit line (paste it in your caption):' }), h('div', { class: 'credit-box' }, out, btn));
  }

  /* ---------- platform guides (we never download from these) ---------- */
  const PLATFORMS = [
    {
      id: 'youtube', name: 'YouTube', match: /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/,
      save: ['Open the video in the YouTube app.', 'Tap Download below the video and pick a quality.', 'Find it later in You → Downloads. It plays inside the YouTube app.'],
      note: 'In India and some other countries most videos have a free Download button. Elsewhere it needs YouTube Premium (paid). Some videos can\'t be downloaded.',
      own: ['Go to studio.youtube.com and open Content.', 'Next to your video tap ⋮ (Options) → Download.'],
      search: 'videos',
    },
    {
      id: 'instagram', name: 'Instagram', match: /(^|\.)(instagram\.com|instagr\.am)$/,
      save: ['Open the reel in the Instagram app.', 'Tap Share (the paper plane) → Download.', 'It saves to your gallery with the creator\'s name on it.'],
      note: 'Only for public reels whose creator allows downloads. No Download option? Tap the bookmark to save it inside Instagram.',
      own: ['Open Accounts Center → Your information and permissions → Download your information.'],
      search: 'videos',
    },
    {
      id: 'pinterest', name: 'Pinterest', match: /(^|\.)(pinterest\.[a-z.]+|pin\.it)$/,
      save: ['Open the Pin in the Pinterest app or website.', 'Tap ••• (More) → Download image.'],
      note: 'Or tap Save to keep it on your board. Many Pins come from other people\'s websites, so only use images you\'re allowed to use.',
      own: ['In Pinterest settings, open Privacy and data and request a copy of your data.'],
      search: 'photos',
    },
    {
      id: 'tiktok', name: 'TikTok', match: /(^|\.)(tiktok\.com)$/,
      save: ['Open the video in the TikTok app.', 'Tap Share → Save video.'],
      note: 'Save video only shows when the creator allows downloads.',
      own: ['Settings and privacy → Account → Download your data.'],
      search: 'videos',
    },
    {
      id: 'facebook', name: 'Facebook', match: /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/,
      save: ['Tap ••• on the post → Save video.', 'Find it later in Menu → Saved.'],
      note: 'This keeps it inside Facebook.',
      own: ['Open Accounts Center → Your information and permissions → Download your information.'],
      search: 'videos',
    },
    {
      id: 'x', name: 'X (Twitter)', match: /(^|\.)(x\.com|twitter\.com|t\.co)$/,
      save: ['Tap the Bookmark icon to keep the post.'],
      note: 'X has no download button for other people\'s videos.',
      own: ['More → Settings and privacy → Your account → Download an archive of your data.'],
      search: 'videos',
    },
    {
      id: 'vimeo', name: 'Vimeo', match: /(^|\.)(vimeo\.com)$/,
      save: ['Open the video on Vimeo.', 'If the owner allows it, a Download button shows below the video. Tap it and pick a quality.'],
      search: 'videos',
    },
    {
      id: 'cloud', name: 'Shared file', match: /(^|\.)(drive\.google\.com|docs\.google\.com|dropbox\.com|1drv\.ms|onedrive\.live\.com|icloud\.com|wetransfer\.com|we\.tl)$/,
      save: ['Open the link.', 'Tap Download (⬇) at the top.'],
      note: 'The Download button shows when the owner allows it.',
    },
    {
      id: 'music', name: 'Music app', match: /(^|\.)(spotify\.com|music\.apple\.com|jiosaavn\.com|gaana\.com|wynk\.in|soundcloud\.com|music\.amazon\.[a-z.]+)$/,
      why: 'OpenSaver doesn\'t download songs from music apps: the songs belong to the artists, and the apps don\'t allow it. Here\'s the official way:',
      save: ['Use the app\'s own Download button to listen offline.'],
      note: 'Songs from music apps stay inside the app (often with a paid plan) and can\'t be saved as files. Need free music? Search below.',
      search: 'audio',
    },
  ];
  function guideFor(host) { return PLATFORMS.find((p) => p.match.test(host)); }
  function renderGuide(p, url) {
    const why = `${APP_NAME} doesn't download from ${p.name}: its rules don't allow other apps to take content, and it belongs to the person who made it. Here's the free, official way:`;
    const card = h('div', { class: 'card guide' },
      h('h3', null, `${p.name} link`, h('span', { class: 'pill', text: `Use ${p.id === 'cloud' || p.id === 'music' ? 'the app\'s' : `${p.name}'s`} own button` })),
      h('p', { class: 'why', text: p.why || (p.id === 'cloud' ? 'This is a shared file. Download it with the owner\'s own button:' : why) }),
      h('h4', { text: 'Save it' }),
      h('ol', null, p.save.map((s) => h('li', { text: s }))),
      p.note ? h('p', { class: 'small', text: p.note }) : null,
      p.own ? [h('h4', { text: 'Your own posts and videos' }), h('ol', null, p.own.map((s) => h('li', { text: s })))] : null,
      h('div', { class: 'open-row' },
        h('a', { class: 'btn btn-primary', href: safeHref(url), target: '_blank', rel: 'noopener noreferrer', text: `Open in ${p.id === 'cloud' || p.id === 'music' ? 'the app' : p.name}` }),
        p.search ? h('button', { class: 'btn btn-ghost', type: 'button', text: `Find free ${p.search === 'audio' ? 'music & sounds' : p.search} instead`, onclick: () => jumpToExplore(p.search) }) : null),
    );
    return card;
  }
  function renderGeneric(url, msg) {
    return h('div', { class: 'card guide' },
      h('h3', null, 'This link is a web page', h('span', { class: 'pill', text: 'Not a file' })),
      h('p', { class: 'why', text: msg || `${APP_NAME} can download files that are free to use, like Wikimedia Commons, NASA and Openverse links, or links that end in .jpg, .mp4, .mp3 or .pdf.` }),
      h('h4', { text: 'What you can do' }),
      h('ol', null,
        h('li', { text: 'Look for the site\'s own Download or Save button.' }),
        h('li', { text: 'No button? Ask the owner to send you the file.' }),
        h('li', { text: 'Need something free to use? Search free photos, videos and sounds below.' })),
      h('div', { class: 'open-row' },
        h('a', { class: 'btn btn-ghost', href: safeHref(url), target: '_blank', rel: 'noopener noreferrer', text: 'Open the link' }),
        h('button', { class: 'btn btn-ghost', type: 'button', text: 'Find free media', onclick: () => jumpToExplore() })),
    );
  }

  /* ---------- link handling ---------- */
  const EXT_KIND = {
    image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp', 'heic', 'tif', 'tiff'],
    video: ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'],
    audio: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'flac', 'opus'],
    file: ['pdf', 'zip', 'epub', 'txt', 'csv', 'docx', 'xlsx', 'pptx', 'json', 'srt', 'vtt'],
  };
  const PAGE_EXT = ['html', 'htm', 'php', 'asp', 'aspx', 'jsp', 'cgi', 'shtml', 'xhtml'];
  function kindOfExt(ext) {
    if (!ext || PAGE_EXT.includes(ext)) return '';
    for (const [k, list] of Object.entries(EXT_KIND)) if (list.includes(ext)) return k;
    return 'file'; // any other file type: try to download it as it is
  }
  function looksLikeLink(s) {
    const t = s.trim();
    if (!t || /\s/.test(t)) return false;
    return /^https?:\/\//i.test(t) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(t);
  }
  function toURL(s) {
    let t = s.trim();
    const m = t.match(/https?:\/\/\S+/i);
    if (m) t = m[0];
    if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
    try { const u = new URL(t); return /^https?:$/.test(u.protocol) ? u : null; } catch { return null; }
  }
  function commonsFileFromUrl(u) {
    const host = u.hostname;
    const dec = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
    if (host === 'upload.wikimedia.org') {
      const seg = u.pathname.split('/').filter(Boolean);
      const i = seg.findIndex((s) => s === 'thumb' || s === 'transcoded');
      const name = i >= 0 ? seg[i + 3] : seg[seg.length - 1];
      return name ? `File:${dec(name)}` : null;
    }
    const hashM = dec(u.hash).match(/\/media\/((?:File|Image):[^?#]+)/i);
    if (hashM) return hashM[1].replace(/^Image:/i, 'File:');
    const title = u.searchParams.get('title');
    if (title && /^(File|Image):/i.test(title)) return title.replace(/^Image:/i, 'File:');
    const pathM = dec(u.pathname).match(/\/wiki\/((?:File|Image|Datei|Fichier|Archivo|चित्र):.+)$/i);
    if (pathM) return `File:${pathM[1].replace(/^[^:]+:/, '')}`;
    return null;
  }
  function nasaIdFromUrl(u) {
    const p = decodeURIComponent(u.pathname);
    let m = p.match(/\/details[-/]([^/?#]+)/i);
    if (m) return m[1].replace(/\.html?$/i, '');
    if (u.hostname === 'images-assets.nasa.gov') { const seg = p.split('/').filter(Boolean); return seg[1] || null; }
    m = p.match(/\/asset\/([^/?#]+)/i);
    return m ? m[1] : null;
  }

  async function handleLink(raw) {
    const result = $('#result');
    result.replaceChildren();
    const u = toURL(raw);
    if (!u) { setStatus('That doesn\'t look like a link. Paste a full link, like https://…'); return; }
    const host = u.hostname.replace(/^(www|m|mobile)\./, '');
    const show = (node) => { setStatus(''); result.replaceChildren(node); result.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); };
    try {
      if (/(^|\.)(wikimedia|wikipedia)\.org$/.test(host)) {
        const file = commonsFileFromUrl(u);
        if (!file) return show(renderGeneric(u.href, 'This is a Wikipedia or Wikimedia page, not a file. Open the picture or video you want (its link has "File:" in it) and paste that link.'));
        setStatus('Checking the file…', { indet: true });
        const item = await commonsByTitle(file);
        return item ? show(renderMedia(item)) : show(renderGeneric(u.href, 'We couldn\'t find that file on Wikimedia Commons. It may have been renamed or deleted.'));
      }
      if (/(^|\.)nasa\.gov$/.test(host)) {
        const id = /^images(-assets|-api)?\.nasa\.gov$/.test(host) ? nasaIdFromUrl(u) : null;
        if (!id) return show(renderGeneric(u.href, 'This is a NASA web page, not a file. Paste a link from images.nasa.gov, or search NASA media below.'));
        setStatus('Checking the NASA file…', { indet: true });
        const item = await nasaById(id);
        return item ? show(renderMedia(item)) : show(renderGeneric(u.href, 'We couldn\'t find that item in the NASA library.'));
      }
      if (/(^|\.)openverse\.org$/.test(host) || (host === 'wordpress.org' && u.pathname.includes('/openverse'))) {
        const m = u.pathname.match(/\/(image|audio)\/([0-9a-f-]{36})/i);
        if (!m) return show(renderGeneric(u.href, 'Open one picture or sound on Openverse and paste that link.'));
        setStatus('Checking the file…', { indet: true });
        const item = await openverseById(m[1].toLowerCase(), m[2]);
        return show(renderMedia(item));
      }
      const g = guideFor(host);
      if (g) return show(renderGuide(g, u.href));
      const ext = extOf(u.href);
      const kind = kindOfExt(ext);
      if (kind) {
        const name = decodeURIComponent(u.pathname.split('/').pop() || 'file').replace(/\.[^.]+$/, '');
        const item = {
          id: `direct:${u.href}`, source: 'direct', sourceName: u.hostname.replace(/^www\./, ''), kind, title: name,
          creator: '', thumb: null, preview: u.href, sources: kind === 'video' ? [{ src: u.href, type: '' }] : [],
          files: [{ label: `Download ${ext.toUpperCase()}`, url: u.href, mode: 'fetch', ext }],
          licence: UNKNOWN_LIC, credit: '', page: '', ext,
        };
        return show(renderMedia(item));
      }
      return show(renderGeneric(u.href));
    } catch (e) {
      setStatus('');
      result.replaceChildren(h('div', { class: 'notice' }, h('strong', { text: 'Couldn\'t check that link. ' }), 'Please check your internet and try again.'));
    }
  }

  /* ---------- explore / search ---------- */
  const IDEAS = {
    photos: ['Nature', 'Mountains', 'Space', 'City at night', 'Flowers', 'Ocean', 'Taj Mahal', 'Tiger'],
    videos: ['Earth from space', 'Rocket launch', 'Ocean waves', 'Clouds', 'Waterfall', 'City traffic'],
    audio: ['Rain', 'Thunder', 'Birds', 'Piano', 'Ocean waves', 'Applause', 'Clock ticking'],
  };
  const state = { type: 'photos', q: '', token: 0, next: {}, items: [], skipOV: false };

  function setTab(type) {
    state.type = type;
    document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.type === type)));
    const chips = $('#chips');
    chips.replaceChildren(...IDEAS[type].map((w) => h('button', { class: 'chip', type: 'button', text: w, onclick: () => runSearch(w) })));
  }
  function jumpToExplore(type) {
    if (type && type !== state.type) setTab(type);
    if (state.q) runSearch(state.q); else runSearch(IDEAS[state.type][0]);
    $('#explore').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function interleave(lists) {
    const out = [];
    const max = Math.max(0, ...lists.map((l) => l.length));
    for (let i = 0; i < max; i++) for (const l of lists) if (l[i]) out.push(l[i]);
    return out;
  }
  async function runSearch(q, { more = false, skipOV = false } = {}) {
    q = String(q || '').trim();
    if (!q) return;
    const type = state.type;
    const token = ++state.token;
    const biz = $('#bizOnly').checked;
    const grid = $('#grid');
    const meta = $('#resultsMeta');
    if (!more) {
      state.q = q; state.items = []; state.skipOV = skipOV;
      // NASA's audio is mostly podcasts, so it is used for photos and videos only.
      state.next = { commons: 0, nasa: type === 'audio' ? null : 1, ov: type === 'videos' || skipOV || ovLimited() ? null : 1 };
      grid.replaceChildren(...Array.from({ length: 8 }, () => h('div', { class: 'skeleton' })));
      meta.textContent = `Searching free ${type === 'audio' ? 'music & sounds' : type} for "${q}"…`;
    } else {
      $('#moreBtn').disabled = true;
    }
    const n = state.next;
    const jobs = [
      n.commons != null ? searchCommons(q, type, n.commons) : null,
      n.nasa != null ? searchNasa(q, type, n.nasa) : null,
      n.ov != null && !ovLimited() ? searchOpenverse(q, type, n.ov, biz) : null,
    ];
    const res = await Promise.allSettled(jobs.map((j) => j || Promise.resolve(null)));
    if (token !== state.token) return;
    const keys = ['commons', 'nasa', 'ov'];
    const byKey = {};
    let failed = 0;
    res.forEach((r, i) => {
      if (!jobs[i]) return;
      if (r.status === 'fulfilled' && r.value) { byKey[keys[i]] = r.value.items; n[keys[i]] = r.value.next; }
      else { failed++; n[keys[i]] = null; }
    });
    // Openverse first (most variety), then Wikimedia Commons, then NASA.
    let fresh = interleave(['ov', 'commons', 'nasa'].map((k) => byKey[k]).filter(Boolean));
    if (biz) fresh = fresh.filter((it) => it.licence.business);
    const seen = new Set(state.items.map((i) => i.id));
    fresh = fresh.filter((i) => !seen.has(i.id));
    state.items.push(...fresh);
    if (!more) grid.replaceChildren();
    grid.append(...fresh.map(tile));
    const hasMore = n.commons != null || n.nasa != null || (n.ov != null && !ovLimited());
    $('#moreBtn').hidden = !hasMore;
    $('#moreBtn').disabled = false;
    const word = type === 'audio' ? 'sounds' : type;
    if (!state.items.length) {
      meta.textContent = failed === jobs.filter(Boolean).length ? 'Couldn\'t reach the free media libraries. Check your internet and try again.' : `No free ${word} found for "${q}". Try another word, in English.`;
    } else {
      meta.textContent = `${state.items.length} free ${word} for "${q}". Tap one to see its licence and download it.`;
    }
  }
  function tile(item) {
    const thumb = item.kind === 'audio' && !item.thumb
      ? h('div', { class: 'thumb audio-thumb' }, svg(ICON_AUDIO))
      : h('div', { class: 'thumb' }, item.thumb ? h('img', { src: safeHref(item.thumb), alt: '', loading: 'lazy', decoding: 'async' }) : null);
    if (item.kind === 'video') thumb.append(h('span', { class: 'play', text: '▶ Video' }));
    if (item.kind === 'audio' && item.duration) thumb.append(h('span', { class: 'play', text: fmtDuration(item.duration) }));
    const b = h('button', { class: 'tile', type: 'button', 'aria-label': `${item.title}, ${item.licence.badge}` },
      thumb,
      h('span', { class: 'meta' }, h('span', { class: 't', text: item.title }), h('span', { class: `l ${item.licence.cls}`, text: item.licence.badge })));
    b.addEventListener('click', () => openSheet(item));
    return b;
  }

  /* ---------- detail sheet ---------- */
  async function openSheet(item) {
    const dlg = $('#sheet');
    const body = $('#sheetBody');
    body.replaceChildren(renderMedia(item, true));
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    if (item.source === 'nasa' && !item.files) {
      try { await loadNasaFiles(item); if (dlg.open) body.replaceChildren(renderMedia(item, true)); }
      catch { body.querySelector('.dl-list')?.replaceChildren(h('p', { class: 'small', text: 'Couldn\'t load the files. Check your internet and try again.' })); }
    }
  }
  function closeSheet() {
    const dlg = $('#sheet');
    dlg.querySelectorAll('video, audio').forEach((m) => m.pause());
    if (dlg.open) dlg.close();
  }

  /* ---------- install (PWA) ---------- */
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
    $('#installBtn').hidden = false;
    $('#installHelpBtn').hidden = true;
  });
  window.addEventListener('appinstalled', () => { $('#installBtn').hidden = true; toast(`${APP_NAME} installed`); });

  /* ---------- wire up ---------- */
  function init() {
    const input = $('#linkInput');
    const go = $('#goBtn');
    const clearBtn = $('#clearBtn');
    const syncLabel = () => {
      const v = input.value.trim();
      go.textContent = !v || looksLikeLink(v) ? 'Download' : 'Search';
      clearBtn.hidden = !v;
    };
    input.addEventListener('input', syncLabel);
    clearBtn.addEventListener('click', () => { input.value = ''; syncLabel(); $('#result').replaceChildren(); setStatus(''); input.focus(); });
    $('#pasteBtn').addEventListener('click', async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (t) { input.value = t.trim(); syncLabel(); $('#linkForm').requestSubmit(); }
      } catch { input.focus(); toast('Long-press the box and tap Paste'); }
    });
    $('#linkForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) { input.focus(); toast('Paste a link first'); return; }
      if (looksLikeLink(v) || /https?:\/\//i.test(v)) handleLink(v);
      else { $('#result').replaceChildren(); setStatus(''); runSearch(v); $('#explore').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    });
    document.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => {
      const q = b.getAttribute('data-q');
      setTab(/sound|music|rain/i.test(q) ? 'audio' : 'photos');
      runSearch(q);
      $('#explore').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
      setTab(t.dataset.type);
      runSearch(state.q && !IDEAS.photos.concat(IDEAS.videos, IDEAS.audio).includes(state.q) ? state.q : IDEAS[t.dataset.type][0]);
    }));
    $('#bizOnly').addEventListener('change', () => runSearch(state.q || IDEAS[state.type][0]));
    $('#moreBtn').addEventListener('click', () => runSearch(state.q, { more: true }));
    $('#installBtn').addEventListener('click', async () => {
      if (!installEvt) return;
      installEvt.prompt();
      try { await installEvt.userChoice; } catch { /* ignore */ }
      installEvt = null;
      $('#installBtn').hidden = true;
    });
    if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) $('#installHelpBtn').hidden = true;
    const dlg = $('#sheet');
    $('#sheetClose').addEventListener('click', closeSheet);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) closeSheet(); });
    dlg.addEventListener('close', () => dlg.querySelectorAll('video, audio').forEach((m) => m.pause()));

    setTab('photos');
    // Links shared to the installed app (Android share menu) or opened as ?url=… / ?q=…
    const params = new URLSearchParams(location.search);
    const shared = params.get('url') || params.get('text') || params.get('title');
    const q = params.get('q');
    if (shared && /https?:\/\/|\./.test(shared)) { input.value = shared.trim(); syncLabel(); handleLink(shared); runSearch('Nature', { skipOV: true }); }
    else if (q) { input.value = q; syncLabel(); runSearch(q); }
    else runSearch('Nature', { skipOV: true });

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
    }
  }
  /* ---------- official copy check ---------- */
  // OpenSaver is © Vijay Gupta. If this page is served from any other address, tell visitors where the real one is.
  const OFFICIAL = 'https://vijaygupta36.github.io/opensaver/';
  function copyGuard() {
    const okHosts = ['vijaygupta36.github.io', 'localhost', '127.0.0.1'];
    if (okHosts.includes(location.hostname) && (location.hostname !== 'vijaygupta36.github.io' || location.pathname.startsWith('/opensaver'))) return;
    const bar = h('div', { class: 'copy-warning', role: 'alert' },
      h('strong', { text: 'This is not the official OpenSaver. ' }),
      'The real, free and safe OpenSaver by Vijay Gupta is at ',
      h('a', { href: OFFICIAL, text: 'vijaygupta36.github.io/opensaver' }), '.');
    document.body.prepend(bar);
  }

  // Small helpers shared with tools.js (the all-in-one file tools).
  window.OpenSaverKit = { h, toast, saveBlob, fmtBytes, fileName, isTouch };
  copyGuard();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
