#!/usr/bin/env bash
# Instala (o actualiza) el sitio de Guardian en un servidor Debian con nginx.
# Ejecútalo EN EL SERVIDOR como root. Dos modos:
#
#   Detrás de tu proxy (Nginx Proxy Manager hace el HTTPS):
#     sudo ./instalar-sitio.sh guardian.info-mat.com --proxy 192.168.1.10 [--puerto 8085] [--sin-www]
#
#   Con certificado propio (este servidor recibe el 80/443 directamente):
#     sudo ./instalar-sitio.sh guardian.info-mat.com --correo tu@correo.com [--sin-www]
#
# Qué hace (idempotente, puedes repetirlo):
#   1. Crea /var/www/guardian/{sitio,descargas} y el usuario "guardian-deploy",
#      que solo puede escribir ahí (lo usa el CI por SSH con llave, sin contraseña).
#   2. Instala el vhost de nginx con cabeceras de seguridad y límite de descargas.
#   3. Modo proxy: escucha en el puerto interno y solo acepta al proxy.
#      Modo directo: obtiene el certificado TLS con certbot y su renovación.
set -euo pipefail

uso() { sed -n 2,16p "$0"; exit 1; }
DOMINIO="${1:-}"; [ -n "$DOMINIO" ] || uso; shift
PROXY=""; PUERTO="8085"; CORREO=""; SIN_WWW=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --proxy) PROXY="${2:?}"; shift 2 ;;
    --puerto) PUERTO="${2:?}"; shift 2 ;;
    --correo) CORREO="${2:?}"; shift 2 ;;
    --sin-www) SIN_WWW=1; shift ;;
    *) uso ;;
  esac
done

[[ "$DOMINIO" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Dominio inválido: $DOMINIO"; exit 1; }
[ -z "$PROXY" ] || [[ "$PROXY" =~ ^[0-9.]+$ ]] || { echo "IP del proxy inválida: $PROXY"; exit 1; }
[[ "$PUERTO" =~ ^[0-9]{2,5}$ ]] || { echo "Puerto inválido: $PUERTO"; exit 1; }
[ -n "$PROXY" ] || [ -n "$CORREO" ] || { echo "Indica --proxy IP (detrás de un proxy) o --correo (certificado propio)."; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Ejecútalo con sudo."; exit 1; }

RAIZ="/var/www/guardian"
AQUI="$(cd "$(dirname "$0")" && pwd)"
VHOST="/etc/nginx/sites-available/$DOMINIO.conf"

echo "→ Paquetes"
apt-get update -qq
if [ -n "$PROXY" ]; then
  apt-get install -y -qq nginx rsync >/dev/null
else
  apt-get install -y -qq nginx certbot python3-certbot-nginx rsync >/dev/null
fi

echo "→ Carpetas y usuario de despliegue"
id guardian-deploy >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash guardian-deploy
mkdir -p "$RAIZ/sitio" "$RAIZ/descargas/desktop" "$RAIZ/app"
# El generador del manifiesto vive fuera de la carpeta pública.
install -m 755 "$AQUI/descargas/actualizar-manifiesto.sh" /usr/local/bin/guardian-manifiesto
chown -R guardian-deploy:www-data "$RAIZ"
chmod -R u=rwX,g=rX,o=rX "$RAIZ"
install -d -m 700 -o guardian-deploy -g guardian-deploy /home/guardian-deploy/.ssh
touch /home/guardian-deploy/.ssh/authorized_keys
chown guardian-deploy:guardian-deploy /home/guardian-deploy/.ssh/authorized_keys
chmod 600 /home/guardian-deploy/.ssh/authorized_keys
# Página provisional mientras no se publique la real (así el proxy ya responde algo).
[ -f "$RAIZ/sitio/index.html" ] || echo '<!doctype html><meta charset="utf-8"><title>Guardian IDE</title><p>Guardian IDE: muy pronto.</p>' > "$RAIZ/sitio/index.html"

echo "→ nginx"
install -m 644 "$AQUI/nginx/guardian-headers.conf" /etc/nginx/snippets/guardian-headers.conf
install -m 644 "$AQUI/nginx/guardian-app-headers.conf" /etc/nginx/snippets/guardian-app-headers.conf

if [ -n "$PROXY" ]; then
  # Un vhost anterior de Guardian (otro dominio) chocaría con este: mismo puerto y misma zona.
  for viejo in /etc/nginx/sites-enabled/*; do
    [ -e "$viejo" ] || continue
    [ "$(readlink -f "$viejo")" = "$VHOST" ] && continue
    if grep -q "zone=guardian_descargas" "$viejo" 2>/dev/null; then echo "   desactivo el vhost anterior: $viejo"; rm -f "$viejo"; fi
  done
  sed -e "s#__DOMINIO__#$DOMINIO#g" -e "s#__RAIZ__#$RAIZ#g" -e "s#__PROXY__#$PROXY#g" -e "s#__PUERTO__#$PUERTO#g" -e "s#__RELAY_PUERTO__#${RELAY_PUERTO:-8086}#g" \
    "$AQUI/nginx/guardian-site-proxy.conf" > "$VHOST"
  ln -sf "$VHOST" "/etc/nginx/sites-enabled/$DOMINIO.conf"
  nginx -t
  systemctl reload nginx
  # Comprobación local (desde 127.0.0.1, permitido).
  code="$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $DOMINIO" "http://127.0.0.1:$PUERTO/" || true)"
  NOMBRES_PROXY="$DOMINIO"
  if [ -z "$SIN_WWW" ] && [ "$(echo "$DOMINIO" | tr -cd '.' | wc -c)" -eq 1 ]; then NOMBRES_PROXY="$DOMINIO y www.$DOMINIO"; fi
  cat <<EOF

Listo en modo proxy (respuesta local: HTTP $code).
  Escucha en:  http://$(hostname -I | awk '{print $1}'):$PUERTO   (solo acepta a $PROXY)
  Sitio:       $RAIZ/sitio
  Descargas:   $RAIZ/descargas

En el proxy ($PROXY) reenvía $NOMBRES_PROXY a http://$(hostname -I | awk '{print $1}'):$PUERTO
y saca el certificado (deploy/nginx/proxy-$DOMINIO.conf + certbot, ver deploy/LEEME.md).
EOF
  exit 0
fi

# ── Modo directo: certificado propio ─────────────────────────────────────
NOMBRES="$DOMINIO"
if [ -z "$SIN_WWW" ] && [ "$(echo "$DOMINIO" | tr -cd '.' | wc -c)" -eq 1 ]; then
  NOMBRES="$DOMINIO www.$DOMINIO"
fi
CERT_ARGS=()
for n in $NOMBRES; do CERT_ARGS+=(-d "$n"); done
mkdir -p /var/www/letsencrypt

sed -e "s#__NOMBRES__#$NOMBRES#g" -e "s#__DOMINIO__#$DOMINIO#g" -e "s#__RAIZ__#$RAIZ#g" "$AQUI/nginx/guardian-site.conf" > "$VHOST"
ln -sf "$VHOST" "/etc/nginx/sites-enabled/$DOMINIO.conf"

if [ ! -f "/etc/letsencrypt/live/$DOMINIO/fullchain.pem" ]; then
  echo "→ Certificado TLS (primera vez)"
  cat > "/etc/nginx/sites-enabled/$DOMINIO.conf" <<EOF
server { listen 80; listen [::]:80; server_name $NOMBRES;
  location /.well-known/acme-challenge/ { root /var/www/letsencrypt; }
  location / { return 404; } }
EOF
  nginx -t && systemctl reload nginx
  certbot certonly --webroot -w /var/www/letsencrypt "${CERT_ARGS[@]}" --email "$CORREO" --agree-tos --non-interactive
  ln -sf "$VHOST" "/etc/nginx/sites-enabled/$DOMINIO.conf"
fi

nginx -t
systemctl reload nginx
systemctl enable --now certbot.timer >/dev/null 2>&1 || true
echo "Listo: https://$DOMINIO  (nombres: $NOMBRES)"
