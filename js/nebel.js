// Hochnebel: Schätzung der Nebelobergrenze aus den 10-Minuten-Messungen von MeteoSchweiz
// (SwissMetNet, Open Data, STAC-Sammlung ch.meteoschweiz.ogd-smn) und Darstellung des
// Geländes unter dieser Höhe als Nebelmeer.
// Annahmen (offengelegt auf der Seite und in info.html):
//  - Station «mit Sonne»: in der letzten Stunde (6 Werte) mind. 20 min Sonnenschein.
//  - Station «ohne Sonne»: 0 min Sonnenschein in der letzten Stunde, obwohl die Sonne
//    dort mind. 5° hoch steht (nur Geländehorizont nicht berücksichtigt).
//  - Nur Stationen der Alpennordseite (Polygon unten, grob von Hand gezogen).
import { sunPosition } from './sun.js?v=202612071151';
import { prefetchBox, heightAt } from './terrain.js?v=202612071151';
import { mapMessage } from './ui.js?v=202612071151';

const $ = (id) => document.getElementById(id);
const BASE = 'https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/';

// Alpennordseite (Jura, Mittelland, Voralpen), grob, [lat, lon]
const REGION = [
  [46.15, 5.90], [46.20, 6.00], [46.40, 6.80], [46.60, 7.20], [46.65, 7.70], [46.80, 8.20],
  [46.95, 8.60], [47.05, 9.00], [47.10, 9.45], [47.25, 9.60], [47.30, 9.70], [47.70, 9.70],
  [47.85, 8.60], [47.65, 7.50], [47.50, 6.85], [46.95, 6.30], [46.50, 5.90],
];
function inRegion(lat, lon) {
  let inside = false;
  for (let i = 0, j = REGION.length - 1; i < REGION.length; j = i++) {
    const [yi, xi] = REGION[i], [yj, xj] = REGION[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ---------- Karte ----------
const map = L.map('map', { zoomControl: true }).setView([46.85, 8.0], 8);
const wmts = (layer, ext) => `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.${ext}`;
const attr = '© <a href="https://www.swisstopo.admin.ch/" target="_blank" rel="noopener">swisstopo</a> · Messdaten: MeteoSchweiz';
L.tileLayer(wmts('ch.swisstopo.pixelkarte-farbe', 'jpeg'), { maxNativeZoom: 18, maxZoom: 16, minZoom: 7, attribution: attr }).addTo(map);
const mapMsg = mapMessage(document.querySelector('.mapbox'));

let fogTop = 0; // 0 = kein Nebel
const tiles = new Map(); // key -> {canvas, h: Float32Array, reg: Uint8Array}
const N = 128; // Höhenproben pro Kachelkante

function paint(t) {
  const ctx = t.canvas.getContext('2d');
  const img = ctx.createImageData(N, N);
  const d = img.data;
  for (let i = 0; i < N * N; i++) {
    const h = t.h[i];
    if (!fogTop || !t.reg[i] || !(h < fogTop)) { d[i * 4 + 3] = 0; continue; }
    // weicher Rand in den obersten 40 m
    const a = Math.min(1, (fogTop - h) / 40);
    d[i * 4] = 238; d[i * 4 + 1] = 241; d[i * 4 + 2] = 245; d[i * 4 + 3] = Math.round(225 * a);
  }
  ctx.putImageData(img, 0, 0);
}

const FogLayer = L.GridLayer.extend({
  createTile(coords, done) {
    const canvas = document.createElement('canvas');
    canvas.width = N; canvas.height = N;
    const size = this.getTileSize();
    const nw = map.unproject(coords.scaleBy(size), coords.z);
    const se = map.unproject(coords.add([1, 1]).scaleBy(size), coords.z);
    const tz = Math.max(7, Math.min(13, coords.z - 1));
    const key = `${coords.x}:${coords.y}:${coords.z}`;
    prefetchBox(se.lat, nw.lng, nw.lat, se.lng, tz).then(() => {
      const h = new Float32Array(N * N), reg = new Uint8Array(N * N);
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const ll = map.unproject(L.point(coords.x * size.x + ((i + 0.5) * size.x) / N, coords.y * size.y + ((j + 0.5) * size.y) / N), coords.z);
          h[j * N + i] = heightAt(ll.lat, ll.lng, tz);
          reg[j * N + i] = inRegion(ll.lat, ll.lng) ? 1 : 0;
        }
      }
      const t = { canvas, h, reg };
      tiles.set(key, t);
      paint(t);
      done(null, canvas);
    }).catch((e) => done(e, canvas));
    return canvas;
  },
});
const fogLayer = new FogLayer({ opacity: 1, zIndex: 5, minZoom: 7, maxZoom: 16 });
fogLayer.on('tileunload', (e) => { const c = e.coords; tiles.delete(`${c.x}:${c.y}:${c.z}`); });
fogLayer.addTo(map);
const stationLayer = L.layerGroup().addTo(map);

function setFog(h) {
  fogTop = h;
  $('fog').value = h || 300;
  $('fogVal').textContent = h ? `${Math.round(h)} m ü. M.` : 'kein Nebel';
  for (const t of tiles.values()) paint(t);
}
$('fog').addEventListener('input', () => setFog(+$('fog').value));
$('fogOff').addEventListener('click', () => setFog(0));

// ---------- Daten ----------
async function text(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const buf = await r.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}
function csv(s) {
  const lines = s.trim().split(/\r?\n/);
  const head = lines[0].split(';').map((x) => x.trim());
  return lines.slice(1).map((l) => { const v = l.split(';'); const o = {}; head.forEach((k, i) => { o[k] = (v[i] ?? '').trim(); }); return o; });
}
// "DD.MM.YYYY HH:MM" (UTC) -> Date
function parseTs(s) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})/.exec(s);
  return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5])) : null;
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (s) => (s === '' || s == null ? NaN : parseFloat(s));
const fmtTime = (d) => d.toLocaleTimeString('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit' });

async function loadStations() {
  const meta = csv(await text(BASE + 'ogd-smn_meta_stations.csv'));
  const st = meta.map((m) => ({
    abbr: m.station_abbr, name: m.station_name, h: num(m.station_height_masl),
    lat: num(m.station_coordinates_wgs84_lat), lon: num(m.station_coordinates_wgs84_lon),
  })).filter((s) => s.abbr && Number.isFinite(s.lat) && Number.isFinite(s.h) && inRegion(s.lat, s.lon));
  let done = 0;
  const q = [...st];
  async function worker() {
    while (q.length) {
      const s = q.shift();
      try {
        const rows = csv(await text(`${BASE}${s.abbr.toLowerCase()}/ogd-smn_${s.abbr.toLowerCase()}_t_now.csv`));
        s.rows = rows.map((r) => ({ t: parseTs(r.reference_timestamp), sun: num(r.sre000z0), rh: num(r.ure200s0), temp: num(r.tre200s0) })).filter((r) => r.t);
      } catch (e) { s.rows = []; }
      mapMsg.show(`Lade Stationen: ${++done}/${st.length}`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  return st;
}

// Zeitfenster: die letzte Stunde, in der die Sonne über Bern mind. 8° hoch stand.
function pickWindow(st) {
  let latest = 0;
  for (const s of st) for (const r of s.rows) if (Number.isFinite(r.sun)) latest = Math.max(latest, +r.t);
  if (!latest) return null;
  for (let t = latest; t > latest - 24 * 3600e3; t -= 600e3) {
    if (sunPosition(new Date(t - 30 * 60e3), 46.95, 7.44).elevation >= 8) return { end: t, start: t - 60 * 60e3 + 1 };
  }
  return null;
}

function classify(s, w) {
  const rs = s.rows.filter((r) => +r.t >= w.start && +r.t <= w.end && Number.isFinite(r.sun));
  if (rs.length < 4) return { cls: 'na' };
  const sun = rs.reduce((a, r) => a + r.sun, 0) * (6 / rs.length);
  const last = rs[rs.length - 1];
  const el = sunPosition(new Date(w.end - 30 * 60e3), s.lat, s.lon).elevation;
  if (el < 5) return { cls: 'na', sun, rh: last.rh };
  if (sun >= 20) return { cls: 'sun', sun, rh: last.rh };
  if (sun === 0) return { cls: 'grey', sun, rh: last.rh };
  return { cls: 'mixed', sun, rh: last.rh };
}

// Beste Trennhöhe: unten «ohne Sonne», oben «mit Sonne». Minimiert die Zahl der Widersprüche.
function estimate(list) {
  const pts = list.filter((s) => s.c.cls === 'sun' || s.c.cls === 'grey').sort((a, b) => a.h - b.h);
  if (pts.length < 5) return null;
  let best = null;
  for (let k = 0; k <= pts.length; k++) {
    const below = pts.slice(0, k), above = pts.slice(k);
    const err = below.filter((s) => s.c.cls === 'sun').length + above.filter((s) => s.c.cls === 'grey').length;
    const nGrey = below.filter((s) => s.c.cls === 'grey').length;
    const nSun = above.filter((s) => s.c.cls === 'sun').length;
    if (!best || err < best.err || (err === best.err && nGrey + nSun > best.nGrey + best.nSun)) best = { k, err, nGrey, nSun, below, above };
  }
  const ok = best.nGrey >= 3 && best.nSun >= 2 && best.err <= Math.max(1, Math.round(0.15 * pts.length));
  if (!ok) return { ok: false, pts };
  const lo = best.below.filter((s) => s.c.cls === 'grey').reduce((a, s) => (s.h > a.h ? s : a));
  const hi = best.above.filter((s) => s.c.cls === 'sun').reduce((a, s) => (s.h < a.h ? s : a));
  return { ok: true, lo, hi, top: (lo.h + hi.h) / 2, err: best.err, n: pts.length };
}

function drawStations(list) {
  stationLayer.clearLayers();
  const col = { sun: ['#f5c400', '#8a6d00'], grey: ['#8a8f98', '#3d4148'], mixed: ['#d9cf9a', '#6b6440'], na: ['#ffffff', '#8a8f98'] };
  const lab = { sun: 'Sonne', grey: 'keine Sonne', mixed: 'teilweise Sonne', na: 'keine Angabe' };
  for (const s of list) {
    const [f, c] = col[s.c.cls];
    const m = L.circleMarker([s.lat, s.lon], { radius: 6, color: c, weight: 1.5, fillColor: f, fillOpacity: 1 });
    const sun = Number.isFinite(s.c.sun) ? `${Math.round(s.c.sun)} min Sonne in der letzten Stunde` : 'keine Sonnenmessung';
    const rh = Number.isFinite(s.c.rh) ? ` · Feuchte ${Math.round(s.c.rh)} %` : '';
    m.bindTooltip(`<b>${esc(s.name)}</b> (${Math.round(s.h)} m)<br>${lab[s.c.cls]}: ${sun}${rh}`);
    m.addTo(stationLayer);
  }
}

(async function run() {
  mapMsg.show('Lade Stationen …');
  let st;
  try { st = await loadStations(); } catch (e) {
    mapMsg.hide();
    $('verdict').textContent = 'Die Messdaten von MeteoSchweiz konnten nicht geladen werden (' + e.message + '). Du kannst die Nebelobergrenze von Hand einstellen.';
    setFog(0);
    return;
  }
  mapMsg.hide();
  const w = pickWindow(st);
  if (!w) {
    $('verdict').textContent = 'Heute gibt es noch keine Sonnenmessungen bei genügend hoher Sonne. Die Schätzung ist tagsüber möglich (etwa 9–16 Uhr). Du kannst die Nebelobergrenze von Hand einstellen.';
    for (const s of st) s.c = { cls: 'na' };
    drawStations(st);
    setFog(0);
    return;
  }
  for (const s of st) s.c = classify(s, w);
  drawStations(st);
  const est = estimate(st);
  const when = `${fmtTime(new Date(w.start - 1))}–${fmtTime(new Date(w.end))} Uhr`;
  const nOk = st.filter((s) => s.c.cls !== 'na').length;
  $('meta').textContent = `Messungen ${when} (Schweizer Zeit), ${nOk} von ${st.length} Stationen der Alpennordseite mit Angaben. Quelle: MeteoSchweiz, SwissMetNet (Open Data), aktualisiert alle 10 Minuten.`;
  if (est && est.ok) {
    $('verdict').innerHTML = `Hochnebel wahrscheinlich. Obergrenze <b>ca. ${Math.round(est.top / 10) * 10} m ü. M.</b> ` +
      `(zwischen ${esc(est.lo.name)}, ${Math.round(est.lo.h)} m, ohne Sonne, und ${esc(est.hi.name)}, ${Math.round(est.hi.h)} m, mit Sonne).`;
    $('detail').textContent = `Stand ${when}. ${est.err} von ${est.n} Stationen passen nicht zu dieser Trennhöhe. Die echte Obergrenze liegt irgendwo zwischen ${Math.round(est.lo.h)} und ${Math.round(est.hi.h)} m und ist örtlich verschieden.`;
    $('fogEst').hidden = false;
    $('fogEst').onclick = () => setFog(Math.round(est.top / 10) * 10);
    setFog(Math.round(est.top / 10) * 10);
  } else {
    const nSun = st.filter((s) => s.c.cls === 'sun').length, nGrey = st.filter((s) => s.c.cls === 'grey').length;
    const why = nGrey <= 2 ? 'Fast überall scheint die Sonne.' : nSun <= 1 ? 'Fast überall ohne Sonne (verbreitet bedeckt oder Nebel bis in grosse Höhen).' : 'Sonne und Bewölkung folgen keiner klaren Höhengrenze.';
    $('verdict').textContent = `Kein Hochnebel erkannt (Stand ${when}). ${why} Du kannst die Nebelobergrenze von Hand einstellen.`;
    $('fogEst').hidden = true;
    setFog(0);
  }
})();
