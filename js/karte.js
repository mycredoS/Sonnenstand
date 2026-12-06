// Funktion 2: Sonne/Schatten auf der Karte für einen Tag, mit Zeitregler und Tagesablauf.
import * as terrain from './terrain.js?v=202612062054';
import { Dsm } from './dsm.js?v=202612062054';
import { wgs84ToLv95, lv95ToWgs84 } from './lv95.js?v=202612062054';
import { sunPosition, refraction, zurichOffsetMinutes, dayTrack } from './sun.js?v=202612062054';
import { computeHorizon, horizonAt, BANDS } from './horizon.js?v=202612062054';
import { ShadowRenderer } from './shadowgl.js?v=202612062054';

const $ = (id) => document.getElementById(id);
const RAD = Math.PI / 180;
const state = {
  date: null, year: null, minute: 12 * 60, showObst: true,
  region: null, // {o:[E,N], fine, coarse, far, center:[lat,lon]}
  playing: false,
};

// ---------- Karte ----------
const params = new URLSearchParams(location.hash.slice(1));
const map = L.map('map', { zoomControl: true, zoomSnap: 0.5 }).setView([46.8205, 8.4013], 14);
const wmts = (layer, ext) => `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.${ext}`;
const attr = '© <a href="https://www.swisstopo.admin.ch/" target="_blank" rel="noopener">swisstopo</a>';
const grau = L.tileLayer(wmts('ch.swisstopo.pixelkarte-grau', 'jpeg'), { maxNativeZoom: 18, maxZoom: 19, minZoom: 8, attribution: attr });
const farbe = L.tileLayer(wmts('ch.swisstopo.pixelkarte-farbe', 'jpeg'), { maxNativeZoom: 18, maxZoom: 19, minZoom: 8, attribution: attr });
const luft = L.tileLayer(wmts('ch.swisstopo.swissimage', 'jpeg'), { maxNativeZoom: 19, maxZoom: 19, minZoom: 8, attribution: attr });
grau.addTo(map);
L.control.layers({ 'Landeskarte grau': grau, 'Landeskarte farbig': farbe, 'Luftbild': luft }, {}, { position: 'topright' }).addTo(map);

// WebGL-Leinwand über der Karte (unter Bedienelementen)
const canvas = document.createElement('canvas');
canvas.className = 'shadow-canvas';
map.getContainer().appendChild(canvas);
let renderer = null;
try { renderer = new ShadowRenderer(canvas); } catch (e) { $('status').textContent = 'Fehler: ' + e.message; }

// Auf Handys (grobe Zeiger) kleinere Auflösung beim Abspielen/Verschieben, danach scharf nachzeichnen.
const MOBILE = window.matchMedia('(pointer: coarse)').matches || Math.min(window.innerWidth, window.innerHeight) < 600;
let fastScale = MOBILE ? 0.4 : 0.6;
let curScale = 1;
function resizeCanvas(scale = curScale) {
  const s = map.getSize();
  curScale = scale;
  const w = Math.max(1, Math.round(s.x * scale)), h = Math.max(1, Math.round(s.y * scale));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  canvas.style.width = s.x + 'px'; canvas.style.height = s.y + 'px';
}
// fast = true: schnelle, gröbere Darstellung; nach kurzer Ruhe scharf nachzeichnen
let sharpT = null;
let lastFast = 0, fastDt = 0;
function drawFast() {
  const now = performance.now();
  if (lastFast && now - lastFast < 200) {
    fastDt = fastDt ? fastDt * 0.8 + (now - lastFast) * 0.2 : now - lastFast;
    // Adaptive Qualität: bei unter ~30 Bildern/s gröber rechnen
    if (fastDt > 34 && fastScale > 0.25) fastScale = Math.max(0.25, fastScale * 0.85);
  }
  lastFast = now;
  resizeCanvas(fastScale);
  draw(true);
  clearTimeout(sharpT);
  sharpT = setTimeout(() => { if (!state.playing) { resizeCanvas(1); draw(false); } }, 250);
}
resizeCanvas();

// ---------- Netz (Bildschirm <-> LV95) ----------
function updateMesh() {
  const R = state.region;
  if (!R || !renderer) return;
  const [e0, n0, e1, n1] = R.fine.box;
  const n = 24;
  const verts = new Float32Array((n + 1) * (n + 1) * 4);
  let k = 0;
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const le = e0 + ((e1 - e0) * i) / n, ln = n0 + ((n1 - n0) * j) / n;
      const [la, lo] = lv95ToWgs84(R.o[0] + le, R.o[1] + ln);
      const p = map.latLngToContainerPoint([la, lo]);
      verts[k++] = p.x; verts[k++] = p.y; verts[k++] = le; verts[k++] = ln;
    }
  }
  const idx = new Uint32Array(n * n * 6);
  k = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
      idx[k++] = a; idx[k++] = b; idx[k++] = c; idx[k++] = b; idx[k++] = d; idx[k++] = c;
    }
  }
  renderer.setMesh(verts, idx);
}

// ---------- Sonne zeichnen ----------
function currentDate() {
  const d = state.date;
  const noon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 11));
  const off = zurichOffsetMinutes(noon);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0) + (state.minute - off) * 60000);
}

function draw(fast = false) {
  if (!renderer) return;
  const R = state.region;
  const h = Math.floor(state.minute / 60), m = Math.floor(state.minute % 60);
  $('clock').textContent = `${h}:${String(m).padStart(2, '0')}`;
  if (!R) { renderer.clear(); return; }
  const [lat, lon] = R.center;
  const p = sunPosition(currentDate(), lat, lon);
  const el = p.elevation + refraction(p.elevation);
  $('sunInfo').textContent = el > 0 ? `Sonne ${el.toFixed(1)}° hoch, Azimut ${p.azimuth.toFixed(0)}°` : 'Sonne unter dem Horizont';
  // Sonnenrichtung in LV95 (Meridiankonvergenz berücksichtigt)
  const a = p.azimuth * RAD;
  const dE = Math.sin(a) * R.east[0] + Math.cos(a) * R.north[0];
  const dN = Math.sin(a) * R.east[1] + Math.cos(a) * R.north[1];
  const len = Math.hypot(dE, dN);
  // ferner Horizont für diesen Azimut
  let farH = 0, farD = 0;
  if (R.far) {
    const ang = horizonAt(R.far.terrain, p.azimuth);
    const i = Math.round(p.azimuth / 0.5) % R.far.terrain.length;
    farD = R.far.terrainDist[i];
    if (farD > 0) farH = R.far.h0 + Math.tan(ang * RAD) * farD;
  }
  const sz = map.getSize();
  renderer.render({
    sunDir: [dE / len, dN / len], tanSun: Math.tan(Math.max(el, 0.01) * RAD), day: el > 0,
    farH, farD, k: fast ? (MOBILE ? 0.06 : 0.04) : (MOBILE ? 0.03 : 0.02), cssW: sz.x, cssH: sz.y,
  });
}

// ---------- Daten für den Ausschnitt laden ----------
let loadId = 0;
async function loadRegion() {
  if (!renderer) return;
  if (map.getZoom() < 11) {
    $('status').textContent = 'Für die Schattenkarte näher heranzoomen.';
    return;
  }
  const my = ++loadId;
  const b = map.getBounds();
  const corners = [b.getSouthWest(), b.getNorthEast(), b.getNorthWest(), b.getSouthEast()].map((c) => wgs84ToLv95(c.lat, c.lng));
  let e0 = Math.min(...corners.map((c) => c[0])), e1 = Math.max(...corners.map((c) => c[0]));
  let n0 = Math.min(...corners.map((c) => c[1])), n1 = Math.max(...corners.map((c) => c[1]));
  const side = Math.max(e1 - e0, n1 - n0);
  const margin = Math.max(150, side * 0.1);
  e0 -= margin; n0 -= margin; e1 += margin; n1 += margin;
  const area = (e1 - e0) * (n1 - n0);
  const useDsm = state.showObst && area <= 12e6;
  // vorhandene Daten weiterverwenden, wenn der Ausschnitt drin liegt
  const P = state.region;
  if (P && P.useDsm === useDsm && P.abs[0] <= e0 + margin && P.abs[1] <= n0 + margin && P.abs[2] >= e1 - margin && P.abs[3] >= n1 - margin && P.side < side * 2.5) {
    updateMesh(); draw(); return;
  }
  const cE = (e0 + e1) / 2, cN = (n0 + n1) / 2;
  const [clat, clon] = lv95ToWgs84(cE, cN);
  const fineMax = Math.min(window.innerWidth, 1400) < 700 ? 768 : 1024;
  const res = useDsm ? Math.max(1, Math.ceil((side + 2 * margin) / fineMax)) : Math.max(8, (side + 2 * margin) / (fineMax * 0.75));
  const status = (t) => { if (my === loadId) $('status').textContent = t; };
  document.body.classList.add('busy');
  try {
    const t0 = performance.now();
    // grobes Raster: Ausschnitt + 20 km rundum
    const cHalf = (side + 2 * margin) / 2 + 20000;
    const zC = cHalf > 40000 ? 9 : 10;
    status('Lade Gelände der Umgebung …');
    await terrain.prefetchRing(clat, clon, zC, 0, cHalf * 1.42, (d, n) => status(`Lade Gelände der Umgebung: ${d}/${n}`));
    let zF = null;
    if (!useDsm) {
      zF = res < 15 ? 13 : res < 40 ? 12 : res < 100 ? 11 : 10;
      await terrain.prefetchRing(clat, clon, zF, 0, (side / 2 + margin) * 1.42, (d, n) => status(`Lade Gelände im Ausschnitt: ${d}/${n}`));
    }
    await terrain.registerResolved();
    if (my !== loadId) return;
    // Lokale Achsen
    const o = [Math.round(cE), Math.round(cN)];
    const [En, Nn] = wgs84ToLv95(clat + 0.01, clon), [Ee, Ne] = wgs84ToLv95(clat, clon + 0.01);
    const north = [En - cE, Nn - cN], east = [Ee - cE, Ne - cN];
    const ln = Math.hypot(...north), le = Math.hypot(...east);
    north[0] /= ln; north[1] /= ln; east[0] /= le; east[1] /= le;

    const sampleGrid = (box, w, h, fn) => {
      const data = new Float32Array(w * h);
      let hMax = -1e9;
      for (let j = 0; j < h; j++) {
        const N = box[1] + ((box[3] - box[1]) * (j + 0.5)) / h;
        for (let i = 0; i < w; i++) {
          const E = box[0] + ((box[2] - box[0]) * (i + 0.5)) / w;
          let v = fn(o[0] + E, o[1] + N);
          if (!Number.isFinite(v)) v = -1e4;
          data[j * w + i] = v;
          if (v > hMax) hMax = v;
        }
      }
      return { data, hMax };
    };
    const terrainAt = (z) => (E, N) => { const [la, lo] = lv95ToWgs84(E, N); return terrain.heightAt(la, lo, z); };

    // grobes Raster
    status('Bereite Gelände auf …');
    const cBox = [-cHalf, -cHalf, cHalf, cHalf];
    const cw = 512;
    const cg = sampleGrid(cBox.map((v, i) => v), cw, cw, terrainAt(zC));
    const coarse = { w: cw, h: cw, data: cg.data, box: cBox, res: (2 * cHalf) / cw };

    // feines Raster
    const fBox = [e0 - o[0], n0 - o[1], e1 - o[0], n1 - o[1]];
    const fw = Math.round((e1 - e0) / res), fh = Math.round((n1 - n0) / res);
    let fine, years = [];
    if (useDsm) {
      status('Lade Oberflächenmodell (Bäume, Gebäude) …');
      const dsm = new Dsm();
      await dsm.loadBox(e0, n0, e1, n1, res, (d, n) => status(`Lade Oberflächenmodell: ${d}/${n} km²`));
      if (my !== loadId) return;
      years = dsm.years;
      const tf = terrainAt(13);
      const fg = sampleGrid(fBox, fw, fh, (E, N) => { const v = dsm.at(E, N); return Number.isNaN(v) ? tf(E, N) : v; });
      fine = { w: fw, h: fh, data: fg.data, box: fBox, res, hMax: fg.hMax };
    } else {
      const fg = sampleGrid(fBox, fw, fh, terrainAt(zF));
      fine = { w: fw, h: fh, data: fg.data, box: fBox, res, hMax: fg.hMax };
    }
    // ferner Horizont (jenseits des groben Rasters) vom Mittelpunkt aus
    status('Berechne fernen Horizont …');
    const far = await computeHorizon(clat, clon, { bands: BANDS, minDist: cHalf, dsmRadius: 0, ground: terrain.heightAt(clat, clon, zC) });
    if (my !== loadId) return;
    const hMax = Math.max(cg.hMax, fine.hMax);
    renderer.setData(fine, coarse, hMax);
    state.region = { o, fine, coarse, far, center: [clat, clon], north, east, abs: [e0, n0, e1, n1], useDsm, side };
    updateMesh();
    draw();
    const mb = (performance.now() - t0) / 1000;
    $('meta').textContent = `Ausschnitt ${(side / 1000).toFixed(1)} km · Raster ${res.toFixed(res < 10 ? 0 : 0)} m ` +
      (useDsm ? `mit Bäumen/Gebäuden (swissSURFACE3D, Stand ${years.join(', ')})` : 'nur Gelände') + ` · Umgebung bis ${Math.round(cHalf / 1000)} km · ${mb.toFixed(1)} s`;
    status(state.showObst && !useDsm ? 'Für Bäume/Gebäude näher heranzoomen (Ausschnitt unter ca. 3 km).' : '');
  } catch (e) {
    console.error(e);
    status('Fehler: ' + e.message);
  } finally {
    if (my === loadId) document.body.classList.remove('busy');
  }
}

let moveT = null;
let moveRaf = null;
map.on('move', () => {
  if (!state.region || moveRaf) return;
  moveRaf = requestAnimationFrame(() => { moveRaf = null; updateMesh(); drawFast(); });
});
map.on('zoomstart', () => { canvas.style.visibility = 'hidden'; });
map.on('zoomend', () => { canvas.style.visibility = 'visible'; });
map.on('moveend', () => { updateHash(); clearTimeout(moveT); moveT = setTimeout(loadRegion, 500); });
map.on('resize', () => { resizeCanvas(1); updateMesh(); draw(); });

// ---------- Datum ----------
const dateInput = $('date');
const slider = $('day');
function dayOfYear(d) { return Math.round((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000); }
function drawMonthTicks() {
  const box = $('months');
  box.innerHTML = '';
  const MON = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];
  const max = +slider.max;
  MON.forEach((m, i) => {
    const s = document.createElement('span');
    s.textContent = m;
    s.style.left = (dayOfYear(new Date(Date.UTC(state.year, i, 1))) / max) * 100 + '%';
    s.addEventListener('click', () => setDate(new Date(Date.UTC(state.year, i, 15))));
    box.appendChild(s);
  });
}
function setDate(d, fromSlider = false, fast = false) {
  state.date = d;
  dateInput.value = d.toISOString().slice(0, 10);
  if (state.year !== d.getUTCFullYear()) { state.year = d.getUTCFullYear(); slider.max = dayOfYear(new Date(Date.UTC(state.year, 11, 31))); drawMonthTicks(); }
  if (!fromSlider) slider.value = dayOfYear(d);
  $('dateLabel').textContent = d.toLocaleDateString('de-CH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  updateHash();
  if (fast) drawFast(); else draw();
}
dateInput.addEventListener('change', () => { if (dateInput.value) setDate(new Date(dateInput.value + 'T00:00:00Z')); });
slider.addEventListener('input', () => setDate(new Date(Date.UTC(state.year, 0, 1) + slider.value * 86400000), true, true));
$('prevDay').addEventListener('click', () => setDate(new Date(state.date.getTime() - 86400000)));
$('nextDay').addEventListener('click', () => setDate(new Date(state.date.getTime() + 86400000)));

// ---------- Uhrzeit & Abspielen ----------
const timeSlider = $('time');
let sliderRaf = null;
timeSlider.addEventListener('input', () => {
  stop();
  state.minute = +timeSlider.value;
  if (!sliderRaf) sliderRaf = requestAnimationFrame(() => { sliderRaf = null; drawFast(); });
});
timeSlider.addEventListener('change', updateHash);

function daylightSpan() {
  const [lat, lon] = state.region ? state.region.center : [map.getCenter().lat, map.getCenter().lng];
  const d = state.date;
  const t = dayTrack(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), lat, lon, 1);
  const a = t.el.findIndex((v) => v > 0);
  const b = t.el.length - 1 - [...t.el].reverse().findIndex((v) => v > 0);
  return a < 0 ? [0, 1439] : [Math.max(0, a - 20), Math.min(1439, b + 20)];
}
let raf = null;
function stop() {
  const was = state.playing;
  state.playing = false; if (raf) cancelAnimationFrame(raf); raf = null;
  $('play').textContent = '▶ Tag abspielen (12 s)';
  if (was) { resizeCanvas(1); draw(false); }
}
$('play').addEventListener('click', () => {
  if (state.playing) { stop(); return; }
  const [a, b] = daylightSpan();
  const dur = 12000;
  let start = null;
  if (state.minute < a || state.minute >= b - 1) state.minute = a;
  const startMin = state.minute;
  state.playing = true;
  $('play').textContent = '❚❚ Pause';
  const step = (ts) => {
    if (!state.playing) return;
    if (start === null) start = ts;
    const f = (ts - start) / dur;
    state.minute = Math.min(b, startMin + f * (b - a));
    timeSlider.value = Math.round(state.minute);
    drawFast();
    if (state.minute >= b) { stop(); updateHash(); return; }
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
});

// ---------- Umschalter Bäume/Gebäude ----------
const btns = [...document.querySelectorAll('#tObst button')];
btns.forEach((bt) => bt.addEventListener('click', () => {
  btns.forEach((x) => x.setAttribute('aria-pressed', String(x === bt)));
  state.showObst = bt.dataset.v === 'on';
  state.region = null;
  loadRegion();
}));

// ---------- Adresssuche ----------
const input = $('search');
const list = $('results');
let searchTimer = null;
input.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = input.value.trim();
  if (q.length < 3) { list.innerHTML = ''; return; }
  searchTimer = setTimeout(async () => {
    const url = `https://api3.geo.admin.ch/rest/services/ech/SearchServer?type=locations&sr=4326&limit=8&searchText=${encodeURIComponent(q)}`;
    try {
      const j = await (await fetch(url)).json();
      list.innerHTML = '';
      for (const r of j.results || []) {
        const li = document.createElement('li');
        const tmp = document.createElement('div');
        tmp.innerHTML = r.attrs.label;
        li.textContent = tmp.textContent;
        li.tabIndex = 0;
        const pick = () => { list.innerHTML = ''; input.value = li.textContent; map.setView([r.attrs.lat, r.attrs.lon], 15); };
        li.addEventListener('click', pick);
        li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
        list.appendChild(li);
      }
    } catch (e) { console.warn(e); }
  }, 300);
});

// ---------- URL ----------
function updateHash() {
  if (!state.date) return;
  const c = map.getCenter();
  const q = new URLSearchParams({ lat: c.lat.toFixed(5), lon: c.lng.toFixed(5), z: map.getZoom(), d: dateInput.value, t: Math.round(state.minute) });
  history.replaceState(null, '', '#' + q.toString());
}

// ---------- Start ----------
(function init() {
  const now = new Date();
  let d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  if (/^\d{4}-\d{2}-\d{2}$/.test(params.get('d') || '')) d = new Date(params.get('d') + 'T00:00:00Z');
  const t = parseInt(params.get('t'), 10);
  if (Number.isFinite(t)) state.minute = Math.max(0, Math.min(1439, t));
  timeSlider.value = state.minute;
  const lat = parseFloat(params.get('lat')), lon = parseFloat(params.get('lon')), z = parseFloat(params.get('z'));
  if (Number.isFinite(lat) && Number.isFinite(lon)) map.setView([lat, lon], Number.isFinite(z) ? z : 14);
  setDate(d);
  loadRegion();
})();
