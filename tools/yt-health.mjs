// Piped / Invidious sunucularını günlük sağlık kontrolünden geçirip ytconfig.json üretir.
// Yalnızca VERİ üretir (https adres listesi); koda dokunmaz.
import fs from 'node:fs';

const OUT = process.argv[2] || 'ytconfig.json';
const TEST_ID = 'jNQXAC9IOUw';
const MAX_KEEP = 15;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) TVHKTV-health/1.0';
const HOST_RE = /^https:\/\/[a-z0-9.-]+(:\d{2,5})?$/i;

const norm = u => String(u || '').trim().replace(/\/+$/, '');
const valid = u => HOST_RE.test(u) && u.length < 80;

async function tfetch(url, ms, opt = {}) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { ...opt, signal: c.signal, headers: { 'user-agent': UA, ...(opt.headers || {}) } }); }
  finally { clearTimeout(t); }
}
async function getJson(url, ms = 12000) { const r = await tfetch(url, ms); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }

async function seeds() {
  const piped = new Set(), inv = new Set();
  try { // depodaki yerleşik listeler
    const html = fs.readFileSync('index.html', 'utf8');
    const grab = name => { const m = html.match(new RegExp('let ' + name + " = \\[([^\\]]*)\\]")); return m ? [...m[1].matchAll(/'([^']+)'/g)].map(x => norm(x[1])) : []; };
    grab('PIPED').forEach(u => piped.add(u)); grab('INVID').forEach(u => inv.add(u));
  } catch (e) { console.log('index.html okunamadı:', e.message); }
  try { (await getJson('https://piped-instances.kavin.rocks/')).forEach(i => i && i.api_url && piped.add(norm(i.api_url))); } catch (e) { console.log('Piped kayıt defteri alınamadı:', e.message); }
  try { (await getJson('https://api.invidious.io/instances.json?sort_by=type,health')).forEach(i => { const o = i && i[1]; if (o && o.api && o.type === 'https' && o.uri) inv.add(norm(o.uri)); }); } catch (e) { console.log('Invidious kayıt defteri alınamadı:', e.message); }
  return { piped: [...piped].filter(valid), inv: [...inv].filter(valid) };
}

async function streamOk(url) {
  try { const r = await tfetch(url, 9000, { headers: { range: 'bytes=0-1' } }); try { r.body && r.body.cancel(); } catch (e) {} return r.status === 200 || r.status === 206; } catch (e) { return false; }
}
async function checkPiped(api) {
  const t0 = Date.now();
  try {
    const j = await getJson(api + '/streams/' + TEST_ID, 12000);
    if (!j || j.error) return null;
    const vs = (j.videoStreams || []).filter(s => s && s.url && !s.videoOnly), as = (j.audioStreams || [])[0];
    const probe = j.hls || (vs[0] && vs[0].url) || (as && as.url);
    if (!probe) return null;
    const ms = Date.now() - t0, sok = await streamOk(probe);
    return { host: api, ms, sok };
  } catch (e) { return null; }
}
async function checkInv(host) {
  const t0 = Date.now();
  try {
    const j = await getJson(host + '/api/v1/videos/' + TEST_ID + '?fields=title,hlsUrl,formatStreams,adaptiveFormats', 12000);
    if (!j || j.error) return null;
    const fs0 = (j.formatStreams || [])[0], probe = (fs0 && fs0.url) || j.hlsUrl || ((j.adaptiveFormats || [])[0] || {}).url;
    if (!probe) return null;
    const ms = Date.now() - t0, sok = await streamOk(probe.startsWith('http') ? probe : host + probe);
    return { host, ms, sok };
  } catch (e) { return null; }
}
async function pool(items, fn, n = 8) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const x = items[i++]; const r = await fn(x); if (r) out.push(r); } }));
  return out;
}
const rank = arr => arr.sort((a, b) => (b.sok - a.sok) || (a.ms - b.ms));

const s = await seeds();
console.log(`Aday: Piped ${s.piped.length}, Invidious ${s.inv.length}`);
const p = rank(await pool(s.piped, checkPiped)), v = rank(await pool(s.inv, checkInv));
console.log(`Çalışan: Piped ${p.length} (akış ok ${p.filter(x => x.sok).length}), Invidious ${v.length} (akış ok ${v.filter(x => x.sok).length})`);
if (!p.length && !v.length) { console.log('::warning::Actions sunucularından hiçbir yöntem yanıt vermedi (veri merkezi IP engeli olabilir) — ytconfig.json güncellenmedi, önceki hali korunur.'); process.exit(0); }
const cfg = {
  v: 1, updated: new Date().toISOString(),
  note: 'Actions veri merkezinden ölçüldü; uygulama kendi sağlık kontrolünü de yapar.',
  piped: p.slice(0, MAX_KEEP).map(x => x.host), inv: v.slice(0, MAX_KEEP).map(x => x.host),
  stats: { pipedOk: p.length, invOk: v.length }
};
fs.writeFileSync(OUT, JSON.stringify(cfg, null, 1) + '\n');
console.log('Yazıldı:', OUT);
