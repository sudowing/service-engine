import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { expect } from "chai";
import { knex, type Knex } from "knex";
import "mocha";
import sinon from "sinon";

import { HEALTH_PROTO_JSON, HOSTNAME } from "../health";
import { ignite, initPostProcessing, permit } from "../index";
import { supportsReturnOnCreateAndUpdate } from "../utils";

import {
  OPERATION_PREFIX,
  RESOURCE_PREFIX,
  connectionConfig,
  enabledDialects,
  type TDialect,
} from "./fixtures/databases";
import { seed } from "./fixtures/seed";

// sqlite3 always runs; see fixtures/databases.ts to enable the other dialects
for (const dialect of enabledDialects()) {
  describe(`integration: ignite() on ${dialect}`, function () {
    this.timeout(120000);
    integrationSuite(dialect);
  });
}

function integrationSuite(dialect: TDialect) {
  const P = RESOURCE_PREFIX[dialect];
  const N = OPERATION_PREFIX[dialect];
  const returning = supportsReturnOnCreateAndUpdate(dialect);
  const grpcPort = 41000 + Math.floor(Math.random() * 4000);

  let dir: string;
  let db: Knex;
  let server: Server;
  let grpcService: grpc.Server;
  let client: any;
  let root: string;
  let base: string;
  let middlewareCalls = 0;

  const http = async (
    method: string,
    url: string,
    { body, headers }: { body?: any; headers?: Record<string, string> } = {}
  ) => {
    const res = await fetch(url.startsWith("/") ? `${root}${url}` : url, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body:
        body === undefined || typeof body === "string"
          ? body
          : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, headers: res.headers, text, json };
  };
  const rest = (method: string, path: string, opts?: any) =>
    http(method, `${base}${path}`, opts);
  const gql = (query: string, variables?: any) =>
    rest("POST", "/graphql/", { body: { query, variables } });
  const rpc = (method: string, args: any): Promise<any> =>
    new Promise((resolve, reject) =>
      client[method](args, (err, resp) => (err ? reject(err) : resolve(resp)))
    );
  const ids = (rows: any[]) => rows.map(({ id }) => Number(id));

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "service-engine-"));
    db = knex(
      initPostProcessing({
        ...connectionConfig(dialect, join(dir, "db.sqlite")),
        migrations: { tableName: "knex_migrations" },
      })
    );
    await seed(db, dialect);

    const result = await ignite({
      db,
      metadata: {
        appShortName: "test-app",
        title: "Test",
        description: "integration test",
        servers: ["http://localhost:8080"],
      },
      paginationLimit: 50,
      grpcPort,
      resourcePermissions: { [`${P}ro_items`]: permit().read() },
      redactedFields: { [`${P}users`]: ["secret"] },
      resourceSearchMiddleware: {
        [`${P}logs`]: (query) => {
          middlewareCalls++;
          // P3: a middleware that throws must not take the process down
          if (Object.values(query).includes("boom")) {
            throw new Error("middleware bug");
          }
          return { ...query, "level.gte": "1" };
        },
      },
      complexResources: [
        {
          topResourceName: `${P}i001_post_counts`,
          subResourceName: `${P}posts`,
          groupBy: ["user_id"],
          calculatedFields: {
            n: dialect === "oracledb" ? 'count("id")' : "count(id)",
          },
        },
      ],
    });
    result.logger.level("fatal");
    grpcService = result.grpcService;

    server = await new Promise((resolve) => {
      const s = result.App.listen(0, () => resolve(s));
    });
    const { port } = server.address() as any;
    root = `http://127.0.0.1:${port}`;
    base = `${root}/test-app`;

    expect(result.AppShortName).to.equal("TestApp");
    expect(result.apolloServer.graphqlPath).to.equal("/test-app/graphql/");
  });

  after(async () => {
    client?.close();
    server?.close();
    grpcService?.forceShutdown();
    await db?.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  describe("service routes", () => {
    it("healthz reports app metadata and db info", async () => {
      const { status, json, headers } = await http("GET", "/healthz");
      expect(status).to.equal(200);
      expect(headers.get("x-request-id")).to.match(/^[0-9a-f-]{36}$/);
      expect(json.metadata).to.include({
        appName: "test-app",
        routerPrefix: "/test-app",
      });
      expect(json.db_info).to.include({ dialect, pageLimit: 50 });
      expect(json.db_info.version).to.be.a("string").and.not.equal("");
    });

    it("healthz is liveness only and names the host", async () => {
      const { status, json } = await http("GET", "/healthz");
      expect(status).to.equal(200);
      expect(json.hostname).to.equal(HOSTNAME);
    });

    it("readyz reports ready with database, pool and gRPC checks", async () => {
      const { status, json, headers } = await http("GET", "/readyz");
      expect(status).to.equal(200);
      expect(headers.get("cache-control")).to.equal("no-store");
      expect(json).to.include({ status: "ready", hostname: HOSTNAME });
      expect(json.serviceVersion).to.be.a("string");
      expect(json.uptimeMs).to.be.a("number");
      expect(json.checks.database).to.include({ status: "up", dialect });
      expect(json.checks.pool.status).to.equal("up");
      expect(json.checks.pool.max).to.be.a("number");
      expect(json.checks.grpc).to.deep.equal({ status: "up", port: grpcPort });
    });

    it("sends x-served-by on every response, errors included", async () => {
      const responses = [
        await http("GET", "/healthz"),
        await rest("GET", `/service/${P}users?|limit=1`), // 200
        await rest("GET", "/service/nope"), // 404 from the view
        await http("GET", "/no/such/route"), // 404 from koa
        await rest("GET", `/service/${P}users?nope=1`), // 400
        await rest("POST", `/service/${P}users`, { body: "{not json" }), // 422 thrown by the body parser
        await gql("{ __typename }"),
      ];
      expect(responses.map(({ status }) => status)).to.deep.equal([
        200, 200, 404, 404, 400, 422, 200,
      ]);
      for (const { headers } of responses) {
        expect(headers.get("x-served-by")).to.equal(HOSTNAME);
      }
    });

    it("documents only the correct `separator` spelling", async () => {
      const openapi = JSON.stringify((await http("GET", "/openapi")).json);
      expect(openapi).to.contain('"|separator"');
      expect(openapi).to.contain('"]separator"');
      expect(openapi).to.not.contain("seperator");
      const proto = (await http("GET", "/proto")).text;
      expect(proto).to.contain("optional string separator = 1;");
      expect(proto).to.not.contain("seperator");
      const intro = await gql(
        `{ __type(name: "inputContext") { inputFields { name } } }`
      );
      expect(intro.json.data.__type.inputFields.map(({ name }) => name))
        .to.include("separator")
        .and.not.include("seperator");
    });

    it("publishes the GraphQL schema, proto, openapi & resource reports", async () => {
      const sdl = (await http("GET", "/schema")).text;
      expect(sdl).to.contain(`Search${N}Users(`);
      // mutations were missing from the published SDL (O28)
      expect(sdl).to.contain("type Mutation {");
      expect(sdl).to.contain(`Create${N}Users(`);
      expect((await http("GET", "/proto")).text).to.contain(
        "service TestApp {"
      );
      const openapi = (await http("GET", "/openapi")).json;
      expect(openapi.paths).to.have.property(`/test-app/service/${P}users`);
      const debug = (await http("GET", "/openapi?debug=true")).json;
      expect(debug.paths).to.have.property(`/test-app/debug/${P}users`);
      expect((await http("GET", "/resources")).json).to.have.property(
        `${P}users`
      );
      expect(
        Object.keys(
          (await http("GET", `/db_resources?resource=${P}posts`)).json
        )
      ).to.deep.equal([`${P}posts`]);
      expect((await http("GET", "/db_resources/raw")).json).to.be.an("array");
    });
  });

  describe("REST", () => {
    it("searches with operators, context and count/sql headers", async () => {
      const { status, json, headers } = await rest(
        "GET",
        `/service/${P}users?handle.like=%25a%25&id.in=1,2,3&|orderBy=id:desc&|fields=id,handle`,
        { headers: { "x-get-count": "1", "x-get-sql": "1" } }
      );
      expect(status).to.equal(200);
      expect(json.map(({ id, handle }) => [Number(id), handle])).to.deep.equal([
        [3, "charlie"],
        [2, "bravo"],
        [1, "alpha"],
      ]);
      expect(Number(headers.get("x-count"))).to.equal(3);
      expect(headers.get("x-sql")).to.match(/^select /i);
    });

    it("pages, applies range/null operators and distinct", async () => {
      const page = await rest(
        "GET",
        `/service/${P}users?|orderBy=id&|limit=1&|page=2&|fields=id`
      );
      expect(ids(page.json)).to.deep.equal([2]);
      // whole rows: Oracle's paging column ROWNUM_ is not returned
      expect(page.json).to.deep.equal([{ id: 2 }]);
      const range = await rest(
        "GET",
        `/service/${P}posts?views.range=1,10&|orderBy=id&|fields=id`
      );
      expect(ids(range.json)).to.deep.equal([1, 3]);
      const nulls = await rest(
        "GET",
        `/service/${P}users?email.null=&|fields=id`
      );
      expect(ids(nulls.json)).to.deep.equal([3]);
      const distinct = await rest(
        "GET",
        `/service/${P}posts?|distinct=true&|fields=user_id&|orderBy=user_id`
      );
      expect(distinct.json.map(({ user_id }) => Number(user_id))).to.deep.equal(
        [1, 2]
      );
    });

    it("accepts |separator and the legacy |seperator spelling", async () => {
      for (const key of ["separator", "seperator"]) {
        const { status, json } = await rest(
          "GET",
          `/service/${P}users?id.in=1;3&|${key}=;&|orderBy=id&|fields=id`
        );
        expect(status, key).to.equal(200);
        expect(ids(json), key).to.deep.equal([1, 3]);
      }
    });

    it("never returns redacted fields and applies middleware", async () => {
      const users = (await rest("GET", `/service/${P}users`)).json;
      expect(users[0]).to.not.have.property("secret");
      const logs = (await rest("GET", `/service/${P}logs`)).json;
      expect(logs.map(({ msg }) => msg)).to.have.members(["m1", "m2"]);
    });

    // P4: a redacted column is never rendered. 1.x returned it to
    // `|fields=id,secret`; it now fails like an unknown column. It stays
    // queryable: filters, read conditions and orderBy (partition-key use).
    it("never renders a redacted field, but it stays queryable", async () => {
      const users = `/service/${P}users`;
      for (const [redacted, unknown] of [
        [`${users}?|fields=id,secret`, `${users}?|fields=id,nope`],
        [
          `${users}/record?id=1&|fields=id,secret`,
          `${users}/record?id=1&|fields=id,nope`,
        ],
      ]) {
        const [a, b] = [
          await rest("GET", redacted),
          await rest("GET", unknown),
        ];
        expect([a.status, b.status], redacted).to.deep.equal([400, 400]);
        expect(a.text.replaceAll("secret", "X"), redacted).to.equal(
          b.text.replaceAll("nope", "X")
        );
      }

      const filtered = await rest("GET", `${users}?secret=s2&|fields=id`);
      expect(ids(filtered.json)).to.deep.equal([2]);
      const ordered = await rest(
        "GET",
        `${users}?|orderBy=secret:desc&|fields=id`
      );
      expect(ids(ordered.json)).to.deep.equal([3, 2, 1]);
      const read = await rest("GET", `${users}/record?id=1&secret=s1`);
      expect(read.status).to.equal(200);
      expect(read.json).to.include({ handle: "alpha" });
      expect(read.json).to.not.have.property("secret");
      const miss = await rest("GET", `${users}/record?id=1&secret=nope`);
      expect(miss.status).to.equal(404);
    });

    // P8: |limit=-1 bypassed paginationLimit (or failed with a 500 per
    // dialect) and |page=-1 threw while building the SQL
    it("rejects invalid page / limit with an explanatory 400; caps large limits", async () => {
      const users = `/service/${P}users?|fields=id`;
      for (const [query, field, received] of [
        ["|limit=-1", "limit", '"-1"'],
        ["|limit=0", "limit", '"0"'],
        ["|limit=abc", "limit", '"abc"'],
        ["|page=0", "page", '"0"'],
        ["|page=-1", "page", '"-1"'],
        ["|page=1.5", "page", '"1.5"'],
      ]) {
        const { status, json } = await rest("GET", `${users}&${query}`);
        expect(status, query).to.equal(400);
        expect(json.errorType, query).to.equal("context_errors");
        expect(json.error, query).to.deep.equal([
          {
            field,
            error:
              `'${field}' must be a whole number of 1 or more (received ${received}). ` +
              (field === "limit"
                ? "Values above 50 are capped at 50."
                : "Pages start at 1."),
          },
        ]);
      }
      const capped = await rest("GET", `${users}&|limit=999`, {
        headers: { "x-get-sql": "1" },
      });
      expect(capped.status).to.equal(200);
      expect(capped.headers.get("x-sql")).to.match(/50/);

      const graphql = await gql(
        `{ Search${N}Users(context: { limit: -1 }) { data { id } } }`
      );
      const [error] = graphql.json.errors;
      expect(error.extensions.code).to.equal("BAD_USER_INPUT");
      expect(error.extensions.detail.error[0].error).to.contain(
        "'limit' must be a whole number of 1 or more (received -1)"
      );
    });

    // P19: the count is derived from the validated search instead of
    // re-running the pipeline (middleware ran twice per counted request)
    it("counts without re-running the search pipeline, on every page", async () => {
      const logs = `/service/${P}logs?|fields=msg&|orderBy=msg`;
      const calls = middlewareCalls;
      const page2 = await rest("GET", `${logs}&|limit=1&|page=2`, {
        headers: { "x-get-count": "1" },
      });
      expect(page2.json).to.deep.equal([{ msg: "m2" }]);
      expect(Number(page2.headers.get("x-count"))).to.equal(2);
      expect(middlewareCalls - calls).to.equal(1);

      const gqlCount = await gql(
        `{ Search${N}Logs(context: { limit: 1, page: 2, orderBy: "msg" }, options: { count: true }) { count data { msg } } }`
      );
      expect(gqlCount.json.data[`Search${N}Logs`].data).to.deep.equal([
        { msg: "m2" },
      ]);
      expect(Number(gqlCount.json.data[`Search${N}Logs`].count)).to.equal(2);
      expect(middlewareCalls - calls).to.equal(2);
    });

    // P1: the count of a complex resource ignored its `>` subresource filters
    it("counts complex resources with their subresource filters", async () => {
      const { json, headers } = await rest(
        "GET",
        `/service/${P}i001_post_counts:${P}posts?%3Euser_id=2`,
        { headers: { "x-get-count": "1" } }
      );
      expect(json).to.have.length(1);
      expect(Number(headers.get("x-count"))).to.equal(1);
    });

    // P27: SQL Server rejected pages past the first without an orderBy
    it("pages without an orderBy on every dialect", async () => {
      for (const path of [
        `/service/${P}users?|fields=id&|limit=1&|page=2`, // primary key
        `/service/${P}logs?|fields=msg&|limit=1&|page=2`, // no key
        `/service/${P}posts?|fields=user_id&|distinct=true&|limit=1&|page=2`,
        `/service/${P}i001_post_counts:${P}posts?|limit=1&|page=2`, // complex
      ]) {
        const { status, json } = await rest("GET", path);
        expect(status, path).to.equal(200);
        expect(json, path).to.have.length(1);
      }
      const graphql = await gql(
        `{ Search${N}Logs(context: { limit: 1, page: 2 }) { data { msg } } }`
      );
      expect(graphql.json.data[`Search${N}Logs`].data).to.have.length(1);
    });

    // P3: an update that changes nothing (keys only) reached knex, which
    // threw "Empty .update() call detected!" (500 / INTERNAL)
    it("rejects an update without changes as a validation error", async () => {
      const message =
        '"value" must include at least one field to update besides the key (id)';
      const restUpdate = await rest("PUT", `/service/${P}users/record?id=1`, {
        body: {},
      });
      expect(restUpdate.status).to.equal(400);
      expect(restUpdate.json.errorType).to.equal("validation_error");
      expect(restUpdate.json.error.details[0].message).to.equal(message);

      const selection = returning ? "data { id }" : "data { success }";
      const graphql = await gql(
        `mutation { Update${N}Users(keys: { id: 1 }, payload: {}) { ${selection} } }`
      );
      const [error] = graphql.json.errors;
      expect(error.extensions.code).to.equal("BAD_USER_INPUT");
      expect(error.extensions.detail.error.details[0].message).to.equal(
        message
      );
    });

    // P12: query-string edge cases answered 500 or silently wrong results
    it("handles repeated keys, sort direction, geo misuse and empty values", async () => {
      const users = `/service/${P}users?|fields=id`;
      const errorOf = async (path: string) => {
        const { status, json } = await rest("GET", path);
        expect(status, path).to.equal(400);
        return json.error[0].error;
      };

      // repeated list context keys combine (were 500)
      const fields = await rest(
        "GET",
        `/service/${P}users?|fields=id&|fields=handle&|orderBy=id`
      );
      expect(fields.status).to.equal(200);
      expect(fields.json[0]).to.have.keys(["id", "handle"]);
      const orders = await rest("GET", `${users}&|orderBy=handle&|orderBy=id`);
      expect(ids(orders.json)).to.deep.equal([1, 2, 3]);

      // repeated single values are rejected
      expect(await errorOf(`${users}&|page=1&|page=2`)).to.equal(
        "'page' was sent more than once; it takes a single value"
      );
      expect(await errorOf(`${users}&handle=alpha&handle=bravo`)).to.equal(
        "'handle' was sent more than once; the 'equal' operation takes a single value"
      );
      // ...but multi-value operations still combine them
      const combined = await rest(
        "GET",
        `${users}&id.in=1&id.in=3&|orderBy=id`
      );
      expect(ids(combined.json)).to.deep.equal([1, 3]);

      // sort direction: any case; anything else is rejected (was ignored)
      const desc = await rest("GET", `${users}&|orderBy=id:DESC`);
      expect(ids(desc.json)).to.deep.equal([3, 2, 1]);
      expect(await errorOf(`${users}&|orderBy=id:up`)).to.equal(
        "'orderBy' direction must be 'asc' or 'desc' (received 'id:up')"
      );

      // geo operators need a geometry column (was 500)
      expect(await errorOf(`${users}&handle.geo_bbox=1,2,3,4`)).to.equal(
        "'geo_bbox' operation not supported on 'handle' (not a geometry column)"
      );

      // empty values are not 0 (silently searched id 0)
      expect(await errorOf(`${users}&id=`)).to.match(
        /^'id': number conversion failed/
      );
      expect(await errorOf(`${users}&id.in=1,,2`)).to.equal(
        "'id': 'in' values can't be empty"
      );
      const nulls = await rest("GET", `${users}&score.null=`);
      expect(nulls.status).to.equal(200);

      const range = await gql(
        `{ Search${N}Users(payload: { range: { id: { min: 1 } } }) { data { id } } }`
      );
      expect(range.json.errors[0].extensions.detail.error).to.deep.equal([
        { field: "id", error: "'id': 'range' values can't be empty" },
      ]);
    });

    // P12: SQL with non-ASCII characters can't be a raw header value (500)
    it("percent-encodes x-sql when the SQL isn't plain ASCII", async () => {
      const plain = await rest(
        "GET",
        `/service/${P}users?|fields=id&handle=alpha`,
        {
          headers: { "x-get-sql": "1" },
        }
      );
      expect(plain.headers.get("x-sql")).to.match(/'alpha'/);
      expect(plain.headers.get("x-sql-encoding")).to.equal(null);

      const unicode = await rest(
        "GET",
        `/service/${P}users?|fields=id&handle=%E6%97%A5`,
        { headers: { "x-get-sql": "1" } }
      );
      expect(unicode.status).to.equal(200);
      expect(unicode.headers.get("x-sql-encoding")).to.equal("uri-component");
      expect(decodeURIComponent(unicode.headers.get("x-sql"))).to.contain("日");
    });

    // P10: a complex resource filtered or ordered by a calculated field it
    // didn't select ran SQL against a column that was never computed (500)
    it("orders and filters complex resources by unselected calculated fields", async () => {
      const complex = `/service/${P}i001_post_counts:${P}posts?|fields=user_id`;
      const ordered = await rest("GET", `${complex}&|orderBy=n:desc`);
      expect(ordered.status).to.equal(200);
      expect(ordered.json.map(({ user_id }) => Number(user_id))).to.deep.equal([
        1, 2,
      ]);
      expect(ordered.json[0]).to.not.have.property("n");
      // P29: on SQLite the view's aggregate column has no declared type and
      // compared as text (`n >= '2'`: never true); it now compares as a number
      const filtered = await rest("GET", `${complex}&n.gte=2`);
      expect(filtered.status).to.equal(200);
      expect(filtered.json.map(({ user_id }) => Number(user_id))).to.deep.equal(
        [1]
      );
      const view = await rest(
        "GET",
        `/service/${P}i001_post_counts?n.gte=2&|fields=user_id`
      );
      expect(view.json.map(({ user_id }) => Number(user_id))).to.deep.equal([
        1,
      ]);
    });

    // P7: an update's outcome comes from the affected rows on every
    // interface (non-returning dialects answered 204 / success: true for a
    // row that doesn't exist)
    it("reports an update of a missing row as not found", async () => {
      const missing = await rest("PUT", `/service/${P}users/record?id=999`, {
        body: { handle: "nobody" },
      });
      expect(missing.status).to.equal(404);
      const existing = await rest("PUT", `/service/${P}users/record?id=3`, {
        body: { handle: "charlie" }, // same value: still a match
      });
      expect(existing.status).to.equal(returning ? 200 : 204);

      const selection = returning ? "data { id }" : "data { success }";
      const update = (id: number) =>
        gql(
          `mutation { Update${N}Users(keys: { id: ${id} }, payload: { handle: "charlie" }) { ${selection} } }`
        );
      const gqlMissing = (await update(999)).json.data[`Update${N}Users`].data;
      const gqlExisting = (await update(3)).json.data[`Update${N}Users`].data;
      if (returning) {
        expect(gqlMissing).to.equal(null);
        expect(Number(gqlExisting.id)).to.equal(3);
      } else {
        expect(gqlMissing).to.deep.equal({ success: false });
        expect(gqlExisting).to.deep.equal({ success: true });
      }
    });

    it("rejects bad searches with 400", async () => {
      const { status, json } = await rest("GET", `/service/${P}users?nope=1`);
      expect(status).to.equal(400);
      expect(json.errorType).to.equal("context_errors");
    });

    it("supports read / create / update / delete on keyed records", async () => {
      const read = await rest(
        "GET",
        `/service/${P}users/record?id=1&|fields=handle`
      );
      expect(read.json).to.deep.equal({ handle: "alpha" });
      expect(
        (await rest("GET", `/service/${P}users/record?id=99`)).status
      ).to.equal(404);

      // single record (oracle answered 404 here before O3)
      const single = await rest("POST", `/service/${P}users`, {
        body: { id: 11, handle: "single" },
      });
      expect(single.status).to.equal(returning ? 200 : 204);
      if (returning) expect(single.json.handle).to.equal("single");
      expect(
        (await rest("GET", `/service/${P}users/record?id=11`)).json.handle
      ).to.equal("single");
      await rest("DELETE", `/service/${P}users/record?id=11`);

      const create = await rest("POST", `/service/${P}users`, {
        body: [{ id: 10, handle: "x" }],
      });
      expect(create.status).to.equal(returning ? 200 : 204);
      if (returning) expect(create.json[0].handle).to.equal("x");

      const update = await rest("PUT", `/service/${P}users/record?id=10`, {
        body: { handle: "y" },
      });
      expect(update.status).to.equal(returning ? 200 : 204);
      expect(
        (await rest("GET", `/service/${P}users/record?id=10`)).json.handle
      ).to.equal("y");

      const remove = await rest("DELETE", `/service/${P}users/record?id=10`);
      expect(Number(remove.json.count)).to.equal(1);
      // DELETE always removes the record (soft delete was removed, O15)
      expect(
        (await rest("GET", `/service/${P}users/record?id=10`)).status
      ).to.equal(404);
    });

    it("reports database failures on create as 500, never as success", async () => {
      // duplicate primary key: every dialect rejects the insert
      const duplicate = await rest("POST", `/service/${P}users`, {
        body: { id: 1, handle: "duplicate" },
      });
      expect(duplicate.status).to.equal(500);
      expect(
        (await rest("GET", `/service/${P}users/record?id=1`)).json.handle
      ).to.equal("alpha");
    });

    it("offers no /record operations on tables without a primary key", async () => {
      // `logs` has no key: these used to update / delete every row (O24)
      for (const [method, body] of [
        ["PUT", { level: 99 }],
        ["DELETE", undefined],
        ["GET", undefined],
      ] as const) {
        const { status, json } = await rest(
          method,
          `/service/${P}logs/record?msg=m1`,
          { body }
        );
        expect(status, method).to.equal(404);
        expect(json.checklist, method).to.be.an("array");
      }
      const rows = (await rest("GET", `/service/${P}logs?|fields=msg,level`))
        .json;
      // middleware hides level 0; m1 and m2 untouched
      expect(
        rows.map(({ msg, level }) => [msg, Number(level)]).sort()
      ).to.deep.equal([
        ["m1", 1],
        ["m2", 2],
      ]);
    });

    it("validates create payloads and request bodies", async () => {
      const invalid = await rest("POST", `/service/${P}users`, {
        body: { id: "x" },
      });
      expect(invalid.status).to.equal(400);
      expect(invalid.json.errorType).to.equal("validation_error");

      const badJson = await rest("POST", `/service/${P}users`, {
        body: "{nope",
      });
      expect(badJson.status).to.equal(422);
      expect(badJson.text).to.equal("body parse error");
    });

    it("404s with the checklist for unknown, unpermitted or malformed routes", async () => {
      for (const [method, path] of [
        ["GET", `/nope/${P}users`],
        ["GET", `/service/${P}nope`],
        ["GET", `/service/${P}users/record/?id=1`],
        ["POST", `/service/${P}ro_items`],
      ]) {
        const { status, json } = await rest(method, path, {
          body: method === "POST" ? {} : undefined,
        });
        expect(status, path).to.equal(404);
        expect(json.checklist, path).to.be.an("array");
      }
      expect((await rest("GET", `/service/${P}ro_items`)).status).to.equal(200);
    });

    it("queries complex resources over their subresource", async () => {
      const { json } = await rest(
        "GET",
        `/service/${P}i001_post_counts:${P}posts?>views.gte=1&|orderBy=user_id`
      );
      expect(
        json.map(({ n, user_id }) => [Number(n), Number(user_id)])
      ).to.deep.equal([
        [1, 1],
        [1, 2],
      ]);
      // the subquery context separator applies to the subquery payload,
      // under both spellings (it was dropped before parsing: O6)
      for (const key of ["separator", "seperator"]) {
        const sub = await rest(
          "GET",
          `/service/${P}i001_post_counts:${P}posts?>views.in=10;5&]${key}=;&|orderBy=user_id`
        );
        expect(sub.status, key).to.equal(200);
        expect(
          sub.json.map(({ user_id }) => Number(user_id)),
          key
        ).to.deep.equal([1, 2]);
      }
    });

    it("debug category returns the generated query without executing it", async () => {
      const { json } = await rest(
        "GET",
        `/debug/${P}users?handle=alpha&|fields=id`
      );
      expect(json).to.include({
        category: "debug",
        operation: "search",
        resource: `${P}users`,
      });
      expect(json.serviceResponse.result.sqlString).to.match(/^select /i);
      expect(
        (await rest("GET", `/service/${P}users?handle=alpha`)).json
      ).to.have.length(1);

      // create/update return the debug payload on every dialect (non-returning
      // dialects answered 204 with no body before O13); nothing is written
      const create = await rest("POST", `/debug/${P}users`, {
        body: { id: 50, handle: "dbg" },
      });
      expect(create.status).to.equal(200);
      expect(create.json).to.include({
        category: "debug",
        operation: "create",
      });
      expect(create.json.serviceResponse.result.sqlString).to.match(
        /^insert /i
      );
      const update = await rest("PUT", `/debug/${P}users/record?id=1`, {
        body: { handle: "dbg" },
      });
      expect(update.status).to.equal(200);
      expect(update.json.operation).to.equal("update");
      expect(
        (
          await rest("GET", `/service/${P}users?id.in=1,50&|fields=id,handle`)
        ).json.map(({ handle }) => handle)
      ).to.deep.equal(["alpha"]);
    });
  });

  describe("GraphQL", () => {
    it("declares each service type once and exposes the page limit", async () => {
      const sdl = (await http("GET", "/schema")).text;
      expect(sdl.match(/type serviceAppDataBaseInfo \{/g)).to.have.length(1);
      const { json } = await gql(
        `{ service_healthz { db_info { dialect pageLimit } } }`
      );
      expect(json.data.service_healthz.db_info).to.deep.equal({
        dialect,
        pageLimit: 50,
      });
    });

    it("serves service_healthz and searches with count", async () => {
      const { json } = await gql(
        `{ service_healthz { metadata { appName } } Search${N}Users(payload: { in: { id: [1, 2] } }, context: { orderBy: "id:desc" }, options: { count: true }) { data { id handle } count sql } }`
      );
      expect(json.errors).to.equal(undefined);
      expect(json.data.service_healthz.metadata.appName).to.equal("test-app");
      const search = json.data[`Search${N}Users`];
      expect(search.data.map(({ handle }) => handle)).to.deep.equal([
        "bravo",
        "alpha",
      ]);
      expect(Number(search.count)).to.equal(2);
    });

    it("reads with variables and mutates", async () => {
      const read = await gql(
        `query ($id: Float!) { Read${N}Users(payload: { id: $id }) { data { handle } } }`,
        { id: 1 }
      );
      expect(read.json.data[`Read${N}Users`].data).to.deep.equal({
        handle: "alpha",
      });

      const create = await gql(
        `mutation { Create${N}Users(payload: [{ id: 20, handle: "g" }]) { data { ${returning ? "handle" : "success"} } } }`
      );
      expect(create.json.errors).to.equal(undefined);
      expect(create.json.data[`Create${N}Users`].data).to.deep.equal(
        returning ? [{ handle: "g" }] : { success: true }
      );

      const remove = await gql(
        `mutation { Delete${N}Users(payload: { id: 20 }) { data } }`
      );
      expect(remove.json.data[`Delete${N}Users`].data).to.equal(1);
    });

    it("accepts context.separator and the deprecated context.seperator", async () => {
      for (const key of ["separator", "seperator"]) {
        // `in` arrays were joined with "," regardless of the separator (O5)
        const list = await gql(
          `{ Search${N}Users(payload: { in: { id: [1, 3] } }, context: { ${key}: ";", orderBy: "id" }) { data { id } } }`
        );
        expect(list.json.errors, key).to.equal(undefined);
        expect(ids(list.json.data[`Search${N}Users`].data), key).to.deep.equal([
          1, 3,
        ]);
      }
      // range values are joined & split with the request separator
      for (const key of ["separator", "seperator"]) {
        const { json } = await gql(
          `{ Search${N}Users(payload: { range: { id: { min: 1, max: 2 } } }, context: { ${key}: ";", orderBy: "id" }, options: { count: true }) { data { id } count } }`
        );
        expect(json.errors, key).to.equal(undefined);
        expect(ids(json.data[`Search${N}Users`].data), key).to.deep.equal([
          1, 2,
        ]);
        expect(Number(json.data[`Search${N}Users`].count), key).to.equal(2);
      }
    });

    it("returns database failures as GraphQL errors", async () => {
      // duplicate primary key: every dialect rejects the insert
      const { status, json } = await gql(
        `mutation { Create${N}Users(payload: [{ id: 1, handle: "duplicate" }]) { data { ${returning ? "handle" : "success"} } } }`
      );
      expect(status).to.equal(200);
      expect(json.errors).to.have.length(1);
      expect(json.errors[0].path).to.deep.equal([`Create${N}Users`]);
      // 1.x: message "cnst.INTERNAL_SERVER_ERROR", code BAD_USER_INPUT (O10)
      expect(json.errors[0].message).to.equal("Internal server error");
      expect(json.errors[0].extensions.code).to.equal("INTERNAL_SERVER_ERROR");
      expect(json.errors[0].extensions.reqId).to.be.a("string");
      expect(json.errors[0].extensions.detail.result).to.not.have.property(
        "sql"
      );
    });

    // only the sqlite3 & postgres type maps turn varchar(n) into a Joi max
    if (["sqlite3", "pg"].includes(dialect)) {
      it("reports validation errors as BAD_USER_INPUT", async () => {
        const { json } = await gql(
          `mutation { Create${N}Users(payload: [{ id: 60, handle: "${"x".repeat(60)}" }]) { data { ${returning ? "handle" : "success"} } } }`
        );
        const [error] = json.errors;
        expect(error.message).to.equal("Bad request: validation_error");
        expect(error.extensions.code).to.equal("BAD_USER_INPUT");
        expect(error.extensions.detail.errorType).to.equal("validation_error");
      });
    }

    it("keeps the apollo-server@2 error shape", async () => {
      const { status, json } = await gql(
        `{ Search${N}Users(context: { orderBy: "nope" }) { data { id } } }`
      );
      expect(status).to.equal(200);
      const [error] = json.errors;
      // 1.x message was the literal "HTTP_STATUS.BAD_REQUEST" (O10)
      expect(error.message).to.equal("Bad request: context_errors");
      expect(error.extensions.code).to.equal("BAD_USER_INPUT");
      expect(error.extensions.detail.errorType).to.equal("context_errors");
      expect(error.extensions.exception.detail).to.deep.equal(
        error.extensions.detail
      );
    });

    it("omits operations the permissions do not allow", async () => {
      const { status, json } = await gql(
        `mutation { Create${N}RoItems(payload: [{ id: 2 }]) { sql } }`
      );
      expect(status).to.equal(400);
      expect(json.errors[0].extensions.code).to.equal(
        "GRAPHQL_VALIDATION_FAILED"
      );
    });

    // P17: bigint was GraphQL Float: values past 2^53 came back wrong
    // (...993 as ...992), and keys sent as numbers failed the string
    // validator, so read / update / delete by a bigint key always failed
    if (dialect === "pg") {
      it("handles bigint keys exactly (String)", async () => {
        const intro = await gql(
          `{ __type(name: "${N}BigIds") { fields { name type { name ofType { name } } } } }`
        );
        expect(
          Object.fromEntries(
            intro.json.data.__type.fields.map(({ name, type }) => [
              name,
              type.name || type.ofType.name, // keys are non-null wrapped
            ])
          )
        ).to.include({ id: "String", span: "String" });

        const search = await gql(
          `{ Search${N}BigIds(context: { orderBy: "id" }) { data { id span } } }`
        );
        expect(search.json.data[`Search${N}BigIds`].data).to.deep.equal([
          { id: "42", span: "[1,10)" },
          { id: "9007199254740993", span: "[5,6)" },
        ]);

        for (const id of ["42", "9007199254740993"]) {
          const read = await gql(
            `{ Read${N}BigIds(payload: { id: "${id}" }) { data { id label } } }`
          );
          expect(read.json.errors, id).to.equal(undefined);
          expect(read.json.data[`Read${N}BigIds`].data.id).to.equal(id);
        }
        const update = await gql(
          `mutation { Update${N}BigIds(keys: { id: "9007199254740993" }, payload: { label: "renamed" }) { data { id label } } }`
        );
        expect(update.json.data[`Update${N}BigIds`].data).to.deep.equal({
          id: "9007199254740993",
          label: "renamed",
        });

        // REST and gRPC were already exact; they stay so
        const rest1 = await rest(
          "GET",
          `/service/${P}big_ids/record?id=9007199254740993`
        );
        expect(rest1.json.id).to.equal("9007199254740993");
      });
    }

    // P9: an array element containing the separator was split into two
    // values (`["alpha,bravo"]` matched alpha and bravo)
    it("treats each array element as one value", async () => {
      const one = await gql(
        `{ Search${N}Users(payload: { in: { handle: ["alpha,bravo"] } }) { data { id } } }`
      );
      expect(one.json.data[`Search${N}Users`].data).to.deep.equal([]);
      const two = await gql(
        `{ Search${N}Users(payload: { in: { handle: ["alpha", "bravo"] } }, context: { orderBy: "id" }) { data { id } } }`
      );
      expect(
        two.json.data[`Search${N}Users`].data.map(({ id }) => Number(id))
      ).to.deep.equal([1, 2]);
    });

    // P5: Apollo Client adds `__typename` to every selection and many
    // clients use fragments; each was rejected as an unknown column or crashed
    it("supports __typename, fragments, aliases and @skip / @include", async () => {
      const search = `Search${N}Users(payload: { in: { id: [1, 2] } }, context: { orderBy: "id" })`;
      const typed = await gql(
        `{ ${search} { __typename data { __typename id } } }`
      );
      expect(typed.json.errors).to.equal(undefined);
      expect(
        typed.json.data[`Search${N}Users`].data.map(({ id }) => Number(id))
      ).to.deep.equal([1, 2]);

      const named = await gql(
        `fragment Cols on ${N}Users { id handle }
         fragment Response on resSearch${N}Users { data { ...Cols } }
         { ${search} { ...Response } }`
      );
      expect(named.json.errors, JSON.stringify(named.json.errors)).to.equal(
        undefined
      );
      expect(named.json.data[`Search${N}Users`].data[0]).to.deep.include({
        handle: "alpha",
      });

      const inline = await gql(
        `{ ${search} { ... on resSearch${N}Users { data { ... on ${N}Users { id } } } } }`
      );
      expect(inline.json.errors).to.equal(undefined);
      expect(inline.json.data[`Search${N}Users`].data).to.have.length(2);

      const aliased = await gql(
        `{ ${search} { rows: data { key: id name: handle } } }`
      );
      expect(aliased.json.data[`Search${N}Users`].rows[1]).to.deep.include({
        name: "bravo",
      });

      const directives = await gql(
        `query ($skip: Boolean!) { ${search} { data { id handle @skip(if: $skip) email @include(if: false) } } }`,
        { skip: true }
      );
      expect(directives.json.errors).to.equal(undefined);
      expect(directives.json.data[`Search${N}Users`].data[0]).to.have.keys([
        "id",
      ]);
    });

    // P6: a mutation selecting only `sql` returned the SQL and reported
    // success without writing; options.count was ignored without `data`
    it("always writes mutations and counts without `data`", async () => {
      const create = await gql(
        `mutation { Create${N}Users(payload: [{ id: 41, handle: "nodata" }]) { sql } }`
      );
      expect(create.json.data[`Create${N}Users`].sql).to.match(/insert/i);
      expect(await db("users").where({ id: 41 })).to.have.length(1);

      const remove = await gql(
        `mutation { Delete${N}Users(payload: { id: 41 }) { sql } }`
      );
      expect(remove.json.errors).to.equal(undefined);
      expect(await db("users").where({ id: 41 })).to.have.length(0);

      const counted = await gql(
        `{ Search${N}Users(payload: { in: { id: [1, 2] } }, options: { count: true }) { count } }`
      );
      expect(Number(counted.json.data[`Search${N}Users`].count)).to.equal(2);
    });

    it("accepts GET queries, OPTIONS and the apollo health check", async () => {
      const query = encodeURIComponent(
        "{ service_healthz { serviceVersion } }"
      );
      const get = await rest("GET", `/graphql/?query=${query}`, {
        headers: { accept: "application/json" },
      });
      expect(get.status).to.equal(200);
      expect(get.json.data.service_healthz).to.have.property("serviceVersion");

      expect((await rest("OPTIONS", "/graphql/")).status).to.equal(204);
      expect((await rest("POST", "/graphql", { body: {} })).status).to.equal(
        404
      );
      expect(
        (await http("GET", "/.well-known/apollo/server-health")).json
      ).to.deep.equal({ status: "pass" });
    });
  });

  describe("gRPC", () => {
    before(async () => {
      const protoFile = join(dir, "client.proto");
      writeFileSync(protoFile, (await http("GET", "/proto")).text);
      const pkg: any = grpc.loadPackageDefinition(
        protoLoader.loadSync(protoFile, {
          keepCase: true,
          longs: String,
          enums: String,
          bytes: Array,
        })
      ).service;
      client = new pkg.TestApp(
        `127.0.0.1:${grpcPort}`,
        grpc.credentials.createInsecure()
      );
    });

    it("serves healthz and searches", async () => {
      expect((await rpc("service_healthz", {})).metadata.appName).to.equal(
        "test-app"
      );
      const search = await rpc(`Search${N}Users`, {
        payload: { in: { id: [1, 2] } },
        context: { orderBy: "id:desc", fields: "id,handle" },
        options: { count: true },
      });
      expect(search.data.map(({ handle }) => handle)).to.deep.equal([
        "bravo",
        "alpha",
      ]);
      expect(Number(search.count)).to.equal(2);
    });

    it("never renders a redacted field, but orders by it (P4)", async () => {
      const err: any = await rpc(`Search${N}Users`, {
        context: { fields: "id,secret" },
      }).catch((e) => e);
      expect(err.code).to.equal(grpc.status.INVALID_ARGUMENT);
      const ordered = await rpc(`Search${N}Users`, {
        context: { orderBy: "secret:desc", fields: "id" },
      });
      expect(ids(ordered.data)).to.deep.equal([3, 2, 1]);
    });

    // P8: a negative page threw while building the SQL, outside the
    // handler's try block, and the unhandled rejection ended the process
    it("rejects an invalid page with INVALID_ARGUMENT and keeps serving", async () => {
      const err: any = await rpc(`Search${N}Users`, {
        context: { page: -1, fields: "id" },
      }).catch((e) => e);
      expect(err.code).to.equal(grpc.status.INVALID_ARGUMENT);
      expect(JSON.parse(err.details).detail.error[0]).to.deep.equal({
        field: "page",
        error:
          "'page' must be a whole number of 1 or more (received -1). Pages start at 1.",
      });
      expect((await rpc(`Read${N}Users`, { id: 1 })).handle).to.equal("alpha");
    });

    // P3: a throw before the database call (here: middleware) was an
    // unhandled rejection that ended the process
    it("answers INTERNAL when middleware throws, and keeps serving", async () => {
      const err: any = await rpc(`Search${N}Logs`, {
        payload: { equal: { msg: "boom" } },
      }).catch((e) => e);
      expect(err.code).to.equal(grpc.status.INTERNAL);
      expect(JSON.parse(err.details)).to.include({
        message: "INTERNAL_SERVER_ERROR",
        detail: "middleware bug",
      });
      expect((await rpc(`Read${N}Users`, { id: 1 })).handle).to.equal("alpha");
    });

    it("rejects an update without changes with INVALID_ARGUMENT", async () => {
      const err: any = await rpc(`Update${N}Users`, { keys: { id: 2 } }).catch(
        (e) => e
      );
      expect(err.code).to.equal(grpc.status.INVALID_ARGUMENT);
      expect(JSON.parse(err.details).detail.errorType).to.equal(
        "validation_error"
      );
    });

    // P14: setup wrote service.proto next to its own module (the package's
    // lib/ when installed) and loaded it back: EROFS on read-only installs
    it("serves gRPC without writing a proto file", () => {
      expect(existsSync(join(__dirname, "..", "service.proto"))).to.equal(
        false
      );
    });

    // P7 / P13: a missing row is NOT_FOUND where the response is a record
    // (it answered INTERNAL), success: false where it is { success }
    it("reports an update of a missing row as not found", async () => {
      const result: any = await rpc(`Update${N}Users`, {
        keys: { id: 999 },
        payload: { handle: "nobody" },
      }).catch((e) => e);
      if (returning) expect(result.code).to.equal(grpc.status.NOT_FOUND);
      else expect(result).to.deep.equal({ success: false });
    });

    it("treats each array element as one value (P9)", async () => {
      const one = await rpc(`Search${N}Users`, {
        payload: { in: { handle: ["alpha,bravo"] } },
        context: { fields: "id" },
      });
      // an empty repeated field is omitted on the wire
      expect(one.data || []).to.deep.equal([]);
      const two = await rpc(`Search${N}Users`, {
        payload: { in: { handle: ["alpha", "bravo"] } },
        context: { fields: "id", orderBy: "id" },
      });
      expect(ids(two.data)).to.deep.equal([1, 2]);
    });

    // P11: JSON columns were declared google.protobuf.Struct (an object), so
    // arrays and scalars were mangled ({"0":1,"1":2}) or lost ({})
    if (dialect === "pg" || dialect === "mysql2") {
      it("returns every JSON value as google.protobuf.Value", async () => {
        const proto = (await http("GET", "/proto")).text;
        expect(proto).to.match(/optional google\.protobuf\.Value doc = \d+;/);
        expect(proto).to.match(/optional string doc = \d+;/); // input messages
        const { data } = await rpc(`Search${N}Docs`, {
          context: { orderBy: "id" },
        });
        expect(data.map(({ doc }) => doc)).to.deep.equal([
          {
            structValue: {
              fields: {
                a: { numberValue: 1 },
                b: {
                  listValue: {
                    values: [
                      { boolValue: true },
                      { nullValue: "NULL_VALUE" },
                      { stringValue: "x" },
                    ],
                  },
                },
              },
            },
          },
          { listValue: { values: [{ numberValue: 1 }, { numberValue: 2 }] } },
          { stringValue: "abc" },
          { numberValue: 5 },
          { boolValue: true },
          undefined, // SQL NULL: the optional field is unset
        ]);
      });
    }

    it("sends x-served-by as gRPC initial metadata", async () => {
      const served = await new Promise((resolve, reject) => {
        const call = client[`Read${N}Users`]({ id: 1 }, (err) =>
          err ? reject(err) : undefined
        );
        call.on("metadata", (md) => resolve(md.get("x-served-by")));
      });
      expect(served).to.deep.equal([HOSTNAME]);
    });

    it("serves grpc.health.v1 from the readiness check", async () => {
      const pkg: any = grpc.loadPackageDefinition(
        protoLoader.fromJSON(HEALTH_PROTO_JSON as any, { enums: String })
      );
      const health = new pkg.grpc.health.v1.Health(
        `127.0.0.1:${grpcPort}`,
        grpc.credentials.createInsecure()
      );
      const check = (service: string): Promise<any> =>
        new Promise((resolve) =>
          health.Check({ service }, (err, res) => resolve(err || res))
        );
      try {
        expect(await check("")).to.deep.equal({ status: "SERVING" });
        expect(await check("service.TestApp")).to.deep.equal({
          status: "SERVING",
        });
        expect((await check("nope")).code).to.equal(grpc.status.NOT_FOUND);
      } finally {
        health.close();
      }
    });

    it("accepts context.separator", async () => {
      // proto field 1 (previously named `seperator`); clients built from the
      // old .proto send the same field number
      const search = await rpc(`Search${N}Users`, {
        payload: { in: { id: [1, 3] } },
        context: { separator: ";", orderBy: "id", fields: "id" },
        options: { count: true },
      });
      expect(ids(search.data)).to.deep.equal([1, 3]);
      expect(Number(search.count)).to.equal(2);
    });

    it("searches by range and not_range", async () => {
      // the proto declares range inputs as [min, max] (was ignored: O7)
      const range = await rpc(`Search${N}Users`, {
        payload: { range: { id: [1, 2] } },
        context: { orderBy: "id", fields: "id" },
      });
      expect(ids(range.data)).to.deep.equal([1, 2]);
      const notRange = await rpc(`Search${N}Users`, {
        payload: { not_range: { id: [1, 2] } },
        context: { fields: "id" },
      });
      expect(ids(notRange.data)).to.deep.equal([3]);
    });

    it("supports read / create / update / delete", async () => {
      expect((await rpc(`Read${N}Users`, { id: 1 })).handle).to.equal("alpha");
      const create = await rpc(`Create${N}Users`, {
        payload: [{ id: 30, handle: "i" }],
      });
      if (returning) expect(create.data[0].handle).to.equal("i");
      else expect(create).to.deep.equal({ success: true });

      const update = await rpc(`Update${N}Users`, {
        keys: { id: 30 },
        payload: { handle: "j" },
      });
      if (returning) expect(update.handle).to.equal("j");
      else expect(update).to.deep.equal({ success: true });

      expect((await rpc(`Read${N}Users`, { id: 30 })).handle).to.equal("j");
      expect(await rpc(`Delete${N}Users`, { id: 30 })).to.deep.equal({
        number: 1,
      });
    });

    // 1.x answered every error with status UNKNOWN (O14); `details` is unchanged
    it("returns NOT_FOUND for a missing record", async () => {
      const err: any = await rpc(`Read${N}Users`, { id: 999 }).catch((e) => e);
      expect(err.code).to.equal(grpc.status.NOT_FOUND);
      expect(JSON.parse(err.details)).to.include({
        message: "BAD_REQUEST",
        detail: "Unique Record Not Found with those keys",
      });
    });

    it("returns INVALID_ARGUMENT for invalid requests", async () => {
      const err: any = await rpc(`Search${N}Users`, {
        context: { orderBy: "nope" },
      }).catch((e) => e);
      expect(err.code).to.equal(grpc.status.INVALID_ARGUMENT);
      const details = JSON.parse(err.details);
      expect(details.message).to.equal("BAD_REQUEST");
      expect(details.detail.errorType).to.equal("context_errors");
    });

    it("returns INTERNAL for database failures", async () => {
      // duplicate primary key: every dialect rejects the insert
      const err: any = await rpc(`Create${N}Users`, {
        payload: [{ id: 1, handle: "duplicate" }],
      }).catch((e) => e);
      expect(err.code).to.equal(grpc.status.INTERNAL);
      expect(JSON.parse(err.details).message).to.equal("INTERNAL_SERVER_ERROR");
    });
  });

  // P18: rendering SQL to text costs CPU on every call; it now happens only
  // when the caller asks for it (REST x-get-sql or /debug/, GraphQL `sql`),
  // and then once
  describe("SQL rendering", () => {
    let toString: sinon.SinonSpy;
    before(() => {
      let proto = Object.getPrototypeOf(db.queryBuilder());
      while (!Object.prototype.hasOwnProperty.call(proto, "toString")) {
        proto = Object.getPrototypeOf(proto);
      }
      toString = sinon.spy(proto, "toString");
    });
    after(() => toString.restore());

    const renders = async (call: () => Promise<any>) => {
      toString.resetHistory();
      const result = await call();
      return { count: toString.callCount, result };
    };
    const search = `/service/${P}users?id.in=1,2&|fields=id`;

    it("REST renders only for x-get-sql or /debug/", async () => {
      const plain = await renders(() => rest("GET", search));
      expect(plain.count).to.equal(0);
      expect(plain.result.headers.get("x-sql")).to.equal(null);

      const asked = await renders(() =>
        rest("GET", search, { headers: { "x-get-sql": "1" } })
      );
      expect(asked.count).to.equal(1);
      expect(asked.result.headers.get("x-sql")).to.match(/^select /i);

      const debug = await renders(() =>
        rest("GET", `/debug/${P}users?id.in=1,2&|fields=id`)
      );
      expect(debug.count).to.equal(1);
      expect(debug.result.json.serviceResponse.result.sqlString).to.match(
        /^select /i
      );
    });

    it("GraphQL renders only when `sql` is selected", async () => {
      const query = (selection: string) =>
        gql(
          `{ Search${N}Users(payload: { in: { id: [1, 2] } }) { ${selection} } }`
        );
      const plain = await renders(() => query("data { id }"));
      expect(plain.count).to.equal(0);
      const asked = await renders(() => query("sql data { id }"));
      expect(asked.count).to.equal(1);
      expect(asked.result.json.data[`Search${N}Users`].sql).to.match(
        /^select /i
      );
    });

    // P20: count queries and complex-resource subqueries used to render
    // their inner query to text (inlining the values) to nest it
    it("counts and complex resources nest queries without rendering", async () => {
      const counted = await renders(() =>
        rest("GET", search, { headers: { "x-get-count": "1" } })
      );
      expect(counted.count).to.equal(0);
      expect(Number(counted.result.headers.get("x-count"))).to.equal(2);

      const complex = await renders(() =>
        rest("GET", `/service/${P}i001_post_counts:${P}posts?%3Euser_id=1`, {
          headers: { "x-get-count": "1" },
        })
      );
      expect(complex.count).to.equal(0);
      expect(complex.result.json).to.have.length(1);
      expect(Number(complex.result.headers.get("x-count"))).to.equal(1);
    });

    it("gRPC never renders", async () => {
      const { count } = await renders(() =>
        rpc(`Search${N}Users`, {
          payload: { in: { id: [1, 2] } },
          context: { fields: "id" },
        })
      );
      expect(count).to.equal(0);
    });
  });

  if (dialect === "sqlite3") {
    // O17: boolean columns publish true/false on every interface; 1/0/"1"/"0"
    // are accepted (unpublished); anything else is rejected
    describe("SQLite booleans", () => {
      const loadClient = (protoText: string) => {
        const file = join(dir, `bool-${Math.random()}.proto`);
        writeFileSync(file, protoText);
        const pkg: any = grpc.loadPackageDefinition(
          protoLoader.loadSync(file, { keepCase: true })
        ).service;
        return new pkg.TestApp(
          `127.0.0.1:${grpcPort}`,
          grpc.credentials.createInsecure()
        );
      };
      const call = (c: any, method: string, args: any): Promise<any> =>
        new Promise((resolve, reject) =>
          c[method](args, (err, resp) => (err ? reject(err) : resolve(resp)))
        );
      const activeOf = async (id: number) =>
        (await rest("GET", `/service/${P}users/record?id=${id}&|fields=active`))
          .json.active;

      it("publishes boolean in OpenAPI, GraphQL and the proto", async () => {
        const openapi = (await http("GET", "/openapi")).json;
        expect(
          openapi.components.schemas.Users.properties.active.type
        ).to.equal("boolean");
        const intro = await gql(
          `{ __type(name: "Users") { fields { name type { name } } } }`
        );
        expect(
          intro.json.data.__type.fields.find(({ name }) => name === "active")
            .type.name
        ).to.equal("Boolean");
        expect((await http("GET", "/proto")).text).to.contain(
          "optional bool active"
        );
      });

      it("returns true/false, not 1/0", async () => {
        const { json } = await rest(
          "GET",
          `/service/${P}users?|fields=id,active&|orderBy=id`
        );
        expect(json).to.deep.equal([
          { id: 1, active: true },
          { id: 2, active: false },
          { id: 3, active: true },
        ]);
      });

      it('REST accepts true/false, and 1/0/"1"/"0" as alternatives', async () => {
        const cases: [unknown, boolean][] = [
          [true, true],
          [false, false],
          [1, true],
          [0, false],
          ["1", true],
          ["0", false],
        ];
        for (const [i, [value, stored]] of cases.entries()) {
          const id = 70 + i;
          const res = await rest("POST", `/service/${P}users`, {
            body: { id, handle: "b", active: value },
          });
          expect(res.status, JSON.stringify(value)).to.equal(204);
          expect(await activeOf(id), JSON.stringify(value)).to.equal(stored);
        }
      });

      it("REST rejects values that are not booleans", async () => {
        for (const value of [2, -3.5, "yes", "t"]) {
          const res = await rest("POST", `/service/${P}users`, {
            body: { id: 80, handle: "b", active: value },
          });
          expect(res.status, JSON.stringify(value)).to.equal(400);
          expect(res.json.errorType).to.equal("validation_error");
        }
        expect(
          (await rest("GET", `/service/${P}users/record?id=80`)).status
        ).to.equal(404);
      });

      it("REST search filters with true/false or 1/0", async () => {
        for (const value of ["true", "1"]) {
          const { json } = await rest(
            "GET",
            `/service/${P}users?active=${value}&id.lte=3&|fields=id&|orderBy=id`
          );
          expect(ids(json), value).to.deep.equal([1, 3]);
        }
        for (const value of ["false", "0"]) {
          const { json } = await rest(
            "GET",
            `/service/${P}users?active=${value}&id.lte=3&|fields=id`
          );
          expect(ids(json), value).to.deep.equal([2]);
        }
      });

      it("GraphQL takes and returns Boolean", async () => {
        const create = await gql(
          `mutation { Create${N}Users(payload: [{ id: 90, handle: "g", active: false }]) { data { success } } }`
        );
        expect(create.json.errors).to.equal(undefined);
        const read = await gql(
          `{ Read${N}Users(payload: { id: 90 }) { data { active } } Search${N}Users(payload: { equal: { active: true } }, context: { orderBy: "id" }) { data { id } } }`
        );
        expect(read.json.data[`Read${N}Users`].data.active).to.equal(false);
        expect(
          ids(read.json.data[`Search${N}Users`].data).filter((id) => id <= 3)
        ).to.deep.equal([1, 3]);

        // 1/0 are not part of the GraphQL contract
        const numeric = await gql(
          `mutation { Create${N}Users(payload: [{ id: 91, handle: "g", active: 1 }]) { data { success } } }`
        );
        expect(numeric.json.errors[0].extensions.code).to.equal(
          "GRAPHQL_VALIDATION_FAILED"
        );
      });

      it("gRPC takes and returns bool; clients on the old uint32 proto keep working", async () => {
        const proto = (await http("GET", "/proto")).text;
        const current = loadClient(proto);
        await call(current, `Create${N}Users`, {
          payload: [{ id: 95, handle: "r", active: true }],
        });
        expect(
          (await call(current, `Read${N}Users`, { id: 95 })).active
        ).to.equal(true);

        // 1.x published `uint32 active`; same wire encoding as bool
        const legacy = loadClient(
          proto.replace(/optional bool active/g, "optional uint32 active")
        );
        await call(legacy, `Create${N}Users`, {
          payload: [{ id: 96, handle: "r", active: 0 }],
        });
        expect(
          (await call(legacy, `Read${N}Users`, { id: 95 })).active
        ).to.equal(1);
        expect(await activeOf(96)).to.equal(false);
        current.close();
        legacy.close();
      });
    });
  }

  if (dialect === "pg") {
    describe("PostGIS", () => {
      it("searches by bounding box and returns GeoJSON", async () => {
        const { json } = await rest(
          "GET",
          `/service/${P}places?area.geo_bbox=-78,38,-76,40&|orderBy=id&|fields=id,area`
        );
        expect(ids(json)).to.deep.equal([1, 2]);
        expect(json[0].area.type).to.equal("Polygon");
      });

      it("searches by polygon and radius", async () => {
        const polygon = encodeURIComponent(
          "POLYGON((-74 40.7, -73.9 40.7, -73.9 40.8, -74 40.8, -74 40.7))"
        );
        const inPolygon = await rest(
          "GET",
          `/service/${P}places?pt.geo_polygon=${polygon}&|fields=id`
        );
        expect(ids(inPolygon.json)).to.deep.equal([3]);

        // radius is in meters: the white house is ~1,024 m and the capitol
        // ~1,813 m from (-77.03, 38.89). 1.x searched ~1/10 of that (O1).
        const within1500 = await rest(
          "GET",
          `/service/${P}places?pt.geo_radius=-77.03,38.89,1500&|orderBy=id&|fields=id`
        );
        expect(ids(within1500.json)).to.deep.equal([1]);
        const nearDc = await rest(
          "GET",
          `/service/${P}places?pt.geo_radius=-77.03,38.89,5000&|orderBy=id&|fields=id,pt`
        );
        expect(ids(nearDc.json)).to.deep.equal([1, 2]);
        expect(nearDc.json[0].pt).to.deep.equal({
          type: "Point",
          coordinates: [-77.0365, 38.8977],
        });
      });

      it("measures GraphQL & gRPC radius searches in meters", async () => {
        const { json } = await gql(
          `{ Search${N}Places(payload: { geo: { radius_pt: { long: -77.03, lat: 38.89, meters: 1500 } } }) { data { id } } }`
        );
        expect(ids(json.data[`Search${N}Places`].data)).to.deep.equal([1]);
        const viaGrpc = await rpc(`Search${N}Places`, {
          payload: {
            geo: { radius_pt: { long: -77.03, lat: 38.89, meters: 5000 } },
          },
          context: { fields: "id", orderBy: "id" },
        });
        expect(ids(viaGrpc.data)).to.deep.equal([1, 2]);
      });

      it("searches geo columns whose names contain underscores", async () => {
        // radius_home_pt used to resolve to the field "home,pt" (O21)
        const { json } = await gql(
          `{ Search${N}Places(payload: { geo: { bbox_home_pt: { xMin: -74, yMin: 40, xMax: -73, yMax: 41 } } }) { data { id } } }`
        );
        expect(json.errors).to.equal(undefined);
        expect(ids(json.data[`Search${N}Places`].data)).to.deep.equal([3]);
        const viaGrpc = await rpc(`Search${N}Places`, {
          payload: {
            geo: { bbox_home_pt: { xMin: -74, yMin: 40, xMax: -73, yMax: 41 } },
          },
          context: { fields: "id" },
        });
        expect(ids(viaGrpc.data)).to.deep.equal([3]);
      });

      it("exposes geo search through GraphQL & gRPC", async () => {
        const { json } = await gql(
          `{ Search${N}Places(payload: { geo: { bbox_area: { xMin: -74, yMin: 40, xMax: -73, yMax: 41 } } }) { data { id name pt } } }`
        );
        expect(json.data[`Search${N}Places`].data).to.deep.equal([
          {
            id: 3,
            name: "times square",
            pt: { type: "Point", coordinates: [-73.9855, 40.758] },
          },
        ]);
        const viaGrpc = await rpc(`Search${N}Places`, {
          payload: {
            geo: { bbox_area: { xMin: -74, yMin: 40, xMax: -73, yMax: 41 } },
          },
          context: { fields: "id,name" },
        });
        expect(viaGrpc.data).to.deep.equal([{ id: 3, name: "times square" }]);
      });
    });
  }
}
