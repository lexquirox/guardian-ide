#!/bin/sh
# Corre EN EL SERVIDOR. Recorre los instaladores de una versión y escribe
# descargas.json (lo lee la página comercial para mostrar los botones de descarga
# con tamaño y huella SHA-256). Solo usa herramientas POSIX + sha256sum.
#
# Uso: actualizar-manifiesto.sh /var/www/guardian/descargas 0.1.0
set -eu
DIR="$1"
VERSION="$2"
OUT="$DIR/descargas.json"
TMP="$OUT.tmp"

plataforma() {
  case "$1" in
    *-mac-*.dmg) echo "macos|dmg" ;;
    *-win-*.exe) echo "windows|exe" ;;
    *-linux-*.AppImage) echo "linux|appimage" ;;
    *-linux-*.deb) echo "linux|deb" ;;
    *android*.apk) echo "android|apk" ;;
    *) echo "" ;;
  esac
}

arquitectura() {
  case "$1" in
    *arm64*|*aarch64*) echo "arm64" ;;
    *x64*|*amd64*|*x86_64*) echo "x64" ;;
    *) echo "universal" ;;
  esac
}

{
  printf '{\n  "version": "%s",\n  "fecha": "%s",\n  "archivos": [' "$VERSION" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  first=1
  for f in "$DIR/$VERSION"/*; do
    [ -f "$f" ] || continue
    name="$(basename "$f")"
    info="$(plataforma "$name")"
    [ -n "$info" ] || continue
    plat="${info%%|*}"
    tipo="${info#*|}"
    size="$(wc -c < "$f" | tr -d ' ')"
    sha="$(sha256sum "$f" | cut -d' ' -f1)"
    [ "$first" -eq 1 ] || printf ','
    first=0
    printf '\n    { "plataforma": "%s", "tipo": "%s", "arch": "%s", "archivo": "%s/%s", "bytes": %s, "sha256": "%s" }' \
      "$plat" "$tipo" "$(arquitectura "$name")" "$VERSION" "$name" "$size" "$sha"
  done
  printf '\n  ]\n}\n'
} > "$TMP"
mv "$TMP" "$OUT"
chmod 644 "$OUT"
echo "Manifiesto actualizado: $OUT"
