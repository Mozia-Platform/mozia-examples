#!/usr/bin/env bash
# Throwaway Core environment for one CI job: PostgreSQL 16 service, database queue, Reverb.
set -euo pipefail
CORE_DIR=${CORE_DIR:-$HOME/mozia-core}
cd "$CORE_DIR"
cp .env.example .env
php artisan key:generate --no-interaction
{
  echo "APP_ENV=local"; echo "APP_DEBUG=false"; echo "APP_URL=http://127.0.0.1:18480"
  echo "DB_CONNECTION=pgsql"; echo "DB_HOST=127.0.0.1"; echo "DB_PORT=5432"
  echo "DB_DATABASE=mozia_ci"; echo "DB_USERNAME=mozia"; echo "DB_PASSWORD=ci-disposable"
  echo "CACHE_STORE=file"; echo "SESSION_DRIVER=file"; echo "QUEUE_CONNECTION=database"
  echo "REVERB_APP_ID=mozia-ci"; echo "REVERB_APP_KEY=mozia-ci-key"
  echo "REVERB_APP_SECRET=$(php -r 'echo bin2hex(random_bytes(24));')"
  echo "REVERB_HOST=127.0.0.1"; echo "REVERB_PORT=18481"; echo "REVERB_SCHEME=http"
  echo "REVERB_SERVER_HOST=127.0.0.1"; echo "REVERB_SERVER_PORT=18481"; echo "REVERB_SCALING_ENABLED=false"
  echo "BROADCAST_CONNECTION=reverb"
  echo "MOZIA_CORS_ALLOWED_ORIGINS=http://127.0.0.1:4173"
} >> .env
for _ in $(seq 1 60); do php -r 'exit(@fsockopen("127.0.0.1",5432)?0:1);' && break; sleep 1; done
php artisan migrate --force --no-interaction
php artisan config:clear
pg=$(php -r '$p = new PDO("pgsql:host=127.0.0.1;port=5432;dbname=mozia_ci", "mozia", "ci-disposable"); echo $p->query("select version()")->fetchColumn();')
echo "postgresql: $pg"
case "$pg" in "PostgreSQL 16."*) ;; *) echo "expected PostgreSQL 16"; exit 1 ;; esac
