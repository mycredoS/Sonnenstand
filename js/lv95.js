// Näherungsformeln WGS84 <-> LV95 (swisstopo, "Näherungslösungen für die direkte
// Transformation CH1903 <=> WGS84"). Genauigkeit im Meterbereich, für diese Anwendung
// ausreichend (Annahme: Fehler ~1 m beeinflusst den Horizont praktisch nicht).

export function wgs84ToLv95(lat, lon) {
  const phi = (lat * 3600 - 169028.66) / 10000;
  const lam = (lon * 3600 - 26782.5) / 10000;
  const E = 2600072.37 + 211455.93 * lam - 10938.51 * lam * phi - 0.36 * lam * phi * phi - 44.54 * lam ** 3;
  const N = 1200147.07 + 308807.95 * phi + 3745.25 * lam * lam + 76.63 * phi * phi -
    194.56 * lam * lam * phi + 119.79 * phi ** 3;
  return [E, N];
}

export function lv95ToWgs84(E, N) {
  const y = (E - 2600000) / 1e6;
  const x = (N - 1200000) / 1e6;
  const lam = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y ** 3;
  const phi = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.014 * x ** 3;
  return [(phi * 100) / 36, (lam * 100) / 36];
}
