# Sonnenstand

Wie lange kann an einem Punkt in der Schweiz die Sonne scheinen, nur aufgrund von Gelände, Bäumen und Gebäuden (ohne Wetter)?

Statische Web-App, läuft komplett im Browser, gehostet auf GitHub Pages. Alle Geodaten kommen direkt von den Diensten des Bundes (swisstopo).

## Funktionen (Prototyp)

1. Punkt per Karte oder Adresssuche wählen.
2. Horizont aus Gelände (bis 150 km) und Oberflächenmodell (Bäume, Gebäude bis 1 km).
3. Sonnenbahn des gewählten Tages im Panorama, Histogramm in 5-Minuten-Schritten, Jahresübersicht.

Geplant: Schattenkarte mit Zeitschieber und Tagesablauf (Funktion 2), Panorama-Sicht mit Berglinie (Funktion 3).

## Datenquellen

- Gelände: swisstopo Terrain-Dienst (Quantized Mesh), https://docs.geo.admin.ch/visualize-data/terrain-service.html
- Oberflächenmodell: swissSURFACE3D Raster (COG via STAC), https://www.swisstopo.admin.ch/en/height-model-swisssurface3d-raster
- Bodenhöhe: swissALTI3D (COG via STAC)
- Karte: swisstopo WMTS (Landeskarte, SWISSIMAGE)
- Adresssuche: swisstopo SearchServer

Daten © swisstopo. Nutzung gemäss den Nutzungsbedingungen der BGDI (https://www.geo.admin.ch/en/general-terms-of-use-fsdi).

## Bibliotheken (selbst gehostet unter `vendor/`)

- Leaflet 1.9.4 (BSD-2-Clause)
- geotiff.js 3.0.5 (MIT)

## Grenzen

- Sonnenstand nach NOAA-Formeln, Zeitzone Europe/Zurich.
- Wald gilt ganzjährig als undurchsichtig.
- WGS84↔LV95 mit swisstopo-Näherungsformeln (Meter-Genauigkeit).
