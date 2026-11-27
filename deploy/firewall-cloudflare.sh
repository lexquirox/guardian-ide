#!/bin/sh
# Ejecutar en el VPS como root. Solo Cloudflare puede llegar a los puertos 80/443:
# nadie se salta el WAF/anti-DDoS llamando directo a la IP del servidor.
set -eu
command -v ufw >/dev/null || { echo "Instala ufw: apt install ufw"; exit 1; }

ufw default deny incoming
ufw default allow outgoing
ufw limit 22/tcp comment 'SSH con limite de intentos'

for ip in $(curl -fsS https://www.cloudflare.com/ips-v4) $(curl -fsS https://www.cloudflare.com/ips-v6); do
  ufw allow proto tcp from "$ip" to any port 80,443 comment 'Cloudflare'
  ufw allow proto udp from "$ip" to any port 443 comment 'Cloudflare HTTP/3'
done

ufw --force enable
ufw status numbered
echo "Listo. Repite este script cada mes (Cloudflare puede cambiar sus rangos)."
