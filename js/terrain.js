// Gelände aus dem swisstopo Terrain-Dienst (Quantized Mesh 1.0, TMS, EPSG:4326).
// Doku: https://docs.geo.admin.ch/visualize-data/terrain-service.html
// Kacheln werden dekodiert und auf ein regelmässiges Raster (GRID x GRID) gerastert,
// damit Höhen schnell bilinear abgefragt werden können.

const BASE = 'https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/';
const GRID = 129;

let layerInfo = null;
const cache = new Map(); // key "z/x/y" -> Promise<tile|null>

async function getLayer() {
  if (!layerInfo) {
    layerInfo = fetch(BASE + 'layer.json').then((r) => {
      if (!r.ok) throw new Error('Terrain layer.json: HTTP ' + r.status);
      return r.json();
    });
  }
  return layerInfo;
}

export function tileSizeDeg(z) {
  return 180 / Math.pow(2, z);
}

export function tileXY(lat, lon, z) {
  const s = tileSizeDeg(z);
  return [Math.floor((lon + 180) / s), Math.floor((lat + 90) / s)];
}

function zigzag(v) {
  return (v >> 1) ^ -(v & 1);
}

// Dekodiert eine Quantized-Mesh-Kachel und rastert sie.
export function decodeQuantizedMesh(buf) {
  const dv = new DataView(buf);
  const minH = dv.getFloat32(24, true);
  const maxH = dv.getFloat32(28, true);
  const vc = dv.getUint32(88, true);
  let pos = 92;
  const raw = new Uint16Array(buf, pos, vc * 3);
  pos += vc * 6;
  const u = new Float32Array(vc);
  const v = new Float32Array(vc);
  const h = new Float32Array(vc);
  let uu = 0, vv = 0, hh = 0;
  const hs = (maxH - minH) / 32767;
  for (let i = 0; i < vc; i++) {
    uu += zigzag(raw[i]);
    vv += zigzag(raw[vc + i]);
    hh += zigzag(raw[2 * vc + i]);
    u[i] = uu / 32767;
    v[i] = vv / 32767;
    h[i] = minH + hh * hs;
  }
  let idx;
  let tc;
  if (vc > 65536) {
    if (pos % 4) pos += 4 - (pos % 4);
    tc = dv.getUint32(pos, true); pos += 4;
    idx = new Uint32Array(buf.slice(pos, pos + tc * 12));
  } else {
    if (pos % 2) pos += 1;
    tc = dv.getUint32(pos, true); pos += 4;
    idx = new Uint16Array(buf.slice(pos, pos + tc * 6));
  }
  // High-Water-Mark-Dekodierung der Indizes
  const tri = new Uint32Array(tc * 3);
  let highest = 0;
  for (let i = 0; i < tri.length; i++) {
    const code = idx[i];
    tri[i] = highest - code;
    if (code === 0) highest++;
  }
  return { grid: rasterize(u, v, h, tri), minH, maxH, vc, tc };
}

function rasterize(u, v, h, tri) {
  const n = GRID - 1;
  const g = new Float32Array(GRID * GRID).fill(NaN);
  const eps = 1e-6;
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t], b = tri[t + 1], c = tri[t + 2];
    const ax = u[a] * n, ay = v[a] * n, bx = u[b] * n, by = v[b] * n, cx = u[c] * n, cy = v[c] * n;
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - eps));
    const x1 = Math.min(n, Math.floor(Math.max(ax, bx, cx) + eps));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - eps));
    const y1 = Math.min(n, Math.floor(Math.max(ay, by, cy) + eps));
    if (x0 > x1 || y0 > y1) continue;
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-12) continue;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det;
        const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -eps || l2 < -eps || l3 < -eps) continue;
        g[y * GRID + x] = l1 * h[a] + l2 * h[b] + l3 * h[c];
      }
    }
  }
  // Lücken (sollten selten sein) mit Nachbarwerten füllen
  for (let pass = 0; pass < 4; pass++) {
    let missing = 0;
    for (let i = 0; i < g.length; i++) {
      if (!Number.isNaN(g[i])) continue;
      const x = i % GRID, y = (i / GRID) | 0;
      let s = 0, k = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx > n || yy > n) continue;
        const w = g[yy * GRID + xx];
        if (!Number.isNaN(w)) { s += w; k++; }
      }
      if (k) g[i] = s / k; else missing++;
    }
    if (!missing) break;
  }
  return g;
}

async function fetchTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    const layer = await getLayer();
    const tpl = layer.tiles[0];
    const url = BASE + tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{version}', layer.version);
    try {
      const r = await fetch(url);
      if (!r.ok) return null;
      const buf = await r.arrayBuffer();
      if (buf.byteLength < 100) return null;
      const t = decodeQuantizedMesh(buf);
      t.z = z; t.x = x; t.y = y; t.bytes = buf.byteLength;
      return t;
    } catch (e) {
      console.warn('Terrain-Kachel fehlgeschlagen', key, e);
      return null;
    }
  })();
  cache.set(key, p);
  return p;
}

// Lädt alle Kacheln einer Stufe, die einen Ring [d0, d1] (Meter) um den Punkt schneiden.
export async function prefetchRing(lat, lon, z, d0, d1, onProgress) {
  const s = tileSizeDeg(z);
  const mLat = 111320;
  const mLon = 111320 * Math.cos((lat * Math.PI) / 180);
  const latMin = lat - d1 / mLat, latMax = lat + d1 / mLat;
  const lonMin = lon - d1 / mLon, lonMax = lon + d1 / mLon;
  const [x0, y0] = tileXY(latMin, lonMin, z);
  const [x1, y1] = tileXY(latMax, lonMax, z);
  const jobs = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const w = -180 + x * s, e = w + s, so = -90 + y * s, n = so + s;
      // min/max Distanz Punkt-Rechteck
      const dx = Math.max(w - lon, 0, lon - e) * mLon;
      const dy = Math.max(so - lat, 0, lat - n) * mLat;
      const dMin = Math.hypot(dx, dy);
      const fx = Math.max(Math.abs(lon - w), Math.abs(lon - e)) * mLon;
      const fy = Math.max(Math.abs(lat - so), Math.abs(lat - n)) * mLat;
      const dMax = Math.hypot(fx, fy);
      if (dMin <= d1 && dMax >= d0) jobs.push([z, x, y]);
    }
  }
  let done = 0;
  const results = [];
  const conc = 6;
  let i = 0;
  async function worker() {
    while (i < jobs.length) {
      const j = jobs[i++];
      let t = await fetchTile(...j);
      // Fallback auf gröbere Stufe, falls die Kachel fehlt (z. B. im Ausland)
      let [zz, xx, yy] = j;
      while (!t && zz > 6) {
        zz--; xx >>= 1; yy >>= 1;
        t = await fetchTile(zz, xx, yy);
      }
      results.push(t);
      done++;
      if (onProgress) onProgress(done, jobs.length);
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  return { count: jobs.length, bytes: results.reduce((a, t) => a + (t ? t.bytes : 0), 0) };
}

// Synchrone Höhenabfrage (nach prefetch). Sucht die Kachel auf Stufe z, sonst gröber.
const resolved = new Map();
export function registerResolved() {
  // Promise-Ergebnisse in eine synchrone Map übernehmen
  const ps = [];
  for (const [k, p] of cache) ps.push(p.then((t) => resolved.set(k, t)));
  return Promise.all(ps);
}

export function heightAt(lat, lon, z) {
  for (let zz = z; zz >= 0; zz--) {
    const [x, y] = tileXY(lat, lon, zz);
    const t = resolved.get(`${zz}/${x}/${y}`);
    if (!t) continue;
    const s = tileSizeDeg(zz);
    const fu = ((lon + 180) / s - x) * (GRID - 1);
    const fv = ((lat + 90) / s - y) * (GRID - 1);
    const i0 = Math.min(GRID - 2, Math.max(0, Math.floor(fu)));
    const j0 = Math.min(GRID - 2, Math.max(0, Math.floor(fv)));
    const a = fu - i0, b = fv - j0;
    const g = t.grid;
    const h00 = g[j0 * GRID + i0], h10 = g[j0 * GRID + i0 + 1];
    const h01 = g[(j0 + 1) * GRID + i0], h11 = g[(j0 + 1) * GRID + i0 + 1];
    return (1 - b) * ((1 - a) * h00 + a * h10) + b * ((1 - a) * h01 + a * h11);
  }
  return NaN;
}

// Lädt alle Kacheln einer Stufe, die ein Rechteck (Grad) schneiden, und macht sie für heightAt verfügbar.
export async function prefetchBox(latMin, lonMin, latMax, lonMax, z) {
  const [x0, y0] = tileXY(latMin, lonMin, z);
  const [x1, y1] = tileXY(latMax, lonMax, z);
  const ps = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      ps.push((async () => {
        let zz = z, xx = x, yy = y;
        let t = await fetchTile(zz, xx, yy);
        while (!t && zz > 6) { zz--; xx >>= 1; yy >>= 1; t = await fetchTile(zz, xx, yy); }
        if (t) resolved.set(`${t.z}/${t.x}/${t.y}`, t);
      })());
    }
  }
  await Promise.all(ps);
}
