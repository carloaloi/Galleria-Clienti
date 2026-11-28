// Galleria Clienti — server locale. Nessuna dipendenza: basta Node.js 18 o superiore.
// Studio:   http://localhost:4000            (da questo computer, senza password)
//           <link pubblico>/studio           (da qualsiasi dispositivo, con il tuo account)
// Clienti:  porta 4001, pubblicata su internet con un link temporaneo Cloudflare
'use strict';
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path');
const crypto = require('crypto'), os = require('os'), { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const APP = __dirname, PUB = path.join(APP, 'public');
/* impostazioni.json (accanto ai file di avvio): { "cartellaDati": "/Volumes/Disco/Galleria", "link": "tailscale" | "cloudflare" | "spento" } */
const CONFF = path.join(ROOT, 'impostazioni.json');
let CONF = {}; try { CONF = JSON.parse(fs.readFileSync(CONFF, 'utf8')); } catch (e) { if (fs.existsSync(CONFF)) { console.error('\n  ✗ Il file impostazioni.json non è scritto bene: correggilo o cancellalo.\n'); process.exit(1); } }
const TUNNEL_MODE = ['tailscale', 'cloudflare', 'spento'].includes(CONF.link) ? CONF.link : 'cloudflare';
let DATA = path.join(ROOT, 'dati');
if (CONF.cartellaDati) {
  DATA = path.resolve(String(CONF.cartellaDati).replace(/^~(?=\/|$)/, os.homedir()));
  // la cartella dati è su un disco esterno: se il disco non è collegato non parto, così nulla finisce nel posto sbagliato
  const vol = DATA.match(/^\/Volumes\/[^/]+/);
  if ((vol && !fs.existsSync(vol[0])) || !fs.existsSync(path.dirname(DATA))) {
    console.error(`\n  ✗ Non trovo la cartella dei dati: ${DATA}\n    Collega l'hard disk e riprova (in avvio automatico riprovo da solo tra poco).\n`);
    setTimeout(() => process.exit(1), 1000);
    return;
  }
}
const PH = path.join(DATA, 'gallerie'), BIN = path.join(APP, 'bin');
const STUDIO_PORT = +process.env.STUDIO_PORT || 4000, CLIENT_PORT = +process.env.CLIENT_PORT || 4001;
fs.mkdirSync(PH, { recursive: true }); fs.mkdirSync(BIN, { recursive: true });

/* ---------- archivio ---------- */
const DBF = path.join(DATA, 'gallerie.json');
let db = { galleries: [] };
try { db = JSON.parse(fs.readFileSync(DBF, 'utf8')); } catch (e) {}
function save() { clearTimeout(saveT); saveT = null; const t = DBF + '.tmp'; fs.writeFileSync(t, JSON.stringify(db, null, 1)); fs.renameSync(t, DBF); }
let saveT = null; const saveSoon = () => { if (!saveT) saveT = setTimeout(save, 5000); };
const SECF = path.join(DATA, '.segreto');
let SECRET; try { SECRET = fs.readFileSync(SECF, 'utf8'); } catch (e) { SECRET = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(SECF, SECRET); }

const rid = (n = 8) => crypto.randomBytes(n).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, n).toLowerCase() || rid(n);
const slugify = s => String(s || 'galleria').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'galleria';
const VARIANTS = ['orig', 'view', 'thumb', 'dl', 'wview', 'wthumb'];
const ALLFILES = [...VARIANTS, 'out'];
const QUAL = { orig: 'originale', high: 'alta', web: 'web', social: 'social' };
const VQUAL = { orig: 0, '1080': 1080, '720': 720, '480': 480 };
const SORTS = ['created', 'name', 'manual'];
const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp', 'mts'];
const PLAYABLE = ['mp4', 'm4v', 'webm'];

function newGallery(title) {
  return {
    id: rid(10), slug: slugify(title) + '-' + rid(4), createdAt: new Date().toISOString(),
    title: title || 'Nuova galleria', subtitle: '', date: new Date().toISOString().slice(0, 10), client: '', studio: 'Studio fotografico',
    cover: { photoId: null, photoIdV: null, useFile: false, file: null, fileV: null, font: 0, size: 100, pos: 'basso', align: 'center', showDate: true, showSig: true, dim: 45 },
    style: { headFont: 0, bodyFont: 7 },
    sort: 'created', sortDir: 'asc',
    share: { quality: 'high', download: true, all: true, likes: true, wm: false, wmText: '© Studio fotografico', password: '', expires: null, requireProfile: false, vQuality: '1080', vDownload: true, vWm: false },
    wmPng: null,
    photos: []
  };
}
/* aggiorna gli archivi creati con la versione precedente */
function migrate() {
  db.galleries = db.galleries || []; db.users = db.users || []; db.sessions = db.sessions || {}; db.activity = db.activity || [];
  const d = newGallery('x');
  for (const g of db.galleries) {
    g.cover = { ...d.cover, ...g.cover }; g.share = { ...d.share, ...g.share };
    if (!SORTS.includes(g.sort)) g.sort = 'created'; if (g.sortDir !== 'desc') g.sortDir = 'asc';
    if (g.wmPng === undefined) g.wmPng = null;
    g.photos.forEach((p, i) => {
      if (!p.type) p.type = 'photo';
      if (!Array.isArray(p.likedBy)) p.likedBy = p.liked ? ['anon'] : [];
      if (!p.added) p.added = new Date(Date.parse(g.createdAt || 0) + i).toISOString();
      if (!p.taken) p.taken = p.added;
      delete p.liked;
    });
  }
  const now = Date.now(); for (const k in db.sessions) if (db.sessions[k].exp < now) delete db.sessions[k];
}
migrate(); save();

const gById = id => db.galleries.find(g => g.id === id);
const gBySlug = s => db.galleries.find(g => g.slug === s);
const gDir = g => path.join(PH, g.id);
const vPath = (g, p, v) => path.join(gDir(g), p.id + '_' + v + (v === 'orig' ? '.' + p.ext : v === 'out' ? '.mp4' : '.jpg'));
const isVid = p => p.type === 'video';
const needsRender = g => g.share.quality !== 'orig' || !!g.share.wm;
const rkey = g => g.share.quality + '|' + (g.share.wm ? g.share.wmText : '');
const ready = (g, p) => isVid(p) || !needsRender(g) || p.rk === rkey(g);
const expired = g => !!g.share.expires && new Date(g.share.expires + 'T23:59:59') < new Date();
const nowIso = () => new Date().toISOString();

/* ordine degli scatti: data di scatto, nome file oppure manuale (= ordine salvato) */
const collator = new Intl.Collator('it', { numeric: true, sensitivity: 'base' });
function sorted(g) {
  const l = [...g.photos];
  if (g.sort === 'manual') return l;
  if (g.sort === 'name') l.sort((a, b) => collator.compare(a.name, b.name));
  else l.sort((a, b) => (a.taken || a.added || '').localeCompare(b.taken || b.added || '') || collator.compare(a.name, b.name));
  if (g.sortDir === 'desc') l.reverse();
  return l;
}

/* ---------- video ---------- */
const vkey = g => 'v|' + g.share.vQuality + '|' + (g.share.vWm ? g.share.wmText : '');
const vNeedsProc = (g, p) => g.share.vQuality !== 'orig' || !!g.share.vWm || !PLAYABLE.includes(p.ext);
const vDone = (g, p) => p.vk === vkey(g);
function vStream(g, p) { // quale file mostrare al cliente
  if (!p.files.orig) return null;
  if (vNeedsProc(g, p)) return vDone(g, p) && p.files.out ? 'out' : null;
  return 'orig';
}
function vThumb(g, p, kind) { // kind: thumb | view
  if (g.share.vWm) return vDone(g, p) && p.files['w' + kind] ? 'w' + kind : null;
  return p.files[kind] ? kind : null;
}

/* ---------- utilità http ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.gif': 'image/gif', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.3gp': 'video/3gpp', '.mts': 'video/mp2t' };
function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  const b = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra }); res.end(b);
}
const json = (res, o, code = 200) => send(res, code, o);
const err = (res, code, msg, extra) => json(res, { error: msg, ...(extra || {}) }, code);
function readJson(req) {
  return new Promise((ok, ko) => {
    let n = 0; const ch = [];
    req.on('data', c => { n += c.length; if (n > 1e6) { ko(new Error('troppo grande')); req.destroy(); } else ch.push(c); });
    req.on('end', () => { try { ok(ch.length ? JSON.parse(Buffer.concat(ch).toString('utf8')) : {}); } catch (e) { ko(e); } });
    req.on('error', ko);
  });
}
/* invia un file; supporta le richieste parziali (Range), necessarie per i video */
function serveFile(req, res, file, extra = {}) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return err(res, 404, 'Non trovato');
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const h = { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', ...extra };
    const range = req.headers && req.headers.range;
    if (range && /^bytes=\d*-\d*/.test(range)) {
      const [a, b] = range.slice(6).split(',')[0].split('-');
      let start, end;
      if (a === '') { start = Math.max(0, st.size - (+b || 0)); end = st.size - 1; } else { start = +a; end = b === '' ? st.size - 1 : Math.min(+b, st.size - 1); }
      if (!(start >= 0) || start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...h, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${st.size}` });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    if (req.method === 'HEAD') { res.writeHead(200, h); return res.end(); }
    res.writeHead(200, h); fs.createReadStream(file).pipe(res);
  });
}
function page(res, name) { serveFile({ method: 'GET', headers: {} }, res, path.join(PUB, name), { 'Cache-Control': 'no-store' }); }
const dispo = name => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;
// dietro Cloudflare o Tailscale la connessione arriva da questo computer: l'indirizzo vero è nelle intestazioni
const isLoop = a => /^(::ffff:)?127\.|^::1$/.test(a || '');
const ipOf = req => String(req.headers['cf-connecting-ip'] || (isLoop(req.socket.remoteAddress) && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '');
const isHttps = req => req.headers['x-forwarded-proto'] === 'https' || !!req.headers['cf-connecting-ip'] || /\.ts\.net$/.test(String(req.headers.host || '').split(':')[0]);

/* ---------- CRC32 (per gli zip) ---------- */
const CRC_T = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crcUpd = (crc, buf) => { let c = crc ^ -1; for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function fileMeta(file) {
  return new Promise((ok, ko) => { let crc = 0, size = 0; fs.createReadStream(file).on('data', c => { crc = crcUpd(crc, c); size += c.length; }).on('end', () => ok({ size, crc })).on('error', ko); });
}

/* salva il corpo della richiesta su disco calcolando dimensione e CRC.
   I file grandi arrivano a pezzi (?off=…&total=…): il link pubblico Cloudflare accetta al massimo 100 MB per richiesta. */
const uploads = new Map();
function receive(req, file, off = 0, total = null) {
  return new Promise((ok, ko) => {
    const tmp = file + '.part'; let st = uploads.get(file);
    if (off === 0) { st = { crc: 0, size: 0 }; uploads.set(file, st); }
    else if (!st || st.size !== off) { req.resume(); return ko(Object.assign(new Error('Caricamento interrotto: riprova'), { code: 409 })); }
    const out = fs.createWriteStream(tmp, { flags: off === 0 ? 'w' : 'a' });
    req.on('data', c => { st.crc = crcUpd(st.crc, c); st.size += c.length; });
    req.pipe(out);
    out.on('finish', () => {
      if (total !== null && st.size < total) return ok({ partial: true, size: st.size });
      uploads.delete(file); fs.rename(tmp, file, e => e ? ko(e) : ok({ size: st.size, crc: st.crc }));
    });
    out.on('error', ko); req.on('error', ko);
  });
}
const upArgs = u => { const t = u.searchParams.get('total'); return [Math.max(0, +u.searchParams.get('off') || 0), t === null ? null : Math.max(0, +t || 0)]; };

/* ---------- account: proprietario e visitatori ---------- */
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
function mkUser(role, name, email, pw) { const salt = crypto.randomBytes(16).toString('hex'); return { id: rid(10), role, name, email, salt, hash: hashPw(pw, salt), createdAt: nowIso(), lastSeen: null, blocked: false }; }
const checkPw = (u, pw) => { try { return crypto.timingSafeEqual(Buffer.from(hashPw(pw, u.salt), 'hex'), Buffer.from(u.hash, 'hex')); } catch (e) { return false; } };
const owner = () => db.users.find(u => u.role === 'owner');
const userById = id => db.users.find(u => u.id === id);
const userByEmail = e => db.users.find(u => u.email === String(e || '').trim().toLowerCase());
const tokHash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const pubUser = u => u && { id: u.id, name: u.name, email: u.email, role: u.role };
const LOCAL_OWNER = { id: 'local', role: 'owner', name: 'Studio', email: '' };
function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach(c => { const i = c.indexOf('='); if (i > 0) try { o[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); } catch (e) {} }); return o; }
function sessionUser(req) {
  const t = cookies(req).sid; if (!t) return null;
  const s = db.sessions[tokHash(t)]; if (!s || s.exp < Date.now()) return null;
  const u = userById(s.uid); if (!u || u.blocked) return null;
  if (!u.lastSeen || Date.now() - Date.parse(u.lastSeen) > 60000) { u.lastSeen = nowIso(); saveSoon(); }
  return u;
}
function sessionCookie(req, u) {
  const t = crypto.randomBytes(32).toString('base64url');
  db.sessions[tokHash(t)] = { uid: u.id, exp: Date.now() + 60 * 864e5, at: nowIso() }; u.lastSeen = nowIso(); save();
  return `sid=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 86400}${isHttps(req) ? '; Secure' : ''}`;
}
const fails = new Map();
function tooMany(req) { const f = fails.get(ipOf(req)); return f && f.n >= 8 && Date.now() - f.t < 10 * 60000; }
function failed(req) { const ip = ipOf(req), f = fails.get(ip); if (!f || Date.now() - f.t > 10 * 60000) fails.set(ip, { n: 1, t: Date.now() }); else { f.n++; f.t = Date.now(); } }
const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

/* registro attività: cosa guardano e scaricano i visitatori */
const recent = new Map();
function logAct(req, u, g, a, p, once) {
  if (u && u.role === 'owner') return;
  if (once) { const k = [u ? u.id : ipOf(req), g && g.id, a, p && p.id].join('|'), t = recent.get(k); if (t && Date.now() - t < 30 * 60000) return; recent.set(k, Date.now()); }
  db.activity.push({ t: nowIso(), u: u ? u.id : null, g: g ? g.id : null, a, p: p ? p.id : undefined, n: p ? p.name : undefined });
  if (db.activity.length > 20000) db.activity.splice(0, db.activity.length - 20000);
  saveSoon();
}

/* primo account dello studio da un altro dispositivo: serve il codice mostrato all'avvio (e salvato nella cartella dati) */
let SETUP_CODE = null;
function setupCode() {
  if (owner()) { SETUP_CODE = null; fs.rm(path.join(DATA, 'CODICE-PRIMO-ACCESSO.txt'), { force: true }, () => {}); return null; }
  if (!SETUP_CODE) { SETUP_CODE = String(crypto.randomInt(100000, 1000000)); fs.writeFileSync(path.join(DATA, 'CODICE-PRIMO-ACCESSO.txt'), `Codice per creare l'account dello studio da un altro dispositivo: ${SETUP_CODE}\nVale finché l'account non viene creato.\n`); }
  return SETUP_CODE;
}
async function authRoutes(req, res, u, ctx) {
  const P = u.pathname, M = req.method;
  if (P === '/auth/setup' && M === 'GET') return json(res, { needed: !owner() });
  if (P === '/auth/setup' && M === 'POST') {
    if (owner()) return err(res, 409, 'L\'account dello studio esiste già: accedi');
    if (tooMany(req)) return err(res, 429, 'Troppi tentativi: riprova tra qualche minuto');
    const b = await readJson(req).catch(() => ({}));
    if (String(b.code || '').trim() !== setupCode()) { failed(req); await new Promise(r => setTimeout(r, 800)); return err(res, 401, 'Codice non corretto'); }
    const email = String(b.email || '').trim().toLowerCase().slice(0, 160), pw = String(b.password || ''), name = String(b.name || 'Studio').trim().slice(0, 80) || 'Studio';
    if (!validEmail(email)) return err(res, 400, 'Email non valida');
    if (pw.length < 8) return err(res, 400, 'La password deve avere almeno 8 caratteri');
    if (userByEmail(email)) return err(res, 409, 'Questa email è già usata da un profilo visitatore');
    const o = mkUser('owner', name, email, pw); db.users.push(o); setupCode();
    return send(res, 200, { user: pubUser(o) }, undefined, { 'Set-Cookie': sessionCookie(req, o) });
  }
  if (P === '/auth/me') { const me = ctx.user; return json(res, { user: me && me !== LOCAL_OWNER ? pubUser(me) : (ctx.local ? pubUser(LOCAL_OWNER) : null) }); }
  if (P === '/auth/logout' && M === 'POST') {
    const t = cookies(req).sid; if (t) { delete db.sessions[tokHash(t)]; save(); }
    return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
  }
  if (P === '/auth/login' && M === 'POST') {
    if (tooMany(req)) return err(res, 429, 'Troppi tentativi: riprova tra qualche minuto');
    const b = await readJson(req).catch(() => ({})), us = userByEmail(b.email);
    if (!us || !checkPw(us, b.password || '')) { failed(req); await new Promise(r => setTimeout(r, 600)); return err(res, 401, 'Email o password non corretti'); }
    if (us.blocked) return err(res, 403, 'Questo profilo è stato disattivato dallo studio');
    if (b.owner && us.role !== 'owner') return err(res, 403, 'Questo account non è quello dello studio');
    const g = b.slug && gBySlug(b.slug); logAct(req, us, g, 'login');
    return send(res, 200, { user: pubUser(us) }, undefined, { 'Set-Cookie': sessionCookie(req, us) });
  }
  if (P === '/auth/register' && M === 'POST') {
    if (tooMany(req)) return err(res, 429, 'Troppi tentativi: riprova tra qualche minuto');
    const b = await readJson(req).catch(() => ({}));
    const name = String(b.name || '').trim().slice(0, 80), email = String(b.email || '').trim().toLowerCase().slice(0, 160), pw = String(b.password || '');
    if (!name) return err(res, 400, 'Scrivi il tuo nome');
    if (!validEmail(email)) return err(res, 400, 'Email non valida');
    if (pw.length < 6) return err(res, 400, 'La password deve avere almeno 6 caratteri');
    if (userByEmail(email)) { failed(req); return err(res, 409, 'Esiste già un profilo con questa email: accedi'); }
    const us = mkUser('viewer', name, email, pw); db.users.push(us);
    const g = b.slug && gBySlug(b.slug); us.from = g ? g.id : null; logAct(req, us, g, 'register');
    return send(res, 200, { user: pubUser(us) }, undefined, { 'Set-Cookie': sessionCookie(req, us) });
  }
  return false;
}

/* ---------- vista pubblica per il cliente ---------- */
function itemVersion(g, p) {
  if (isVid(p)) return (crypto.createHash('md5').update((p.vk || '') + '|' + (p.files.thumb ? p.files.thumb.crc : '') + '|' + (p.files.out ? p.files.out.crc : '')).digest('hex')).slice(0, 8);
  return ((p.files.view.crc ^ (p.files.wview ? p.files.wview.crc : 0)) >>> 0).toString(36);
}
function visibleItem(g, p) {
  if (isVid(p)) return !!vStream(g, p);
  return p.files.view && p.files.thumb && (!g.share.wm || (p.rk === rkey(g) && p.files.wthumb && p.files.wview));
}
function publicInfo(g, viewer) {
  const s = g.share, me = viewer ? viewer.id : 'anon';
  const items = sorted(g).filter(p => visibleItem(g, p));
  return {
    slug: g.slug, title: g.title, subtitle: g.subtitle, date: g.date, studio: g.studio,
    cover: { useFile: g.cover.useFile && !!(g.cover.file || g.cover.fileV), hasPhoto: !!coverPhoto(g, 'h'), hasV: hasVertical(g), font: g.cover.font, size: g.cover.size, pos: g.cover.pos, align: g.cover.align, showDate: g.cover.showDate, showSig: g.cover.showSig, dim: g.cover.dim, v: (g.cover.v || 0) + '-' + (g.cover.vV || 0) + '-' + (g.cover.photoId || '') + (g.cover.photoIdV || '') },
    style: g.style, quality: s.quality, vQuality: s.vQuality, download: s.download, vDownload: s.vDownload, all: s.all && (s.download || s.vDownload), likes: s.likes,
    ready: g.photos.filter(p => !isVid(p) && p.files.view).every(p => ready(g, p)), wm: !!s.wm, expires: s.expires,
    zipParts: s.all && (s.download || s.vDownload) ? zipParts(g).length : 0,
    user: pubUser(viewer && viewer !== LOCAL_OWNER ? viewer : null), requireProfile: !!s.requireProfile,
    photos: items.map(p => ({ id: p.id, type: p.type, w: p.w, h: p.h, dur: p.dur || 0, liked: p.likedBy.includes(me), v: itemVersion(g, p), thumb: isVid(p) ? !!vThumb(g, p, 'thumb') : true, dl: isVid(p) ? s.vDownload && !!dlInfo(g, p) : s.download && !!dlInfo(g, p) }))
  };
}
function coverPhoto(g, o) {
  const ok = p => p && !isVid(p) && p.files.view;
  const want = o === 'v' ? [g.cover.photoIdV, g.cover.photoId] : [g.cover.photoId, g.cover.photoIdV];
  for (const id of want) { const p = id && g.photos.find(x => x.id === id); if (ok(p)) return p; }
  return g.photos.find(ok);
}
function hasVertical(g) { return g.cover.useFile ? !!g.cover.fileV : !!g.cover.photoIdV && coverPhoto(g, 'v') !== coverPhoto(g, 'h'); }
function coverFile(g, o) {
  if (g.cover.useFile && (g.cover.file || g.cover.fileV)) { const f = o === 'v' ? (g.cover.fileV || g.cover.file) : (g.cover.file || g.cover.fileV); return path.join(gDir(g), f); }
  const c = coverPhoto(g, o); return c ? vPath(g, c, 'view') : null;
}
const authTok = g => crypto.createHmac('sha256', SECRET).update(g.slug + '|' + g.share.password).digest('base64url').slice(0, 32);
const authed = (req, g, viewer) => !g.share.password || (viewer && viewer.role === 'owner') || cookies(req)['g_' + g.slug] === authTok(g);
function dlInfo(g, p) {
  const base = p.name.replace(/\.[^.]+$/, '');
  if (isVid(p)) {
    const v = vStream(g, p); if (!v) return null;
    if (v === 'orig') return { file: vPath(g, p, 'orig'), name: base + '.' + p.ext, meta: p.files.orig };
    return { file: vPath(g, p, 'out'), name: base + (g.share.vQuality === 'orig' ? '' : '_' + g.share.vQuality + 'p') + '.mp4', meta: p.files.out };
  }
  if (!needsRender(g)) return p.files.orig && { file: vPath(g, p, 'orig'), name: base + '.' + p.ext, meta: p.files.orig };
  if (!ready(g, p) || !p.files.dl) return null;
  return { file: vPath(g, p, 'dl'), name: base + '_' + QUAL[g.share.quality] + '.jpg', meta: p.files.dl };
}
const PART = 3.5e9; // ogni zip resta sotto i 4 GB, così si apre ovunque
function zipParts(g) {
  const parts = []; let cur = [], tot = 0;
  for (const p of sorted(g)) {
    if (isVid(p) ? !g.share.vDownload : !g.share.download) continue;
    const d = dlInfo(g, p); if (!d || d.meta.size > PART) continue;
    if (cur.length && tot + d.meta.size > PART) { parts.push(cur); cur = []; tot = 0; }
    cur.push(d); tot += d.meta.size;
  }
  if (cur.length) parts.push(cur); return parts;
}
function sendZip(res, files, zipName) {
  const now = new Date(), dt = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)), dd = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate());
  const seen = new Set(), entries = files.map(f => {
    let n = f.name, i = 2; while (seen.has(n)) n = f.name.replace(/(\.[^.]+)$/, `_${i++}$1`); seen.add(n);
    return { ...f, nb: Buffer.from(n, 'utf8') };
  });
  let total = 22; for (const e of entries) total += 30 + e.nb.length + e.meta.size + 46 + e.nb.length;
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': total, 'Content-Disposition': dispo(zipName), 'Cache-Control': 'no-store' });
  let off = 0; const central = [];
  const head = (e) => { const b = Buffer.alloc(30); b.writeUInt32LE(0x04034b50, 0); b.writeUInt16LE(20, 4); b.writeUInt16LE(0x0800, 6); b.writeUInt16LE(0, 8); b.writeUInt16LE(dt, 10); b.writeUInt16LE(dd, 12); b.writeUInt32LE(e.meta.crc, 14); b.writeUInt32LE(e.meta.size, 18); b.writeUInt32LE(e.meta.size, 22); b.writeUInt16LE(e.nb.length, 26); b.writeUInt16LE(0, 28); return Buffer.concat([b, e.nb]); };
  const cent = (e, o) => { const b = Buffer.alloc(46); b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE(20, 4); b.writeUInt16LE(20, 6); b.writeUInt16LE(0x0800, 8); b.writeUInt16LE(0, 10); b.writeUInt16LE(dt, 12); b.writeUInt16LE(dd, 14); b.writeUInt32LE(e.meta.crc, 16); b.writeUInt32LE(e.meta.size, 20); b.writeUInt32LE(e.meta.size, 24); b.writeUInt16LE(e.nb.length, 28); b.writeUInt32LE(o, 42); return Buffer.concat([b, e.nb]); };
  let i = 0;
  const next = () => {
    if (i >= entries.length) {
      const cd = Buffer.concat(central), end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
      return res.end(Buffer.concat([cd, end]));
    }
    const e = entries[i++], h = head(e); central.push(cent(e, off)); off += h.length + e.meta.size;
    res.write(h); const rs = fs.createReadStream(e.file); rs.pipe(res, { end: false }); rs.on('end', next); rs.on('error', () => res.destroy());
  };
  next();
}

async function clientRoutes(req, res, u, ctx) {
  const st = u.pathname.match(/^\/static\/([a-z]+\.(?:css|js))$/);
  if (st) return serveFile(req, res, path.join(PUB, st[1]), { 'Cache-Control': 'no-cache' });
  if (u.pathname.startsWith('/g/')) { const g = gBySlug(u.pathname.slice(3).replace(/\/$/, '')); if (!g) return send(res, 404, notFound(), 'text/html; charset=utf-8'); return page(res, 'cliente.html'); }
  const lm = u.pathname.match(/^\/c\/([a-z0-9-]+)\/login$/);
  if (lm && req.method === 'POST') return handleLogin(req, res, lm[1]);
  const m = u.pathname.match(/^\/c\/([a-z0-9-]+)\/([a-z]+)(?:\/([a-z0-9]+))?$/);
  if (!m) return false;
  const g = gBySlug(m[1]); if (!g) return err(res, 404, 'Galleria non trovata');
  const act = m[2], pid = m[3], viewer = ctx.user;
  const base = { title: g.title, studio: g.studio, style: g.style, user: pubUser(viewer && viewer !== LOCAL_OWNER ? viewer : null) };
  if (act === 'info') {
    if (expired(g)) return json(res, { expired: true, ...base });
    if (g.share.requireProfile && !viewer) return json(res, { needProfile: true, ...base });
    if (!authed(req, g, viewer)) return json(res, { locked: true, ...base });
    logAct(req, viewer, g, 'view', null, true);
    return json(res, publicInfo(g, viewer));
  }
  if (expired(g)) return err(res, 410, 'Galleria scaduta');
  if (g.share.requireProfile && !viewer) return err(res, 401, 'Accedi con il tuo profilo');
  if (!authed(req, g, viewer)) return err(res, 401, 'Serve la password');
  const p = pid && g.photos.find(x => x.id === pid);
  if (act === 'cover') { const f = coverFile(g, u.searchParams.get('o') === 'v' ? 'v' : 'h'); return f ? serveFile(req, res, f) : err(res, 404, 'Nessuna copertina'); }
  if ((act === 'thumb' || act === 'view') && p) {
    if (isVid(p)) { const v = vThumb(g, p, act); return v ? serveFile(req, res, vPath(g, p, v)) : err(res, 409, 'In preparazione'); }
    const v = g.share.wm && p.rk === rkey(g) && p.files['w' + act] ? 'w' + act : act;
    if (g.share.wm && v === act) return err(res, 409, 'In preparazione');
    return serveFile(req, res, vPath(g, p, v));
  }
  if (act === 'video' && p && isVid(p)) {
    const v = vStream(g, p); if (!v) return err(res, 409, 'Video in preparazione');
    const r = req.headers.range; if (!r || /^bytes=0-/.test(r)) logAct(req, viewer, g, 'play', p, true);
    return serveFile(req, res, vPath(g, p, v), { 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=600' });
  }
  if (act === 'like' && p && req.method === 'POST') {
    if (!g.share.likes) return err(res, 403, 'Like non attivi');
    const b = await readJson(req).catch(() => ({})), me = viewer ? viewer.id : 'anon';
    p.likedBy = p.likedBy.filter(x => x !== me); if (b.liked) p.likedBy.push(me);
    p.likedAt = p.likedBy.length ? nowIso() : null; logAct(req, viewer, g, b.liked ? 'like' : 'unlike', p); save();
    return json(res, { liked: !!b.liked });
  }
  if (act === 'dl' && p) {
    if (isVid(p) ? !g.share.vDownload : !g.share.download) return err(res, 403, 'Download non attivo');
    const d = dlInfo(g, p); if (!d) return err(res, 409, (isVid(p) ? 'Video' : 'Foto') + ' in preparazione, riprova tra poco');
    logAct(req, viewer, g, 'dl', p);
    return serveFile(req, res, d.file, { 'Content-Disposition': dispo(d.name), 'Cache-Control': 'no-store' });
  }
  if (act === 'zip') {
    if (!g.share.all || !(g.share.download || g.share.vDownload)) return err(res, 403, 'Download non attivo');
    const parts = zipParts(g), n = Math.max(1, +u.searchParams.get('part') || 1);
    if (!parts[n - 1]) return err(res, 404, 'Parte non trovata');
    logAct(req, viewer, g, 'zip');
    return sendZip(res, parts[n - 1], `${slugify(g.title)}${parts.length > 1 ? '_parte' + n : ''}.zip`);
  }
  return err(res, 404, 'Non trovato');
}
const notFound = () => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Galleria</title><body style="font:16px system-ui;display:grid;place-items:center;min-height:90vh;color:#555;text-align:center"><p>Questa galleria non esiste o è stata rimossa.</p>`;

/* password della singola galleria: imposta il cookie */
async function handleLogin(req, res, slug) {
  const g = gBySlug(slug); if (!g) return err(res, 404, 'Galleria non trovata');
  if (tooMany(req)) return err(res, 429, 'Troppi tentativi: riprova tra qualche minuto');
  const b = await readJson(req).catch(() => ({}));
  if (expired(g)) return err(res, 410, 'Galleria scaduta');
  if (String(b.password || '') !== g.share.password) { failed(req); await new Promise(r => setTimeout(r, 600)); return err(res, 401, 'Password non corretta'); }
  send(res, 200, { ok: true }, undefined, { 'Set-Cookie': `g_${g.slug}=${authTok(g)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${isHttps(req) ? '; Secure' : ''}` });
}

/* ---------- API dello Studio (da questo computer, o da remoto con l'account del proprietario) ---------- */
function galleryOut(g) {
  const names = new Map(db.users.map(u => [u.id, u.name]));
  return {
    ...g, renderKey: rkey(g), needsRender: needsRender(g), videoKey: vkey(g),
    photos: g.photos.map(p => ({ ...p, liked: p.likedBy.length > 0, likers: p.likedBy.map(id => id === 'anon' ? 'Senza profilo' : id === 'local' ? 'Studio (anteprima)' : (names.get(id) || 'Profilo eliminato')), vNeeds: isVid(p) ? vNeedsProc(g, p) : undefined, vReady: isVid(p) ? !!vStream(g, p) : undefined, vJob: isVid(p) && vq.cur && vq.cur.pid === p.id ? vq.cur.prog : undefined }))
  };
}
const summary = g => ({ id: g.id, slug: g.slug, title: g.title, client: g.client, date: g.date, count: g.photos.filter(p => !isVid(p)).length, videos: g.photos.filter(isVid).length, liked: g.photos.filter(p => p.likedBy.length).length, expired: expired(g) });
const PATCHABLE = { title: 's', subtitle: 's', date: 's', client: 's', studio: 's', cover: 'o', style: 'o', share: 'o' };
function viewerStats() {
  const st = new Map();
  for (const e of db.activity) {
    const k = e.u || 'anon'; let s = st.get(k); if (!s) st.set(k, s = { views: 0, plays: 0, downloads: 0, zips: 0, likes: 0, last: null, galleries: {} });
    if (e.a === 'view') s.views++; else if (e.a === 'dl') s.downloads++; else if (e.a === 'zip') s.zips++; else if (e.a === 'like') s.likes++; else if (e.a === 'play') s.plays++;
    s.last = e.t; if (e.g) { const gg = s.galleries[e.g] || (s.galleries[e.g] = { views: 0, last: null }); if (e.a === 'view') gg.views++; gg.last = e.t; }
  }
  return st;
}
const actOut = e => { const g = gById(e.g), us = e.u && userById(e.u); return { ...e, gTitle: g ? g.title : (e.g ? 'Galleria eliminata' : ''), uName: us ? us.name : (e.u ? 'Profilo eliminato' : 'Senza profilo'), uEmail: us ? us.email : '' }; };

async function studioApi(req, res, u, ctx) {
  const P = u.pathname, M = req.method;
  if (P === '/api/state') {
    const o = owner();
    return json(res, {
      galleries: db.galleries.map(summary), tunnel: { status: tunnel.status, url: tunnel.url, error: tunnel.error, mode: TUNNEL_MODE, fixed: TUNNEL_MODE === 'tailscale' }, dataDir: DATA, lan: lanIps().map(ip => `http://${ip}:${CLIENT_PORT}`), clientPort: CLIENT_PORT,
      local: ctx.local, owner: o ? { email: o.email, name: o.name } : null, viewers: db.users.filter(x => x.role === 'viewer').length,
      video: { ffmpeg: vq.ff, error: vq.ffErr, queue: vq.list.length + (vq.cur ? 1 : 0) }
    });
  }
  if (P === '/api/owner' && M === 'POST') { // crea o aggiorna l'account del proprietario
    const b = await readJson(req).catch(() => ({})), o = owner();
    const email = String(b.email || '').trim().toLowerCase().slice(0, 160), name = String(b.name || 'Studio').trim().slice(0, 80) || 'Studio', pw = String(b.password || '');
    if (!validEmail(email)) return err(res, 400, 'Email non valida');
    if (o && !ctx.local && !checkPw(o, b.current || '')) return err(res, 403, 'La password attuale non è corretta');
    const other = userByEmail(email); if (other && other !== o) return err(res, 409, 'Questa email è già usata da un profilo visitatore');
    if (!o && pw.length < 8) return err(res, 400, 'La password deve avere almeno 8 caratteri');
    if (pw && pw.length < 8) return err(res, 400, 'La password deve avere almeno 8 caratteri');
    if (!o) db.users.push(mkUser('owner', name, email, pw));
    else { o.email = email; o.name = name; if (pw) { o.salt = crypto.randomBytes(16).toString('hex'); o.hash = hashPw(pw, o.salt); for (const k in db.sessions) if (db.sessions[k].uid === o.id) delete db.sessions[k]; } }
    save(); setupCode();
    const extra = !ctx.local && pw ? { 'Set-Cookie': sessionCookie(req, owner()) } : {};
    return send(res, 200, { ok: true, owner: { email, name } }, undefined, extra);
  }
  if (P === '/api/viewers' && M === 'GET') {
    const st = viewerStats(), out = db.users.filter(x => x.role === 'viewer').map(us => { const s = st.get(us.id) || { views: 0, plays: 0, downloads: 0, zips: 0, likes: 0, galleries: {} }; return { id: us.id, name: us.name, email: us.email, createdAt: us.createdAt, lastSeen: us.lastSeen, blocked: !!us.blocked, from: us.from && gById(us.from) ? gById(us.from).title : '', ...s, galleries: Object.entries(s.galleries).map(([id, v]) => ({ id, title: gById(id) ? gById(id).title : 'Galleria eliminata', ...v })) }; });
    out.sort((a, b) => (b.lastSeen || '').localeCompare(a.lastSeen || ''));
    const an = st.get('anon');
    return json(res, { viewers: out, anon: an ? { views: an.views, downloads: an.downloads, zips: an.zips, likes: an.likes, plays: an.plays, last: an.last } : null });
  }
  if (P === '/api/activity' && M === 'GET') {
    const gid = u.searchParams.get('g'), uid = u.searchParams.get('u'), lim = Math.min(1000, +u.searchParams.get('limit') || 200);
    const out = []; for (let i = db.activity.length - 1; i >= 0 && out.length < lim; i--) { const e = db.activity[i]; if (gid && e.g !== gid) continue; if (uid && (uid === 'anon' ? e.u : e.u !== uid)) continue; out.push(actOut(e)); }
    return json(res, { activity: out });
  }
  let vm = P.match(/^\/api\/viewers\/([a-z0-9]+)$/);
  if (vm) {
    const us = userById(vm[1]); if (!us || us.role !== 'viewer') return err(res, 404, 'Profilo non trovato');
    if (M === 'PATCH') { const b = await readJson(req); if ('blocked' in b) { us.blocked = !!b.blocked; if (us.blocked) for (const k in db.sessions) if (db.sessions[k].uid === us.id) delete db.sessions[k]; } save(); return json(res, { ok: true }); }
    if (M === 'DELETE') { db.users = db.users.filter(x => x !== us); for (const k in db.sessions) if (db.sessions[k].uid === us.id) delete db.sessions[k]; for (const g of db.galleries) for (const p of g.photos) p.likedBy = p.likedBy.filter(x => x !== us.id); save(); return json(res, { ok: true }); }
  }
  if (P === '/api/tunnel/start' && M === 'POST') { startTunnel(); return json(res, { ok: true }); }
  if (P === '/api/tunnel/stop' && M === 'POST') { if (!ctx.local) return err(res, 403, 'Il link si spegne solo dal computer dello studio'); stopTunnel(); return json(res, { ok: true }); }
  if (P === '/api/galleries' && M === 'POST') { const b = await readJson(req); const g = newGallery(String(b.title || '').slice(0, 120)); db.galleries.unshift(g); fs.mkdirSync(gDir(g), { recursive: true }); save(); return json(res, galleryOut(g)); }
  const m = P.match(/^\/api\/galleries\/([a-z0-9]+)(\/.*)?$/);
  if (m) {
    const g = gById(m[1]); if (!g) return err(res, 404, 'Galleria non trovata');
    const rest = m[2] || '';
    if (!rest && M === 'GET') return json(res, galleryOut(g));
    if (!rest && M === 'PATCH') {
      const b = await readJson(req), vBefore = vkey(g);
      if (b.cover && typeof b.cover === 'object') { delete b.cover.file; delete b.cover.fileV; delete b.cover.v; delete b.cover.vV; }
      for (const k in PATCHABLE) if (k in b) {
        if (PATCHABLE[k] === 's') g[k] = String(b[k] ?? '').slice(0, 200);
        else if (b[k] && typeof b[k] === 'object') Object.assign(g[k], b[k]);
      }
      if ('sort' in b && SORTS.includes(b.sort)) g.sort = b.sort;
      if ('sortDir' in b) g.sortDir = b.sortDir === 'desc' ? 'desc' : 'asc';
      if (g.share.expires && !/^\d{4}-\d{2}-\d{2}$/.test(g.share.expires)) g.share.expires = null;
      if (!QUAL[g.share.quality]) g.share.quality = 'high';
      if (!(g.share.vQuality in VQUAL)) g.share.vQuality = '1080';
      save();
      if (vkey(g) !== vBefore) enqueueGallery(g);
      return json(res, galleryOut(g));
    }
    if (!rest && M === 'DELETE') { db.galleries = db.galleries.filter(x => x !== g); vq.list = vq.list.filter(j => j.gid !== g.id); if (vq.cur && vq.cur.gid === g.id) killJob(); save(); fs.rm(gDir(g), { recursive: true, force: true }, () => {}); return json(res, { ok: true }); }
    if (rest === '/videos/retry' && M === 'POST') { for (const p of g.photos) if (isVid(p) && p.vstate !== 'ready') { p.vk = ''; p.vstate = 'queued'; p.verr = null; } enqueueGallery(g); return json(res, { ok: true }); }
    if (rest === '/order' && M === 'POST') {
      const b = await readJson(req), ids = Array.isArray(b.ids) ? b.ids : [], pos = new Map(ids.map((id, i) => [id, i]));
      g.photos.sort((a, c) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(c.id) ? pos.get(c.id) : 1e9));
      if (b.manual) g.sort = 'manual'; save(); return json(res, { ok: true });
    }
    if (rest === '/photos' && M === 'POST') {
      const b = await readJson(req); const ext = String(b.ext || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
      const type = b.type === 'video' || VIDEO_EXT.includes(ext) && b.type !== 'photo' ? 'video' : 'photo';
      const taken = b.taken && !isNaN(Date.parse(b.taken)) ? new Date(b.taken).toISOString() : nowIso();
      const p = { id: rid(10), type, name: String(b.name || (type === 'video' ? 'video' : 'foto')).slice(0, 180), ext, w: +b.w || 0, h: +b.h || 0, dur: +b.dur || 0, taken, takenSrc: b.takenSrc === 'exif' ? 'exif' : 'file', added: nowIso(), likedBy: [], rk: '', files: {} };
      g.photos.push(p);
      if (type === 'photo') { if (!g.cover.photoId && (!p.h || p.w >= p.h)) g.cover.photoId = p.id; if (!g.cover.photoIdV && p.h > p.w) g.cover.photoIdV = p.id; }
      fs.mkdirSync(gDir(g), { recursive: true }); save(); return json(res, p);
    }
    if (rest === '/cover' && M === 'PUT') {
      const o = u.searchParams.get('o') === 'v' ? 'v' : 'h', fk = o === 'v' ? 'fileV' : 'file', [off, total] = upArgs(u);
      const ext = (u.searchParams.get('ext') || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
      fs.mkdirSync(gDir(g), { recursive: true });
      const target = path.join(gDir(g), `copertina_${o}_up.${ext}`);
      const r = await receive(req, target, off, total); if (r.partial) return json(res, r);
      if (g.cover[fk]) fs.rm(path.join(gDir(g), g.cover[fk]), { force: true }, () => {});
      const name = `copertina_${o}_${rid(4)}.${ext}`; fs.renameSync(target, path.join(gDir(g), name));
      g.cover[fk] = name; g.cover.useFile = true; g.cover[o === 'v' ? 'vV' : 'v'] = Date.now(); save(); return json(res, g.cover);
    }
    if (rest === '/cover' && M === 'DELETE') {
      const o = u.searchParams.get('o') === 'v' ? 'v' : 'h', fk = o === 'v' ? 'fileV' : 'file';
      if (g.cover[fk]) fs.rm(path.join(gDir(g), g.cover[fk]), { force: true }, () => {});
      g.cover[fk] = null; g.cover[o === 'v' ? 'vV' : 'v'] = Date.now(); save(); return json(res, g.cover);
    }
    if (rest === '/cover' && M === 'GET') {
      const o = u.searchParams.get('o') === 'v' ? 'fileV' : 'file';
      return g.cover[o] ? serveFile(req, res, path.join(gDir(g), g.cover[o])) : err(res, 404, 'Nessun file');
    }
    if (rest === '/wmpng' && M === 'PUT') { // immagine della filigrana preparata dal browser, usata per i video
      const text = String(u.searchParams.get('text') || '');
      fs.mkdirSync(gDir(g), { recursive: true });
      await receive(req, path.join(gDir(g), 'filigrana.png'));
      g.wmPng = { text, at: Date.now() }; save(); enqueueGallery(g); return json(res, { ok: true });
    }
    const pm = rest.match(/^\/photos\/([a-z0-9]+)(?:\/([a-z]+))?$/);
    if (pm) {
      const p = g.photos.find(x => x.id === pm[1]); if (!p) return err(res, 404, 'Foto non trovata');
      const v = pm[2];
      if (!v && M === 'DELETE') {
        g.photos = g.photos.filter(x => x !== p);
        if (g.cover.photoId === p.id) g.cover.photoId = g.photos.find(x => !isVid(x))?.id || null;
        if (g.cover.photoIdV === p.id) g.cover.photoIdV = null;
        vq.list = vq.list.filter(j => j.pid !== p.id); if (vq.cur && vq.cur.pid === p.id) killJob();
        save(); for (const vv of ALLFILES) fs.rm(vPath(g, p, vv), { force: true }, () => {}); return json(res, { ok: true });
      }
      if (v === 'rendered' && M === 'POST') { const b = await readJson(req); p.rk = String(b.rk || ''); save(); return json(res, { ok: true }); }
      if (VARIANTS.includes(v) && M === 'PUT') {
        const [off, total] = upArgs(u);
        const meta = await receive(req, vPath(g, p, v), off, total); if (meta.partial) return json(res, meta);
        p.files[v] = meta; if (v === 'orig' && isVid(p)) { p.vk = ''; enqueue(g, p); } save(); return json(res, meta);
      }
      if ((VARIANTS.includes(v) || v === 'out') && (M === 'GET' || M === 'HEAD')) return serveFile(req, res, vPath(g, p, v));
    }
  }
  return err(res, 404, 'Non trovato');
}

/* ---------- server clienti (porta 4001, raggiungibile da fuori) ---------- */
const sameOrigin = req => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch (e) { return false; } };
const clientServer = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), P = u.pathname;
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return err(res, 403, 'Richiesta non consentita');
    const ctx = { local: false, user: sessionUser(req) };
    if (P.startsWith('/auth/')) { if ((await authRoutes(req, res, u, ctx)) !== false) return; return err(res, 404, 'Non trovato'); }
    // lo Studio da remoto: solo con l'account del proprietario
    if (P === '/studio' || P === '/studio/') return page(res, ctx.user && ctx.user.role === 'owner' ? 'studio.html' : 'accedi.html');
    if (P.startsWith('/api/')) {
      if (!ctx.user || ctx.user.role !== 'owner') return err(res, 401, 'Accedi con l\'account dello studio');
      return studioApi(req, res, u, ctx);
    }
    if (P === '/' || P === '/favicon.ico') return send(res, 404, notFound(), 'text/html; charset=utf-8');
    if ((await clientRoutes(req, res, u, ctx)) === false) send(res, 404, notFound(), 'text/html; charset=utf-8');
  } catch (e) { console.error(e); if (!res.headersSent) err(res, e.code === 409 ? 409 : 500, e.code === 409 ? e.message : 'Errore interno'); }
});
clientServer.requestTimeout = 0; clientServer.headersTimeout = 60000;

/* ---------- server studio (porta 4000, solo da questo computer) ---------- */
const studioServer = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), P = u.pathname;
    // difesa: lo studio risponde solo a richieste locali, mai a quelle arrivate dal link pubblico
    const host = (req.headers.host || '').split(':')[0];
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host) || req.headers['cf-connecting-ip']) return err(res, 403, 'Solo da questo computer');
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return err(res, 403, 'Richiesta non consentita');
    const su = sessionUser(req), ctx = { local: true, user: su && su.role === 'owner' ? su : (su || LOCAL_OWNER) };
    if (P === '/' || P === '/studio') return page(res, 'studio.html');
    if (P.startsWith('/auth/')) { if ((await authRoutes(req, res, u, ctx)) !== false) return; }
    if (P.startsWith('/g/') || P.startsWith('/c/') || P.startsWith('/static/')) { if ((await clientRoutes(req, res, u, ctx)) !== false) return; }
    if (P.startsWith('/api/')) return studioApi(req, res, u, { local: true, user: LOCAL_OWNER });
    err(res, 404, 'Non trovato');
  } catch (e) { console.error(e); if (!res.headersSent) err(res, e.code === 409 ? 409 : 500, e.code === 409 ? e.message : 'Errore interno'); }
});
studioServer.requestTimeout = 0; studioServer.headersTimeout = 60000;

function lanIps() { const out = []; for (const l of Object.values(os.networkInterfaces())) for (const a of l || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address); return out; }

/* ---------- download di strumenti esterni ---------- */
function onPath(cmd) { try { execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' }); return true; } catch (e) { return false; } }
function download(url, dest, hops = 0) {
  return new Promise((ok, ko) => {
    https.get(url, { headers: { 'User-Agent': 'galleria-clienti' } }, r => {
      if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && hops < 8) { r.resume(); return download(new URL(r.headers.location, url).href, dest, hops + 1).then(ok, ko); }
      if (r.statusCode !== 200) { r.resume(); return ko(new Error('HTTP ' + r.statusCode)); }
      const out = fs.createWriteStream(dest); r.pipe(out); out.on('finish', () => out.close(ok)); out.on('error', ko);
    }).on('error', ko);
  });
}
function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) { const r = findFile(f, name); if (r) return r; } else if (e.name === name) return f; }
  return null;
}

/* ---------- elaborazione video con FFmpeg (scaricato da solo al primo video) ---------- */
const vq = { list: [], cur: null, proc: null, ff: 'unknown', ffErr: null, bin: null };
function ffTarget() {
  const a = process.arch === 'arm64' ? 'arm64' : 'amd64';
  if (process.platform === 'win32') return { url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', arc: 'zip', exe: 'ffmpeg.exe' };
  if (process.platform === 'darwin') return { url: `https://ffmpeg.martin-riedl.de/redirect/latest/macos/${a}/release/ffmpeg.zip`, arc: 'zip', exe: 'ffmpeg' };
  return { url: `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux${a === 'arm64' ? 'arm64' : '64'}-gpl.tar.xz`, arc: 'txz', exe: 'ffmpeg' };
}
let ffPromise = null;
function ffmpegBin() {
  if (vq.bin) return Promise.resolve(vq.bin);
  if (!ffPromise) ffPromise = (async () => {
    const t = ffTarget(), exe = path.join(BIN, t.exe);
    if (fs.existsSync(exe)) return exe;
    if (onPath('ffmpeg')) return 'ffmpeg';
    vq.ff = 'downloading'; console.log('\n  Primo video: scarico FFmpeg per elaborare i video (una volta sola, circa 100 MB)…\n');
    const tmpDir = path.join(BIN, 'ffmpeg_tmp'), arc = path.join(BIN, 'ffmpeg_download.' + (t.arc === 'zip' ? 'zip' : 'tar.xz'));
    fs.rmSync(tmpDir, { recursive: true, force: true }); fs.mkdirSync(tmpDir, { recursive: true });
    await download(t.url, arc);
    if (t.arc === 'zip') { if (process.platform === 'darwin') execFileSync('ditto', ['-x', '-k', arc, tmpDir]); else execFileSync('tar', ['-xf', arc, '-C', tmpDir]); }
    else execFileSync('tar', ['-xJf', arc, '-C', tmpDir]);
    const found = findFile(tmpDir, t.exe); if (!found) throw new Error('FFmpeg non trovato nell\'archivio');
    fs.renameSync(found, exe); fs.chmodSync(exe, 0o755);
    fs.rmSync(tmpDir, { recursive: true, force: true }); fs.rmSync(arc, { force: true });
    return exe;
  })().then(b => { vq.bin = b; vq.ff = 'ready'; vq.ffErr = null; return b; }, e => { ffPromise = null; vq.ff = 'error'; vq.ffErr = 'Non riesco a preparare FFmpeg (' + e.message + '). Vedi LEGGIMI.txt.'; throw e; });
  return ffPromise;
}
function runFF(bin, args, onLine) {
  return new Promise((ok, ko) => {
    const pr = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] }); vq.proc = pr; let tail = '';
    pr.stderr.on('data', d => { const s = String(d); tail = (tail + s).slice(-4000); if (onLine) onLine(s); });
    pr.on('error', e => { vq.proc = null; ko(e); });
    pr.on('close', code => { vq.proc = null; code === 0 ? ok(tail) : ko(Object.assign(new Error('FFmpeg: ' + (tail.trim().split('\n').pop() || 'errore ' + code)), { tail })); });
  });
}
async function probe(bin, file) {
  const out = await new Promise(ok => { const pr = spawn(bin, ['-hide_banner', '-nostdin', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'] }); let s = ''; pr.stderr.on('data', d => s += d); pr.on('close', () => ok(s)); pr.on('error', () => ok(s)); });
  const r = {}, d = out.match(/Duration:\s*(\d+):(\d+):([\d.]+)/); if (d) r.dur = +d[1] * 3600 + +d[2] * 60 + +d[3];
  const v = out.match(/Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})[\s,]/); if (v) { r.w = +v[1]; r.h = +v[2]; }
  const rot = out.match(/rotation of (-?[\d.]+) degrees/) || out.match(/rotate\s*:\s*(-?\d+)/); if (rot && Math.abs(Math.round(+rot[1])) % 180 === 90) [r.w, r.h] = [r.h, r.w];
  const c = out.match(/creation_time\s*:\s*(\S+)/); if (c && !isNaN(Date.parse(c[1])) && !/^1970|^1904/.test(c[1])) r.created = new Date(c[1]).toISOString();
  r.audio = /Audio:/.test(out);
  return r;
}
const even = n => Math.max(2, Math.round(n / 2) * 2);
function pngWidth(file) { try { const b = Buffer.alloc(24), fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 24, 0); fs.closeSync(fd); return b.readUInt32BE(16); } catch (e) { return 0; } }
const WM_FONT = 200; // dimensione del testo nella filigrana PNG preparata dallo Studio
function enqueue(g, p) { if (!isVid(p) || !p.files.orig || vDone(g, p)) return; if (!vq.list.some(j => j.pid === p.id)) vq.list.push({ gid: g.id, pid: p.id }); setImmediate(runQueue); }
function enqueueGallery(g) { for (const p of g.photos) enqueue(g, p); if (vq.cur && vq.cur.gid === g.id && vq.cur.key !== vkey(g)) killJob(); }
function killJob() { if (!vq.cur) return; vq.cur.aborted = true; if (vq.proc) vq.proc.kill(); }
async function runQueue() {
  if (vq.cur) return; const j = vq.list.shift(); if (!j) return;
  const g = gById(j.gid), p = g && g.photos.find(x => x.id === j.pid);
  if (!p || !p.files.orig || vDone(g, p)) return runQueue();
  vq.cur = { ...j, key: vkey(g), prog: 0 };
  try { await processVideo(g, p, vq.cur); }
  catch (e) { if (vq.cur.aborted || !gById(j.gid) || !g.photos.includes(p)) {} else { p.vstate = 'error'; p.verr = e.message.slice(0, 300); console.warn('Video', p.name, e.message); } }
  const key = vq.cur.key; vq.cur = null; save();
  if (gById(j.gid) && g.photos.includes(p) && vkey(g) !== key && p.vstate !== 'error') enqueue(g, p);
  setImmediate(runQueue);
}
async function processVideo(g, p, job) {
  p.vstate = 'queued'; p.verr = null;
  let bin; try { bin = await ffmpegBin(); } catch (e) { p.vstate = 'noffmpeg'; p.verr = vq.ffErr; return; }
  const key = job.key, wm = g.share.vWm, src = vPath(g, p, 'orig'), wmFile = path.join(gDir(g), 'filigrana.png');
  if (wm && (!g.wmPng || g.wmPng.text !== g.share.wmText || !fs.existsSync(wmFile))) { p.vstate = 'waitwm'; return; } // lo Studio la carica e riaccoda
  p.vstate = 'processing';
  const info = await probe(bin, src);
  if (info.w && info.h) { p.w = info.w; p.h = info.h; }
  if (info.dur) p.dur = Math.round(info.dur * 10) / 10;
  if (info.created && p.takenSrc !== 'exif') p.taken = info.created;
  if (!p.w || !p.h) throw new Error('Formato video non leggibile');
  const W = p.w, H = p.h, pw0 = wm ? pngWidth(wmFile) : 0;
  const filt = (w, h) => `[0:v]scale=${w}:${h}:flags=lanczos,setsar=1[b]` + (wm && pw0 ? `;[1:v]scale=${even(Math.min(w * .95, pw0 * (Math.max(w, h) / 28) / WM_FONT))}:-1[m];[b][m]overlay=(W-w)/2:(H-h)/2[o]` : ';[b]null[o]');
  const abort = () => { if (vkey(g) !== key || !g.photos.includes(p)) { job.aborted = true; if (vq.proc) vq.proc.kill(); return true; } };
  const t = Math.min(1, (p.dur || 2) / 3).toFixed(2);
  const shots = [['thumb', 640, false], ['view', 2048, false]]; if (wm) shots.push(['wthumb', 640, true], ['wview', 2048, true]);
  for (const [v, max, w] of shots) {
    const k = Math.min(1, max / Math.max(W, H)), ow = even(W * k), oh = even(H * k), out = vPath(g, p, v), tmp = out + '.tmp.jpg';
    const f = w ? filt(ow, oh) : `[0:v]scale=${ow}:${oh}:flags=lanczos,setsar=1[o]`;
    await runFF(bin, ['-y', '-hide_banner', '-nostdin', '-ss', t, '-i', src, ...(w ? ['-i', wmFile] : []), '-frames:v', '1', '-filter_complex', f, '-map', '[o]', '-q:v', '3', tmp]);
    fs.renameSync(tmp, out); p.files[v] = await fileMeta(out);
    if (abort()) return;
  }
  if (vNeedsProc(g, p)) {
    const Q = VQUAL[g.share.vQuality], k = Q ? Math.min(1, Q / Math.min(W, H)) : 1, ow = even(W * k), oh = even(H * k);
    const out = vPath(g, p, 'out'), tmp = out + '.tmp.mp4';
    const args = ['-y', '-hide_banner', '-nostdin', '-i', src, ...(wm ? ['-i', wmFile] : []), '-filter_complex', filt(ow, oh), '-map', '[o]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', Q ? '21' : '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp];
    await runFF(bin, args, s => { const m = s.match(/time=(\d+):(\d+):([\d.]+)/); if (m && p.dur) job.prog = Math.min(99, Math.round((+m[1] * 3600 + +m[2] * 60 + +m[3]) / p.dur * 100)); abort(); });
    if (abort()) { fs.rm(tmp, { force: true }, () => {}); return; }
    fs.renameSync(tmp, out); p.files.out = await fileMeta(out);
  } else if (p.files.out) { fs.rm(vPath(g, p, 'out'), { force: true }, () => {}); delete p.files.out; }
  if (!wm) { for (const v of ['wthumb', 'wview']) if (p.files[v]) { fs.rm(vPath(g, p, v), { force: true }, () => {}); delete p.files[v]; } }
  if (abort()) return;
  p.vk = key; p.vstate = 'ready'; p.verr = null;
}

/* ---------- link pubblico con Cloudflare Tunnel (gratuito, senza account) ---------- */
const tunnel = { status: 'off', url: null, error: null, proc: null };
function cfTarget() {
  const a = process.arch === 'arm64' ? 'arm64' : 'amd64';
  if (process.platform === 'darwin') return { file: `cloudflared-darwin-${a}.tgz`, tgz: true, exe: 'cloudflared' };
  if (process.platform === 'win32') return { file: 'cloudflared-windows-amd64.exe', exe: 'cloudflared.exe' };
  return { file: `cloudflared-linux-${a}`, exe: 'cloudflared' };
}
async function cloudflaredBin() {
  if (onPath('cloudflared')) return 'cloudflared';
  const t = cfTarget(), exe = path.join(BIN, t.exe);
  if (fs.existsSync(exe)) return exe;
  tunnel.status = 'downloading';
  const url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/' + t.file;
  const tmp = path.join(BIN, t.file + '.part');
  await download(url, tmp);
  if (t.tgz) { execFileSync('tar', ['-xzf', tmp, '-C', BIN]); fs.rmSync(tmp, { force: true }); }
  else fs.renameSync(tmp, exe);
  fs.chmodSync(exe, 0o755);
  return exe;
}
/* Tailscale Funnel: indirizzo fisso e gratuito, tipo https://nome-computer.nome-rete.ts.net */
function tailscaleBin() {
  for (const c of ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']) if (fs.existsSync(c)) return c;
  return onPath('tailscale') ? 'tailscale' : null;
}
function tsRun(bin, args, ms = 20000) {
  return new Promise(ok => {
    const pr = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '';
    pr.stdout.on('data', d => out += d); pr.stderr.on('data', d => out += d);
    const t = setTimeout(() => { pr.kill(); ok({ code: -1, out }); }, ms);
    pr.on('close', code => { clearTimeout(t); ok({ code, out }); }); pr.on('error', e => { clearTimeout(t); ok({ code: -2, out: e.message }); });
  });
}
async function startTailscale() {
  tunnel.status = 'starting'; tunnel.error = null; tunnel.url = null;
  const bin = tailscaleBin();
  if (!bin) { tunnel.status = 'error'; tunnel.error = 'Tailscale non è installato su questo computer: installalo da tailscale.com/download e accedi (vedi LEGGIMI).'; return; }
  const st = await tsRun(bin, ['status', '--json']); let dns = '';
  try { const j = JSON.parse(st.out); dns = String(j.Self && j.Self.DNSName || '').replace(/\.$/, ''); if (j.BackendState && j.BackendState !== 'Running') throw new Error(j.BackendState); } catch (e) { tunnel.status = 'error'; tunnel.error = 'Tailscale non è collegato: apri Tailscale su questo computer ed effettua l\'accesso.'; return; }
  const r = await tsRun(bin, ['funnel', '--bg', String(CLIENT_PORT)]);
  if (r.code !== 0) {
    const link = (r.out.match(/https:\/\/login\.tailscale\.com\/\S+/) || [])[0];
    tunnel.status = 'error'; tunnel.error = link ? 'Funnel non è ancora abilitato sul tuo account Tailscale: aprilo una volta da qui → ' + link : 'Non riesco ad attivare Tailscale Funnel: ' + (r.out.trim().split('\n').pop() || 'errore');
    return;
  }
  tunnel.url = 'https://' + dns; tunnel.status = 'on';
  console.log('\n  Indirizzo fisso: ' + tunnel.url + '\n  Studio da altri dispositivi: ' + tunnel.url + '/studio\n');
}
async function startTunnel() {
  if (TUNNEL_MODE === 'spento') return;
  if (TUNNEL_MODE === 'tailscale') { if (tunnel.status !== 'starting') await startTailscale(); return; }
  if (tunnel.proc || tunnel.status === 'downloading' || tunnel.status === 'starting') return;
  tunnel.error = null; tunnel.url = null;
  try {
    const bin = await cloudflaredBin();
    tunnel.status = 'starting';
    const pr = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${CLIENT_PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    tunnel.proc = pr;
    const onOut = d => { const mm = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/); if (mm && !tunnel.url) { tunnel.url = mm[0]; tunnel.status = 'on'; console.log('\n  Link pubblico pronto: ' + tunnel.url + '\n  Studio da altri dispositivi: ' + tunnel.url + '/studio\n'); } };
    pr.stdout.on('data', onOut); pr.stderr.on('data', onOut);
    pr.on('exit', code => { tunnel.proc = null; tunnel.url = null; if (tunnel.status !== 'off') { tunnel.status = 'error'; tunnel.error = 'Il collegamento pubblico si è chiuso (codice ' + code + '). Premi «Riattiva».'; } });
    pr.on('error', e => { tunnel.proc = null; tunnel.status = 'error'; tunnel.error = e.message; });
    setTimeout(() => { if (tunnel.status === 'starting') { tunnel.error = 'Il link pubblico tarda ad arrivare: controlla la connessione.'; } }, 30000);
  } catch (e) {
    tunnel.status = 'error'; tunnel.error = 'Non riesco a preparare il link pubblico (' + e.message + '). La galleria funziona comunque in rete locale.';
  }
}
function stopTunnel() {
  if (TUNNEL_MODE === 'tailscale') { tunnel.status = 'off'; tunnel.url = null; tunnel.error = null; const b = tailscaleBin(); if (b) tsRun(b, ['funnel', 'reset']); return; }
  tunnel.status = 'off'; tunnel.url = null; tunnel.error = null; if (tunnel.proc) tunnel.proc.kill(); tunnel.proc = null; }

/* ---------- avvio ---------- */
function openBrowser(url) {
  try {
    if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch (e) {}
}
studioServer.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `\n  La porta ${STUDIO_PORT} è già occupata: la Galleria è forse già aperta in un'altra finestra.\n  Apri http://localhost:${STUDIO_PORT}\n` : e); openBrowser(`http://localhost:${STUDIO_PORT}`); process.exit(1); });
clientServer.on('error', e => { console.error(e); process.exit(1); });
studioServer.listen(STUDIO_PORT, '127.0.0.1', () => {
  clientServer.listen(CLIENT_PORT, '0.0.0.0', () => {
    console.log(`\n  Galleria Clienti è accesa.\n\n  Studio:  http://localhost:${STUDIO_PORT}\n  Rete di casa: ${lanIps().map(ip => `http://${ip}:${CLIENT_PORT}`).join('  ') || '-'}\n  Studio dalla rete di casa: ${lanIps().map(ip => `http://${ip}:${CLIENT_PORT}/studio`).join('  ') || '-'}\n\n  Lascia aperta questa finestra: chiudendola la galleria si spegne.\n`);
    if (!process.env.NO_BROWSER) openBrowser(`http://localhost:${STUDIO_PORT}`);
    if (!process.env.NO_TUNNEL) startTunnel();
    if (TUNNEL_MODE === 'tailscale' && !process.env.NO_TUNNEL) setInterval(() => { if (tunnel.status === 'error') startTailscale(); }, 5 * 60000); // riprova da solo
    const sc = setupCode(); if (sc) console.log(`  Codice per creare l'account dello studio da un altro dispositivo: ${sc}\n  (lo trovi anche nel file CODICE-PRIMO-ACCESSO.txt nella cartella dei dati)\n`);
    console.log('  Cartella dei dati: ' + DATA + '\n');
    for (const g of db.galleries) enqueueGallery(g); // riprende i video lasciati a metà
  });
});
const bye = () => { if (TUNNEL_MODE !== 'tailscale') stopTunnel(); if (vq.proc) vq.proc.kill(); if (saveT) save(); process.exit(0); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
