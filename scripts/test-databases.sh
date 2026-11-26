#!/usr/bin/env bash
# Kept for existing instructions; the cross-platform implementation is
# scripts/test-databases.mjs (npm run db:up | db:down | db:status).
exec node "$(dirname "$0")/test-databases.mjs" "$@"
