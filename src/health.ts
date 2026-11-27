import { hostname as osHostname } from "node:os";

import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

import { DEFAULT_READINESS, HEADER_SERVED_BY, SERVICE_VERSION } from "./const";
import * as ts from "./interfaces";

/**
 * @description The host this instance runs on: the pod name in Kubernetes,
 * the container id in Docker. Read once; sent as `x-served-by` and in the
 * health responses.
 */
export const HOSTNAME = osHostname();

// driver error codes are safe to return; driver messages are not (they can
// carry hosts, users and database names), so known codes get a fixed message
const DRIVER_MESSAGES: Record<string, string> = {
  ECONNREFUSED: "connection refused",
  ECONNRESET: "connection reset",
  ENOTFOUND: "host not found",
  EHOSTUNREACH: "host unreachable",
  ETIMEDOUT: "connection timed out",
};

const SAFE_DRIVER_CODE = /^[A-Za-z0-9_]{2,40}$/;

/**
 * @description The error returned in a readiness response: a stable `code`,
 * a message without connection details, and the driver's own error code when
 * it has one. The full driver error is logged, never returned.
 * @param {*} err
 */
export const readinessError = (err: any) => {
  const driverCode =
    typeof err?.code === "string" && SAFE_DRIVER_CODE.test(err.code)
      ? err.code
      : undefined;
  return {
    code: "DB_UNREACHABLE",
    message:
      (driverCode && DRIVER_MESSAGES[driverCode]) || "database query failed",
    ...(driverCode ? { driverCode } : {}),
  };
};

const pingSql = (client: string) =>
  client === "oracledb" ? "select 1 from dual" : "select 1";

const poolStats = (db) => {
  const pool = db.client.pool;
  if (!pool) return undefined;
  return {
    used: pool.numUsed(),
    free: pool.numFree(),
    pending: pool.numPendingAcquires(),
    max: pool.max,
  };
};

/**
 * @description Runs `select 1` with a timeout. A probe that times out
 * before it got a connection from a full pool is reported as a saturated pool
 * (degraded), not as a dead database: the database is busy serving this
 * instance's own traffic.
 * @param {*} db knex
 * @param {*} options
 */
export const checkDatabase = async (
  db,
  { timeoutMs, warnAfterMs }: { timeoutMs: number; warnAfterMs: number }
): Promise<{
  database: ts.IReadinessReport["checks"]["database"];
  pool?: ts.IReadinessReport["checks"]["pool"];
  error?: any;
}> => {
  const client: string = db.client.config.client;
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  if (!db.client.pool) {
    return {
      database: {
        status: "down",
        latencyMs: 0,
        dialect: client,
        error: { code: "DB_UNREACHABLE", message: "connection pool closed" },
      },
    };
  }

  let acquired = false;
  // settles either way: a late failure after the timeout is never unhandled
  const ping = db
    .raw(pingSql(client))
    .on("query", () => {
      acquired = true;
    })
    .then(
      () => ({ ok: true }),
      (error) => ({ ok: false, error })
    );
  let timer: NodeJS.Timeout;
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
  });
  const result: any = await Promise.race([ping, timeout]);
  clearTimeout(timer);

  const latencyMs = elapsed();
  const stats = poolStats(db);
  const saturated = !!stats && stats.free === 0 && stats.used >= stats.max;
  const pool = stats && {
    status: (saturated && (stats.pending > 0 || result.timedOut)
      ? "saturated"
      : "up") as "up" | "saturated",
    ...stats,
  };

  if (result.timedOut) {
    return !acquired && saturated
      ? {
          database: {
            status: "unknown",
            latencyMs,
            dialect: client,
            error: {
              code: "POOL_SATURATED",
              message: `no free connection within ${timeoutMs} ms`,
            },
          },
          pool,
        }
      : {
          database: {
            status: "down",
            latencyMs,
            dialect: client,
            error: {
              code: "DB_TIMEOUT",
              message: `no answer within ${timeoutMs} ms`,
            },
          },
          pool,
        };
  }
  if (!result.ok) {
    return {
      database: {
        status: "down",
        latencyMs,
        dialect: client,
        error: readinessError(result.error),
      },
      pool,
      error: result.error,
    };
  }
  return {
    database:
      latencyMs > warnAfterMs
        ? { status: "slow", latencyMs, warnAfterMs, dialect: client }
        : { status: "up", latencyMs, dialect: client },
    pool,
  };
};

/**
 * @description Builds the readiness check used by `GET /readyz` and the
 * gRPC health service. Readiness fails only for problems local to this
 * instance that waiting can fix: an unreachable or unanswering database, or a
 * gRPC server that stopped. A slow database or a saturated pool is reported as
 * `degraded` and stays in rotation, so a traffic spike can't take every
 * instance out at once. Results are cached for `cacheMs` and concurrent
 * probes share one check. The returned function never rejects.
 * @param {*} params
 * @returns {() => Promise<ts.IReadinessReport>}
 */
export const readinessCheck = ({
  db,
  logger,
  grpcState,
  options = {},
}: {
  db: any;
  logger?: any;
  grpcState?: ts.IGrpcState;
  options?: ts.IReadinessOptions;
}) => {
  const { timeoutMs, warnAfterMs, cacheMs } = {
    ...DEFAULT_READINESS,
    ...options,
  };
  let cached: { at: number; report: ts.IReadinessReport } | undefined;
  let inflight: Promise<ts.IReadinessReport> | undefined;
  let lastStatus: ts.TReadinessStatus | undefined;

  const evaluate = async (): Promise<ts.IReadinessReport> => {
    let checks: ts.IReadinessReport["checks"];
    let error: any;
    try {
      const result = await checkDatabase(db, { timeoutMs, warnAfterMs });
      error = result.error;
      checks = { database: result.database };
      if (result.pool) checks.pool = result.pool;
    } catch (err) {
      error = err;
      checks = {
        database: {
          status: "down",
          latencyMs: 0,
          dialect: db?.client?.config?.client,
          error: { code: "CHECK_FAILED", message: "readiness check failed" },
        },
      };
    }
    if (grpcState) {
      checks.grpc = {
        status: grpcState.serving ? "up" : "down",
        port: grpcState.port,
      };
    }

    const status: ts.TReadinessStatus =
      checks.database.status === "down" || checks.grpc?.status === "down"
        ? "not_ready"
        : checks.database.status !== "up" || checks.pool?.status === "saturated"
          ? "degraded"
          : "ready";

    // log transitions (with the full driver error), not every probe
    if (logger && status !== lastStatus) {
      const level = status === "ready" ? "info" : "warn";
      logger[level](
        { readiness: status, checks, ...(error ? { err: error } : {}) },
        "readiness changed"
      );
    }
    lastStatus = status;

    return {
      status,
      hostname: HOSTNAME,
      serviceVersion: SERVICE_VERSION,
      timestamp: Date.now(),
      uptimeMs: Math.round(process.uptime() * 1000),
      checks,
    };
  };

  return (): Promise<ts.IReadinessReport> => {
    if (cached && Date.now() - cached.at < cacheMs) {
      return Promise.resolve(cached.report);
    }
    inflight ??= evaluate()
      .then((report) => {
        cached = { at: Date.now(), report };
        return report;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
};

/**
 * @description `grpc.health.v1`, as protobufjs JSON so it needs no .proto
 * file on disk. https://github.com/grpc/grpc/blob/master/doc/health-checking.md
 */
export const HEALTH_PROTO_JSON = {
  nested: {
    grpc: {
      nested: {
        health: {
          nested: {
            v1: {
              nested: {
                HealthCheckRequest: {
                  fields: { service: { type: "string", id: 1 } },
                },
                HealthCheckResponse: {
                  fields: { status: { type: "ServingStatus", id: 1 } },
                  nested: {
                    ServingStatus: {
                      values: {
                        UNKNOWN: 0,
                        SERVING: 1,
                        NOT_SERVING: 2,
                        SERVICE_UNKNOWN: 3,
                      },
                    },
                  },
                },
                Health: {
                  methods: {
                    Check: {
                      requestType: "HealthCheckRequest",
                      responseType: "HealthCheckResponse",
                    },
                    Watch: {
                      requestType: "HealthCheckRequest",
                      responseType: "HealthCheckResponse",
                      responseStream: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

/**
 * @description Wraps gRPC handlers so each response starts with
 * `x-served-by: <hostname>` initial metadata (unary and streaming).
 * @param {Record<string, Function>} handlers
 */
export const withServedBy = (handlers: Record<string, any>) =>
  Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      (call, callback) => {
        const metadata = new grpc.Metadata();
        metadata.set(HEADER_SERVED_BY, HOSTNAME);
        call.sendMetadata(metadata);
        return handler(call, callback);
      },
    ])
  );

/**
 * @description The standard gRPC health service backed by the readiness
 * check: `ready` and `degraded` answer SERVING, `not_ready` NOT_SERVING.
 * `serviceNames` are the names `Check` knows ("" is the whole server); any
 * other name answers NOT_FOUND (`Watch` streams SERVICE_UNKNOWN), per spec.
 * @param {() => Promise<ts.IReadinessReport>} check
 * @param {string[]} serviceNames
 * @param {number} [watchIntervalMs=1000]
 */
export const grpcHealthService = (
  check: () => Promise<ts.IReadinessReport>,
  serviceNames: string[],
  watchIntervalMs: number = 1000
) => {
  const pkg: any = grpc.loadPackageDefinition(
    protoLoader.fromJSON(HEALTH_PROTO_JSON as any, {
      enums: String,
      defaults: true,
    })
  );
  const servingStatus = async (name: string) =>
    !serviceNames.includes(name)
      ? "SERVICE_UNKNOWN"
      : (await check()).status === "not_ready"
        ? "NOT_SERVING"
        : "SERVING";

  const implementation = {
    Check: async (call, callback) => {
      const name = call.request.service || "";
      const status = await servingStatus(name);
      if (status === "SERVICE_UNKNOWN") {
        callback({
          code: grpc.status.NOT_FOUND,
          details: `unknown service: ${name}`,
        });
        return;
      }
      callback(null, { status });
    },
    Watch: (call) => {
      const name = call.request.service || "";
      let last: string | undefined;
      const tick = async () => {
        const status = await servingStatus(name);
        if (status !== last && !call.cancelled) {
          last = status;
          call.write({ status });
        }
      };
      const timer = setInterval(tick, watchIntervalMs);
      timer.unref();
      call.on("cancelled", () => clearInterval(timer));
      tick();
    },
  };

  return { service: pkg.grpc.health.v1.Health.service, implementation };
};
