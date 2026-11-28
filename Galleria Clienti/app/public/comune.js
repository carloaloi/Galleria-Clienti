// Funzioni comuni a Studio e vista cliente
window.G = (() => {
  const FONTS = [['Italiana', 'Italiana, Georgia, serif'], ['Playfair Display', '"Playfair Display", Georgia, serif'], ['Playfair corsivo', 'italic "Playfair Display", Georgia, serif'], ['Cormorant', '"Cormorant Garamond", Georgia, serif'], ['Bodoni', '"Bodoni Moda", Georgia, serif'], ['Great Vibes (calligrafico)', '"Great Vibes", cursive'], ['Montserrat', 'Montserrat, sans-serif'], ['Jost', 'Jost, system-ui, sans-serif']];
  const QUAL = [
    { id: 'orig', name: 'Originale', desc: 'File così come caricato, piena risoluzione', max: 0 },
    { id: 'high', name: 'Alta — stampa', desc: 'Lato lungo 3000 px, JPEG 92%', max: 3000, q: .92 },
    { id: 'web', name: 'Web', desc: 'Lato lungo 2048 px, JPEG 85%', max: 2048, q: .85 },
    { id: 'social', name: 'Social', desc: 'Lato lungo 1080 px, JPEG 82%', max: 1080, q: .82 }
  ];
  const VQUAL = [
    { id: 'orig', name: 'Originale', desc: 'Video così come caricato (i formati non web vengono convertiti in MP4)', max: 0 },
    { id: '1080', name: 'Full HD — 1080p', desc: 'Ottima su TV e computer', max: 1080 },
    { id: '720', name: 'HD — 720p', desc: 'Più leggera, ideale per telefoni', max: 720 },
    { id: '480', name: 'Leggera — 480p', desc: 'Per connessioni lente e social', max: 480 }
  ];
  const SORTS = [['created', 'Data di scatto'], ['name', 'Nome del file'], ['manual', 'Manuale (trascina)']];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fam = i => (FONTS[i] || FONTS[0])[1].replace('italic ', '');
  const isItalic = i => (FONTS[i] || FONTS[0])[1].startsWith('italic ');
  function fmtDate(d) { if (!d) return ''; try { return new Date(d + 'T12:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }); } catch (e) { return d; } }
  function applyStyle(style) {
    if (!style) return; const r = document.documentElement.style;
    r.setProperty('--headF', fam(+style.headFont)); r.setProperty('--bodyF', fam(+style.bodyFont));
  }
  // img: url, oppure { h: url orizzontale, v: url verticale } → i dispositivi in verticale usano la copertina verticale
  function imgTag(img) {
    if (!img) return '';
    if (typeof img === 'string') return `<img src="${esc(img)}" alt="">`;
    if (!img.v || img.v === img.h) return img.h ? `<img src="${esc(img.h)}" alt="">` : '';
    return `<picture><source media="(orientation: portrait)" srcset="${esc(img.v)}"><img src="${esc(img.h || img.v)}" alt=""></picture>`;
  }
  // c: impostazioni copertina; t: {title,subtitle,date,studio}; img: vedi imgTag
  function coverHTML(c, t, img) {
    if (c.useFile) return imgTag(img);
    const dim = (+c.dim || 0) / 100, k = (+c.size || 100) / 100, pos = ['basso', 'centro', 'alto'].includes(c.pos) ? c.pos : 'basso', al = c.align === 'left' ? 'left' : 'center';
    return imgTag(img) +
      `<div class="veil" style="background:linear-gradient(to ${pos === 'alto' ? 'bottom' : 'top'},rgba(0,0,0,${dim}),rgba(0,0,0,${dim * .25}) 65%)"></div>` +
      `<div class="ctxt pos-${pos} al-${al}" style="font-family:${esc(fam(+c.font))};font-style:${isItalic(+c.font) ? 'italic' : 'normal'}">` +
      `<p class="t" style="font-size:${k}em">${esc(t.title || 'Titolo galleria')}</p>` +
      (t.subtitle ? `<span class="s" style="font-size:${.32 * k}em">${esc(t.subtitle)}</span>` : '') +
      (c.showDate && t.date ? `<span class="d" style="font-size:${.22 * k}em">${esc(fmtDate(t.date))}</span>` : '') +
      (c.showSig && t.studio ? `<span class="sig" style="font-size:${.2 * k}em">${esc(t.studio)}</span>` : '') + `</div>`;
  }
  let tt;
  function toast(m, ms = 2600) { let t = document.getElementById('toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); } t.textContent = m; t.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('show'), ms); }
  async function api(url, opt = {}) {
    const r = await fetch(url, { ...opt, headers: { ...(opt.body && !(opt.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...(opt.headers || {}) } });
    let d = null; try { d = await r.json(); } catch (e) {}
    if (!r.ok) throw Object.assign(new Error((d && d.error) || ('Errore ' + r.status)), { status: r.status });
    return d;
  }
  // ordine degli scatti, uguale a quello del server
  const coll = new Intl.Collator('it', { numeric: true, sensitivity: 'base' });
  function sortItems(list, sort, dir) {
    const l = [...list]; if (sort === 'manual') return l;
    if (sort === 'name') l.sort((a, b) => coll.compare(a.name, b.name));
    else l.sort((a, b) => (a.taken || a.added || '').localeCompare(b.taken || b.added || '') || coll.compare(a.name, b.name));
    return dir === 'desc' ? l.reverse() : l;
  }
  const fmtDur = s => { s = Math.round(+s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
  // caricamento a pezzi da 32 MB: funziona anche dal link pubblico (limite Cloudflare 100 MB per richiesta)
  async function upload(url, blob, onp) {
    const CH = 32 * 1024 * 1024, total = blob.size, sep = url.includes('?') ? '&' : '?'; let off = 0, r;
    do {
      const part = blob.slice(off, off + CH);
      for (let k = 0; ; k++) {
        try { r = await api(`${url}${sep}off=${off}&total=${total}`, { method: 'PUT', body: part, headers: { 'Content-Type': 'application/octet-stream' } }); break; }
        catch (e) { if (k >= 2 || e.status === 409 || e.status === 401) throw e; await new Promise(z => setTimeout(z, 1500 * (k + 1))); }
      }
      off += part.size; if (onp) onp(total ? off / total : 1);
    } while (off < total);
    return r;
  }
  return { FONTS, QUAL, VQUAL, SORTS, esc, fam, fmtDate, fmtDur, applyStyle, coverHTML, toast, api, sortItems, upload };
})();
