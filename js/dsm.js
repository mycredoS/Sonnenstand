// Nahbereich aus Cloud Optimized GeoTIFFs von swisstopo (1-km-Kacheln, LV95):
//  - swissSURFACE3D Raster: Oberfläche mit Bäumen und Gebäuden (0,5 m; Übersichten 1 m, 2 m)
//  - swissALTI3D: Gelände ohne Bäume/Gebäude (für die Bodenhöhe des Standorts)
// Kacheln werden über die STAC-API gefunden: https://data.geo.admin.ch/api/stac/v0.9/
// Benötigt window.GeoTIFF (geotiff.js, vendor/geotiff/geotiff.js).

import { wgs84ToLv95, lv95ToWgs84 } from './lv95.js?v=202612071214';

const STAC = 'https://data.geo.admin.ch/api/stac/v0.9/collections/';

async function stacLatest(collection, eMin, nMin, eMax, nMax, assetPattern) {
  const [la0, lo0] = lv95ToWgs84(eMin, nMin);
  const [la1, lo1] = lv95ToWgs84(eMax, nMax);
  const [la2, lo2] = lv95ToWgs84(eMin, nMax);
  const [la3, lo3] = lv95ToWgs84(eMax, nMin);
  const bbox = [Math.min(lo0, lo1, lo2, lo3), Math.min(la0, la1, la2, la3), Math.max(lo0, lo1, lo2, lo3), Math.max(la0, la1, la2, la3)];
  let url = `${STAC}${collection}/items?bbox=${bbox.map((v) => v.toFixed(6)).join(',')}&limit=100`;
  const best = new Map(); // "2600-1198" -> {year, href}
  for (let page = 0; url && page < 5; page++) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`STAC ${collection}: HTTP ${r.status}`);
    const j = await r.json();
    for (const f of j.features) {
      const key = f.id.split('_').pop();
      const year = Date.parse(f.properties.datetime);
      const a = Object.values(f.assets).find((x) => assetPattern.test(x.href));
      if (!a) continue;
      const prev = best.get(key);
      if (!prev || year > prev.year) best.set(key, { year, href: a.href, key });
    }
    const next = (j.links || []).find((l) => l.rel === 'next');
    url = next ? next.href : null;
  }
  return best;
}

export class Dsm {
  constructor() {
    this.tiles = []; // {E0, N1, res, w, h, data}
  }

  // Lädt Oberflächenmodell im Radius (m) um den Punkt. Auflösung abhängig von Distanz.
  async load(lat, lon, radius, onProgress) {
    const [E, N] = wgs84ToLv95(lat, lon);
    const best = await stacLatest('ch.swisstopo.swisssurface3d-raster', E - radius, N - radius, E + radius, N + radius, /_0\.5_2056_\d+\.tif$/);
    const list = [...best.values()].filter((t) => {
      const [ek, nk] = t.key.split('-').map(Number);
      const dx = Math.max(ek * 1000 - E, 0, E - (ek + 1) * 1000);
      const dy = Math.max(nk * 1000 - N, 0, N - (nk + 1) * 1000);
      t.dMin = Math.hypot(dx, dy);
      t.ek = ek; t.nk = nk;
      return t.dMin <= radius;
    });
    let done = 0;
    const out = await Promise.all(list.map(async (t) => {
      try {
        const tiff = await window.GeoTIFF.fromUrl(t.href);
        const count = await tiff.getImageCount();
        // Bild 0 = 0,5 m, 1 = 1 m, 2 = 2 m
        const want = t.dMin < 300 ? 1 : 2;
        const img = await tiff.getImage(Math.min(want, count - 1));
        const w = img.getWidth(), h = img.getHeight();
        const ras = await img.readRasters({ samples: [0] });
        done++;
        if (onProgress) onProgress(done, list.length);
        return { E0: t.ek * 1000, N1: (t.nk + 1) * 1000, res: 1000 / w, w, h, data: ras[0], year: new Date(t.year).getUTCFullYear() };
      } catch (e) {
        console.warn('DSM-Kachel fehlgeschlagen', t.href, e);
        return null;
      }
    }));
    this.tiles = out.filter(Boolean);
    this.years = [...new Set(this.tiles.map((t) => t.year))].sort();
    return this.tiles.length;
  }

  // Lädt alle 1-km-Kacheln, die das LV95-Rechteck schneiden; res = gewünschte Auflösung (m).
  async loadBox(e0, n0, e1, n1, res, onProgress) {
    const best = await stacLatest('ch.swisstopo.swisssurface3d-raster', e0, n0, e1, n1, /_0\.5_2056_\d+\.tif$/);
    const list = [...best.values()].filter((t) => {
      const [ek, nk] = t.key.split('-').map(Number);
      t.ek = ek; t.nk = nk;
      return (ek + 1) * 1000 > e0 && ek * 1000 < e1 && (nk + 1) * 1000 > n0 && nk * 1000 < n1;
    });
    let done = 0;
    const want = res < 1.5 ? 1 : 2; // Übersicht 1 m oder 2 m
    const out = await Promise.all(list.map(async (t) => {
      try {
        const tiff = await window.GeoTIFF.fromUrl(t.href);
        const count = await tiff.getImageCount();
        const img = await tiff.getImage(Math.min(want, count - 1));
        const w = img.getWidth(), h = img.getHeight();
        const ras = await img.readRasters({ samples: [0] });
        done++;
        if (onProgress) onProgress(done, list.length);
        return { E0: t.ek * 1000, N1: (t.nk + 1) * 1000, res: 1000 / w, w, h, data: ras[0], year: new Date(t.year).getUTCFullYear() };
      } catch (e) {
        console.warn('DSM-Kachel fehlgeschlagen', t.href, e);
        return null;
      }
    }));
    this.tiles = out.filter(Boolean);
    this.years = [...new Set(this.tiles.map((t) => t.year))].sort();
    this.index = new Map(this.tiles.map((t) => [`${t.E0 / 1000}-${t.N1 / 1000 - 1}`, t]));
    return this.tiles.length;
  }

  // Höhe (m) an LV95-Koordinate, NaN wenn keine Daten.
  at(E, N) {
    const ek = Math.floor(E / 1000), nk = Math.floor(N / 1000);
    const cand = this.index ? [this.index.get(`${ek}-${nk}`)].filter(Boolean) : this.tiles;
    for (const t of cand) {
      if (t.E0 !== ek * 1000 || t.N1 !== (nk + 1) * 1000) continue;
      const fx = (E - t.E0) / t.res - 0.5;
      const fy = (t.N1 - N) / t.res - 0.5;
      const x = Math.min(t.w - 1, Math.max(0, Math.round(fx)));
      const y = Math.min(t.h - 1, Math.max(0, Math.round(fy)));
      const v = t.data[y * t.w + x];
      return v < -1000 ? NaN : v;
    }
    return NaN;
  }
}

// Bodenhöhe aus swissALTI3D (2 m) am Punkt. Gibt NaN zurück, wenn ausserhalb der Schweiz.
export async function groundHeight(lat, lon) {
  const [E, N] = wgs84ToLv95(lat, lon);
  const best = await stacLatest('ch.swisstopo.swissalti3d', E - 1, N - 1, E + 1, N + 1, /_2_2056_\d+\.tif$/);
  const key = `${Math.floor(E / 1000)}-${Math.floor(N / 1000)}`;
  const t = best.get(key);
  if (!t) return NaN;
  const tiff = await window.GeoTIFF.fromUrl(t.href);
  const img = await tiff.getImage(0);
  const res = 1000 / img.getWidth();
  const px = Math.floor((E - Math.floor(E / 1000) * 1000) / res);
  const py = Math.floor(((Math.floor(N / 1000) + 1) * 1000 - N) / res);
  const r = await img.readRasters({ window: [px, py, px + 1, py + 1], samples: [0] });
  const v = r[0][0];
  return v < -1000 ? NaN : v;
}
