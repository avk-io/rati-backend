#!/bin/sh
# Applies pending Prisma migrations, then starts the API.
# Safe to run on every container start: `migrate deploy` is idempotent.
set -e

echo "[entrypoint] applying database migrations"
pnpm exec prisma migrate deploy

echo "[entrypoint] starting Rati API"
exec node dist/main.js
