#!/bin/sh
set -e

echo "Ensuring pgvector extension..."
PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
  -c "CREATE EXTENSION IF NOT EXISTS vector;"

echo "Seeding exercises (skips existing)..."
npx tsx src/infra/db/seeds/exercises.seed.ts

echo "Seeding exercise embeddings (skips if already present)..."
npx tsx src/infra/db/seeds/seed-embeddings.ts

echo "Starting server..."
exec npx tsx src/index.ts
