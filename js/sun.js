// Sonnenstand nach den NOAA-Formeln (basierend auf Meeus, "Astronomical Algorithms").
// Genauigkeit laut NOAA etwa ±1 Bogenminute für die Jahre 1800–2100 (nicht selbst geprüft).
// Rückgabe: Elevation (wahr, ohne Refraktion) und Azimut (Grad, ab Nord im Uhrzeigersinn).

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

export function sunPosition(date, lat, lon) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const Mr = M * RAD;
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) + Math.sin(3 * Mr) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD));
  const y = Math.tan((eps * RAD) / 2) ** 2;
  const L0r = L0 * RAD;
  const eqTime = 4 * DEG * (y * Math.sin(2 * L0r) - 2 * e * Math.sin(Mr) +
    4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) - 0.5 * y * y * Math.sin(4 * L0r) -
    1.25 * e * e * Math.sin(2 * Mr));
  const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  let tst = (utcMin + eqTime + 4 * lon) % 1440;
  if (tst < 0) tst += 1440;
  const ha = (tst / 4 - 180) * RAD;
  const latr = lat * RAD;
  const cosZ = Math.sin(latr) * Math.sin(decl) + Math.cos(latr) * Math.cos(decl) * Math.cos(ha);
  const elev = 90 - Math.acos(Math.max(-1, Math.min(1, cosZ))) * DEG;
  let az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(latr) - Math.tan(decl) * Math.cos(latr)) * DEG + 180;
  az = (az + 360) % 360;
  return { elevation: elev, azimuth: az };
}

// Atmosphärische Refraktion (NOAA-Näherung), Grad. Eingabe: wahre Elevation in Grad.
export function refraction(h) {
  if (h > 85) return 0;
  const t = Math.tan(h * RAD);
  let r;
  if (h > 5) r = 58.1 / t - 0.07 / t ** 3 + 0.000086 / t ** 5;
  else if (h > -0.575) r = 1735 + h * (-518.2 + h * (103.4 + h * (-12.79 + h * 0.711)));
  else r = -20.774 / t;
  return r / 3600;
}

// UTC-Offset (Minuten) von Europe/Zurich für einen Zeitpunkt.
const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Zurich', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
export function zurichOffsetMinutes(date) {
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}

// Liefert für einen lokalen Kalendertag (Zürcher Zeit) die Sonnenposition jede Minute.
// Index i = Minute seit lokaler Mitternacht (0..1439). Elevation inkl. Refraktion (scheinbar).
export function dayTrack(year, month0, day, lat, lon, stepMin = 1) {
  const noonUtc = new Date(Date.UTC(year, month0, day, 11, 0));
  const off = zurichOffsetMinutes(noonUtc);
  const n = Math.floor(1440 / stepMin);
  const el = new Float32Array(n);
  const az = new Float32Array(n);
  const base = Date.UTC(year, month0, day, 0, 0) - off * 60000;
  for (let i = 0; i < n; i++) {
    const d = new Date(base + i * stepMin * 60000);
    const p = sunPosition(d, lat, lon);
    el[i] = p.elevation + refraction(p.elevation);
    az[i] = p.azimuth;
  }
  return { el, az, stepMin, utcOffsetMin: off };
}
