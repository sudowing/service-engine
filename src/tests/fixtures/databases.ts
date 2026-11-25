import type { Knex } from "knex";

/**
 * Database connections for the multi-dialect integration suite.
 *
 * sqlite3 always runs. Other dialects run when listed in SE_TEST_DIALECTS
 * (comma separated, or "all"), e.g.
 *
 *   ./scripts/test-databases.sh up
 *   SE_TEST_DIALECTS=all npm test
 *
 * Defaults match the containers started by scripts/test-databases.sh; each
 * connection can be overridden with SE_TEST_<DIALECT>_* environment
 * variables (HOST, PORT, USER, PASSWORD, DATABASE).
 */

export type TDialect =
  "sqlite3" | "pg" | "redshift" | "mysql2" | "mssql" | "oracledb";

export const ALL_DIALECTS: TDialect[] = [
  "sqlite3",
  "pg",
  "redshift",
  "mysql2",
  "mssql",
  "oracledb",
];

const env = (dialect: string, key: string, fallback: string) =>
  process.env[`SE_TEST_${dialect.toUpperCase()}_${key}`] ?? fallback;

const net = (
  dialect: string,
  port: number,
  user: string,
  password: string,
  database: string
) => ({
  host: env(dialect, "HOST", "127.0.0.1"),
  port: Number(env(dialect, "PORT", String(port))),
  user: env(dialect, "USER", user),
  password: env(dialect, "PASSWORD", password),
  database: env(dialect, "DATABASE", database),
});

export const connectionConfig = (
  dialect: TDialect,
  sqliteFile: string
): Knex.Config => {
  switch (dialect) {
    case "sqlite3":
      return {
        client: "sqlite3",
        connection: { filename: sqliteFile },
        useNullAsDefault: true,
      };
    case "pg":
      return {
        client: "pg",
        connection: net("pg", 15432, "postgres", "sepass", "se_test"),
      };
    case "redshift":
      // no local Redshift exists: the redshift dialect is exercised against
      // Postgres (its survey query only uses pg_catalog)
      return {
        client: "redshift",
        connection: net("redshift", 15432, "postgres", "sepass", "se_redshift"),
      };
    case "mysql2":
      return {
        client: "mysql2",
        connection: net("mysql2", 13306, "root", "sepass", "se"),
      };
    case "mssql": {
      const { host, ...rest } = net(
        "mssql",
        11433,
        "sa",
        "Se_Pass_2026!",
        "se"
      );
      return {
        client: "mssql",
        connection: {
          server: host,
          ...rest,
          options: { encrypt: false, trustServerCertificate: true },
        },
      };
    }
    case "oracledb": {
      const { host, port, user, password, database } = net(
        "oracledb",
        11521,
        "se",
        "sepass",
        "FREEPDB1"
      );
      return {
        client: "oracledb",
        connection: {
          connectString: `${host}:${port}/${database}`,
          user,
          password,
        },
      };
    }
  }
};

export const enabledDialects = (): TDialect[] => {
  const requested = (process.env.SE_TEST_DIALECTS || "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
  const list = requested.includes("all")
    ? ALL_DIALECTS
    : ALL_DIALECTS.filter((d) => d === "sqlite3" || requested.includes(d));
  return list;
};

/** prefix the survey gives resource names (`<schema>_<table>`) */
export const RESOURCE_PREFIX: Record<TDialect, string> = {
  sqlite3: "_",
  pg: "public_",
  redshift: "public_",
  mysql2: "se_",
  mssql: "dbo_",
  oracledb: "SE_",
};

/** PascalCase prefix of the generated GraphQL / gRPC operation names */
export const OPERATION_PREFIX: Record<TDialect, string> = {
  sqlite3: "",
  pg: "Public",
  redshift: "Public",
  mysql2: "Se",
  mssql: "Dbo",
  oracledb: "Se",
};
