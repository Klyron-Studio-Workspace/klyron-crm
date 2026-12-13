#!/usr/bin/env bash
# Self-hosted LiveKit (open source, no paid plan) for Klyron CRM video calls. Runs ON the VPS as root.
# Safe to re-run. Never touches MEPF Suite files, its nginx site, or its PM2 app.
#
#   tr -d '\r' < deploy/livekit-setup.sh | ssh root@187.52.119.145 'bash -s'
set -euo pipefail

HOST="livekit.187-52-119-145.sslip.io"
CRM_HOST="crm.187-52-119-145.sslip.io"
VPS_IP="187.52.119.145"
VER="1.13.9"
BIN_DIR="/opt/livekit/$VER"
CONF=/etc/livekit/livekit.yaml
CRM_ENV=/var/www/klyron-crm/.env
SITE=/etc/nginx/sites-available/klyron-livekit

mepf_ok() { [ "$(curl -s -o /dev/null -w '%{http_code}' https://mepfsuite.com)" = "200" ]; }
mepf_ok || { echo "MEPF not returning 200 before setup; aborting without changes" >&2; exit 1; }
tar -czf "/root/nginx-backup-$(date +%Y%m%d-%H%M%S).tar.gz" -C /etc nginx

# 1. Binary, checksum-verified against the release's checksums.txt
if [ ! -x "$BIN_DIR/livekit-server" ]; then
  ASSET="livekit_${VER}_linux_amd64.tar.gz"
  TMP=$(mktemp -d)
  curl -fsSL -o "$TMP/$ASSET" "https://github.com/livekit/livekit/releases/download/v$VER/$ASSET"
  curl -fsSL -o "$TMP/checksums.txt" "https://github.com/livekit/livekit/releases/download/v$VER/checksums.txt"
  (cd "$TMP" && grep " $ASSET\$" checksums.txt | sha256sum -c -)
  mkdir -p "$BIN_DIR" && tar -xzf "$TMP/$ASSET" -C "$BIN_DIR" livekit-server
  rm -rf "$TMP"
fi

# 2. Config with fresh keys (first run only). 7880 stays on localhost behind nginx.
if [ ! -f "$CONF" ]; then
  KEY="API$(openssl rand -hex 6)"
  SECRET=$(openssl rand -hex 32)
  mkdir -p /etc/livekit
  cat > "$CONF" <<EOF
port: 7880
bind_addresses:
  - 127.0.0.1
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 60000
  use_external_ip: false
  node_ip: $VPS_IP
keys:
  $KEY: $SECRET
webhook:
  api_key: $KEY
  urls:
    - https://$CRM_HOST/api/livekit/webhook
room:
  empty_timeout: 300
  max_participants: 20
logging:
  level: info
EOF
  chmod 600 "$CONF"
fi
KEY=$(awk '/^keys:/{getline; sub(/:.*/,""); gsub(/ /,""); print}' "$CONF")
SECRET=$(awk '/^keys:/{getline; sub(/^[^:]*: */,""); print}' "$CONF")

# 3. PM2 process (only this app is started/restarted)
if pm2 describe klyron-livekit >/dev/null 2>&1; then
  pm2 restart klyron-livekit
else
  pm2 start "$BIN_DIR/livekit-server" --name klyron-livekit --time -- --config "$CONF"
fi

# 4. TLS + nginx site of its own (signalling over wss)
if [ ! -d "/etc/letsencrypt/live/$HOST" ]; then
  certbot certonly --webroot -w /var/www/html -d "$HOST" --non-interactive --agree-tos \
    --register-unsafely-without-email --deploy-hook "systemctl reload nginx"
fi
cat > "$SITE" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $HOST;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://\$host\$request_uri; }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name $HOST;

    ssl_certificate     /etc/letsencrypt/live/$HOST/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$HOST/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;

    location / {
        proxy_pass http://127.0.0.1:7880;
        proxy_http_version 1.1;
        proxy_set_header Host       \$host;
        proxy_set_header X-Real-IP  \$remote_addr;
        proxy_set_header Upgrade    \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
    }
}
EOF
ln -sf "$SITE" /etc/nginx/sites-enabled/klyron-livekit
if ! nginx -t; then
  rm -f /etc/nginx/sites-enabled/klyron-livekit
  echo "nginx config test failed; klyron-livekit site disabled" >&2; exit 1
fi
systemctl reload nginx
sleep 2
if ! mepf_ok; then
  rm -f /etc/nginx/sites-enabled/klyron-livekit; nginx -t && systemctl reload nginx
  echo "MEPF check failed after reload; klyron-livekit site removed" >&2; exit 1
fi
echo ">>> MEPF still 200 after nginx reload"

# 5. Firewall: media ports only (7880 stays closed; nginx fronts it)
ufw allow 7881/tcp comment 'LiveKit RTC TCP' >/dev/null
ufw allow 50000:60000/udp comment 'LiveKit RTC UDP' >/dev/null

# 6. Point the CRM at it
sed -i '/^LIVEKIT_URL=/d;/^LIVEKIT_API_KEY=/d;/^LIVEKIT_API_SECRET=/d' "$CRM_ENV"
printf 'LIVEKIT_URL="wss://%s"\nLIVEKIT_API_KEY="%s"\nLIVEKIT_API_SECRET="%s"\n' "$HOST" "$KEY" "$SECRET" >> "$CRM_ENV"
chmod 600 "$CRM_ENV"
pm2 restart klyron-crm --update-env >/dev/null
pm2 save >/dev/null
echo ">>> LiveKit ready at wss://$HOST"
