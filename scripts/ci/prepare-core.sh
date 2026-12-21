#!/usr/bin/env bash
# Throwaway Core environment for one CI job: the database service of MOZIA_CI_DB_ENGINE (pgsql, the
# default, mysql84, mariadb1011 or mariadb114), database queue, Reverb.
set -euo pipefail
CORE_DIR=${CORE_DIR:-$HOME/mozia-core}
MOZIA_CI_DB_ENGINE=${MOZIA_CI_DB_ENGINE:-pgsql}
# Never DB_ENGINE: Laravel reads it as the MySQL/MariaDB storage engine (config/database.php),
# so an engine name there turns every CREATE TABLE into ENGINE=<name> and fails (F3, 1286).
unset DB_ENGINE
case "$MOZIA_CI_DB_ENGINE" in
  pgsql)       connection=pgsql;   port=5432; expect='PostgreSQL 16.' ;;
  mysql84)     connection=mysql;   port=3306; expect='8.4.' ;;
  mariadb1011) connection=mariadb; port=3306; expect='10.11.' ;;
  mariadb114)  connection=mariadb; port=3306; expect='11.4.' ;;
  *) echo "unknown MOZIA_CI_DB_ENGINE $MOZIA_CI_DB_ENGINE"; exit 1 ;;
esac
cd "$CORE_DIR"
cp .env.example .env
php artisan key:generate --no-interaction
{
  echo "APP_ENV=local"; echo "APP_DEBUG=false"; echo "APP_URL=http://127.0.0.1:18480"
  echo "DB_CONNECTION=$connection"; echo "DB_HOST=127.0.0.1"; echo "DB_PORT=$port"
  echo "DB_DATABASE=mozia_ci"; echo "DB_USERNAME=mozia"; echo "DB_PASSWORD=ci-disposable"
  echo "CACHE_STORE=file"; echo "SESSION_DRIVER=file"; echo "QUEUE_CONNECTION=database"
  echo "REVERB_APP_ID=mozia-ci"; echo "REVERB_APP_KEY=mozia-ci-key"
  echo "REVERB_APP_SECRET=$(php -r 'echo bin2hex(random_bytes(24));')"
  echo "REVERB_HOST=127.0.0.1"; echo "REVERB_PORT=18481"; echo "REVERB_SCHEME=http"
  echo "REVERB_SERVER_HOST=127.0.0.1"; echo "REVERB_SERVER_PORT=18481"; echo "REVERB_SCALING_ENABLED=false"
  echo "BROADCAST_CONNECTION=reverb"
  echo "MOZIA_CORS_ALLOWED_ORIGINS=http://127.0.0.1:4173"
} >> .env
# MySQL-family containers accept TCP before they finish initialising, so wait for a real login.
dsn=$([ "$connection" = pgsql ] && echo "pgsql:host=127.0.0.1;port=$port;dbname=mozia_ci" || echo "mysql:host=127.0.0.1;port=$port;dbname=mozia_ci")
for _ in $(seq 1 90); do
  php -r '$p = @new PDO($argv[1], "mozia", "ci-disposable");' "$dsn" 2>/dev/null && break
  sleep 1
done
php artisan migrate --force --no-interaction
php artisan config:clear
version=$(php -r '$p = new PDO($argv[1], "mozia", "ci-disposable"); echo $p->query("select version()")->fetchColumn();' "$dsn")
echo "database ($MOZIA_CI_DB_ENGINE): $version"
case "$version" in "$expect"*) ;; *) echo "expected $MOZIA_CI_DB_ENGINE (a version starting with $expect)"; exit 1 ;; esac
