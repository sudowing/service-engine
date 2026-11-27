import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as grpc from "@grpc/grpc-js";
import { expect } from "chai";
import { knex, type Knex } from "knex";
import "mocha";
import sinon from "sinon";

import * as cnst from "../const";
import * as index from "../index";
import * as utils from "../utils";

// startup failures log a fatal event and reject ignite() with a StartupError.
// 1.x called process.exit(1) instead (O16); the stub fails any test that
// still reaches it.
describe("setup", () => {
  let dir: string;
  let db: Knex;
  let exit: sinon.SinonStub;

  const startup = (overrides = {}) =>
    index.ignite({
      db,
      metadata: { appShortName: "setup-test", servers: [] },
      grpcPort: 45000 + Math.floor(Math.random() * 3000),
      ...overrides,
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "se-setup-"));
    db = knex({
      client: "sqlite3",
      connection: { filename: join(dir, "db.sqlite") },
      useNullAsDefault: true,
      migrations: { tableName: "knex_migrations" },
    });
    await db.raw("create table users (id integer primary key, handle text)");
    exit = sinon.stub(process, "exit");
  });

  afterEach(async () => {
    exit.restore();
    expect(exit.called, "process.exit must not be called").to.equal(false);
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  const startupError = async (overrides = {}) => {
    const error = await startup(overrides).then(
      () => undefined,
      (e) => e
    );
    expect(error).to.be.instanceOf(index.StartupError);
    return error;
  };

  it("re-exports the public helpers", () => {
    expect(index.permit).to.equal(utils.permit);
    expect(index.initPostProcessing).to.equal(utils.initPostProcessing);
    expect(index.genNextMigrationName).to.equal(utils.genNextMigrationName);
    expect(index.modularMigration).to.equal(utils.modularMigration);
  });

  it("starts with a knex config that has no migrations key", async () => {
    const plain = knex({
      client: "sqlite3",
      connection: { filename: join(dir, "db.sqlite") },
      useNullAsDefault: true,
    });
    const { App, grpcService } = await index.ignite({
      db: plain,
      metadata: { appShortName: "no-migrations", servers: [] },
      grpcPort: 45000 + Math.floor(Math.random() * 3000),
    });
    expect(App).to.have.property("listen");
    grpcService.forceShutdown();
    await plain.destroy();
  });

  it("refuses db names GraphQL cannot represent", async () => {
    await db.raw('create table "bad-name" (id integer primary key)');
    const error = await startupError();
    expect(error.code).to.equal("UNSUPPORTED_CHARACTER_IN_DB");
    expect(error.message).to.equal(cnst.UNSUPPORTED_CHARACTER_IN_DB);
    expect(
      error.detail.problemResources.map(({ resource_name }) => resource_name)
    ).to.deep.equal(["bad-name"]);
  });

  it("accepts unsupported names on resources it does not publish (O27)", async () => {
    await db.raw(
      'create table "bad-name" (id integer primary key, "odd-col" text)'
    );
    const { App, grpcService } = await index.ignite({
      db,
      metadata: { appShortName: "setup-test", servers: [] },
      grpcPort: 45000 + Math.floor(Math.random() * 3000),
      resourcePermissions: { "_bad-name": index.permit().none() },
    });
    const server = App.listen(0);
    const root = `http://127.0.0.1:${(server.address() as any).port}`;
    const sdl = await fetch(`${root}/schema`).then((r) => r.text());
    expect(sdl).to.not.contain("bad");
    expect(sdl).to.contain("SearchUsers(");
    const proto = await fetch(`${root}/proto`).then((r) => r.text());
    expect(proto).to.not.contain("bad");
    expect(
      (await fetch(`${root}/setup-test/service/_bad-name`)).status
    ).to.equal(404);
    server.close();
    grpcService.forceShutdown();
  });

  it("refuses names made only of unsupported characters", async () => {
    await db.raw('create table "-" (id integer primary key)');
    const error = await startupError();
    expect(error.code).to.equal("UNSUPPORTED_CHARACTER_IN_DB");
  });

  it("refuses complex resources that reference missing resources", async () => {
    const error = await startupError({
      complexResources: [
        {
          topResourceName: "_users",
          subResourceName: "_missing",
          calculatedFields: {},
        },
      ],
    });
    expect(error.code).to.equal("BAD_CONFIG_COMPLEX_RESOURCE");
    expect(error.detail.complex_query).to.deep.equal({
      topResourceName: "_users",
      subResourceName: "_missing",
    });
  });

  describe("ENABLE_HARD_DELETE (soft delete removed in 2.0, O15)", () => {
    afterEach(() => {
      delete process.env.ENABLE_HARD_DELETE;
    });

    for (const value of ["false", "0", ""]) {
      it(`refuses to start with ENABLE_HARD_DELETE=${JSON.stringify(value)}`, async () => {
        process.env.ENABLE_HARD_DELETE = value;
        const error = await startupError();
        expect(error.code).to.equal("SOFT_DELETE_REMOVED");
        expect(error.message).to.contain("DELETE always removes records");
        expect(error.detail).to.deep.equal({ ENABLE_HARD_DELETE: value });
      });
    }

    it("starts with ENABLE_HARD_DELETE=true", async () => {
      process.env.ENABLE_HARD_DELETE = "true";
      const { grpcService } = await startup();
      grpcService.forceShutdown();
    });
  });

  // P26: a GraphQL parse failure wrote schema.error.* files into the
  // working directory (and on a read-only filesystem that write replaced
  // the real error)
  it("rejects an unparseable GraphQL schema with a StartupError, writing nothing", async () => {
    // passes the name check, but a GraphQL name can't start with a digit
    await db.raw('create table digits ("1col" text, id integer primary key)');
    const error = await startupError();
    expect(error.code).to.equal("INVALID_GRAPHQL_SCHEMA");
    expect(error.message).to.equal(cnst.INVALID_GRAPHQL_SCHEMA);
    expect(error.detail.error).to.match(/Syntax Error/);
    expect(existsSync("schema.error.typeDefsString.txt")).to.equal(false);
    expect(existsSync("schema.error.json")).to.equal(false);
  });

  // P10: redacting a column of a complex resource's top resource crashed
  // OpenAPI generation (a plain TypeError, not a StartupError)
  describe("complex resource redactions", () => {
    beforeEach(async () => {
      await db.raw(
        "create table posts (id integer primary key, user_id integer, views integer)"
      );
      await db("posts").insert([
        { id: 1, user_id: 1, views: 5 },
        { id: 2, user_id: 1, views: 7 },
        { id: 3, user_id: 2, views: 1 },
      ]);
      await db.raw(
        "create view post_counts as select user_id, count(id) as n from posts group by user_id"
      );
    });

    const complex = (redactedFields) =>
      startup({
        redactedFields,
        complexResources: [
          {
            topResourceName: "_post_counts",
            subResourceName: "_posts",
            groupBy: ["user_id"],
            calculatedFields: { n: "count(id)" },
          },
        ],
      });

    for (const [label, redactedFields] of [
      ["the top resource", { _post_counts: ["n"] }],
      ["the complex resource", { "_post_counts:_posts": ["n"] }],
    ] as const) {
      it(`inherits redactions set on ${label}; still queryable`, async () => {
        const { App, grpcService } = await complex(redactedFields);
        const server = App.listen(0);
        try {
          await new Promise((ok) => server.once("listening", ok));
          const base = `http://127.0.0.1:${(server.address() as any).port}/setup-test/service/_post_counts:_posts`;
          const rows = await (await fetch(base)).json();
          expect(rows[0]).to.not.have.property("n");
          const selected = await fetch(`${base}?|fields=user_id,n`);
          expect(selected.status).to.equal(400);
          // a redacted calculated field can still be ordered (and filtered) on
          const ordered = await (
            await fetch(`${base}?|orderBy=n:desc&|fields=user_id`)
          ).json();
          expect(ordered).to.deep.equal([{ user_id: 1 }, { user_id: 2 }]);
        } finally {
          server.close();
          grpcService.forceShutdown();
        }
      });
    }
  });

  // P22: metadata.servers is optional (its absence was a TypeError)
  it("starts without metadata.servers, and accepts a single URL", async () => {
    for (const [servers, expected] of [
      [undefined, ["http://core-service"]],
      ["https://api.example.com", ["https://api.example.com"]],
    ] as const) {
      const { App, grpcService } = await startup({
        metadata: { appShortName: "setup-test", servers },
      });
      const server = App.listen(0);
      try {
        await new Promise((ok) => server.once("listening", ok));
        const openapi = await (
          await fetch(
            `http://127.0.0.1:${(server.address() as any).port}/openapi`
          )
        ).json();
        expect((openapi as any).servers.map(({ url }) => url)).to.deep.equal(
          expected
        );
      } finally {
        server.close();
        grpcService.forceShutdown();
      }
    }
  });

  it("rejects when the gRPC port cannot be bound", async () => {
    const error = await startupError({ grpcPort: 99999 });
    expect(error.code).to.equal("BAD_GRPC_BIND");
    expect(error.detail.port).to.equal(99999);
  });

  it("resolves once the gRPC port is bound", async () => {
    const grpcPort = 45000 + Math.floor(Math.random() * 3000);
    const { grpcService } = await startup({ grpcPort });
    // no wait: the port is already accepting connections
    const client = new grpc.Client(
      `127.0.0.1:${grpcPort}`,
      grpc.credentials.createInsecure()
    );
    await new Promise<void>((resolve, reject) =>
      client.waitForReady(Date.now() + 1000, (err) =>
        err ? reject(err) : resolve()
      )
    );
    client.close();
    grpcService.forceShutdown();
  });

  it("applies the default pagination limit and hard-delete setting", async () => {
    const { App, grpcService } = await startup();
    const server = App.listen(0);
    const { port } = server.address() as any;
    const health: any = await fetch(`http://127.0.0.1:${port}/healthz`).then(
      (r) => r.json()
    );
    expect(health.db_info.pageLimit).to.equal(cnst.DEFAULT_PAGINATION_LIMIT);
    server.close();
    grpcService.forceShutdown();
  });
});
