#!/usr/bin/env bash
# Starts local databases for the multi-dialect integration suite.
#
#   ./scripts/test-databases.sh up       # start + prepare
#   SE_TEST_DIALECTS=all npm test        # run the suite against every dialect
#   ./scripts/test-databases.sh down     # remove the containers
#
# Host ports (15432, 13306, 11433, 11521) sit below the OS ephemeral range so
# they can never collide with randomly assigned listener ports.
#
# Works with Apple's `container` CLI (macOS 26+, `brew install container`)
# or Docker. Set CONTAINER_CLI to force one. Credentials are throwaway values
# matching src/tests/fixtures/databases.ts.
set -euo pipefail

CLI="${CONTAINER_CLI:-$(command -v container >/dev/null && echo container || echo docker)}"
cd "$(dirname "$0")/.."

# images without arm64 builds need amd64 emulation
amd64() { if [ "$CLI" = container ]; then echo "--arch amd64 --rosetta"; else echo "--platform linux/amd64"; fi; }

run() { # name memory port image env...
  local name=$1 mem=$2 port=$3 image=$4 extra=$5; shift 5
  if $CLI inspect "$name" >/dev/null 2>&1; then echo "$name exists"; return; fi
  # shellcheck disable=SC2086
  $CLI run -d --name "$name" -m "$mem" -p "$port" $extra "$@" "$image" >/dev/null
  echo "started $name"
}

wait_for() { # name pattern
  printf "waiting for %s" "$1"
  for _ in $(seq 1 120); do
    if $CLI logs "$1" 2>&1 | grep -q "$2"; then echo " ready"; return; fi
    printf "."; sleep 2
  done
  echo " timed out"; exit 1
}

case "${1:-up}" in
  up)
    run se-pg 2G 15432:5432 docker.io/postgis/postgis:17-3.5 "$(amd64)" -e POSTGRES_PASSWORD=sepass -e POSTGRES_DB=se
    run se-mysql 2G 13306:3306 docker.io/library/mysql:8.4 "" -e MYSQL_ROOT_PASSWORD=sepass -e MYSQL_DATABASE=se
    run se-mssql 4G 11433:1433 mcr.microsoft.com/mssql/server:2022-latest "$(amd64)" -e ACCEPT_EULA=Y -e 'MSSQL_SA_PASSWORD=Se_Pass_2026!'
    run se-oracle 4G 11521:1521 docker.io/gvenzl/oracle-free:23-slim "" -e ORACLE_PASSWORD=sepass -e APP_USER=se -e APP_USER_PASSWORD=sepass
    wait_for se-pg "database system is ready to accept connections"
    wait_for se-mysql "ready for connections. Version"
    wait_for se-mssql "SQL Server is now ready for client connections"
    wait_for se-oracle "DATABASE IS READY TO USE"
    # isolated databases: PostGIS-only db for pg, plain db for the redshift dialect, `se` for mssql
    node -e '
      const { knex } = require("knex");
      (async () => {
        const pg = knex({ client: "pg", connection: { host: "127.0.0.1", port: 15432, user: "postgres", password: "sepass", database: "postgres" } });
        for (const d of ["se_test", "se_redshift"]) {
          const { rows } = await pg.raw("select 1 from pg_database where datname = ?", [d]);
          if (!rows.length) await pg.raw(`create database ${d} template template0`);
        }
        await pg.destroy();
        const gis = knex({ client: "pg", connection: { host: "127.0.0.1", port: 15432, user: "postgres", password: "sepass", database: "se_test" } });
        await gis.raw("create extension if not exists postgis");
        await gis.destroy();
        const ms = knex({ client: "mssql", connection: { server: "127.0.0.1", port: 11433, user: "sa", password: "Se_Pass_2026!", database: "master", options: { encrypt: false, trustServerCertificate: true } } });
        await ms.raw("if db_id(\x27se\x27) is null create database se");
        await ms.destroy();
        console.log("databases prepared");
      })().catch((e) => { console.error(e.message); process.exit(1); });'
    ;;
  down)
    for n in se-pg se-mysql se-mssql se-oracle; do $CLI rm -f "$n" >/dev/null 2>&1 || $CLI delete --force "$n" >/dev/null 2>&1 || true; done
    echo "removed"
    ;;
  status)
    $CLI ls -a 2>/dev/null || $CLI list --all
    ;;
  *) echo "usage: $0 up|down|status"; exit 1 ;;
esac
