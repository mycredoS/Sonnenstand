// Diagramme als SVG (ohne externe Bibliothek).
import { horizonAt } from './horizon.js?v=202612062054';

const NS = 'http://www.w3.org/2000/svg';
function el(name, attrs = {}, parent) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
function clear(svg) { while (svg.firstChild) svg.removeChild(svg.firstChild); }
// Zeichenbreite = tatsächliche Breite in CSS-Pixeln, damit Schrift auf dem Handy nicht schrumpft.
function widthOf(svg) { return Math.max(300, Math.round((svg.parentElement && svg.parentElement.clientWidth) || 800)); }
export function fmtHM(min) {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return m === 60 ? `${h + 1}:00` : `${h}:${String(m).padStart(2, '0')}`;
}
const AZ_LABEL = { 0: 'N', 45: 'NO', 90: 'O', 135: 'SO', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW', 360: 'N' };

// Tooltip-Helfer
function tooltip(container) {
  let tip = container.querySelector('.tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; container.appendChild(tip); }
  return {
    show(html, x, y) {
      tip.innerHTML = html; tip.style.display = 'block';
      const cw = container.clientWidth;
      const tw = tip.offsetWidth;
      tip.style.left = Math.min(cw - tw - 4, Math.max(4, x + 12)) + 'px';
      tip.style.top = Math.max(0, y - 40) + 'px';
    },
    hide() { tip.style.display = 'none'; },
  };
}

/**
 * Panorama: Horizont (Gelände grau, Bäume/Gebäude grün) und Sonnenbahn des Tages.
 * hz: Ergebnis computeHorizon; track: dayTrack; refs: [{track, label}] (Sonnenwenden)
 */
export function drawPanorama(svg, hz, track, refs = [], opts = {}) {
  clear(svg);
  const showObst = opts.showObst !== false;
  const hzTot = showObst ? hz.total : hz.terrain;
  const W = widthOf(svg), H = W < 600 ? 260 : 300, ml = 34, mr = 6, mt = 18, mb = 26;
  const narrow = W < 600;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  // y-Achse: «Totale» = bis zum Höchststand am 21. Juni, «Zoom» = bis zum Höchststand des gewählten Tages
  let peak = 0;
  const scaleTrack = opts.zoom ? track : (opts.juneTrack || track);
  for (const v of scaleTrack.el) peak = Math.max(peak, v);
  const stepE = opts.zoom ? 5 : 10;
  const maxEl = Math.min(90, Math.max(10, Math.ceil((peak + 2) / stepE) * stepE));
  const minEl = -5;
  const x = (az) => ml + (az / 360) * (W - ml - mr);
  const y = (e) => mt + ((maxEl - e) / (maxEl - minEl)) * (H - mt - mb);

  // Zeichnungen auf die Plotfläche beschneiden
  const cid = 'clip-' + svg.id;
  const defs = el('defs', {}, svg);
  const cp = el('clipPath', { id: cid }, defs);
  el('rect', { x: ml, y: mt, width: W - ml - mr, height: H - mt - mb }, cp);
  const axes = el('g', {}, svg);
  const g = el('g', { 'clip-path': `url(#${cid})` }, svg);
  // Raster
  for (let e = 0; e <= maxEl; e += stepE) {
    el('line', { x1: ml, x2: W - mr, y1: y(e), y2: y(e), class: e === 0 ? 'axis0' : 'grid' }, axes);
    el('text', { x: ml - 4, y: y(e) + 4, class: 'lab', 'text-anchor': 'end' }, axes).textContent = e + '°';
  }
  for (const [az, t] of Object.entries(AZ_LABEL)) {
    if (narrow && +az % 90 !== 0) continue;
    el('line', { x1: x(+az), x2: x(+az), y1: mt, y2: H - mb, class: 'grid' }, axes);
    el('text', { x: x(+az), y: H - 8, class: 'lab', 'text-anchor': 'middle' }, axes).textContent = t;
  }
  // Flächen: Bäume/Gebäude (grün) unter Gelände (grau)
  const n = hz.total.length;
  const poly = (arr) => {
    let d = `M${x(0)},${y(minEl)}`;
    for (let i = 0; i <= n; i++) d += `L${x((i * 360) / n)},${y(Math.max(minEl, arr[i % n]))}`;
    return d + `L${x(360)},${y(minEl)}Z`;
  };
  if (showObst) el('path', { d: poly(hz.total), class: 'area-obst' }, g);
  el('path', { d: poly(hz.terrain), class: 'area-terrain' }, g);

  // Referenzbahnen (Sonnenwenden); Beschriftung links unter dem Aufgangspunkt,
  // damit sie die Stundenmarken des gewählten Tages nicht überdeckt.
  for (const r of refs) {
    const pts = [];
    for (let i = 0; i < r.track.el.length; i += 5) if (r.track.el[i] > minEl) pts.push([r.track.az[i], r.track.el[i]]);
    drawPath(g, pts, 'ref-path', x, y);
    // Juni-Kurve am Untergangspunkt (rechts), Dezember-Kurve am Aufgangspunkt (links) beschriften
    const atEnd = r.end === true;
    let si = atEnd ? r.track.el.length - 1 - [...r.track.el].reverse().findIndex((v) => v > 0) : r.track.el.findIndex((v) => v > 0);
    if (si < 0 || si >= r.track.el.length) continue;
    el('text', { x: x(r.track.az[si]) + (atEnd ? 4 : -4), y: y(0) + 14, class: 'lab ref-lab halo', 'text-anchor': atEnd ? 'start' : 'end' }, g).textContent = r.label;
  }

  // Sonnenbahn des Tages: sichtbar (gelb) / verdeckt (gestrichelt)
  let seg = [], vis = null;
  const flush = () => { if (seg.length > 1) drawPath(g, seg, vis ? 'sun-path' : 'sun-blocked', x, y); };
  const labels = el('g', {}, svg);
  for (let i = 0; i < track.el.length; i++) {
    const e = track.el[i], a = track.az[i];
    if (e < minEl) { flush(); seg = []; vis = null; continue; }
    const v = e > horizonAt(hzTot, a);
    if (vis !== null && v !== vis) { seg.push([a, e]); flush(); seg = [[a, e]]; } else seg.push([a, e]);
    vis = v;
  }
  flush();
  // Stundenmarken
  const perH = 60 / track.stepMin;
  for (let i = 0; i < track.el.length; i += perH) {
    const e = track.el[i];
    if (e < 0) continue;
    const vis2 = e > horizonAt(hzTot, track.az[i]);
    el('circle', { cx: x(track.az[i]), cy: y(e), r: 3.5, class: vis2 ? 'hour-dot' : 'hour-dot off' }, labels);
    if (narrow && (i / perH) % 2) continue;
    el('text', { x: x(track.az[i]), y: y(e) - 7, class: 'lab hour-lab halo', 'text-anchor': 'middle' }, labels).textContent = (i / perH) + 'h';
  }

  // Hover: Azimut, Horizontwinkel, Sonne
  const box = svg.parentElement;
  const tip = tooltip(box);
  const hit = el('rect', { x: ml, y: mt, width: W - ml - mr, height: H - mt - mb, fill: 'transparent' }, svg);
  const cross = el('line', { y1: mt, y2: H - mb, class: 'cross', visibility: 'hidden' }, svg);
  hit.addEventListener('pointermove', (ev) => {
    const r = svg.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * W;
    const az = Math.max(0, Math.min(360, ((sx - ml) / (W - ml - mr)) * 360));
    cross.setAttribute('x1', x(az)); cross.setAttribute('x2', x(az)); cross.setAttribute('visibility', 'visible');
    const ht = horizonAt(hz.terrain, az), hto = horizonAt(hz.total, az);
    const di = hz.terrainDist[Math.round(az / (360 / n)) % n];
    let html = `<b>Azimut ${az.toFixed(0)}°</b><br>Gelände: ${ht.toFixed(1)}° (${(di / 1000).toFixed(1)} km)`;
    if (showObst && hto > ht + 0.05) html += `<br>Bäume/Gebäude: ${hto.toFixed(1)}°`;
    tip.show(html, ev.clientX - box.getBoundingClientRect().left, ev.clientY - box.getBoundingClientRect().top);
  });
  hit.addEventListener('pointerleave', () => { tip.hide(); cross.setAttribute('visibility', 'hidden'); });
}

function drawPath(g, pts, cls, x, y) {
  let d = '';
  for (let i = 0; i < pts.length; i++) {
    const [a, e] = pts[i];
    // Sprung über Nord (360->0) nicht verbinden
    const jump = i > 0 && Math.abs(a - pts[i - 1][0]) > 180;
    d += (i === 0 || jump ? 'M' : 'L') + x(a).toFixed(1) + ',' + y(e).toFixed(1);
  }
  el('path', { d, class: cls }, g);
}

/**
 * Histogramm in 5-Minuten-Klassen: Minuten mit Sonne / verdeckt durch Gelände / durch Bäume+Gebäude.
 * bins: [{sun, terrain, obst}] (Minuten, Länge 288)
 */
export function drawHistogram(svg, bins, binMin = 5) {
  clear(svg);
  const W = widthOf(svg), H = W < 600 ? 190 : 220, ml = 40, mr = 14, mt = 10, mb = 26;
  const narrow = W < 600;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  // sichtbarer Zeitbereich: erste bis letzte Klasse mit Tageslicht, ±1 h
  let first = bins.findIndex((b) => b.sun + b.terrain + b.obst > 0);
  let last = bins.length - 1 - [...bins].reverse().findIndex((b) => b.sun + b.terrain + b.obst > 0);
  if (first < 0) { first = 0; last = bins.length - 1; }
  const perH = 60 / binMin;
  const h0 = Math.max(0, Math.floor(first / perH) - 1), h1 = Math.min(24, Math.ceil((last + 1) / perH) + 1);
  const i0 = h0 * perH, i1 = h1 * perH;
  const bw = (W - ml - mr) / (i1 - i0);
  const y = (m) => mt + (1 - m / binMin) * (H - mt - mb);
  const g = el('g', {}, svg);
  for (let m = 0; m <= binMin; m++) {
    el('line', { x1: ml, x2: W - mr, y1: y(m), y2: y(m), class: m === 0 ? 'axis0' : 'grid' }, g);
    el('text', { x: ml - 4, y: y(m) + 4, class: 'lab', 'text-anchor': 'end' }, g).textContent = m === binMin ? `${m} min` : m;
  }
  for (let h = h0; h <= h1; h++) {
    if (narrow && h % 2) continue;
    const xx = ml + (h * perH - i0) * bw;
    el('text', { x: xx, y: H - 8, class: 'lab', 'text-anchor': 'middle' }, g).textContent = h + 'h';
  }
  const gap = bw > 3 ? 1 : 0;
  for (let i = i0; i < i1; i++) {
    const b = bins[i];
    const xx = ml + (i - i0) * bw + gap / 2;
    let acc = 0;
    for (const [k, cls] of [['sun', 'bar-sun'], ['obst', 'bar-obst'], ['terrain', 'bar-terrain']]) {
      const v = b[k];
      if (v <= 0) continue;
      el('rect', { x: xx, y: y(acc + v), width: Math.max(0.5, bw - gap), height: y(acc) - y(acc + v), class: cls }, g);
      acc += v;
    }
  }
  const box = svg.parentElement;
  const tip = tooltip(box);
  const hit = el('rect', { x: ml, y: mt, width: W - ml - mr, height: H - mt - mb, fill: 'transparent' }, svg);
  hit.addEventListener('pointermove', (ev) => {
    const r = svg.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * W;
    const i = Math.max(i0, Math.min(i1 - 1, i0 + Math.floor((sx - ml) / bw)));
    const b = bins[i];
    const t0 = i * binMin;
    let html = `<b>${fmtHM(t0)}–${fmtHM(t0 + binMin)}</b>`;
    if (b.sun + b.terrain + b.obst === 0) html += '<br>Sonne unter dem Horizont';
    else html += `<br>Sonne: ${b.sun} min<br>verdeckt durch Gelände: ${b.terrain} min<br>verdeckt durch Bäume/Gebäude: ${b.obst} min`;
    tip.show(html, ev.clientX - box.getBoundingClientRect().left, ev.clientY - box.getBoundingClientRect().top);
  });
  hit.addEventListener('pointerleave', () => tip.hide());
}

/**
 * Jahresübersicht: effektive Sonnenstunden pro Tag (Fläche) und astronomisch mögliche (Linie).
 * days: [{date: Date, eff, astro}] Minuten; selIndex = gewählter Tag; onPick(i)
 */
export function drawYear(svg, days, selIndex, onPick) {
  clear(svg);
  const W = widthOf(svg), H = W < 600 ? 180 : 200, ml = 34, mr = 6, mt = 18, mb = 26;
  const narrow = W < 600;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const maxH = Math.ceil(Math.max(...days.map((d) => d.astro)) / 60 / 2) * 2;
  const x = (i) => ml + (i / (days.length - 1)) * (W - ml - mr);
  const y = (min) => mt + (1 - min / 60 / maxH) * (H - mt - mb);
  const g = el('g', {}, svg);
  for (let h = 0; h <= maxH; h += 2) {
    el('line', { x1: ml, x2: W - mr, y1: y(h * 60), y2: y(h * 60), class: h === 0 ? 'axis0' : 'grid' }, g);
    el('text', { x: ml - 4, y: y(h * 60) + 4, class: 'lab', 'text-anchor': 'end' }, g).textContent = h + 'h';
  }
  const MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  days.forEach((d, i) => {
    if (d.date.getUTCDate() === 1) {
      el('line', { x1: x(i), x2: x(i), y1: mt, y2: H - mb, class: 'grid' }, g);
      el('text', { x: x(i) + 2, y: H - 8, class: 'lab' }, g).textContent = narrow ? MON[d.date.getUTCMonth()][0] : MON[d.date.getUTCMonth()];
    }
  });
  let area = `M${x(0)},${y(0)}`;
  days.forEach((d, i) => { area += `L${x(i)},${y(d.eff)}`; });
  area += `L${x(days.length - 1)},${y(0)}Z`;
  el('path', { d: area, class: 'year-eff' }, g);
  let line = '';
  days.forEach((d, i) => { line += (i ? 'L' : 'M') + x(i) + ',' + y(d.astro); });
  el('path', { d: line, class: 'year-astro' }, g);
  // Direktbeschriftung
  const mid = Math.floor(days.length / 2);
  el('text', { x: x(mid), y: y(days[mid].astro) - 6, class: 'lab', 'text-anchor': 'middle' }, g).textContent = 'ohne Hindernisse';
  el('text', { x: x(mid), y: y(days[mid].eff / 2) + 4, class: 'lab lab-strong', 'text-anchor': 'middle' }, g).textContent = 'effektiv möglich';
  // Auswahl
  const sel = el('line', { x1: x(selIndex), x2: x(selIndex), y1: mt, y2: H - mb, class: 'sel' }, g);
  const box = svg.parentElement;
  const tip = tooltip(box);
  const hit = el('rect', { x: ml, y: mt, width: W - ml - mr, height: H - mt - mb, fill: 'transparent', style: 'cursor:pointer' }, svg);
  const idxOf = (ev) => {
    const r = svg.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * W;
    return Math.max(0, Math.min(days.length - 1, Math.round(((sx - ml) / (W - ml - mr)) * (days.length - 1))));
  };
  hit.addEventListener('pointermove', (ev) => {
    const i = idxOf(ev);
    const d = days[i];
    tip.show(`<b>${d.date.getUTCDate()}. ${MON[d.date.getUTCMonth()]}</b><br>effektiv: ${fmtHM(d.eff)} h<br>ohne Hindernisse: ${fmtHM(d.astro)} h`,
      ev.clientX - box.getBoundingClientRect().left, ev.clientY - box.getBoundingClientRect().top);
  });
  hit.addEventListener('pointerleave', () => tip.hide());
  hit.addEventListener('click', (ev) => onPick && onPick(idxOf(ev)));
  return sel;
}
