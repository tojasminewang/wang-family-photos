// The page at …/#<key>, or …/#<key>/<folder> with a folder open. That key is what lets someone in,
// so every request carries it. It sits after the # because browsers never send that part to
// whoever hosts the page.
//
// There are two keys. The family link is for adding photos. The owner's link also shows everything
// people have sent, and can remove photos and tidy folders. The server says which one this is.

const KEY = (/^#([\w-]{8,80})(?:\/|$)/.exec(location.hash) || [])[1] || '';
const API = document.querySelector('meta[name="drop-api"]').content.replace(/\/$/, '');
const MAX_EDGE = 2048; // long edge of the copy that gets sent
const QUALITIES = [0.86, 0.76, 0.64]; // the first one nearly always fits
const MAX_BYTES = 4_000_000;
const THUMB = 360; // little square previews, sent along with the photo
const TABS = ['var(--butter)', 'var(--mint)', 'var(--blush)', 'var(--sky)', 'var(--lavender)'];

const $ = (id) => document.getElementById(id);
const el = {
  page: $('page'), title: $('title'), lede: $('lede'), loading: $('loading'), toast: $('toast'),
  foot: $('foot'), footPrivate: $('foot-private'), footNext: $('foot-next'),
  trouble: $('trouble'), troubleTitle: $('trouble-title'), troubleText: $('trouble-text'), troubleAgain: $('trouble-again'),
  home: $('home'), homeTitle: $('home-title'), homeCount: $('home-count'), homeEmpty: $('home-empty'), folders: $('folders'), newTile: $('new-tile'),
  share: $('share'), shareLink: $('share-link'), shareGo: $('share-go'),
  newf: $('newf'), newfName: $('newf-name'), newfGo: $('newf-go'), newfCancel: $('newf-cancel'), newfError: $('newf-error'),
  folder: $('folder'), back: $('back'), fName: $('f-name'), fCount: $('f-count'), whoRow: $('who-row'), who: $('who'), file: $('file'),
  tools: $('tools'), renameBtn: $('rename-btn'), renameForm: $('rename-form'), renameName: $('rename-name'), renameError: $('rename-error'), renameGo: $('rename-go'), renameCancel: $('rename-cancel'),
  deleteBtn: $('delete-btn'), delConfirm: $('del-confirm'), delYes: $('del-yes'), delNo: $('del-no'),
  send: $('send'), sendTitle: $('send-title'), sendCount: $('send-count'), barWrap: $('bar-wrap'), bar: $('bar'),
  queue: $('queue'), thanks: $('thanks'), sendHint: $('send-hint'), resume: $('resume'), clear: $('clear'),
  note: $('note'), noteTrip: $('note-trip'), noteText: $('note-text'), noteGo: $('note-go'), noteStatus: $('note-status'),
  mine: $('mine'), mineTitle: $('mine-title'), mineCount: $('mine-count'), mineEmpty: $('mine-empty'), mineHint: $('mine-hint'), grid: $('grid'),
  stories: $('stories'), storiesList: $('stories-list'),
  viewer: $('viewer'), viewerImg: $('viewer-img'), viewerX: $('viewer-x'),
};

const icon = (body, size, stroke) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICON = {
  check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 13, 3),
  bang: icon('<path d="M12 5.5v8M12 18.5h.01"/>', 13, 3),
  x: icon('<path d="M17 7 7 17M7 7l10 10"/>', 13, 2.8),
  photo: icon('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 15-4.5-4.5L8 19"/>', 34, 1.6),
};

let folders = []; // { key, name, photos: how many, cover: for the owner }
let owner = false; // this is the owner's link
let familyKey = ''; // for the owner: what the link for everyone else ends with
const inside = new Map(); // for the owner: folder -> { photos: [{ path, preview, full }], stories, at }
let openKey = ''; // the folder on screen, or '' for the shelf
const sent = new Map(); // what this phone has sent: path -> { path, undo, folder, sig, takenAt, at, thumb }
const session = []; // photos picked on this visit, shown in the sending panel
let running = false;
let paused = null; // { code, text } when something would stop every photo, not just one
let confirming = '';
const taking = new Set(); // photos and stories being removed

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const hash = (s) => [...s].reduce((h, c) => (Math.imul(h, 33) + c.codePointAt(0)) >>> 0, 5381);
const isActive = (q) => q.status === 'waiting' || q.status === 'working';
const isImage = (f) => f.size > 0 && (/^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name || ''));
const folderOf = (key) => folders.find((f) => f.key === key);

let toastTimer = 0;
function toast(text) {
  el.toast.textContent = text;
  el.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-on'), 3200);
}

/* ───────── Talking to the server ───────── */

class Problem extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const SAYS = {
  decode: 'This photo couldn’t be opened here. Try picking it again, or send it from another phone.',
  heic: 'This browser can’t open HEIC photos. Try Safari, or send it from an iPhone.',
  too_big: 'This photo is too big to send.',
  not_a_photo: 'This one doesn’t look like a photo.',
  offline: 'The connection dropped. It carries on by itself when you’re back online.',
  full: 'There’s no room for more right now. Please tell the person who sent you this link.',
  bad_link: 'This link has been switched off. Ask the person who sent it to you for a new one.',
  no_folder: 'This folder isn’t here anymore. Go back and pick another one.',
  no_name: 'Type a name first.',
  taken: 'There’s already a folder with that name.',
  not_empty: 'Only empty folders can be deleted.',
  too_many: 'There are too many folders already. Please pick one that’s here.',
};
const say = (code, otherwise) => SAYS[code] || otherwise;
const codeOf = (e) => (e instanceof Problem ? e.code : 'store');
// For things that don't carry on by themselves once the connection is back.
const sayOnce = (e) =>
  codeOf(e) === 'offline' ? 'The connection dropped. Try again in a moment.' : say(codeOf(e), 'That didn’t go through. Try again in a moment.');
const HICCUPS = new Set(['offline', 'store', 'busy']);
const PHOTO_ONLY = new Set(['decode', 'heic', 'too_big', 'not_a_photo', 'no_folder']);

async function call(path, { method = 'GET', headers, body, wait = 30000 } = {}) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), wait);
  let res;
  let text;
  try {
    res = await fetch(`${API}/${path}`, { method, body, headers: { ...headers, 'x-drop-key': KEY }, signal: stop.signal, cache: 'no-store' });
    text = await res.text();
  } catch (e) {
    throw new Problem('offline');
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch (e) {
    /* an error page rather than an answer */
  }
  if (!res.ok || !data) throw new Problem((data && data.error) || (res.status === 413 ? 'too_big' : 'store'));
  return data;
}
const post = (path, fields) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) });

// Phones lose their connection all the time, so a hiccup gets two more tries before it counts.
async function steady(run) {
  for (const pause of [1200, 4000]) {
    try {
      return await run();
    } catch (e) {
      if (!HICCUPS.has(codeOf(e))) throw e;
      await sleep(pause + Math.random() * 400);
    }
  }
  return run();
}

/* ───────── What this phone remembers (it all still works if the browser won't keep it) ───────── */

const memory = {
  get(name) {
    try { return localStorage.getItem(name) || ''; } catch (e) { return ''; }
  },
  set(name, value) {
    try { localStorage.setItem(name, value); } catch (e) { /* not kept */ }
  },
};

const box = {
  db: null,
  open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('photo-drop', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('sent', { keyPath: 'path' });
      r.onsuccess = () => resolve((box.db = r.result));
      r.onerror = r.onblocked = () => reject(r.error);
    });
  },
  run(mode, act) {
    return new Promise((resolve, reject) => {
      const t = box.db.transaction('sent', mode);
      const r = act(t.objectStore('sent'));
      t.oncomplete = () => resolve(r.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  },
};

const remembered = (async () => {
  try {
    await Promise.race([box.open(), sleep(2500).then(() => { throw new Error('slow'); })]);
    for (const r of await box.run('readonly', (s) => s.getAll())) if (!sent.has(r.path)) sent.set(r.path, r);
  } catch (e) {
    /* no list of earlier photos on this visit */
  }
})();

async function remember(record) {
  sent.set(record.path, record);
  if (box.db) await box.run('readwrite', (s) => s.put(record)).catch(() => {});
}
async function forget(path) {
  sent.delete(path);
  URL.revokeObjectURL(thumbs.get(path) || '');
  thumbs.delete(path);
  if (box.db) await box.run('readwrite', (s) => s.delete(path)).catch(() => {});
}

const thumbs = new Map();
function thumbOf(r) {
  if (!thumbs.has(r.path)) thumbs.set(r.path, URL.createObjectURL(new Blob([r.thumb], { type: 'image/jpeg' })));
  return thumbs.get(r.path);
}
// Oldest first by the date the photo was taken; photos without one go last.
const order = (r) => `${r.takenAt || '~'} ${String(r.at).padStart(15, '0')}`;
const sentTo = (key) => [...sent.values()].filter((r) => r.folder === key).sort((a, b) => (order(a) < order(b) ? -1 : 1));

/* ───────── Photo date (read from the photo before its details are stripped) ───────── */

async function readExifDate(file) {
  try {
    const v = new DataView(await file.slice(0, 262144).arrayBuffer());
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 <= v.byteLength && v.getUint8(off) === 0xff) {
      const marker = v.getUint8(off + 1);
      if (marker === 0xda || marker === 0xd9) return null;
      const len = v.getUint16(off + 2);
      if (marker === 0xe1 && off + 10 <= v.byteLength && v.getUint32(off + 4) === 0x45786966 && v.getUint16(off + 8) === 0) {
        return tiffDate(v, off + 10, Math.min(v.byteLength, off + 2 + len));
      }
      off += 2 + len;
    }
  } catch (e) {
    /* unreadable details: no date */
  }
  return null;
}

function tiffDate(v, start, end) {
  const le = v.getUint16(start) === 0x4949;
  const at = (o, n) => {
    if (o < 0 || start + o + n > end) throw new RangeError('outside the details');
    return start + o;
  };
  const u16 = (o) => v.getUint16(at(o, 2), le);
  const u32 = (o) => v.getUint32(at(o, 4), le);
  if (u16(2) !== 42) return null;
  const list = (o) => {
    const map = new Map();
    const n = Math.min(u16(o), 400);
    for (let i = 0; i < n; i++) {
      const e = o + 2 + i * 12;
      map.set(u16(e), { type: u16(e + 2), count: u32(e + 4), at: e + 8 });
    }
    return map;
  };
  const words = (entry) => {
    if (!entry || entry.type !== 2 || entry.count < 10) return '';
    const o = u32(entry.at);
    let s = '';
    for (let i = 0; i < Math.min(entry.count, 64); i++) {
      const c = v.getUint8(at(o + i, 1));
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const main = list(u32(4));
  const more = main.get(0x8769);
  const exif = more ? list(u32(more.at)) : new Map();
  const raw = words(exif.get(0x9003)) || words(exif.get(0x9004)) || words(main.get(0x0132));
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw);
  return m && m[1] !== '0000' ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

/* ───────── Shrink and re-encode on the phone (this also drops location info) ───────── */

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Problem('decode'));
    img.src = url;
  });
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Problem('decode');
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  return [c, g];
}
const drop = (c) => { c.width = c.height = 0; }; // phones only free a canvas once it's emptied

// Halve in steps before the last draw, so big photos shrink without jagged edges.
function drawDown(src, sx, sy, sw, sh, tw, th) {
  const temps = [];
  let cur = src;
  while (sw / 2 >= tw && sh / 2 >= th) {
    const nw = Math.round(sw / 2);
    const nh = Math.round(sh / 2);
    const [c, g] = makeCanvas(nw, nh);
    g.drawImage(cur, sx, sy, sw, sh, 0, 0, nw, nh);
    temps.push(c);
    cur = c;
    [sx, sy, sw, sh] = [0, 0, nw, nh];
  }
  const [out, g] = makeCanvas(tw, th);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, tw, th);
  g.drawImage(cur, sx, sy, sw, sh, 0, 0, tw, th);
  temps.forEach(drop);
  return out;
}

// The first draw comes straight from the decoded photo (the browser applies its rotation
// there); every later step works on plain canvases.
function fromImage(img, tw, th) {
  let w = img.naturalWidth / 2;
  let h = img.naturalHeight / 2;
  if (w >= tw && h >= th) {
    const f = Math.min(1, Math.sqrt(16e6 / (w * h))); // stay under phone canvas limits
    w = Math.max(tw, Math.round(w * f));
    h = Math.max(th, Math.round(h * f));
    const [c, g] = makeCanvas(w, h);
    g.drawImage(img, 0, 0, w, h);
    const out = drawDown(c, 0, 0, w, h, tw, th);
    drop(c);
    return out;
  }
  const [out, g] = makeCanvas(tw, th);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, tw, th);
  g.drawImage(img, 0, 0, tw, th);
  return out;
}

const toJpeg = (c, quality) =>
  new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Problem('decode'))), 'image/jpeg', quality));

async function prepare(file) {
  const takenAt = await readExifDate(file);
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url).catch((e) => {
      throw /hei[cf]/i.test(`${file.type} ${file.name}`) ? new Problem('heic') : e;
    });
    const s = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * s));
    const h = Math.max(1, Math.round(img.naturalHeight * s));
    if (!img.naturalWidth || !img.naturalHeight) throw new Problem('decode');
    const full = fromImage(img, w, h);
    const side = Math.min(w, h);
    const square = drawDown(full, Math.floor((w - side) / 2), Math.floor((h - side) / 2), side, side, THUMB, THUMB);
    const thumb = await toJpeg(square, 0.78);
    let blob;
    for (const quality of QUALITIES) {
      blob = await toJpeg(full, quality);
      if (blob.size <= MAX_BYTES) break;
    }
    drop(full);
    drop(square);
    if (blob.size > MAX_BYTES) throw new Problem('too_big');
    return { blob, thumb, takenAt };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ───────── Moving between the shelf and a folder (the phone's Back works too) ───────── */

let shelfScroll = 0;
history.scrollRestoration = 'manual';

function openFolder(key) {
  shelfScroll = window.scrollY;
  history.pushState({ fromShelf: true }, '', `#${KEY}/${key}`);
  route();
}

function goHome() {
  if (history.state && history.state.fromShelf) {
    history.back();
  } else {
    history.replaceState(null, '', `#${KEY}`);
    route();
  }
}

function route() {
  const was = openKey;
  const wanted = location.hash.split('/')[1] || '';
  const f = folderOf(wanted);
  if (!f && wanted) history.replaceState(null, '', `#${KEY}`);
  openKey = f ? f.key : '';
  confirming = '';
  hideRename();
  hideDelete();
  el.page.classList.toggle('is-open', Boolean(f));
  el.home.hidden = Boolean(f);
  el.folder.hidden = !f;
  if (f) {
    hideNewFolder();
    el.folder.insertBefore(el.send, el.note); // progress sits right under Add photos
  } else {
    el.home.insertBefore(el.send, el.folders);
  }
  if (was !== openKey) swapDraft(was, openKey);
  render();
  if (f && was !== openKey) lookInside(f.key);
  if (!f && was) catchUp(15000);
  if (was === openKey) return;
  window.scrollTo(0, f ? 0 : shelfScroll);
  const card = !f && cards.get(was);
  (f ? el.fName : card ? card.root : el.homeTitle).focus({ preventScroll: true });
}

function render() {
  if (openKey) renderFolder();
  else renderHome();
}

/* ───────── The shelf ───────── */

const cards = new Map();
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const sendingTo = (key) => session.filter((q) => q.folder === key && isActive(q)).length;

function makeCard(key) {
  const root = document.createElement('button');
  root.type = 'button';
  root.className = 'folder';
  root.style.setProperty('--tab', TABS[hash(key) % TABS.length]);
  root.innerHTML = `<span class="folder__cover"><span class="folder__ph">${ICON.photo}</span><img alt="" hidden></span><span class="folder__name"></span><span class="folder__count"></span>`;
  root.addEventListener('click', () => openFolder(key));
  const [img, ph, name, count] = ['img', '.folder__ph', '.folder__name', '.folder__count'].map((s) => root.querySelector(s));
  return { root, img, ph, name, count };
}

function renderHome() {
  el.homeEmpty.hidden = folders.length > 0;
  const total = folders.reduce((sum, f) => sum + f.photos, 0);
  el.homeCount.textContent = folders.length ? `${plural(folders.length, 'folder')} · ${plural(total, 'photo')}` : '';
  const list = [...folders].sort((a, b) => byName.compare(a.name, b.name));
  for (const f of list) {
    if (!cards.has(f.key)) cards.set(f.key, makeCard(f.key));
    const c = cards.get(f.key);
    const mine = sentTo(f.key);
    const sending = sendingTo(f.key);
    c.name.textContent = f.name;
    c.count.textContent = sending ? `${sending} ${paused ? 'waiting' : 'sending'}` : f.photos ? plural(f.photos, 'photo') : 'Empty';
    // Other people's photos stay private, so a visitor's covers are their own.
    const cover = owner ? coverOf(f) : mine.length ? thumbOf(mine[0]) : '';
    c.img.hidden = !cover;
    c.ph.hidden = Boolean(cover);
    if (cover && c.img.getAttribute('src') !== cover) c.img.src = cover;
    el.folders.insertBefore(c.root, el.newTile); // same order every time, "New folder" last
  }
  for (const [key, c] of cards) {
    if (!folderOf(key)) {
      c.root.remove();
      cards.delete(key);
    }
  }
}

function coverOf(f) {
  const got = inside.get(f.key);
  if (!got || got.failed) return f.cover || '';
  return got.photos.length ? previewOf(got.photos[0]) : '';
}

function showNewFolder() {
  el.newf.hidden = false;
  el.newTile.hidden = true;
  el.newfError.hidden = true;
  el.newfName.focus();
  el.newf.scrollIntoView({ block: 'nearest' });
}

function hideNewFolder() {
  el.newf.hidden = true;
  el.newTile.hidden = false;
}

async function addFolder() {
  const name = el.newfName.value.trim();
  if (!name || el.newfGo.disabled) return;
  el.newfGo.disabled = true;
  el.newfGo.textContent = 'Making it…';
  el.newfError.hidden = true;
  try {
    const { folder, existed } = await steady(() => post('folders', { name }));
    if (!folderOf(folder.key)) folders.push({ ...folder, at: Date.now() });
    el.newfName.value = '';
    openFolder(folder.key);
    if (existed) toast(`There’s already a folder for ${folder.name}, so here it is`);
  } catch (e) {
    el.newfError.textContent = sayOnce(e);
    el.newfError.hidden = false;
  } finally {
    el.newfGo.disabled = false;
    el.newfGo.textContent = 'Make folder';
  }
}

/* ───────── Inside a folder ───────── */

const byPath = (a, b) => (a.path < b.path ? -1 : 1); // names start with the date, so this is oldest first
const previewOf = (p) => p.preview || (sent.has(p.path) ? thumbOf(sent.get(p.path)) : '');

// The owner gets to see everything in the folder, not just what this phone has sent.
async function lookInside(key) {
  if (!owner || !folderOf(key)) return;
  const asked = Date.now();
  try {
    const { photos, stories } = await steady(() => call(`folder?key=${key}`));
    const late = sentTo(key).filter((r) => r.at >= asked && !photos.some((p) => p.path === r.path)); // sent since asking
    inside.set(key, { photos: [...photos, ...late.map(({ path }) => ({ path }))].sort(byPath), stories, at: asked });
    const f = folderOf(key);
    if (f) f.photos = inside.get(key).photos.length;
  } catch (e) {
    if (!inside.has(key)) inside.set(key, { photos: [], stories: [], at: 0, failed: true });
  }
  render();
}

const tiles = new Map();

function makeTile() {
  const li = document.createElement('li');
  li.className = 'tile';
  const [ask, yesText, name] = owner ? ['Remove it?', 'Remove', 'Remove this photo'] : ['Take it back?', 'Yes', 'Take this photo back'];
  const picture = '<div class="tile__img"><img alt="" decoding="async"></div>';
  li.innerHTML = `${owner ? `<button class="tile__open" type="button">${picture}</button>` : picture}<button class="tile__x" type="button" aria-label="${name}">${ICON.x}</button><div class="tile__confirm" role="group" aria-label="${name}?" hidden><p>${ask}</p><button class="tile__yes" type="button">${yesText}</button><button class="tile__no" type="button">Keep</button></div>`;
  const [img, x, confirm, yes, no] = ['img', '.tile__x', '.tile__confirm', '.tile__yes', '.tile__no'].map((q) => li.querySelector(q));
  const t = { li, img, x, confirm, r: null };
  x.addEventListener('click', () => {
    confirming = t.r.path;
    renderFolder();
    no.focus();
  });
  no.addEventListener('click', () => {
    confirming = '';
    renderFolder();
    x.focus();
  });
  yes.addEventListener('click', () => takeBack(t.r));
  if (owner) li.querySelector('.tile__open').addEventListener('click', () => openPhoto(t.r));
  return t;
}

function renderFolder() {
  const f = folderOf(openKey);
  const got = inside.get(f.key);
  const list = owner ? got?.photos ?? [] : sentTo(f.key);
  el.fName.textContent = f.name;
  el.noteTrip.textContent = f.name;
  const others = !owner && f.photos > list.length;
  el.fCount.textContent = !f.photos ? 'No photos yet' : plural(f.photos, 'photo') + (list.length && others ? `, ${list.length} from you` : '');
  el.mine.hidden = !owner && !list.length;
  el.mineCount.textContent = owner ? '' : plural(list.length, 'photo');
  el.mineEmpty.hidden = !owner || list.length > 0;
  el.mineEmpty.textContent = !got ? 'Getting the photos…' : got.failed ? 'Couldn’t get the photos. Check your connection, then open this folder again.' : 'Nothing here yet. Tap Add photos and pick some.';
  el.deleteBtn.hidden = !got || got.failed || list.length > 0 || got.stories.length > 0 || sendingTo(f.key) > 0;
  if (el.deleteBtn.hidden) hideDelete();
  const keep = new Set();
  list.forEach((r, i) => {
    keep.add(r.path);
    if (!tiles.has(r.path)) {
      tiles.set(r.path, makeTile());
      tiles.get(r.path).li.style.setProperty('--r', `${((hash(r.path) % 5) - 2) * 0.7}deg`);
    }
    const t = tiles.get(r.path);
    t.r = r;
    if (!t.img.getAttribute('src')) t.img.src = previewOf(r);
    t.img.alt = owner ? `Photo ${i + 1} from ${f.name}` : `Photo you sent to ${f.name}`;
    t.confirm.hidden = confirming !== r.path;
    t.x.hidden = confirming === r.path;
    t.li.classList.toggle('is-busy', taking.has(r.path));
    if (el.grid.children[i] !== t.li) el.grid.insertBefore(t.li, el.grid.children[i] || null);
  });
  for (const [path, t] of tiles) {
    if (!keep.has(path)) {
      t.li.remove();
      tiles.delete(path);
    }
  }
  renderStories(got?.stories ?? []);
}

async function takeBack(r) {
  const key = openKey;
  const f = folderOf(key);
  confirming = '';
  taking.add(r.path);
  render();
  try {
    await steady(() => post('undo', { path: r.path, undo: r.undo }));
    const mine = sent.get(r.path);
    await forget(r.path);
    f.photos = Math.max(0, f.photos - 1);
    const got = inside.get(key);
    if (got) got.photos = got.photos.filter((p) => p.path !== r.path);
    // Picking it again later should send it again.
    for (let i = session.length - 1; i >= 0; i--) if (mine && session[i].sig === mine.sig && session[i].folder === key && !isActive(session[i])) dropItem(i);
    toast(owner ? 'Photo removed' : 'Photo taken back');
  } catch (e) {
    toast(`Couldn’t ${owner ? 'remove that one' : 'take that one back'}. Try again in a moment.`);
  } finally {
    taking.delete(r.path);
    renderQueue();
    render();
  }
}

// One photo, big: the little preview first, then the real thing once it's here.
function openPhoto(r) {
  el.viewerImg.src = previewOf(r);
  el.viewer.showModal();
  if (!r.full) return;
  const big = new Image();
  big.onload = () => { if (el.viewer.open && el.viewerImg.getAttribute('src') === previewOf(r)) el.viewerImg.src = r.full; };
  big.src = r.full;
}

/* ───────── Tidying folders, and the link for everyone else (the owner only) ───────── */

function hideRename() {
  el.renameForm.hidden = true;
  el.tools.hidden = !owner;
}
function hideDelete() {
  el.delConfirm.hidden = true;
}

function showRename() {
  hideDelete();
  el.tools.hidden = true;
  el.renameError.hidden = true;
  el.renameForm.hidden = false;
  el.renameName.value = folderOf(openKey).name;
  el.renameName.focus();
  el.renameName.select();
}

async function rename() {
  const f = folderOf(openKey);
  const name = el.renameName.value.trim();
  if (el.renameGo.disabled) return;
  if (!name || name === f.name) return hideRename();
  el.renameGo.disabled = true;
  el.renameError.hidden = true;
  try {
    f.name = (await steady(() => post('rename', { key: f.key, name }))).folder.name;
    hideRename();
    toast('Folder renamed');
  } catch (e) {
    el.renameError.textContent = sayOnce(e);
    el.renameError.hidden = false;
  } finally {
    el.renameGo.disabled = false;
    render();
  }
}

async function deleteFolder() {
  const key = openKey;
  if (el.delYes.disabled) return;
  el.delYes.disabled = true;
  try {
    await steady(() => post('delete', { key }));
    folders = folders.filter((f) => f.key !== key);
    inside.delete(key);
    goHome();
    toast('Folder deleted');
  } catch (e) {
    toast(sayOnce(e));
    if (codeOf(e) === 'not_empty') lookInside(key);
  } finally {
    el.delYes.disabled = false;
  }
}

async function shareLink() {
  const url = el.shareLink.textContent;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: 'Add your trip photos', url });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return; // they closed the menu
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch (e) {
    getSelection().selectAllChildren(el.shareLink);
    toast('Copy the link that’s selected');
  }
}

/* ───────── Stories ───────── */

const drafts = new Map(); // half-written stories, one per folder
function swapDraft(from, to) {
  if (from) drafts.set(from, el.noteText.value);
  el.noteText.value = drafts.get(to) || '';
  el.noteStatus.textContent = '';
  syncNote();
}
function syncNote() {
  el.noteGo.hidden = !el.noteText.value.trim();
}

async function sendStory() {
  const key = openKey;
  const text = el.noteText.value.trim();
  if (!text || el.noteGo.disabled) return;
  el.noteGo.disabled = true;
  el.noteStatus.className = 'status';
  el.noteStatus.textContent = 'Sending…';
  const fields = { id: newId(), folder: key, from: myName(), text };
  try {
    await steady(() => post('notes', fields));
    drafts.delete(key);
    lookInside(key);
    if (openKey === key) {
      el.noteText.value = '';
      el.noteStatus.textContent = 'Sent. Thank you!';
      syncNote();
    }
  } catch (e) {
    if (openKey === key) {
      el.noteStatus.className = 'status status--warn';
      el.noteStatus.textContent = sayOnce(e);
    }
  } finally {
    el.noteGo.disabled = false;
  }
}

// The owner can read what people wrote.
function renderStories(list) {
  el.stories.hidden = !list.length;
  el.storiesList.replaceChildren(...list.map((story) => {
    const li = document.createElement('li');
    li.className = 'story';
    li.innerHTML = '<p class="story__who"></p><p></p><button class="link link--quiet" type="button">Remove</button>';
    const [who, text, remove] = li.children;
    who.textContent = story.from || 'Someone';
    text.textContent = story.text;
    remove.disabled = taking.has(story.path);
    remove.addEventListener('click', () => removeStory(story));
    return li;
  }));
}

async function removeStory(story) {
  const key = openKey;
  taking.add(story.path);
  render();
  try {
    await steady(() => post('undo', { path: story.path }));
    const got = inside.get(key);
    got.stories = got.stories.filter((x) => x !== story);
    toast('Story removed');
  } catch (e) {
    toast('Couldn’t remove that one. Try again in a moment.');
  } finally {
    taking.delete(story.path);
    render();
  }
}

/* ───────── Sending photos ───────── */

const myName = () => (owner ? '' : el.who.value);

async function addFiles(list) {
  const key = openKey;
  const files = Array.from(list || []).filter(isImage);
  if (!files.length) return;
  if (!key) {
    toast('Open a folder first, then add photos to it');
    return;
  }
  await remembered;
  if (!session.some(isActive)) for (let i = session.length - 1; i >= 0; i--) dropItem(i);
  const seen = new Set([...sentTo(key), ...session.filter((q) => q.folder === key)].map((x) => x.sig));
  let skipped = 0;
  for (const file of files) {
    const sig = `${file.name}|${file.size}`;
    if (seen.has(sig)) {
      skipped += 1;
      continue;
    }
    seen.add(sig);
    session.push({
      id: newId(), file, sig, folder: key, status: 'waiting', error: '', ready: null, preview: '', li: null,
      name: file.name || '', fileDate: file.lastModified ? new Date(file.lastModified).toISOString() : null,
    });
  }
  if (skipped) toast(skipped === 1 ? 'Skipped 1 you’ve already sent' : `Skipped ${skipped} you’ve already sent`);
  resume();
}

function resume() {
  paused = null;
  renderQueue();
  render();
  run();
}

async function run() {
  if (running) return;
  running = true;
  stayAwake(true);
  try {
    let q;
    while (!paused && (q = session.find((x) => x.status === 'waiting'))) await sendOne(q);
  } finally {
    running = false;
    stayAwake(false);
    renderQueue();
    render();
    if (openKey) lookInside(openKey); // for the owner, so new ones can be opened big too
  }
}

async function sendOne(q) {
  q.status = 'working';
  renderQueue();
  try {
    if (!q.ready) {
      q.ready = await prepare(q.file);
      q.preview = URL.createObjectURL(q.ready.thumb);
      renderQueue();
    }
    const { blob, thumb, takenAt } = q.ready;
    const body = new FormData();
    body.set('about', JSON.stringify({ id: q.id, folder: q.folder, from: myName(), takenAt, fileDate: q.fileDate, file: q.name }));
    body.set('photo', blob, 'photo.jpg');
    body.set('preview', thumb, 'preview.jpg');
    const { path, undo } = await steady(() => call('photos', { method: 'POST', wait: 120000, body }));
    await remember({ path, undo, folder: q.folder, sig: q.sig, takenAt: takenAt || '', at: Date.now(), thumb: await thumb.arrayBuffer() });
    const f = folderOf(q.folder);
    if (f) f.photos += 1;
    const got = inside.get(q.folder);
    if (got && !got.photos.some((p) => p.path === path)) got.photos = [...got.photos, { path }].sort(byPath);
    q.status = 'done';
    q.ready = q.file = null;
  } catch (e) {
    const code = codeOf(e);
    if (PHOTO_ONLY.has(code)) {
      q.status = 'failed';
      q.error = say(code);
      q.ready = q.file = null;
    } else {
      q.status = 'waiting';
      paused = { code, text: say(code, 'That didn’t go through. Wait a minute, then tap Keep sending.') };
    }
  }
  renderQueue();
  render();
}

function dropItem(i) {
  const [q] = session.splice(i, 1);
  if (q.preview) URL.revokeObjectURL(q.preview);
  if (q.li) q.li.remove();
}

const LABEL = { done: 'Sent', working: 'Sending', waiting: 'Waiting to send' };

function renderQueue() {
  el.send.hidden = !session.length;
  if (!session.length) return;
  const total = session.length;
  const done = session.filter((q) => q.status === 'done').length;
  const failed = session.filter((q) => q.status === 'failed').length;
  const left = session.filter(isActive).length;
  const names = [...new Set(session.filter(isActive).map((q) => folderOf(q.folder)?.name ?? 'a folder'))];
  const odd = session.find((q) => q.status === 'failed' && q.error !== SAYS.decode); // a reason of its own
  el.sendTitle.textContent = paused && left ? 'Sending paused'
    : left ? `Sending to ${names.length > 1 ? `${names.length} folders` : names[0]}…`
    : !done ? `${plural(failed, 'photo')} didn’t send`
    : done === 1 ? 'Photo sent'
    : failed ? `${done} photos sent`
    : done === 2 ? 'Both photos sent'
    : `All ${done} photos sent`;
  el.thanks.hidden = left > 0 || !done;
  el.sendCount.textContent = `${done} of ${total}`;
  el.bar.style.width = `${Math.round((done / total) * 100)}%`;
  el.barWrap.setAttribute('aria-valuemax', String(total));
  el.barWrap.setAttribute('aria-valuenow', String(done));
  el.sendHint.textContent = paused && left
    ? paused.text
    : left
      ? 'Keep this page open until they’re all sent.'
      : odd
        ? odd.error
      : failed
        ? `${plural(failed, 'photo')} couldn’t be opened here. Try picking ${failed === 1 ? 'it' : 'them'} again, or send ${failed === 1 ? 'it' : 'them'} from another phone.`
        : 'You can add more, or close this page.';
  el.resume.hidden = !(paused && left);
  el.clear.hidden = left > 0;

  for (const q of session) {
    if (!q.li) {
      q.li = document.createElement('li');
      q.li.innerHTML = '<img alt="" hidden><span class="q__badge"></span>';
      el.queue.append(q.li);
    }
    q.li.className = `q q--${q.status}`;
    q.li.title = q.error;
    const [img, badge] = q.li.children;
    img.alt = LABEL[q.status] || q.error;
    if (q.preview && img.getAttribute('src') !== q.preview) img.src = q.preview;
    img.hidden = !q.preview;
    if (badge.dataset.is !== q.status) {
      badge.dataset.is = q.status;
      badge.innerHTML = { done: ICON.check, failed: ICON.bang, working: '<span class="spin"></span>' }[q.status] || '';
    }
  }
}

// Phones stop sending when the screen turns off, so keep it on until the photos are away.
let lock = null;
async function stayAwake(on) {
  try {
    if (on && !lock && navigator.wakeLock && document.visibilityState === 'visible') {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
      if (!running) await lock.release();
    } else if (!on && lock) {
      await lock.release();
    }
  } catch (e) {
    lock = null;
  }
}

/* ───────── Start ───────── */

let loadedAt = 0;
async function loadFolders() {
  const asked = Date.now();
  const got = await steady(() => call('folders'));
  owner = Boolean(got.owner);
  familyKey = got.familyKey || '';
  // Keep folders made on this visit even if this answer left just before them.
  folders = [...got.folders, ...folders.filter((f) => f.at >= asked && !got.folders.some((x) => x.key === f.key))];
  loadedAt = Date.now();
}

// Other people may have added something since this page was opened.
function catchUp(after) {
  if (!loadedAt || Date.now() - loadedAt < after) return;
  loadFolders().then(() => {
    if (openKey && !folderOf(openKey)) goHome(); // it was deleted in the meantime
    render();
    if (openKey) lookInside(openKey);
  }, () => {});
}

function greet() {
  el.whoRow.hidden = owner;
  el.tools.hidden = !owner;
  el.share.hidden = !owner;
  if (!owner) return;
  document.title = 'Our trip photos · The Wang Family Journey';
  el.title.textContent = 'Our trip photos';
  el.lede.textContent = 'Make a folder for each place and put the photos in it. They go on our travel site from here.';
  el.shareLink.textContent = `${location.origin}${location.pathname}#${familyKey}`;
  el.mineTitle.textContent = 'In this folder';
  el.mineHint.hidden = true;
  el.footPrivate.textContent = 'Keep this page’s own link to yourself. It shows every photo, and it can remove them.';
  el.footNext.textContent = 'When the photos are in, tell Claude “the photos are in”.';
}

function showTrouble(title, text, canRetry) {
  el.loading.hidden = true;
  el.home.hidden = el.folder.hidden = el.foot.hidden = true;
  el.troubleTitle.textContent = title;
  el.troubleText.textContent = text;
  el.troubleAgain.parentElement.hidden = !canRetry;
  el.trouble.hidden = false;
  el.troubleTitle.focus({ preventScroll: true });
}

async function start() {
  el.trouble.hidden = true;
  const broken = () =>
    showTrouble('This link isn’t working', 'Part of it may be missing, or it may have been switched off. Ask the person who sent it to you for a new one.', false);
  if (!KEY) return broken();
  el.loading.hidden = false;
  try {
    await loadFolders();
  } catch (e) {
    if (codeOf(e) === 'bad_link') return broken();
    // The free storage is switched off after a week without use, and the owner is the one who can fix that.
    return showTrouble('Can’t load this page right now', KEY.startsWith('private-')
      ? 'Check your connection, then try again. The photo storage goes to sleep if nobody uses it for a week. If that’s what happened, tell Claude “the photo page is asleep”. The photos are kept for 90 days.'
      : 'Check your connection, then try again. If it still won’t load, tell the person who sent you this link.', true);
  }
  await remembered;
  greet();
  el.loading.hidden = true;
  el.foot.hidden = false;
  route();
}

el.who.value = memory.get('photo-drop.name');
el.who.addEventListener('input', () => memory.set('photo-drop.name', el.who.value));
el.who.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.who.blur(); });
el.troubleAgain.addEventListener('click', start);
el.newTile.addEventListener('click', showNewFolder);
el.newfCancel.addEventListener('click', () => {
  hideNewFolder();
  el.newTile.focus();
});
el.newf.addEventListener('submit', (e) => {
  e.preventDefault();
  addFolder();
});
el.back.addEventListener('click', goHome);
el.shareGo.addEventListener('click', shareLink);
el.renameBtn.addEventListener('click', showRename);
el.renameCancel.addEventListener('click', () => {
  hideRename();
  el.renameBtn.focus();
});
el.renameForm.addEventListener('submit', (e) => {
  e.preventDefault();
  rename();
});
el.deleteBtn.addEventListener('click', () => {
  el.delConfirm.hidden = false;
  el.delNo.focus();
});
el.delNo.addEventListener('click', () => {
  hideDelete();
  el.deleteBtn.focus();
});
el.delYes.addEventListener('click', deleteFolder);
el.viewer.addEventListener('click', () => el.viewer.close());
el.viewer.addEventListener('close', () => el.viewerImg.removeAttribute('src'));
el.file.addEventListener('change', () => {
  addFiles(el.file.files);
  el.file.value = '';
});
el.resume.addEventListener('click', resume);
el.clear.addEventListener('click', () => {
  for (let i = session.length - 1; i >= 0; i--) dropItem(i);
  renderQueue();
});
el.noteText.addEventListener('input', () => {
  el.noteStatus.textContent = '';
  syncNote();
});
el.note.addEventListener('submit', (e) => {
  e.preventDefault();
  sendStory();
});
window.addEventListener('popstate', () => {
  if (location.hash.split('/')[0] !== `#${KEY}`) location.reload(); // another link was opened in this tab
  else if (loadedAt) route();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!el.newf.hidden) {
    hideNewFolder();
    el.newTile.focus();
  } else if (confirming) {
    confirming = '';
    render();
  }
});

const backAgain = () => {
  if (document.visibilityState !== 'visible') return;
  if (running) stayAwake(true);
  else if (paused && paused.code === 'offline' && session.some(isActive)) resume();
};
window.addEventListener('online', backAgain);
document.addEventListener('visibilitychange', () => {
  backAgain();
  if (document.visibilityState === 'visible') catchUp(60000);
});
window.addEventListener('beforeunload', (e) => { if (session.some(isActive)) e.preventDefault(); });

// The ring round a focused button is only for people using keys (see app.css).
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.key === 'Shift') return;
  document.documentElement.toggleAttribute('data-keys', true);
}, true);
document.addEventListener('pointerdown', () => document.documentElement.removeAttribute('data-keys'), true);

// On a computer, photos can also be dropped onto an open folder, or pasted.
document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault();
  if (loadedAt) addFiles(e.dataTransfer.files);
});
document.addEventListener('paste', (e) => {
  if (loadedAt && e.clipboardData && e.clipboardData.files.length) {
    e.preventDefault();
    addFiles(e.clipboardData.files);
  }
});

start();
