#!/bin/sh
# Setzt eine neue Versionsnummer an alle JS/CSS-Verweise, damit Browser keine alten Dateien verwenden.
V=$(date +%Y%m%d%H%M)
cd "$(dirname "$0")/.."
sed -i -E "s#(\.js|\.css)(\?v=[0-9]+)?(['\"])#\1?v=$V\3#g" *.html js/*.js
echo "Version $V"
