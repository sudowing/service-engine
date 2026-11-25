import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { expect } from "chai";
import { knex, type Knex } from "knex";
import "mocha";

import { ignite, initPostProcessing, permit } from "../index";

const SEED = [
  "CREATE TABLE users (id INTEGER PRIMARY KEY, handle TEXT NOT NULL, email VARCHAR(100), score REAL, secret TEXT)",
  "CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT, views INTEGER)",
  "CREATE TABLE logs (msg TEXT, level INTEGER)",
  "CREATE TABLE ro_items (id INTEGER PRIMARY KEY, name TEXT)",
  "CREATE VIEW i001_post_counts AS SELECT user_id, count(id) AS n FROM posts GROUP BY user_id",
  "INSERT INTO users VALUES (1,'alpha','a@x.io',1.5,'s1'),(2,'bravo','b@x.io',2.5,'s2'),(3,'charlie',NULL,3.5,'s3')",
  "INSERT INTO posts VALUES (1,1,'p1',10),(2,1,'p2',0),(3,2,'p3',5)",
  "INSERT INTO logs VALUES ('m1',1),('m2',2),('m0',0)",
  "INSERT INTO ro_items VALUES (1,'thing')",
];

describe("integration: ignite() on sqlite", () => {
  let dir: string;
  let db: Knex;
  let server: Server;
  let grpcService: grpc.Server;
  let client: any;
  let root: string;
  let base: string;
  const grpcPort = 51000 + Math.floor(Math.random() * 4000);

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

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "service-engine-"));
    db = knex(
      initPostProcessing({
        client: "sqlite3",
        connection: { filename: join(dir, "db.sqlite") },
        useNullAsDefault: true,
        migrations: { tableName: "knex_migrations" },
      })
    );
    for (const statement of SEED) await db.raw(statement);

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
      resourcePermissions: { _ro_items: permit().read() },
      redactedFields: { _users: ["secret"] },
      resourceSearchMiddleware: {
        _logs: (query) => ({ ...query, "level.gte": "1" }),
      },
      complexResources: [
        {
          topResourceName: "_i001_post_counts",
          subResourceName: "_posts",
          groupBy: ["user_id"],
          calculatedFields: { n: "count(id)" },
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
      expect(json.db_info).to.include({ dialect: "sqlite3", pageLimit: 50 });
    });

    it("publishes the GraphQL schema, proto, openapi & resource reports", async () => {
      expect((await http("GET", "/schema")).text).to.contain("type Query");
      expect((await http("GET", "/proto")).text).to.contain(
        "service TestApp {"
      );
      const openapi = (await http("GET", "/openapi")).json;
      expect(openapi.paths).to.have.property("/test-app/service/_users");
      const debug = (await http("GET", "/openapi?debug=true")).json;
      expect(debug.paths).to.have.property("/test-app/debug/_users");
      expect((await http("GET", "/resources")).json).to.have.property("_users");
      expect(
        Object.keys((await http("GET", "/db_resources?resource=_posts")).json)
      ).to.deep.equal(["_posts"]);
      expect((await http("GET", "/db_resources/raw")).json).to.be.an("array");
    });
  });

  describe("REST", () => {
    it("searches with operators, context and count/sql headers", async () => {
      const { status, json, headers } = await rest(
        "GET",
        "/service/_users?handle.like=%25a%25&score.range=1,3&|orderBy=id:desc&|fields=id,handle",
        { headers: { "x-get-count": "1", "x-get-sql": "1" } }
      );
      expect(status).to.equal(200);
      expect(json).to.deep.equal([
        { id: 2, handle: "bravo" },
        { id: 1, handle: "alpha" },
      ]);
      expect(headers.get("x-count")).to.equal("2");
      expect(headers.get("x-sql")).to.equal(
        "select `id`, `handle` from `users` where (`handle` like '%a%' and `score` between 1 and 3) order by `id` desc limit 50"
      );
    });

    it("never returns redacted fields and applies middleware", async () => {
      const users = (await rest("GET", "/service/_users")).json;
      expect(users[0]).to.not.have.property("secret");
      const logs = (await rest("GET", "/service/_logs")).json;
      expect(logs.map(({ msg }) => msg)).to.have.members(["m1", "m2"]);
    });

    it("rejects bad searches with 400", async () => {
      const { status, json } = await rest("GET", "/service/_users?id=abc");
      expect(status).to.equal(400);
      expect(json.errorType).to.equal("context_errors");
    });

    it("supports read / create / update / delete on keyed records", async () => {
      expect(
        (await rest("GET", "/service/_users/record?id=1&|fields=handle")).json
      ).to.deep.equal({ handle: "alpha" });
      expect(
        (await rest("GET", "/service/_users/record?id=99")).status
      ).to.equal(404);

      // sqlite cannot return rows on insert/update: 204 no body
      expect(
        (
          await rest("POST", "/service/_users", {
            body: { id: 10, handle: "x" },
          })
        ).status
      ).to.equal(204);
      expect(
        (
          await rest("PUT", "/service/_users/record?id=10", {
            body: { handle: "y" },
          })
        ).status
      ).to.equal(204);
      expect(
        (await rest("GET", "/service/_users/record?id=10")).json.handle
      ).to.equal("y");
      expect(
        (await rest("DELETE", "/service/_users/record?id=10")).json
      ).to.deep.equal({ count: 1 });
    });

    it("validates create payloads and request bodies", async () => {
      const invalid = await rest("POST", "/service/_users", {
        body: { id: "x" },
      });
      expect(invalid.status).to.equal(400);
      expect(invalid.json.errorType).to.equal("validation_error");

      const badJson = await rest("POST", "/service/_users", { body: "{nope" });
      expect(badJson.status).to.equal(422);
      expect(badJson.text).to.equal("body parse error");
    });

    it("404s with the checklist for unknown, unpermitted or malformed routes", async () => {
      for (const [method, path] of [
        ["GET", "/nope/_users"],
        ["GET", "/service/_nope"],
        ["GET", "/service/_users/record/?id=1"],
        ["POST", "/service/_ro_items"],
      ]) {
        const { status, json } = await rest(method, path, {
          body: method === "POST" ? {} : undefined,
        });
        expect(status, path).to.equal(404);
        expect(json.checklist, path).to.be.an("array");
      }
      expect((await rest("GET", "/service/_ro_items")).status).to.equal(200);
    });

    it("queries complex resources over their subresource", async () => {
      const { json } = await rest(
        "GET",
        "/service/_i001_post_counts:_posts?>views.gte=1&|orderBy=user_id"
      );
      expect(json).to.deep.equal([
        { n: 1, user_id: 1 },
        { n: 1, user_id: 2 },
      ]);
    });

    it("debug category returns the generated query without executing it", async () => {
      const { json } = await rest(
        "GET",
        "/debug/_users?handle=alpha&|fields=id"
      );
      expect(json).to.include({
        category: "debug",
        operation: "search",
        resource: "_users",
      });
      expect(json.serviceResponse.result.sqlString).to.equal(
        "select `id` from `users` where (`handle` = 'alpha') limit 50"
      );

      // non-returning dialects answer create/update with 204 even in debug
      const create = await rest("POST", "/debug/_users", {
        body: { id: 50, handle: "dbg" },
      });
      expect(create.status).to.equal(204);
      expect((await rest("GET", "/service/_users?id=50")).json).to.deep.equal(
        []
      );
    });
  });

  describe("GraphQL", () => {
    it("serves service_healthz and searches with count", async () => {
      const { json } = await gql(
        `{ service_healthz { metadata { appName } } SearchUsers(payload: { in: { id: [1, 2] } }, context: { orderBy: "id:desc" }, options: { count: true }) { data { id handle } count sql } }`
      );
      expect(json.data.service_healthz.metadata.appName).to.equal("test-app");
      expect(json.data.SearchUsers.data).to.deep.equal([
        { id: 2, handle: "bravo" },
        { id: 1, handle: "alpha" },
      ]);
      expect(json.data.SearchUsers.count).to.equal(2);
    });

    it("reads with variables and mutates", async () => {
      const read = await gql(
        `query ($id: Float!) { ReadUsers(payload: { id: $id }) { data { handle } } }`,
        { id: 1 }
      );
      expect(read.json.data.ReadUsers.data).to.deep.equal({ handle: "alpha" });

      const create = await gql(
        `mutation { CreateUsers(payload: [{ id: 20, handle: "g" }]) { data { success } } }`
      );
      expect(create.json.data.CreateUsers.data).to.deep.equal({
        success: true,
      });
      const remove = await gql(
        `mutation { DeleteUsers(payload: { id: 20 }) { data } }`
      );
      expect(remove.json.data.DeleteUsers.data).to.equal(1);
    });

    it("keeps the apollo-server@2 error shape", async () => {
      const { status, json } = await gql(
        `{ SearchUsers(context: { orderBy: "nope" }) { data { id } } }`
      );
      expect(status).to.equal(200);
      const [error] = json.errors;
      expect(error.message).to.equal("HTTP_STATUS.BAD_REQUEST");
      expect(error.extensions.code).to.equal("BAD_USER_INPUT");
      expect(error.extensions.detail.errorType).to.equal("context_errors");
      expect(error.extensions.exception.detail).to.deep.equal(
        error.extensions.detail
      );
    });

    it("omits operations the permissions do not allow", async () => {
      const { status, json } = await gql(
        `mutation { CreateRoItems(payload: [{ id: 2 }]) { sql } }`
      );
      expect(status).to.equal(400);
      expect(json.errors[0].extensions.code).to.equal(
        "GRAPHQL_VALIDATION_FAILED"
      );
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
      const search = await rpc("SearchUsers", {
        payload: { in: { id: [1, 2] } },
        context: { orderBy: "id:desc", fields: "id,handle" },
        options: { count: true },
      });
      expect(search.data).to.deep.equal([
        { id: 2, handle: "bravo" },
        { id: 1, handle: "alpha" },
      ]);
      expect(search.count).to.equal(2);
    });

    it("supports read / create / update / delete", async () => {
      expect((await rpc("ReadUsers", { id: 1 })).handle).to.equal("alpha");
      expect(
        await rpc("CreateUsers", { payload: [{ id: 30, handle: "i" }] })
      ).to.deep.equal({ success: true });
      expect(
        await rpc("UpdateUsers", { keys: { id: 30 }, payload: { handle: "j" } })
      ).to.deep.equal({ success: true });
      expect((await rpc("ReadUsers", { id: 30 })).handle).to.equal("j");
      expect(await rpc("DeleteUsers", { id: 30 })).to.deep.equal({ number: 1 });
    });

    it("returns structured errors", async () => {
      const err: any = await rpc("ReadUsers", { id: 999 }).catch((e) => e);
      expect(err.code).to.equal(grpc.status.UNKNOWN);
      expect(JSON.parse(err.details)).to.include({
        message: "BAD_REQUEST",
        detail: "Unique Record Not Found with those keys",
      });
    });
  });
});
