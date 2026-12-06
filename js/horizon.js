// Horizontberechnung: für jede Richtung der maximale Höhenwinkel von Gelände (Terrain-Dienst)
// und – im Nahbereich – von Oberfläche (Bäume, Gebäude; swissSURFACE3D Raster).
// Erdkrümmung und Refraktion (Koeffizient k = 0,13, Standardannahme) sind berücksichtigt.

import * as terrain from './terrain.js?v=202612062116';
import { Dsm, groundHeight } from './dsm.js?v=202612062116';
import { wgs84ToLv95 } from './lv95.js?v=202612062116';

const R = 6371000;
const K = 0.13;
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

// Distanzbänder [von, bis, Kachelstufe]. Gröbere Stufen für grössere Distanzen.
// Abgestimmt am 6.12.2026 (Engelberg, Lauterbrunnen, Bern) gegen eine feine Referenz:
// mittlere Abweichung des Horizonts ca. 0,06–0,12°, maximal ca. 0,7°, Datenmenge 1–9 MB.
export const BANDS = [
  [0, 2000, 14],
  [2000, 8000, 11],
  [8000, 25000, 10],
  [25000, 60000, 9],
  [60000, 150000, 8],
];

export const AZ_STEP = 0.5; // Grad
export const N_AZ = 360 / AZ_STEP;

function dest(lat, lon, azDeg, d) {
  const p1 = lat * RAD, l1 = lon * RAD, b = azDeg * RAD, dr = d / R;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
  return [p2 * DEG, l2 * DEG];
}

function bandLevel(bands, d) {
  for (const [a, b, z] of bands) if (d >= a && d < b) return z;
  return bands[bands.length - 1][2];
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * opts: { eyeHeight (m), dsmRadius (m), ignoreRadius (m), onStatus(text) }
 * Rückgabe: { terrain: Float32Array(N_AZ), total: Float32Array(N_AZ), ground, h0, info }
 */
export async function computeHorizon(lat, lon, opts = {}) {
  const eye = opts.eyeHeight ?? 1.5;
  const dsmRadius = opts.dsmRadius ?? 1000;
  const ignore = opts.ignoreRadius ?? 15;
  const status = opts.onStatus || (() => {});
  const bands = opts.bands || BANDS;
  const dMax = bands[bands.length - 1][1];
  const minDist = opts.minDist ?? 0;
  const t0 = performance.now();

  status('Lade Gelände …');
  let tiles = 0, bytes = 0;
  for (const [a, b, z] of bands) {
    if (b <= minDist) continue;
    const r = await terrain.prefetchRing(lat, lon, z, Math.max(a, minDist), b, (d, n) => status(`Lade Gelände (Stufe ${z}): ${d}/${n}`));
    tiles += r.count; bytes += r.bytes;
  }
  await terrain.registerResolved();

  status('Lade Oberflächenmodell (Bäume, Gebäude) …');
  const dsm = new Dsm();
  let dsmTiles = 0;
  if (dsmRadius > 0) {
    try {
      dsmTiles = await dsm.load(lat, lon, dsmRadius, (d, n) => status(`Lade Oberflächenmodell: ${d}/${n}`));
    } catch (e) {
      console.warn('Oberflächenmodell nicht verfügbar', e);
    }
  }

  status('Bestimme Bodenhöhe …');
  let ground = opts.ground ?? NaN;
  if (Number.isNaN(ground)) { try { ground = await groundHeight(lat, lon); } catch (e) { console.warn(e); } }
  const groundSource = Number.isNaN(ground) ? 'Terrain-Dienst' : 'swissALTI3D';
  if (Number.isNaN(ground)) ground = terrain.heightAt(lat, lon, 16);
  const h0 = ground + eye;

  // Lineare Abbildung (Ost, Nord in m lokal) -> LV95 für den Nahbereich
  const [E0, N0] = wgs84ToLv95(lat, lon);
  const [En, Nn] = wgs84ToLv95(lat + 0.001, lon);
  const [Ee, Ne] = wgs84ToLv95(lat, lon + 0.001);
  const mN = 0.001 * 111320, mE = 0.001 * 111320 * Math.cos(lat * RAD);
  // Einheitsvektoren in LV95 für 1 m nach Norden bzw. Osten
  const nE = (En - E0) / mN, nN = (Nn - N0) / mN;
  const eE = (Ee - E0) / mE, eN = (Ne - N0) / mE;

  const terrainH = new Float32Array(N_AZ);
  const totalH = new Float32Array(N_AZ);
  const terrainDist = new Float32Array(N_AZ);
  const curv = (1 - K) / (2 * R);

  for (let i = 0; i < N_AZ; i++) {
    if (i % 60 === 0) { status(`Berechne Horizont … ${Math.round((i / N_AZ) * 100)} %`); await tick(); }
    const az = i * AZ_STEP;
    const sa = Math.sin(az * RAD), ca = Math.cos(az * RAD);
    // Gelände
    let best = -90, bestD = 0;
    for (let d = Math.max(20, minDist); d < dMax;) {
      const [la, lo] = d < 20000 ? [lat + (d * ca) / 111320, lon + (d * sa) / (111320 * Math.cos(lat * RAD))] : dest(lat, lon, az, d);
      const h = terrain.heightAt(la, lo, bandLevel(bands, d));
      if (!Number.isNaN(h)) {
        const ang = Math.atan((h - h0 - d * d * curv) / d) * DEG;
        if (ang > best) { best = ang; bestD = d; }
      }
      d += d < 500 ? 5 : d * 0.006;
    }
    terrainH[i] = best;
    terrainDist[i] = bestD;
    // Oberfläche (Bäume/Gebäude) im Nahbereich
    let tot = best;
    if (dsm.tiles.length) {
      for (let d = ignore; d <= dsmRadius;) {
        const dn = d * ca, de = d * sa;
        const v = dsm.at(E0 + dn * nE + de * eE, N0 + dn * nN + de * eN);
        if (!Number.isNaN(v)) {
          const ang = Math.atan((v - h0 - d * d * curv) / d) * DEG;
          if (ang > tot) tot = ang;
        }
        d += d < 300 ? 1 : 2;
      }
    }
    totalH[i] = tot;
  }
  const ms = performance.now() - t0;
  status('');
  return {
    terrain: terrainH, total: totalH, terrainDist, ground, h0, eye,
    info: { tiles, bytes, dsmTiles, dsmYears: dsm.years || [], groundSource, ms, dsmRadius, ignore },
  };
}

// Horizontwinkel für einen Azimut (lineare Interpolation).
export function horizonAt(arr, az) {
  const f = (((az % 360) + 360) % 360) / AZ_STEP;
  const i = Math.floor(f) % N_AZ, j = (i + 1) % N_AZ, a = f - Math.floor(f);
  return arr[i] * (1 - a) + arr[j] * a;
}
