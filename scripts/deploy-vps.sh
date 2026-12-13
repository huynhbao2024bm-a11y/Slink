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
mkdir -p backups
node scripts/postgres-backup.js create --output "backups/pre-deploy-$(date +%Y%m%d-%H%M%S).slinkbak"

echo "=== [3/4] Running expand-only SQL migrations & graceful restart ==="
node server/migrate.js
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build slink
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --remove-orphans

echo "Waiting for local health check..."
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1 || curl -fsSk "${PUBLIC_ORIGIN}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

echo "=== [4/4] Running Production Smoke Tests ==="
if [ -n "${SMOKE_EMAIL:-}" ] && [ -n "${SMOKE_PASSWORD:-}" ]; then
  node scripts/smoke-test-prod.js
else
  curl -fsSk "${PUBLIC_ORIGIN}/health"
  echo ""
  echo "Set SMOKE_ORIGIN, SMOKE_EMAIL, and SMOKE_PASSWORD to run authenticated POS+SIK smoke test."
fi

echo "Deploy complete."
