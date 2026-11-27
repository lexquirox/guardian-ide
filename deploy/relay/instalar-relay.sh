#!/usr/bin/env bash
# Instala o actualiza el relay de Guardian en el servidor web. Ejecútalo como root.
#
#   sudo bash instalar-relay.sh guardian.info-mat.com /ruta/guardian-relay.mjs [--puerto 8086]
#
# - Usuario de sistema "guardian-relay" sin shell ni carpeta personal.
# - Código en /opt/guardian-relay (de root, solo lectura para el servicio).
# - Estado en /var/lib/guardian-relay (solo hashes de secretos y tokens, permisos 0700).
# - Servicio systemd endurecido que escucha solo en 127.0.0.1.
set -euo pipefail

DOMINIO="${1:?Uso: instalar-relay.sh dominio archivo.mjs [--puerto N]}"
BUNDLE="${2:?Falta el archivo guardian-relay.mjs}"
shift 2
PUERTO="8086"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --puerto) PUERTO="${2:?}"; shift 2 ;;
    *) echo "Opción desconocida: $1"; exit 1 ;;
  esac
done
[[ "$DOMINIO" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Dominio inválido: $DOMINIO"; exit 1; }
[[ "$PUERTO" =~ ^[0-9]{2,5}$ ]] || { echo "Puerto inválido: $PUERTO"; exit 1; }
[ -f "$BUNDLE" ] || { echo "No existe $BUNDLE"; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Ejecútalo con sudo."; exit 1; }
AQUI="$(cd "$(dirname "$0")" && pwd)"

echo "→ Node.js"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  apt-get update -qq
  apt-get install -y -qq nodejs >/dev/null
fi
NODE="$(command -v node)"
echo "   $("$NODE" -v) en $NODE"

echo "→ Usuario y carpetas"
id guardian-relay >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin guardian-relay
install -d -m 755 -o root -g root /opt/guardian-relay
install -m 644 -o root -g root "$BUNDLE" /opt/guardian-relay/guardian-relay.mjs

echo "→ Servicio"
sed -e "s#__DOMINIO__#$DOMINIO#g" -e "s#__RELAY_PUERTO__#$PUERTO#g" -e "s#__NODE__#$NODE#g" \
  "$AQUI/guardian-relay.service" > /etc/systemd/system/guardian-relay.service
systemctl daemon-reload
systemctl enable guardian-relay >/dev/null 2>&1
systemctl restart guardian-relay
sleep 1
if curl -fsS "http://127.0.0.1:$PUERTO/relay/health" >/dev/null; then
  echo "Relay en marcha: http://127.0.0.1:$PUERTO (público en https://$DOMINIO/relay/)"
else
  echo "El relay no responde. Revisa: journalctl -u guardian-relay -n 50"
  exit 1
fi
