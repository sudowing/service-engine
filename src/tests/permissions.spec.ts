import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { expect } from "chai";
import { knex, type Knex } from "knex";
import "mocha";

import { ignite, permit } from "../index";
import { transformNameforResolver } from "../utils";

// A resource is published only as far as its permissions allow, and the same
// on every interface: REST (service & debug), OpenAPI, GraphQL (schema and
// resolvers), the generated .proto and the live gRPC service.

type TOp = "create" | "search" | "read" | "update" | "delete";
const OPS: TOp[] = ["create", "search", "read", "update", "delete"];
const C = 1;
const R = 2;
const U = 4;
const D = 8;

const chain = (mask: number) => {
  let p = permit();
  if (mask & C) p = p.create();
  if (mask & R) p = p.read();
  if (mask & U) p = p.update();
  if (mask & D) p = p.delete();
  return p;
};

/** operations a keyed resource with these permission bits must publish */
const expected = (mask: number, keyed = true): TOp[] =>
  OPS.filter((op) =>
    op === "create"
      ? mask & C
      : op === "search"
        ? mask & R
        : keyed && mask & (op === "read" ? R : op === "update" ? U : D)
  );

const pascal = (name: string) => name[0].toUpperCase() + name.slice(1);

interface IService {
  name: string;
  server: Server;
  grpcService: grpc.Server;
  root: string;
  base: string;
  openapi: any;
  proto: string;
  sdl: string;
  query: Set<string>;
  mutation: Set<string>;
  types: Set<string>;
  client: any;
}

describe("permissions: publication on every interface", function () {
  this.timeout(60000);

  let dir: string;
  const dbs: Knex[] = [];
  const services: IService[] = [];

  const start = async (
    name: string,
    setup: (db: Knex) => Promise<void>,
    options: Record<string, any>
  ): Promise<IService> => {
    const db = knex({
      client: "sqlite3",
      connection: { filename: join(dir, `${name}.sqlite`) },
      useNullAsDefault: true,
    });
    dbs.push(db);
    await setup(db);
    const grpcPort = 41000 + Math.floor(Math.random() * 4000);
    const result = await ignite({
      db,
      metadata: { appShortName: name, servers: [] },
      grpcPort,
      ...options,
    });
    result.logger.level("fatal");
    const server: Server = await new Promise((resolve) => {
      const s = result.App.listen(0, () => resolve(s));
    });
    const root = `http://127.0.0.1:${(server.address() as any).port}`;
    const base = `${root}/${name}`;
    const openapi = await fetch(`${root}/openapi`).then((r) => r.json());
    const proto = await fetch(`${root}/proto`).then((r) => r.text());
    const sdl = await fetch(`${root}/schema`).then((r) => r.text());
    const intro: any = await fetch(`${base}/graphql/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "{ __schema { queryType { fields { name } } mutationType { fields { name } } types { name } } }",
      }),
    }).then((r) => r.json());
    const file = join(dir, `${name}.proto`);
    writeFileSync(file, proto);
    const pkg: any = grpc.loadPackageDefinition(
      protoLoader.loadSync(file, { keepCase: true })
    ).service;
    const client = new pkg[pascal(name)](
      `127.0.0.1:${grpcPort}`,
      grpc.credentials.createInsecure()
    );
    const service = {
      name,
      server,
      grpcService: result.grpcService,
      root,
      base,
      openapi,
      proto,
      sdl,
      query: new Set<string>(
        intro.data.__schema.queryType.fields.map(({ name: n }) => n)
      ),
      mutation: new Set<string>(
        (intro.data.__schema.mutationType?.fields || []).map(({ name: n }) => n)
      ),
      types: new Set<string>(intro.data.__schema.types.map(({ name: n }) => n)),
      client,
    };
    services.push(service);
    return service;
  };

  /** what each interface actually publishes / allows for one resource */
  const observe = async (svc: IService, resource: string) => {
    const T = transformNameforResolver(resource);
    const status = async (method: string, url: string, body?: any) =>
      (
        await fetch(svc.base + url, {
          method,
          headers: body ? { "content-type": "application/json" } : {},
          body: body && JSON.stringify(body),
        })
      ).status;
    const rest = async (category: string) => {
      const reached: TOp[] = [];
      const calls: [TOp, string, string, any?][] = [
        ["create", "POST", `/${category}/${resource}`, { id: 100, name: "n" }],
        ["search", "GET", `/${category}/${resource}`],
        ["read", "GET", `/${category}/${resource}/record?id=1`],
        [
          "update",
          "PUT",
          `/${category}/${resource}/record?id=1`,
          { name: "u" },
        ],
        ["delete", "DELETE", `/${category}/${resource}/record?id=100`],
      ];
      for (const [op, method, url, body] of calls) {
        if ((await status(method, url, body)) !== 404) reached.push(op);
      }
      return reached;
    };
    const path = svc.openapi.paths[`/${svc.name}/service/${resource}`] || {};
    const record =
      svc.openapi.paths[`/${svc.name}/service/${resource}/record`] || {};
    const openapi = OPS.filter((op) =>
      op === "create"
        ? path.post
        : op === "search"
          ? path.get
          : op === "read"
            ? record.get
            : op === "update"
              ? record.put
              : record.delete
    );
    const gqlName = (op: TOp) => `${pascal(op)}${T}`;
    const graphql = OPS.filter((op) =>
      ["search", "read"].includes(op)
        ? svc.query.has(gqlName(op))
        : svc.mutation.has(gqlName(op))
    );
    const proto = OPS.filter((op) =>
      svc.proto.includes(`rpc ${pascal(op)}${T}(`)
    );
    const args = {
      create: { payload: [{ id: 101, name: "g" }] },
      search: {},
      read: { id: 1 },
      update: { keys: { id: 1 }, payload: { name: "g" } },
      delete: { id: 101 },
    };
    const grpcServed: TOp[] = [];
    for (const op of proto) {
      const code = await new Promise<number>((resolve) =>
        svc.client[`${pascal(op)}${T}`](args[op], (err) =>
          resolve(err ? err.code : 0)
        )
      );
      if (code !== grpc.status.UNIMPLEMENTED) grpcServed.push(op);
    }
    return {
      rest: await rest("service"),
      debug: await rest("debug"),
      openapi,
      graphql,
      proto,
      grpc: grpcServed,
    };
  };

  const expectEverywhere = (observed: Record<string, TOp[]>, ops: TOp[]) => {
    for (const [iface, published] of Object.entries(observed)) {
      expect(published, iface).to.deep.equal(ops);
    }
  };

  let matrix: IService;
  let systemNone: IService;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "se-permissions-"));
    const resourcePermissions = {};
    matrix = await start(
      "matrix",
      async (db) => {
        for (let mask = 0; mask < 16; mask++) {
          await db.schema.createTable(`p${mask}`, (t) => {
            t.integer("id").primary();
            t.string("name");
          });
          await db(`p${mask}`).insert({ id: 1, name: "x" });
          resourcePermissions[`_p${mask}`] = chain(mask);
        }
        await db.schema.createTable("inherit", (t) => {
          t.integer("id").primary();
          t.string("name");
        });
        await db("inherit").insert({ id: 1, name: "x" });
        await db.schema.createTable("keyless", (t) => {
          t.integer("id");
          t.string("name");
        });
        await db("keyless").insert({ id: 1, name: "x" });
        // hidden, but the subresource of a published complex resource
        await db.schema.createTable("subonly", (t) => {
          t.integer("id").primary();
          t.string("name");
        });
        await db("subonly").insert({ id: 7, name: "s" });
        resourcePermissions["_subonly"] = permit().none();
        // views: read-only by default; writable with an explicit entry
        await db.raw("create view readonly_view as select id, name from p15");
        await db.raw("create view granted_view as select id, name from p15");
        resourcePermissions["_granted_view"] = permit().crud();
        // explicitly published over a hidden subresource
        resourcePermissions["_inherit:_subonly"] = permit().read();
        // explicit full grant: complex resources still only publish search
        resourcePermissions["_p15:_inherit"] = permit().crud();
      },
      {
        resourcePermissions,
        complexResources: [
          // explicitly granted: published over the hidden _subonly
          {
            topResourceName: "_inherit",
            subResourceName: "_subonly",
            calculatedFields: {},
          },
          // no entry, hidden subresource: not published
          {
            topResourceName: "_p15",
            subResourceName: "_p0",
            calculatedFields: {},
          },
          // no entry, readable subresource: published
          {
            topResourceName: "_p15",
            subResourceName: "_p2",
            calculatedFields: {},
          },
          // explicit crud: search only
          {
            topResourceName: "_p15",
            subResourceName: "_inherit",
            calculatedFields: {},
          },
        ],
      }
    );
    systemNone = await start(
      "systemnone",
      async (db) => {
        for (const table of ["open", "closed"]) {
          await db.schema.createTable(table, (t) => {
            t.integer("id").primary();
            t.string("name");
          });
          await db(table).insert({ id: 1, name: "x" });
        }
      },
      {
        systemPermissions: permit().none(),
        resourcePermissions: { _open: permit().read() },
      }
    );
  });

  after(async () => {
    for (const svc of services) {
      svc.client.close();
      svc.server.close();
      svc.grpcService.forceShutdown();
    }
    for (const db of dbs) await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  for (let mask = 0; mask < 16; mask++) {
    const ops = expected(mask);
    it(`_p${mask}: publishes [${ops.join(", ") || "nothing"}] on every interface`, async () => {
      expectEverywhere(await observe(matrix, `_p${mask}`), ops);
    });
  }

  describe("unpublished resources (O26)", () => {
    const listings = async (svc: IService) => ({
      resources: Object.keys(
        await fetch(`${svc.root}/resources`).then((r) => r.json())
      ),
      dbResources: Object.keys(
        await fetch(`${svc.root}/db_resources`).then((r) => r.json())
      ),
      raw: (
        (await fetch(`${svc.root}/db_resources/raw`).then((r) =>
          r.json()
        )) as any[]
      ).map(
        ({ resource_schema, resource_name }) =>
          `${resource_schema}_${resource_name}`
      ),
    });

    it("a resource with no permitted operation is not published anywhere", async () => {
      for (const type of ["P0", "inP0", "searchP0", "inputP0", "keysP0"]) {
        expect(matrix.types.has(type), type).to.equal(false);
        expect(matrix.proto, type).to.not.contain(`message ${type} {`);
      }
      expect(matrix.sdl).to.not.match(/\bP0\b/);
      expect(Object.keys(matrix.openapi.paths).join()).to.not.contain("_p0");
      expect(matrix.openapi.components.schemas).to.not.have.property("P0");
      const listed = await listings(matrix);
      for (const [listing, names] of Object.entries(listed)) {
        expect(names, listing).to.not.include("_p0");
        expect(names, listing).to.include("_p1");
      }
    });

    it("system none hides every resource without an override", async () => {
      expect(systemNone.types.has("Closed")).to.equal(false);
      expect(systemNone.proto).to.not.contain("message Closed {");
      const listed = await listings(systemNone);
      for (const names of Object.values(listed)) {
        expect(names).to.include("_open").and.not.include("_closed");
      }
    });

    it("a hidden subresource of a published complex resource only publishes its search inputs", async () => {
      expect(matrix.types.has("inSubonly")).to.equal(true);
      expect(matrix.types.has("Subonly")).to.equal(false);
      expect(matrix.proto).to.contain("message searchSubonly {");
      expect(matrix.proto).to.not.contain("message Subonly {");
      expect(matrix.query.has("SearchSubonly")).to.equal(false);
      for (const names of Object.values(await listings(matrix))) {
        expect(names).to.not.include("_subonly");
      }
      const { data }: any = await fetch(`${matrix.base}/graphql/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: `{ SearchInherit_subquery_Subonly(subquery: { payload: { id: 7 } }) { data { id name } } }`,
        }),
      }).then((r) => r.json());
      expect(data.SearchInherit_subquery_Subonly.data).to.deep.equal([
        { id: 7, name: "s" },
      ]);
    });
  });

  describe("views (O29)", () => {
    it("are read-only on every interface by default", async () => {
      // views have no primary key: search is their only read operation
      expectEverywhere(await observe(matrix, "_readonly_view"), ["search"]);
      const write = await fetch(`${matrix.base}/service/_readonly_view`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: 9, name: "v" }),
      });
      expect(write.status).to.equal(404);
    });

    it("are writable when granted explicitly", async () => {
      const T = "GrantedView";
      expect(matrix.mutation.has(`Create${T}`)).to.equal(true);
      expect(matrix.proto).to.contain(`rpc Create${T}(`);
      expect(
        matrix.openapi.paths["/matrix/service/_granted_view"]
      ).to.have.property("post");
    });
  });

  describe("complex resources (O25)", () => {
    const complexOps = (svc: IService, name: string, T: string) => {
      const path = svc.openapi.paths[`/${svc.name}/service/${name}`] || {};
      const record =
        svc.openapi.paths[`/${svc.name}/service/${name}/record`] || {};
      return {
        openapi: [
          path.get && "search",
          path.post && "create",
          record.get && "read",
          record.put && "update",
          record.delete && "delete",
        ].filter(Boolean),
        graphql: ["Search", "Read", "Create", "Update", "Delete"]
          .filter((op) => svc.query.has(op + T) || svc.mutation.has(op + T))
          .map((op) => op.toLowerCase()),
        proto: ["Search", "Read", "Create", "Update", "Delete"]
          .filter((op) => svc.proto.includes(`rpc ${op}${T}(`))
          .map((op) => op.toLowerCase()),
      };
    };
    const restStatus = async (svc: IService, method: string, url: string) =>
      (
        await fetch(svc.base + url, {
          method,
          headers: { "content-type": "application/json" },
          body: method === "GET" ? undefined : JSON.stringify({ id: 50 }),
        })
      ).status;

    it("are not published over a hidden subresource without their own entry", async () => {
      expect(complexOps(matrix, "_p15:_p0", "P15_subquery_P0")).to.deep.equal({
        openapi: [],
        graphql: [],
        proto: [],
      });
      expect(await restStatus(matrix, "GET", "/service/_p15:_p0")).to.equal(
        404
      );
      expect(matrix.types.has("inP0")).to.equal(false);
    });

    it("are published over a readable subresource", async () => {
      expect(complexOps(matrix, "_p15:_p2", "P15_subquery_P2")).to.deep.equal({
        openapi: ["search"],
        graphql: ["search"],
        proto: ["search"],
      });
      expect(await restStatus(matrix, "GET", "/service/_p15:_p2")).to.equal(
        200
      );
    });

    it("only ever publish search, even with an explicit full grant", async () => {
      expect(
        complexOps(matrix, "_p15:_inherit", "P15_subquery_Inherit")
      ).to.deep.equal({
        openapi: ["search"],
        graphql: ["search"],
        proto: ["search"],
      });
      for (const [method, url] of [
        ["POST", "/service/_p15:_inherit"],
        ["GET", "/service/_p15:_inherit/record?id=1"],
        ["PUT", "/service/_p15:_inherit/record?id=1"],
        ["DELETE", "/service/_p15:_inherit/record?id=1"],
      ]) {
        expect(await restStatus(matrix, method, url), method).to.equal(404);
      }
      expect(
        await restStatus(matrix, "GET", "/service/_p15:_inherit")
      ).to.equal(200);
    });
  });

  it("resources without an entry inherit the system permission", async () => {
    expectEverywhere(await observe(matrix, "_inherit"), expected(15));
  });

  it("resources without a primary key publish no single-record operations", async () => {
    expectEverywhere(await observe(matrix, "_keyless"), ["create", "search"]);
  });

  it("system none with a resource override", async () => {
    expectEverywhere(await observe(systemNone, "_open"), ["search", "read"]);
    expectEverywhere(await observe(systemNone, "_closed"), []);
  });
});
