#!/usr/bin/env node
// Local databases for the multi-dialect integration suite. Cross-platform
// (macOS, Linux, Windows): runs with Node, which the project already needs.
//
//   npm run db:up        start (or restart) and prepare the databases
//   npm run test:dialects
//   npm run db:down      remove the containers
//   npm run db:status
//
//   node scripts/test-databases.mjs up --dry-run   print the commands only
//
// Container runtime: Apple `container` (macOS 26+), Docker or Podman,
// detected in that order on macOS and as docker -> podman elsewhere.
// Set CONTAINER_CLI=container|docker|podman to choose one.
//
// Host ports (15432, 13306, 11433, 11521) sit below the OS ephemeral range
// so they never collide with randomly assigned listener ports. Credentials
// are throwaway values matching src/tests/fixtures/databases.ts.

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { arch, platform } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const RUNTIMES = ["container", "docker", "podman"];

export const DATABASES = [
  {
    name: "se-pg",
    image: "docker.io/postgis/postgis:17-3.5",
    ports: "15432:5432",
    memory: "2g",
    amd64Only: true, // no arm64 image is published
    env: { POSTGRES_PASSWORD: "sepass", POSTGRES_DB: "se" },
    ping: {
      client: "pg",
      connection: { host: "127.0.0.1", port: 15432, user: "postgres", password: "sepass", database: "se" },
      query: "select 1",
    },
  },
  {
    name: "se-mysql",
    image: "docker.io/library/mysql:8.4",
    ports: "13306:3306",
    memory: "2g",
    env: { MYSQL_ROOT_PASSWORD: "sepass", MYSQL_DATABASE: "se" },
    ping: {
      client: "mysql2",
      connection: { host: "127.0.0.1", port: 13306, user: "root", password: "sepass", database: "se" },
      query: "select 1",
    },
  },
  {
    name: "se-mssql",
    image: "mcr.microsoft.com/mssql/server:2022-latest",
    ports: "11433:1433",
    memory: "4g",
    amd64Only: true,
    env: { ACCEPT_EULA: "Y", MSSQL_SA_PASSWORD: "Se_Pass_2026!" },
    ping: {
      client: "mssql",
      connection: {
        server: "127.0.0.1",
        port: 11433,
        user: "sa",
        password: "Se_Pass_2026!",
        database: "master",
        options: { encrypt: false, trustServerCertificate: true },
      },
      query: "select 1",
    },
  },
  {
    name: "se-oracle",
    image: "docker.io/gvenzl/oracle-free:23-slim",
    ports: "11521:1521",
    memory: "4g",
    env: { ORACLE_PASSWORD: "sepass", APP_USER: "se", APP_USER_PASSWORD: "sepass" },
    ping: {
      client: "oracledb",
      connection: { connectString: "127.0.0.1:11521/FREEPDB1", user: "se", password: "sepass" },
      query: "select 1 from dual",
    },
  },
];

/** runtime preference per OS */
export const preferredRuntimes = (os = platform()) =>
  os === "darwin" ? ["container", "docker", "podman"] : ["docker", "podman"];

/** arguments for `<runtime> run ...` */
export const runArgs = (runtime, db, hostArch = arch()) => {
  const args = ["run", "-d", "--name", db.name, "-p", db.ports];
  // Apple's runtime expects the unit in upper case; docker/podman accept both
  args.push("-m", runtime === "container" ? db.memory.toUpperCase() : db.memory);
  if (db.amd64Only && hostArch !== "x64") {
    args.push(
      ...(runtime === "container"
        ? ["--arch", "amd64", "--rosetta"]
        : ["--platform", "linux/amd64"])
    );
  }
  for (const [key, value] of Object.entries(db.env)) {
    args.push("-e", `${key}=${value}`);
  }
  args.push(db.image);
  return args;
};

/** the remaining per-runtime commands */
export const commands = (runtime) => ({
  version: runtime === "container" ? ["--version"] : ["version"],
  exists: (name) => ["inspect", name],
  start: (name) => ["start", name],
  remove: (name) =>
    runtime === "container" ? ["delete", "--force", name] : ["rm", "-f", name],
  status:
    runtime === "container"
      ? ["list", "--all"]
      : ["ps", "-a", "--filter", "name=se-"],
});

const exec = (cli, args, { quiet = true } = {}) =>
  spawnSync(cli, args, {
    encoding: "utf8",
    stdio: quiet ? "pipe" : "inherit",
    // windows: resolve docker.exe / podman.exe through PATH
    windowsHide: true,
  });

export const detectRuntime = (os = platform(), probe = exec) => {
  const requested = process.env.CONTAINER_CLI;
  const candidates = requested ? [requested] : preferredRuntimes(os);
  for (const runtime of candidates) {
    const result = probe(runtime, commands(runtime).version);
    if (!result.error && result.status === 0) return runtime;
  }
  throw new Error(
    requested
      ? `CONTAINER_CLI=${requested} is not available on PATH (or its daemon is not running)`
      : `no container runtime found: install ${preferredRuntimes(os).join(", ")} (and start its daemon / VM)`
  );
};

const projectRequire = createRequire(
  join(dirname(fileURLToPath(import.meta.url)), "..", "package.json")
);

// ready = answers a query. (Container logs keep a previous run's "ready"
// line after a restart, and their format differs between runtimes.)
const waitFor = async (db, timeoutMs = 300000) => {
  const { knex } = projectRequire("knex");
  process.stdout.write(`waiting for ${db.name}`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const client = knex({
      client: db.ping.client,
      connection: db.ping.connection,
      pool: { min: 0, max: 1 },
      acquireConnectionTimeout: 5000,
      // failed attempts are expected while the database starts
      log: { warn() {}, error() {}, debug() {}, deprecate() {} },
    });
    try {
      await client.raw(db.ping.query);
      console.log(" ready");
      return;
    } catch {
      process.stdout.write(".");
      await sleep(2000);
    } finally {
      await client.destroy().catch(() => {});
    }
  }
  throw new Error(`${db.name} not ready after ${timeoutMs / 1000}s`);
};

// isolated databases: PostGIS-only db for pg, plain db for the redshift
// dialect, `se` for mssql
const prepare = async () => {
  const { knex } = projectRequire("knex");
  const pgConfig = (database) => ({
    client: "pg",
    connection: { host: "127.0.0.1", port: 15432, user: "postgres", password: "sepass", database },
  });
  const pg = knex(pgConfig("postgres"));
  for (const database of ["se_test", "se_redshift"]) {
    const { rows } = await pg.raw("select 1 from pg_database where datname = ?", [database]);
    if (!rows.length) await pg.raw(`create database ${database} template template0`);
  }
  await pg.destroy();
  const gis = knex(pgConfig("se_test"));
  await gis.raw("create extension if not exists postgis");
  await gis.destroy();
  const ms = knex({
    client: "mssql",
    connection: {
      server: "127.0.0.1",
      port: 11433,
      user: "sa",
      password: "Se_Pass_2026!",
      database: "master",
      options: { encrypt: false, trustServerCertificate: true },
    },
  });
  await ms.raw("if db_id('se') is null create database se");
  await ms.destroy();
  console.log("databases prepared");
};

export const main = async (argv = process.argv.slice(2)) => {
  const action = argv.find((a) => !a.startsWith("-")) || "up";
  const dryRun = argv.includes("--dry-run");
  const runtime = dryRun
    ? process.env.CONTAINER_CLI || preferredRuntimes()[0]
    : detectRuntime();
  const cmd = commands(runtime);
  const show = (args) => console.log([runtime, ...args].join(" "));

  if (dryRun) {
    console.log(`# ${action} with ${runtime} on ${platform()}/${arch()}`);
    for (const db of DATABASES) {
      if (action === "up") show(runArgs(runtime, db));
      if (action === "down") show(cmd.remove(db.name));
    }
    if (action === "status") show(cmd.status);
    return;
  }

  switch (action) {
    case "up": {
      if (DATABASES.some((db) => db.amd64Only) && arch() === "arm64" && platform() === "linux") {
        console.warn(
          "note: Postgres/PostGIS and SQL Server images are amd64-only; on arm64 Linux this needs qemu/binfmt emulation"
        );
      }
      for (const db of DATABASES) {
        if (exec(runtime, cmd.exists(db.name)).status === 0) {
          exec(runtime, cmd.start(db.name)); // restart after a reboot; no-op if running
          console.log(`${db.name} exists`);
          continue;
        }
        const result = exec(runtime, runArgs(runtime, db));
        if (result.status !== 0) {
          throw new Error(`failed to start ${db.name}: ${result.stderr || result.error}`);
        }
        console.log(`started ${db.name}`);
      }
      for (const db of DATABASES) await waitFor(db);
      await prepare();
      return;
    }
    case "down":
      for (const db of DATABASES) exec(runtime, cmd.remove(db.name));
      console.log("removed");
      return;
    case "status":
      exec(runtime, cmd.status, { quiet: false });
      return;
    default:
      throw new Error(`usage: test-databases up|down|status [--dry-run]`);
  }
};

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
