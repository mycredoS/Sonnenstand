import { computeHorizon, horizonAt } from './horizon.js?v=202612080700';
import { dayTrack } from './sun.js?v=202612080700';
import { mapMessage, locateButton } from './ui.js?v=202612080700';
import { wgs84ToLv95 } from './lv95.js?v=202612080700';
import { drawPanorama, drawYear, fmtHM } from './charts.js?v=202612080700';

const $ = (id) => document.getElementById(id);
const state = { lat: null, lon: null, hz: null, date: null, year: null, yearDays: {}, showObst: true, zoom: false };

// ---------- Karte (Leaflet + swisstopo WMTS, EPSG:3857) ----------
const map = L.map('map', { zoomControl: true }).setView([46.8, 8.23], 8);
const wmts = (layer, ext) => `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.${ext}`;
const attr = '© <a href="https://www.swisstopo.admin.ch/" target="_blank" rel="noopener">swisstopo</a>';
const karte = L.tileLayer(wmts('ch.swisstopo.pixelkarte-farbe', 'jpeg'), { maxNativeZoom: 18, maxZoom: 19, minZoom: 7, attribution: attr });
const luftbild = L.tileLayer(wmts('ch.swisstopo.swissimage', 'jpeg'), { maxNativeZoom: 19, maxZoom: 20, minZoom: 7, attribution: attr });
karte.addTo(map);
L.control.layers({ 'Landeskarte': karte, 'Luftbild': luftbild }, {}, { position: 'topright' }).addTo(map);
let marker = null;
const mapMsg = mapMessage(document.querySelector('.mapbox'));
locateButton($('locate'), (lat, lon) => { map.setView([lat, lon], 16); setPoint(lat, lon, true); reverseLabel(lat, lon); }, (t) => { $('results-panel').hidden = false; $('status').textContent = t; });
map.on('click', (e) => { setPoint(e.latlng.lat, e.latlng.lng, true); reverseLabel(e.latlng.lat, e.latlng.lng); });

// ---------- Adresssuche (swisstopo SearchServer) ----------
const input = $('search');
const list = $('results');
let searchTimer = null;
input.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = input.value.trim();
  if (q.length < 3) { list.innerHTML = ''; return; }
  searchTimer = setTimeout(() => search(q), 300);
});
async function search(q) {
  const url = `https://api3.geo.admin.ch/rest/services/ech/SearchServer?type=locations&sr=4326&limit=8&searchText=${encodeURIComponent(q)}`;
  try {
    const j = await (await fetch(url)).json();
    list.innerHTML = '';
    for (const r of j.results || []) {
      const li = document.createElement('li');
      const tmp = document.createElement('div');
      tmp.innerHTML = r.attrs.label; // Label enthält <b>-Tags
      li.textContent = tmp.textContent;
      li.tabIndex = 0;
      const pick = () => { list.innerHTML = ''; input.value = li.textContent; setPoint(r.attrs.lat, r.attrs.lon, true); map.setView([r.attrs.lat, r.attrs.lon], 15); };
      li.addEventListener('click', pick);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
      list.appendChild(li);
    }
  } catch (e) { console.warn(e); }
}

// ---------- Adresse zum gesetzten Punkt (swisstopo identify: GWR, sonst Gemeinde) ----------
let revId = 0;
async function identify(lat, lon, layer, tolPx) {
  const dx = 0.005, dy = 0.0035;
  const url = 'https://api3.geo.admin.ch/rest/services/api/MapServer/identify?geometryType=esriGeometryPoint&sr=4326&returnGeometry=false&lang=de' +
    `&geometry=${lon},${lat}&layers=all:${layer}&tolerance=${tolPx}` +
    `&mapExtent=${lon - dx},${lat - dy},${lon + dx},${lat + dy}&imageDisplay=400,400,96`;
  const j = await (await fetch(url)).json();
  return (j.results || []).map((r) => r.attributes || {});
}
async function reverseLabel(lat, lon) {
  const my = ++revId;
  input.value = '';
  input.placeholder = 'Suche Adresse …';
  let label = '';
  try {
    const [E, N] = wgs84ToLv95(lat, lon);
    const adr = (await identify(lat, lon, 'ch.bfs.gebaeude_wohnungs_register', 60))
      .filter((a) => a.strname_deinr && a.dplz4 && Number.isFinite(a.dkode))
      .map((a) => ({ a, d: Math.hypot(a.dkode - E, a.dkodn - N) }))
      .sort((x, y) => x.d - y.d);
    if (adr.length && adr[0].d < 80) {
      const a = adr[0].a;
      label = `${adr[0].d > 25 ? 'bei ' : ''}${a.strname_deinr}, ${a.dplz4} ${a.dplzname}`;
    } else {
      const g = (await identify(lat, lon, 'ch.swisstopo.swissboundaries3d-gemeinde-flaeche.fill', 0))
        .find((a) => a.is_current_jahr);
      if (g) label = `Gemeinde ${g.gemname} (${g.kanton})`;
    }
  } catch (e) { console.warn(e); }
  if (my !== revId) return;
  input.value = label;
  input.placeholder = 'Adresse oder Ort suchen …';
}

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
    const doy = dayOfYear(new Date(Date.UTC(state.year, i, 1)));
    const s = document.createElement('span');
    s.textContent = m;
    s.style.left = (doy / max) * 100 + '%';
    s.addEventListener('click', () => setDate(new Date(Date.UTC(state.year, i, 15))));
    box.appendChild(s);
  });
}
function setDate(d, fromSlider = false) {
  state.date = d;
  dateInput.value = d.toISOString().slice(0, 10);
  if (!fromSlider) slider.value = dayOfYear(d);
  $('dateLabel').textContent = d.toLocaleDateString('de-CH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  if (state.year !== d.getUTCFullYear()) { state.year = d.getUTCFullYear(); slider.max = dayOfYear(new Date(Date.UTC(state.year, 11, 31))); state.yearDays = {}; drawMonthTicks(); }
  if (!fromSlider) slider.value = dayOfYear(d);
  updateHash();
  renderDay();
}
dateInput.addEventListener('change', () => { if (dateInput.value) setDate(new Date(dateInput.value + 'T00:00:00Z')); });
slider.addEventListener('input', () => setDate(new Date(Date.UTC(state.year, 0, 1) + slider.value * 86400000), true));
$('prevDay').addEventListener('click', () => setDate(new Date(state.date.getTime() - 86400000)));
$('nextDay').addEventListener('click', () => setDate(new Date(state.date.getTime() + 86400000)));

// ---------- Einstellungen ----------
for (const id of ['eye', 'ignore']) $(id).addEventListener('change', () => { if (state.lat != null) setPoint(state.lat, state.lon, false); });

// ---------- Punkt setzen & rechnen ----------
let runId = 0;
async function setPoint(lat, lon, fromUser) {
  state.lat = lat; state.lon = lon;
  if (marker) marker.setLatLng([lat, lon]); else marker = L.marker([lat, lon]).addTo(map);
  updateHash();
  $('results-panel').hidden = false;
  $('coords').innerHTML = `${lat.toFixed(5)}° N<br>${lon.toFixed(5)}° O`;
  const my = ++runId;
  $('status').textContent = 'Berechne …';
  document.body.classList.add('busy');
  try {
    const hz = await computeHorizon(lat, lon, {
      eyeHeight: parseFloat($('eye').value) || 1.5,
      dsmRadius: 1000,
      ignoreRadius: parseFloat($('ignore').value) || 15,
      onStatus: (s) => { if (my === runId) { $('status').textContent = s; mapMsg.show(s); } },
    });
    if (my !== runId) return;
    state.hz = hz;
    state.yearDays = {};
    const inf = hz.info;
    $('meta').textContent = `Bodenhöhe ${Math.round(hz.ground)} m ü. M. (${inf.groundSource}), Augenhöhe ${hz.eye} m · ` +
      `${inf.tiles} Geländekacheln (${(inf.bytes / 1e6).toFixed(1)} MB)` +
      (inf.dsmTiles ? ` · Oberflächenmodell ${inf.dsmTiles} km² bis ${inf.dsmRadius} m (Stand ${inf.dsmYears.join(', ')})` : ' · ohne Bäume/Gebäude') +
      ` · ${(inf.ms / 1000).toFixed(1)} s`;
    $('status').textContent = '';
    renderDay();
    mapMsg.hide();
    // Auf dem Handy direkt zu den Ergebnissen springen
    if (fromUser && window.innerWidth < 700) $('results-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    mapMsg.hide();
    console.error(e);
    if (my === runId) $('status').textContent = 'Fehler: ' + e.message;
  } finally {
    if (my === runId) document.body.classList.remove('busy');
  }
}

// Umschalter
function seg(groupId, onChange) {
  const btns = [...document.querySelectorAll(`#${groupId} button`)];
  btns.forEach((b) => b.addEventListener('click', () => {
    btns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    onChange(b.dataset.v);
  }));
}
seg('tObst', (v) => { state.showObst = v === 'on'; document.body.classList.toggle('no-obst', !state.showObst); renderDay(); });
seg('tZoom', (v) => { state.zoom = v === 'zoom'; renderDay(); });
const activeHorizon = () => (state.showObst ? state.hz.total : state.hz.terrain);

function classify(track, hz) {
  const binMin = 5;
  const bins = Array.from({ length: 1440 / binMin }, () => ({ sun: 0, terrain: 0, obst: 0 }));
  let sun = 0, terr = 0, obst = 0, first = null, last = null, astro = 0;
  for (let i = 0; i < track.el.length; i++) {
    const e = track.el[i];
    if (e <= 0) continue;
    astro += track.stepMin;
    const b = bins[Math.floor((i * track.stepMin) / binMin)];
    const a = track.az[i];
    if (e > horizonAt(state.showObst ? hz.total : hz.terrain, a)) { sun += track.stepMin; b.sun += track.stepMin; if (first === null) first = i; last = i; }
    else if (e > horizonAt(hz.terrain, a)) { obst += track.stepMin; b.obst += track.stepMin; }
    else { terr += track.stepMin; b.terrain += track.stepMin; }
  }
  return { bins, sun, terr, obst, astro, first: first === null ? null : first * track.stepMin, last: last === null ? null : (last + 1) * track.stepMin };
}

function renderDay() {
  const hz = state.hz;
  if (!hz || !state.date) return;
  const d = state.date;
  const track = dayTrack(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), state.lat, state.lon, 1);
  const c = classify(track, hz);
  const y = d.getUTCFullYear();
  const june = dayTrack(y, 5, 21, state.lat, state.lon, 5);
  const refs = [];
  const md = `${d.getUTCMonth()}-${d.getUTCDate()}`;
  if (md !== '5-21') refs.push({ track: june, label: '21. Juni', end: true });
  if (md !== '11-21') refs.push({ track: dayTrack(y, 11, 21, state.lat, state.lon, 5), label: '21. Dez.' });
  drawPanorama($('pano'), hz, track, refs, { showObst: state.showObst, zoom: state.zoom, juneTrack: june });
  $('kSun').textContent = fmtHM(c.sun) + ' h';
  $('kAstro').textContent = fmtHM(c.astro) + ' h';
  $('kTerr').textContent = fmtHM(c.terr) + ' h';
  $('kObst').textContent = fmtHM(c.obst) + ' h';
  $('kFirst').textContent = c.first === null ? '–' : `${fmtHM(c.first)} – ${fmtHM(c.last)}`;
  $('kObstBox').hidden = !state.showObst;
  renderYear();
}

function renderYear() {
  const hz = state.hz;
  const key = state.showObst ? 'obst' : 'terrain';
  if (!state.yearDays[key]) {
    const hor = activeHorizon();
    const days = [];
    const n = +slider.max + 1;
    for (let i = 0; i < n; i++) {
      const dt = new Date(Date.UTC(state.year, 0, 1) + i * 86400000);
      const tr = dayTrack(state.year, dt.getUTCMonth(), dt.getUTCDate(), state.lat, state.lon, 3);
      let eff = 0, astro = 0;
      for (let k = 0; k < tr.el.length; k++) {
        if (tr.el[k] <= 0) continue;
        astro += 3;
        if (tr.el[k] > horizonAt(hor, tr.az[k])) eff += 3;
      }
      days.push({ date: dt, eff, astro });
    }
    state.yearDays[key] = days;
  }
  drawYear($('year'), state.yearDays[key], dayOfYear(state.date), (i) => setDate(new Date(Date.UTC(state.year, 0, 1) + i * 86400000)));
}

// Neu zeichnen bei Grössenänderung (Drehen des Handys)
let rsT = null;
window.addEventListener('resize', () => { clearTimeout(rsT); rsT = setTimeout(renderDay, 200); });

// ---------- URL (#lat,lon,datum) zum Teilen ----------
function updateHash() {
  const nav = $('navKarte');
  if (state.lat == null) {
    if (nav && dateInput.value) nav.href = `karte.html#d=${dateInput.value}`;
    return;
  }
  history.replaceState(null, '', `#${state.lat.toFixed(5)},${state.lon.toFixed(5)},${dateInput.value}`);
  // Schattenkarte am selben Ort und Datum öffnen
  if (nav) nav.href = `karte.html#lat=${state.lat.toFixed(5)}&lon=${state.lon.toFixed(5)}&z=16&d=${dateInput.value}&mlat=${state.lat.toFixed(5)}&mlon=${state.lon.toFixed(5)}`;
}

// ---------- Start ----------
(function init() {
  const m = location.hash.slice(1).split(',');
  const now = new Date();
  let d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  if (m[2] && /^\d{4}-\d{2}-\d{2}$/.test(m[2])) d = new Date(m[2] + 'T00:00:00Z');
  setDate(d);
  const lat = parseFloat(m[0]), lon = parseFloat(m[1]);
  // Ohne Ort im Link: Eigenthal LU (swisstopo-Namensverzeichnis)
  const [la, lo] = Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : [47.00739, 8.21856];
  map.setView([la, lo], 14); setPoint(la, lo, false); reverseLabel(la, lo);
})();
