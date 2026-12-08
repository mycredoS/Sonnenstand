// Hochnebel-Ebene für die Schattenkarte.
// Schätzt die Nebelobergrenze aus den 10-Minuten-Messungen der Sonnenscheindauer der
// MeteoSchweiz-Stationen (SwissMetNet, Open Data, STAC-Sammlung ch.meteoschweiz.ogd-smn)
// und legt alles Gelände der Alpennordseite unter dieser Höhe als Nebel auf die Karte.
// MeteoSchweiz veröffentlicht keine Nebelobergrenze als Open Data (Stand Dez. 2026).
// Annahmen:
//  - Station «mit Sonne»: in der letzten Stunde mind. 20 min Sonnenschein; «ohne Sonne»: 0 min,
//    obwohl die Sonne dort mind. 5° hoch steht.
//  - Nur Stationen der Alpennordseite (Polygon unten, grob von Hand gezogen).
import { sunPosition } from './sun.js?v=202612080700';
import { prefetchBox, heightAt } from './terrain.js?v=202612080700';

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

async function loadStations(onProgress) {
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
      if (onProgress) onProgress(++done, st.length);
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

function drawStations(stationLayer, list) {
  stationLayer.clearLayers();
  const col = { sun: ['#f5c400', '#8a6d00'], grey: ['#8a8f98', '#3d4148'], mixed: ['#d9cf9a', '#6b6440'], na: ['#ffffff', '#8a8f98'] };
  const lab = { sun: 'Sonne', grey: 'keine Sonne', mixed: 'teilweise Sonne', na: 'keine Angabe' };
  for (const s of list) {
    const [f, c] = col[s.c.cls];
    const m = L.circleMarker([s.lat, s.lon], { radius: 5, color: c, pane: 'markerPane', weight: 1.5, fillColor: f, fillOpacity: 1 });
    const sun = Number.isFinite(s.c.sun) ? `${Math.round(s.c.sun)} min Sonne in der letzten Stunde` : 'keine Sonnenmessung';
    const rh = Number.isFinite(s.c.rh) ? ` · Feuchte ${Math.round(s.c.rh)} %` : '';
    m.bindTooltip(`<b>${esc(s.name)}</b> (${Math.round(s.h)} m)<br>${lab[s.c.cls]}: ${sun}${rh}`);
    m.addTo(stationLayer);
  }
}


export function createFog(map, { onProgress } = {}) {
  map.createPane('fog');
  map.getPane('fog').style.zIndex = 460;
  map.getPane('fog').style.pointerEvents = 'none';
  let fogTop = 0;
  const tiles = new Map();
  const N = 128;
  // Darstellungsvarianten (Vorschau per URL-Parameter ?nebel=1|2|3, sonst 0 = bisher)
  //  0: weissgrau, fast deckend
  //  1: milchweiss, kaum transparent, mit kräftiger dunkler Linie an der Nebelobergrenze
  //  2: türkis, halbtransparent, mit dunkler Türkis-Linie an der Obergrenze
  //  3: Schraffur (diagonale graue Linien auf hellem Grund) mit Linie an der Obergrenze
  const V = Math.max(0, Math.min(3, parseInt(new URLSearchParams(location.search).get('nebel'), 10) || 0));
  const STYLE = [
    { fill: [236, 238, 242, 235], edge: null, hatch: null, sw: 'background:#eceef2;border:1px solid #8f969f' },
    { fill: [250, 250, 250, 245], edge: [40, 52, 72, 255], hatch: null, sw: 'background:#fafafa;border:2px solid #283448' },
    { fill: [40, 178, 190, 150], edge: [0, 100, 112, 255], hatch: null, sw: 'background:rgba(40,178,190,.6);border:2px solid #006470' },
    { fill: [245, 246, 248, 200], edge: [60, 66, 78, 255], hatch: [95, 102, 115, 230], sw: 'background:repeating-linear-gradient(135deg,#5f6673 0 2px,#f5f6f8 2px 6px);border:2px solid #3c424e' },
  ][V];
  for (const el of document.querySelectorAll('.sw-fog')) el.style.cssText = STYLE.sw;
  function paint(t) {
    const ctx = t.canvas.getContext('2d');
    const img = ctx.createImageData(N, N);
    const d = img.data;
    const fogAt = (i, j) => { const k = j * N + i; return t.reg[k] && t.h[k] < fogTop; };
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i, o = k * 4;
        if (!fogTop || !fogAt(i, j)) { d[o + 3] = 0; continue; }
        let c = STYLE.fill;
        let a = c[3];
        if (V === 0) a = Math.round(a * Math.min(1, (fogTop - t.h[k]) / 40)); // weicher Rand
        if (STYLE.edge) {
          // Rand: ein Nachbar (innerhalb der Kachel) ist nicht im Nebel
          let edge = false; // Linie ca. 4 px breit
          for (let r = 1; r <= 2 && !edge; r++) edge = (i >= r && !fogAt(i - r, j)) || (i < N - r && !fogAt(i + r, j)) || (j >= r && !fogAt(i, j - r)) || (j < N - r && !fogAt(i, j + r));
          if (edge) { c = STYLE.edge; a = c[3]; }
        }
        if (STYLE.hatch && c === STYLE.fill && ((t.gx + i + t.gy + j) % 6) < 1) { c = STYLE.hatch; a = c[3]; }
        d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = a;
      }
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
        const t = { canvas, h, reg, gx: coords.x * N, gy: coords.y * N };
        tiles.set(key, t);
        paint(t);
        done(null, canvas);
      }).catch((e) => done(e, canvas));
      return canvas;
    },
  });
  const fogLayer = new FogLayer({ pane: 'fog', opacity: 1, minZoom: 7, maxZoom: 19, maxNativeZoom: 16 });
  fogLayer.on('tileunload', (e) => { const c = e.coords; tiles.delete(`${c.x}:${c.y}:${c.z}`); });
  const stationLayer = L.layerGroup();
  let result = null;

  async function analyse() {
    const st = await loadStations(onProgress);
    const w = pickWindow(st);
    if (!w) { for (const s of st) s.c = { cls: 'na' }; return { st, w: null, est: null }; }
    for (const s of st) s.c = classify(s, w);
    return { st, w, est: estimate(st) };
  }
  let manual = null, autoTop = 0;
  const repaint = () => { fogTop = manual || autoTop; for (const t of tiles.values()) paint(t); };
  return {
    async enable() {
      if (!result) result = analyse();
      const r = await result;
      drawStations(stationLayer, r.st);
      autoTop = r.est && r.est.ok ? Math.round(r.est.top / 10) * 10 : 0;
      repaint();
      fogLayer.addTo(map); stationLayer.addTo(map);
      return describe(r);
    },
    // Nur die von Hand eingegebene Grenze zeigen (ohne Messungen), z. B. an einem anderen Tag
    showManual() { autoTop = 0; repaint(); stationLayer.remove(); fogLayer.addTo(map); },
    setManual(h) { manual = h > 0 ? h : null; repaint(); },
    disable() { fogLayer.remove(); stationLayer.remove(); },
  };
}

function describe(r) {
  if (!r.w) return { html: 'Hochnebel (MeteoSchweiz): Heute gibt es noch keine Sonnenmessungen bei genügend hoher Sonne. Die Schätzung ist etwa von 9 bis 16 Uhr möglich.' };
  const when = `${fmtTime(new Date(r.w.start - 1))}–${fmtTime(new Date(r.w.end))} Uhr`;
  const src = `Geschätzt aus den Sonnenmessungen der MeteoSchweiz-Stationen von heute ${when}.`;
  if (r.est && r.est.ok) {
    const top = Math.round(r.est.top / 10) * 10;
    return { top, html: `<b>Hochnebel bis ca. ${top} m ü. M.</b> ${src} ${esc(r.est.lo.name)} (${Math.round(r.est.lo.h)} m) liegt im Nebel, ${esc(r.est.hi.name)} (${Math.round(r.est.hi.h)} m) in der Sonne. Die Obergrenze ist örtlich verschieden.` };
  }
  const nSun = r.st.filter((s) => s.c.cls === 'sun').length, nGrey = r.st.filter((s) => s.c.cls === 'grey').length;
  const why = nGrey <= 2 ? 'Fast überall scheint die Sonne.' : nSun <= 1 ? 'Fast überall ohne Sonne (verbreitet bedeckt oder Nebel bis in grosse Höhen).' : 'Sonne und Bewölkung folgen keiner klaren Höhengrenze.';
  return { html: `<b>Kein Hochnebel erkannt.</b> ${why} ${src}` };
}
