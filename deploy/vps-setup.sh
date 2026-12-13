#!/usr/bin/env bash
# One-time setup of Klyron CRM on the shared VPS (runs ON the server, as root).
# Safe to re-run. Touches ONLY klyron-crm paths; MEPF Suite (/var/www/tba-solution,
# PM2 "tbamarket", nginx site "tba-solution", port 3000) is never read or written.
#
#   ssh root@187.52.119.145 'bash -s' < deploy/vps-setup.sh
set -euo pipefail

HOST="crm.187-52-119-145.sslip.io"   # temporary domain: sslip.io resolves it to the VPS IP
APP=/var/www/klyron-crm
DATA=/var/lib/klyron-crm
SITE=/etc/nginx/sites-available/klyron-crm

mepf_ok() { [ "$(curl -s -o /dev/null -w '%{http_code}' https://mepfsuite.com)" = "200" ]; }

# 0. Guards: MEPF must be healthy before we start; our port must be free; snapshot nginx config.
mepf_ok || { echo "MEPF not returning 200 before setup; aborting without changes" >&2; exit 1; }
if ss -tln | grep -q ':3100 ' && ! pm2 describe klyron-crm >/dev/null 2>&1; then
  echo "port 3100 already in use by something else; aborting" >&2; exit 1
fi
tar -czf "/root/nginx-backup-$(date +%Y%m%d-%H%M%S).tar.gz" -C /etc nginx

# 1. MariaDB (new service, localhost only; MEPF uses MongoDB and is unaffected).
#    Install only: no apt upgrade, so no existing package changes.
if ! command -v mariadb >/dev/null; then
  DEBIAN_FRONTEND=noninteractive nice -n 19 apt-get install -y -q --no-upgrade mariadb-server
fi
systemctl enable --now mariadb

# 2. Folders
mkdir -p "$APP" "$DATA/uploads" "$DATA/backups"
chmod 755 "$DATA" "$DATA/uploads"

# 3. Database + .env (only on first run; never overwrites an existing .env)
if [ ! -f "$APP/.env" ]; then
  DBPASS=$(openssl rand -hex 24)
  ADMINPASS=$(openssl rand -base64 18)
  mariadb -e "CREATE DATABASE IF NOT EXISTS klyron_crm CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    CREATE USER IF NOT EXISTS 'klyron'@'localhost' IDENTIFIED BY '$DBPASS';
    ALTER USER 'klyron'@'localhost' IDENTIFIED BY '$DBPASS';
    GRANT ALL PRIVILEGES ON klyron_crm.* TO 'klyron'@'localhost'; FLUSH PRIVILEGES;"
  cat > "$APP/.env" <<EOF
DATABASE_URL="mysql://klyron:$DBPASS@localhost:3306/klyron_crm"
SUPERADMIN_NAME="Studio Owner"
SUPERADMIN_EMAIL="admin@klyron.com"
SUPERADMIN_PASSWORD="$ADMINPASS"
APP_URL="https://$HOST"
NEXT_PUBLIC_APP_TIME_ZONE="Asia/Karachi"
UPLOAD_DIR="$DATA/uploads"
MAX_UPLOAD_MB="500"
NGINX_ACCEL_REDIRECT="1"
BACKUP_DIR="$DATA/backups"
BACKUP_KEEP_DAYS="14"
SMTP_HOST=""
SMTP_PORT="465"
SMTP_SECURE="true"
SMTP_USER=""
SMTP_PASSWORD=""
MAIL_FROM="Klyron Studio <crm@klyronstudio.com>"
LIVEKIT_URL=""
LIVEKIT_API_KEY=""
LIVEKIT_API_SECRET=""
GROQ_API_KEY=""
GROQ_MODEL="openai/gpt-oss-120b"
EOF
  chmod 600 "$APP/.env"
  echo ">>> Super admin: admin@klyron.com / $ADMINPASS  (save it; also in $APP/.env)"
fi

# 4. TLS cert for the temporary domain. Webroot = the ACME folder MEPF's port-80
#    default server already serves, so no existing nginx file is edited.
if [ ! -d "/etc/letsencrypt/live/$HOST" ]; then
  certbot certonly --webroot -w /var/www/html -d "$HOST" --non-interactive --agree-tos \
    --register-unsafely-without-email --deploy-hook "systemctl reload nginx"
fi

# 5. Nginx site of its own (new file + symlink). Reload only if the full config tests clean.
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

    client_max_body_size 600m;
    proxy_request_buffering off;

    # Headers live inside each location: any proxy_set_header in a location drops the
    # server-level ones, which sent Host 127.0.0.1:3100 and broke Server Actions (login).
    location = /api/events {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }

    location /protected-files/ {
        internal;
        alias $DATA/uploads/;
        add_header X-Content-Type-Options nosniff;
        add_header Cache-Control "private, max-age=86400";
    }

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
EOF
ln -sf "$SITE" /etc/nginx/sites-enabled/klyron-crm
backout() { rm -f /etc/nginx/sites-enabled/klyron-crm; nginx -t && systemctl reload nginx; }
if ! nginx -t; then
  rm -f /etc/nginx/sites-enabled/klyron-crm   # never reloaded: MEPF untouched
  echo "nginx config test failed; klyron-crm site disabled" >&2; exit 1
fi
systemctl reload nginx   # graceful: open MEPF connections are not dropped
sleep 2
if ! mepf_ok; then
  backout
  echo "MEPF check failed after reload; klyron-crm site removed and nginx restored" >&2; exit 1
fi
echo ">>> MEPF still 200 after nginx reload"

echo ">>> Setup done. Next: run deploy/deploy-vps.ps1 from the crm folder."
