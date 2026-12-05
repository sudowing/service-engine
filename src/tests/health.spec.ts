import { expect } from "chai";
import * as grpc from "@grpc/grpc-js";
import { knex } from "knex";
import "mocha";

import {
  HOSTNAME,
  checkDatabase,
  grpcHealthService,
  readinessCheck,
  readinessError,
  withServedBy,
} from "../health";
import { servedBy } from "../middleware";

// a knex stand-in: `raw()` answers with `outcome` (or never), and the pool
// reports the given numbers
const fakeDb = ({
  client = "pg",
  outcome,
  acquire = true,
  pool = { used: 1, free: 1, pending: 0, max: 2 },
  calls = { raw: 0 },
}: {
  client?: string;
  outcome?: { ok: boolean; error?: any; delayMs?: number } | "hang";
  acquire?: boolean;
  pool?: { used: number; free: number; pending: number; max: number } | null;
  calls?: { raw: number };
}) => ({
  client: {
    config: { client },
    pool: pool && {
      numUsed: () => pool.used,
      numFree: () => pool.free,
      numPendingAcquires: () => pool.pending,
      max: pool.max,
    },
  },
  raw: (sql: string) => {
    calls.raw++;
    let onQuery = () => {};
    const builder: any = {
      sql,
      on: (event: string, fn: () => void) => {
        if (event === "query") onQuery = fn;
        return builder;
      },
      then: (resolve, reject) => {
        if (outcome === "hang") return new Promise(() => {}).then(resolve);
        if (acquire) onQuery();
        return new Promise((res) =>
          setTimeout(res, (outcome as any)?.delayMs || 0)
        ).then(() =>
          (outcome as any)?.ok === false
            ? reject((outcome as any).error)
            : resolve([{ 1: 1 }])
        );
      },
    };
    return builder;
  },
});

const opts = { timeoutMs: 50, warnAfterMs: 500 };

describe("health", () => {
  describe("readinessError", () => {
    it("returns a fixed message for known driver codes, never the driver message", () => {
      const error = readinessError({
        code: "ECONNREFUSED",
        message: "connect ECONNREFUSED 10.0.0.5:5432 (user admin)",
      });
      expect(error).to.deep.equal({
        code: "DB_UNREACHABLE",
        message: "connection refused",
        driverCode: "ECONNREFUSED",
      });
      expect(JSON.stringify(error)).to.not.contain("10.0.0.5");
    });

    it("keeps safe driver codes it has no message for, drops unsafe ones", () => {
      expect(readinessError({ code: "28P01" })).to.deep.equal({
        code: "DB_UNREACHABLE",
        message: "database query failed",
        driverCode: "28P01",
      });
      expect(readinessError({ code: "has spaces: host" })).to.deep.equal({
        code: "DB_UNREACHABLE",
        message: "database query failed",
      });
      expect(readinessError(undefined)).to.deep.equal({
        code: "DB_UNREACHABLE",
        message: "database query failed",
      });
    });
  });

  describe("checkDatabase", () => {
    it("reports up with latency and pool numbers", async () => {
      const result = await checkDatabase(
        fakeDb({ outcome: { ok: true } }),
        opts
      );
      expect(result.database).to.include({ status: "up", dialect: "pg" });
      expect(result.database.latencyMs).to.be.a("number");
      expect(result.pool).to.deep.equal({
        status: "up",
        used: 1,
        free: 1,
        pending: 0,
        max: 2,
      });
    });

    it("pings oracle with `from dual`", async () => {
      const db: any = fakeDb({ client: "oracledb", outcome: { ok: true } });
      let sql = "";
      const raw = db.raw;
      db.raw = (s: string) => ((sql = s), raw(s));
      await checkDatabase(db, opts);
      expect(sql).to.equal("select 1 from dual");
    });

    it("reports slow above warnAfterMs", async () => {
      const result = await checkDatabase(
        fakeDb({ outcome: { ok: true, delayMs: 20 } }),
        { timeoutMs: 1000, warnAfterMs: 5 }
      );
      expect(result.database).to.include({ status: "slow", warnAfterMs: 5 });
    });

    it("reports down with a cleaned-up error when the query fails", async () => {
      const error = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5"), {
        code: "ECONNREFUSED",
      });
      const result = await checkDatabase(
        fakeDb({ outcome: { ok: false, error } }),
        opts
      );
      expect(result.database.status).to.equal("down");
      expect(result.database.error).to.deep.include({
        code: "DB_UNREACHABLE",
        message: "connection refused",
      });
      expect(result.error).to.equal(error); // for the log only
    });

    it("reports DB_TIMEOUT when the database doesn't answer", async () => {
      const result = await checkDatabase(fakeDb({ outcome: "hang" }), opts);
      expect(result.database.status).to.equal("down");
      expect(result.database.error.code).to.equal("DB_TIMEOUT");
    });

    it("reports a saturated pool, not a dead database, when no connection was free", async () => {
      const result = await checkDatabase(
        fakeDb({
          outcome: "hang",
          acquire: false,
          pool: { used: 2, free: 0, pending: 7, max: 2 },
        }),
        opts
      );
      expect(result.database.status).to.equal("unknown");
      expect(result.database.error.code).to.equal("POOL_SATURATED");
      expect(result.pool.status).to.equal("saturated");
    });

    it("reports a closed pool as down", async () => {
      const result = await checkDatabase(fakeDb({ pool: null }), opts);
      expect(result.database).to.deep.include({
        status: "down",
        error: { code: "DB_UNREACHABLE", message: "connection pool closed" },
      });
    });
  });

  describe("readinessCheck", () => {
    const check = (db, extra: any = {}) =>
      readinessCheck({ db, options: { ...opts, cacheMs: 0 }, ...extra })();

    it("is ready, with hostname, version and uptime", async () => {
      const report = await check(fakeDb({ outcome: { ok: true } }));
      expect(report.status).to.equal("ready");
      expect(report.hostname).to.equal(HOSTNAME).and.not.equal("");
      expect(report.serviceVersion).to.be.a("string");
      expect(report.uptimeMs).to.be.a("number");
      expect(report.checks).to.not.have.property("grpc");
    });

    it("is degraded when slow or saturated, not_ready when down", async () => {
      expect(
        (
          await readinessCheck({
            db: fakeDb({ outcome: { ok: true, delayMs: 20 } }),
            options: { timeoutMs: 1000, warnAfterMs: 5, cacheMs: 0 },
          })()
        ).status
      ).to.equal("degraded");
      expect(
        (
          await check(
            fakeDb({
              outcome: { ok: true },
              pool: { used: 2, free: 0, pending: 3, max: 2 },
            })
          )
        ).status
      ).to.equal("degraded");
      expect(
        (await check(fakeDb({ outcome: { ok: false, error: new Error("x") } })))
          .status
      ).to.equal("not_ready");
    });

    it("is not_ready when gRPC stopped serving", async () => {
      const grpcState = { port: 50051, serving: true };
      const db = fakeDb({ outcome: { ok: true } });
      expect((await check(db, { grpcState })).checks.grpc).to.deep.equal({
        status: "up",
        port: 50051,
      });
      grpcState.serving = false;
      const report = await check(db, { grpcState });
      expect(report.status).to.equal("not_ready");
      expect(report.checks.grpc.status).to.equal("down");
    });

    it("never rejects", async () => {
      const db: any = fakeDb({ outcome: { ok: true } });
      db.raw = () => {
        throw new Error("builder exploded");
      };
      const report = await check(db);
      expect(report.status).to.equal("not_ready");
      expect(report.checks.database.error.code).to.equal("CHECK_FAILED");
    });

    it("caches for cacheMs and shares one check between concurrent probes", async () => {
      const calls = { raw: 0 };
      const probe = readinessCheck({
        db: fakeDb({ outcome: { ok: true, delayMs: 10 }, calls }),
        options: { ...opts, cacheMs: 60000 },
      });
      const [a, b] = await Promise.all([probe(), probe()]);
      await probe();
      expect(calls.raw).to.equal(1);
      expect(a).to.equal(b);
    });

    it("logs transitions, with the driver error, not every probe", async () => {
      const lines: any[] = [];
      const logger = {
        info: (o, m) => lines.push(["info", o, m]),
        warn: (o, m) => lines.push(["warn", o, m]),
      };
      const outcome: any = { ok: true };
      const probe = readinessCheck({
        db: fakeDb({ outcome }),
        logger,
        options: { ...opts, cacheMs: 0 },
      });
      await probe();
      await probe();
      outcome.ok = false;
      outcome.error = new Error("boom");
      await probe();
      expect(lines.map(([level, o]) => [level, o.readiness])).to.deep.equal([
        ["info", "ready"],
        ["warn", "not_ready"],
      ]);
      expect(lines[1][1].err.message).to.equal("boom");
    });

    it("works against a real database", async () => {
      const db = knex({
        client: "sqlite3",
        connection: { filename: ":memory:" },
        useNullAsDefault: true,
      });
      const probe = readinessCheck({ db, options: { cacheMs: 0 } });
      expect((await probe()).checks.database.status).to.equal("up");
      await db.destroy();
      expect((await probe()).checks.database.error.message).to.equal(
        "connection pool closed"
      );
    });
  });

  describe("grpcHealthService", () => {
    const report = (status) => async () => ({ status }) as any;
    const unary = (impl, service: string) =>
      new Promise<any>((resolve) =>
        impl.Check({ request: { service } }, (err, res) =>
          resolve(err ? { err } : res)
        )
      );

    it("maps ready/degraded to SERVING and not_ready to NOT_SERVING", async () => {
      for (const [status, expected] of [
        ["ready", "SERVING"],
        ["degraded", "SERVING"],
        ["not_ready", "NOT_SERVING"],
      ]) {
        const { implementation } = grpcHealthService(report(status), [""]);
        expect(await unary(implementation, "")).to.deep.equal({
          status: expected,
        });
      }
    });

    it("answers NOT_FOUND for an unknown service", async () => {
      const { implementation } = grpcHealthService(report("ready"), [""]);
      const { err } = await unary(implementation, "nope");
      expect(err.code).to.equal(grpc.status.NOT_FOUND);
    });

    it("streams status changes on Watch until cancelled", async () => {
      let status = "ready";
      const { implementation } = grpcHealthService(
        async () => ({ status }) as any,
        ["", "service.App"],
        5
      );
      const writes: string[] = [];
      const handlers: Record<string, () => void> = {};
      const call: any = {
        request: { service: "service.App" },
        cancelled: false,
        write: ({ status: s }) => writes.push(s),
        on: (event, fn) => (handlers[event] = fn),
      };
      implementation.Watch(call);
      await new Promise((r) => setTimeout(r, 20));
      status = "not_ready";
      await new Promise((r) => setTimeout(r, 20));
      call.cancelled = true;
      handlers.cancelled();
      status = "ready";
      await new Promise((r) => setTimeout(r, 20));
      expect(writes).to.deep.equal(["SERVING", "NOT_SERVING"]);
    });

    it("streams SERVICE_UNKNOWN on Watch for an unknown service", async () => {
      const { implementation } = grpcHealthService(report("ready"), [""], 5);
      const writes: string[] = [];
      const handlers: Record<string, () => void> = {};
      implementation.Watch({
        request: { service: "nope" },
        cancelled: false,
        write: ({ status }) => writes.push(status),
        on: (event, fn) => (handlers[event] = fn),
      });
      await new Promise((r) => setTimeout(r, 15));
      handlers.cancelled();
      expect(writes).to.deep.equal(["SERVICE_UNKNOWN"]);
    });
  });

  describe("x-served-by", () => {
    it("sends gRPC initial metadata before the handler runs", () => {
      const sent: any[] = [];
      const wrapped = withServedBy({
        Method: (call, callback) => callback(null, { sent: sent.length }),
      });
      let response: any;
      wrapped.Method({ sendMetadata: (md) => sent.push(md) }, (_e, r) => {
        response = r;
      });
      expect(sent[0].get("x-served-by")).to.deep.equal([HOSTNAME]);
      expect(response).to.deep.equal({ sent: 1 });
    });

    it("keeps the header on Koa error responses", async () => {
      const headers: Record<string, string> = {};
      const ctx: any = { set: (k, v) => (headers[k] = v) };
      const err: any = await servedBy("host-1")(ctx, async () => {
        throw Object.assign(new Error("bad"), { headers: { a: "b" } });
      }).catch((e) => e);
      expect(headers["x-served-by"]).to.equal("host-1");
      expect(err.headers).to.deep.equal({ a: "b", "x-served-by": "host-1" });
      // non-object throws pass through untouched
      expect(
        await servedBy("h")(ctx, async () => {
          throw "plain";
        }).catch((e) => e)
      ).to.equal("plain");
    });
  });
});
