#!/usr/bin/env bash
set -euo pipefail

# Standard 4-step Slink VPS Production Deploy (~5 minutes)
# Prereqs: .env.production populated, DOCKER & Compose v2 installed.

ENV_FILE="${ENV_FILE:-.env.production}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"

echo "=== [1/4] Checking code & environment ==="
test -f "$ENV_FILE" || { echo "Missing $ENV_FILE"; exit 1; }
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

echo "=== [2/4] Creating manual Production PostgreSQL backup ==="
export SLINK_BACKUP_DIR="${SLINK_BACKUP_DIR:-./backups}"
mkdir -p "$SLINK_BACKUP_DIR"
node scripts/postgres-backup.js create

echo "=== [3/4] Running expand-only SQL migrations & graceful restart ==="
node server/migrate.js
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build slink
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --remove-orphans

echo "Waiting for /api/ready health check..."
READY_OK=0
for i in $(seq 1 30); do
  if docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T slink node -e "fetch('http://127.0.0.1:3000/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1 \
     || curl -fsS "${PUBLIC_ORIGIN}/api/ready" >/dev/null 2>&1; then
    READY_OK=1
    break
  fi
  sleep 2
done
if [ "$READY_OK" -ne 1 ]; then
  echo "ERROR: Service did not become ready at /api/ready within 60s." >&2
  exit 1
fi

echo "=== [4/4] Running Production Smoke Tests ==="
if [ -n "${SMOKE_EMAIL:-}" ] && [ -n "${SMOKE_PASSWORD:-}" ]; then
  node scripts/smoke-test-prod.js
else
  curl -fsS "${PUBLIC_ORIGIN}/api/ready"
  echo ""
  echo "Set SMOKE_ORIGIN, SMOKE_EMAIL, and SMOKE_PASSWORD to run authenticated POS+SIK smoke test."
fi

echo "Deploy complete."
