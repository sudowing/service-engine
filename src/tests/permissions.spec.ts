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
    const T = pascal(resource.replace(/^_/, ""));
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
      },
      { resourcePermissions }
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
