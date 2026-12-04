import { expect } from "chai";
import Joi from "joi";
import { knex, type Knex } from "knex";
import knexPostgis from "knex-postgis";
import "mocha";
import sinon from "sinon";

import {
  Resource,
  genericResourceCall,
  transformBooleanRecords,
  transformGeoRecords,
  transformOracleRecords,
} from "../class";
import * as cnst from "../const";

const validator = Joi.object({
  id: Joi.number().integer().invalid(cnst.SYMBOL_UNIQUE_KEY_COMPONENT),
  handle: Joi.string(),
  score: Joi.number(),
  geom: Joi.string().invalid(...cnst.SYMBOLS_GEO_POINT),
});

const fakeLogger = () =>
  ({
    debug: sinon.fake(),
    info: sinon.fake(),
    error: sinon.fake(),
  }) as any;

const makeResource = (db: Knex, overrides: Record<string, any> = {}) =>
  new Resource({
    db,
    st: knexPostgis(db),
    logger: fakeLogger(),
    name: "_users",
    validator,
    schemaResource: { resource_schema: "", resource_name: "users" },
    supportsReturn: false,
    pageLimit: 5,
    ...overrides,
  });

const input = (
  payload: any,
  context?: any,
  extra: Record<string, any> = {}
) => ({
  payload,
  context,
  requestId: "req-1",
  apiType: "REST",
  ...extra,
});

describe("class", () => {
  let db: Knex;

  before(async () => {
    db = knex({
      client: "sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 },
    });
    await db.schema.createTable("users", (t) => {
      t.integer("id").primary();
      t.string("handle");
      t.float("score");
      t.string("geom");
    });
  });

  after(() => db.destroy());

  beforeEach(async () => {
    await db("users").del();
    await db("users").insert([
      { id: 1, handle: "alpha", score: 1.5 },
      { id: 2, handle: "bravo", score: 2.5 },
      { id: 3, handle: "charlie", score: 3.5 },
    ]);
  });

  describe("Resource construction", () => {
    it("exposes the full public surface", () => {
      const resource = makeResource(db);
      for (const key of ["create", "read", "update", "delete", "search"]) {
        expect(resource.schema).to.have.property(key);
        expect(resource.report).to.have.property(key);
      }
      for (const key of ["create", "read", "update", "delete"]) {
        expect(resource.generics[key]).to.be.a("function");
      }
      expect(resource.meta.uniqueKeyComponents).to.deep.equal(["id"]);
      expect(resource.hasSubquery).to.equal(false);
      expect(resource.queryBase()).to.include({ resource: "_users" });
      expect(resource.report.search.geom.geoqueryType).to.equal(cnst.POINT);
    });

    it("flags complex resources and omits redacted fields from reports", () => {
      const resource = makeResource(db, {
        subResourceName: "_posts",
        redactedFields: ["score"],
      });
      expect(resource.hasSubquery).to.equal(true);
      expect(resource.subResourceName).to.equal("_posts");
      expect(resource.report.search).to.not.have.property("score");
    });
  });

  // P4: a redacted field is never rendered, but can be queried (the
  // partition-key pattern: engineers know it exists, it isn't advertised)
  describe("redacted fields", () => {
    const redactedResource = (middlewareFn?: any) =>
      makeResource(db, { redactedFields: ["score"], middlewareFn });

    it("is never rendered: not by default, and not via `fields`", async () => {
      const resource = redactedResource();
      const { result } = await resource.search(input({}, { orderBy: "id" }));
      expect((await result.sql)[0]).to.not.have.property("score");
      for (const call of [
        resource.search(input({}, { fields: "id,score" })),
        resource.read(input({ id: 2 }, { fields: "id,score" })),
        resource.create(input({ id: 9 }, { fields: "id,score" })),
        resource.update(input({ id: 2, handle: "x" }, { fields: "score" })),
      ]) {
        expect((await call).errorType).to.equal(cnst.CONTEXT_ERRORS);
      }
    });

    it("can be filtered on and ordered by", async () => {
      const resource = redactedResource();
      const { result } = await resource.search(
        input({ "score.gte": "2" }, { fields: "id", orderBy: "score:desc" })
      );
      expect(await result.sql).to.deep.equal([{ id: 3 }, { id: 2 }]);
    });

    it("can be a read condition", async () => {
      const resource = redactedResource();
      const hit = await resource.read(input({ id: 2, score: 2.5 }));
      expect(await hit.result.sql).to.deep.equal([
        { id: 2, handle: "bravo", geom: null },
      ]);
      const miss = await resource.read(input({ id: 2, score: 9 }));
      expect(await miss.result.sql).to.deep.equal([]);
    });

    it("can be set by middleware (partition key)", async () => {
      const resource = redactedResource((query) => ({
        ...query,
        "score.gte": "2",
      }));
      const { result } = await resource.search(
        input({ "handle.like": "%a%" }, { fields: "id", orderBy: "id" })
      );
      expect(await result.sql).to.deep.equal([{ id: 2 }, { id: 3 }]);
    });
  });

  describe("create / read / update / delete", () => {
    it("create validates one or many records and builds the insert", async () => {
      const resource = makeResource(db);
      const one = await resource.create(input({ id: 9, handle: "x" }));
      expect(one.result.sql.toString()).to.equal(
        "insert into `users` (`handle`, `id`) values ('x', 9)"
      );
      const many = await resource.create(
        input([
          { id: 10, handle: "y" },
          { id: 11, handle: "z" },
        ])
      );
      await many.result.sql;
      expect(await db("users").count("* as n")).to.deep.equal([{ n: 5 }]);
    });

    it("create rejects invalid payloads and logs a validation error", async () => {
      const resource = makeResource(db);
      const response = await resource.create(input({ id: "nope" }));
      expect(response.errorType).to.equal(cnst.VALIDATION_ERROR);
      expect((response.error as any).details[0].path).to.deep.equal(["id"]);
      const [detail, message] = (resource.logger.error as any).lastCall.args;
      expect(message).to.equal(cnst.VALIDATION_ERROR);
      expect(detail).to.include({
        requestId: "req-1",
        resource: "_users",
        operation: "create",
      });
    });

    it("read requires every key and honours |fields", async () => {
      const resource = makeResource(db);
      const missing = await resource.read(input({}));
      expect(missing.errorType).to.equal(cnst.VALIDATION_ERROR);

      const response = await resource.read(
        input({ id: 2 }, { fields: "handle" })
      );
      expect(await response.result.sql).to.deep.equal([{ handle: "bravo" }]);
    });

    it("rejects unknown context fields before validating", async () => {
      const resource = makeResource(db);
      const response = await resource.read(
        input({ id: 2 }, { fields: "nope" })
      );
      expect(response.errorType).to.equal(cnst.CONTEXT_ERRORS);
      expect((resource.logger.error as any).lastCall.args[1]).to.equal(
        cnst.CONTEXT_ERRORS
      );
    });

    it("update only matches on keys", async () => {
      const resource = makeResource(db);
      const response = await resource.update(input({ id: 1, handle: "new" }));
      expect(response.result.sql.toString()).to.equal(
        "update `users` set `handle` = 'new' where `id` = 1"
      );
      await response.result.sql;
      expect(await db("users").where({ id: 1 }).first()).to.include({
        handle: "new",
      });
    });

    it("delete hard deletes when requested", async () => {
      const resource = makeResource(db);
      const response = await resource.delete(
        input({ id: 3 }, undefined, { hardDelete: true })
      );
      expect(await response.result.sql).to.equal(1);
    });

    it("logs the call, and the sql only when the caller asked for it", async () => {
      const resource = makeResource(db);
      const plain = await resource.read(input({ id: 1 }));
      expect((resource.logger.debug as any).lastCall.args[1]).to.equal(
        cnst.RESOURCE_CALL
      );
      let [detail] = (resource.logger.info as any).lastCall.args;
      const message = (resource.logger.info as any).lastCall.args[1];
      expect(message).to.equal(cnst.RESOURCE_RESPONSE);
      expect(detail).to.not.have.property("sql");
      expect(plain.result).to.not.have.property("sqlString");

      const asked = await resource.read(
        input({ id: 1 }, undefined, { includeSql: true })
      );
      [detail] = (resource.logger.info as any).lastCall.args;
      expect(detail.sql).to.contain("from `users` where `id` = 1");
      expect(asked.result.sqlString).to.equal(detail.sql);
    });

    it("search renders the sql once when asked, never for a subquery", async () => {
      const resource = makeResource(db);
      const asked = await resource.search(
        input({ id: "1" }, undefined, { includeSql: true })
      );
      expect(asked.result.sqlString).to.match(/^select /);
      const sub = await resource.search(
        input({ id: "1" }, undefined, { includeSql: true }),
        { subqueryContext: true }
      );
      expect(sub.result).to.not.have.property("sqlString");
    });

    it("genericResourceCall can be used directly", async () => {
      const resource = makeResource(db);
      const call = genericResourceCall(
        "read",
        resource.schema.read,
        ["id"],
        ({ db: _db, query }) => _db("users").select("id").where(query),
        resource
      );
      const response = await call(input({ id: 2 }));
      expect(await response.result.sql).to.deep.equal([{ id: 2 }]);
    });
  });

  describe("search", () => {
    it("defaults fields and clamps the limit to pageLimit", async () => {
      const resource = makeResource(db);
      const response = await resource.search(input({}, { limit: "5000" }));
      expect(response.result.context.limit).to.equal(5);
      expect(response.result.context.fields).to.have.members([
        "id",
        "handle",
        "score",
        "geom",
      ]);
    });

    it("applies operations, ordering and paging", async () => {
      const resource = makeResource(db);
      const response = await resource.search(
        input(
          { "score.gte": "2", "handle.like": "%a%" },
          { fields: "id", orderBy: "id:desc", limit: "1", page: "2" }
        )
      );
      expect(response.result.sql.toString()).to.equal(
        "select `id` from `users` where (`score` >= 2 and `handle` like '%a%') order by `id` desc limit 1 offset 1"
      );
      expect(await response.result.sql).to.deep.equal([{ id: 2 }]);
    });

    it("normalizes array values from GraphQL & gRPC without mutating input", async () => {
      const resource = makeResource(db);
      const request = input({ "id.in": [1, 3] }, undefined, {
        apiType: "GRAPHQL",
      });
      const response = await resource.search(request);
      expect(await response.result.sql).to.have.length(2);
      expect(request.payload).to.deep.equal({ "id.in": [1, 3] });
    });

    it("returns context_errors (logged as validation_error) for bad values", async () => {
      const resource = makeResource(db);
      const response = await resource.search(input({ id: "abc" }));
      expect(response.errorType).to.equal(cnst.CONTEXT_ERRORS);
      const [detail, message] = (resource.logger.error as any).lastCall.args;
      expect(message).to.equal(cnst.VALIDATION_ERROR);
      expect(detail.operation).to.equal(cnst.SEARCH);
    });

    it("strips outer-query context when used as a subquery", async () => {
      const resource = makeResource(db);
      const response = await resource.search(
        input({ handle: "alpha" }, { orderBy: "id", limit: "1" }),
        { subqueryContext: true }
      );
      expect(response.result.sql.toString()).to.equal(
        "select `id`, `handle`, `score`, `geom` from `users` where (`handle` = 'alpha')"
      );
      expect((resource.logger.info as any).lastCall.args[0].operation).to.equal(
        cnst.SUBQUERY
      );
    });

    it("accepts `separator` and the legacy `seperator` spelling", async () => {
      const resource = makeResource(db);
      for (const key of ["separator", "seperator"]) {
        const response = await resource.search(
          input({ "id.in": "1|3" }, { [key]: "|", fields: "id" })
        );
        expect(response.result.context.separator, key).to.equal("|");
        expect(
          (await response.result.sql).map(({ id }) => id),
          key
        ).to.deep.equal([1, 3]);
      }
    });

    it("parses subquery payloads with the subquery separator", async () => {
      const resource = makeResource(db);
      const response = await resource.search(
        input({ "id.in": "1;3" }, { separator: ";" }),
        { subqueryContext: true }
      );
      expect(response.errorType).to.equal(undefined);
      expect(response.result.context).to.not.have.property("separator");
      expect((await response.result.sql).map(({ id }) => id)).to.deep.equal([
        1, 3,
      ]);
    });

    it("runs middleware over the normalized payload", async () => {
      const middlewareFn = sinon.fake((payload: any) => ({
        ...payload,
        "score.lt": "3",
      }));
      const resource = makeResource(db, { middlewareFn });
      const response = await resource.search(input({ "id.in": "1,2,3" }));
      expect(middlewareFn.firstCall.args[0]).to.deep.equal({
        "id.in": "1,2,3",
      });
      expect(await response.result.sql).to.have.length(2);
    });
  });

  describe("transformRecords", () => {
    const point = "0101000000000000000000F03F0000000000000040"; // POINT(1 2)

    it("passes records through for non-postgres dialects", () => {
      const resource = makeResource(db);
      const records = [{ id: 1, geom: point }];
      expect(resource.transformRecords(records)).to.deep.equal(records);
    });

    it("converts PostGIS WKB to GeoJSON for postgres", () => {
      const pg = knex({ client: "pg" });
      const resource = makeResource(pg);
      expect(resource.transformRecords([{ id: 1, geom: point }])).to.deep.equal(
        [{ id: 1, geom: { type: "Point", coordinates: [1, 2] } }]
      );
      expect(resource.transformRecords([{ id: 1, geom: null }])).to.deep.equal([
        { id: 1, geom: null },
      ]);
    });

    it("returns 0/1 boolean columns as true/false (sqlite)", () => {
      const report: any = { on: { type: "boolean" }, n: { type: "number" } };
      expect(
        transformBooleanRecords(report, [
          { on: 1, n: 1 },
          { on: 0, n: 0 },
          { on: null, n: 2 },
        ])
      ).to.deep.equal([
        { on: true, n: 1 },
        { on: false, n: 0 },
        { on: null, n: 2 },
      ]);
      expect(transformBooleanRecords(report, 3)).to.equal(3);
    });

    it("removes knex's ROWNUM_ paging column (oracledb)", () => {
      const report: any = { id: { type: "number" } };
      expect(
        transformOracleRecords(report, [
          { id: 3, ROWNUM_: 3 },
          { id: 4, ROWNUM_: 4 },
        ])
      ).to.deep.equal([{ id: 3 }, { id: 4 }]);
      // a page-1 query has no ROWNUM_; the rows come back unchanged
      expect(transformOracleRecords(report, [{ id: 1 }])).to.deep.equal([
        { id: 1 },
      ]);
      // a real column of that name is data, and stays
      const real: any = { id: { type: "number" }, ROWNUM_: { type: "number" } };
      expect(
        transformOracleRecords(real, [{ id: 1, ROWNUM_: 9 }])
      ).to.deep.equal([{ id: 1, ROWNUM_: 9 }]);
      expect(transformOracleRecords(report, 3)).to.equal(3);
      const resource = makeResource(knex({ client: "oracledb" }));
      expect(
        resource.transformRecords([{ id: 2, handle: "b", ROWNUM_: 2 }])
      ).to.deep.equal([{ id: 2, handle: "b" }]);
    });

    it("leaves non-array results (delete counts) untouched", () => {
      expect(transformGeoRecords({} as any, 3)).to.equal(3);
      expect(transformGeoRecords({} as any, [])).to.deep.equal([]);
    });
  });
});
