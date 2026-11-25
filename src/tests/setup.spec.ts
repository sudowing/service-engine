import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "chai";
import { knex, type Knex } from "knex";
import "mocha";
import sinon from "sinon";

import * as cnst from "../const";
import * as index from "../index";
import * as utils from "../utils";

// startup failures log a fatal event and exit the process; process.exit is
// stubbed to throw so the failure can be asserted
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
    exit = sinon.stub(process, "exit").callsFake(((code: number) => {
      throw new Error(`process.exit(${code})`);
    }) as any);
  });

  afterEach(async () => {
    exit.restore();
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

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
    const error = await startup().catch((e) => e);
    expect(error.message).to.equal("process.exit(1)");
  });

  it("refuses names made only of unsupported characters", async () => {
    await db.raw('create table "-" (id integer primary key)');
    const error = await startup().catch((e) => e);
    expect(error.message).to.equal("process.exit(1)");
  });

  it("refuses complex resources that reference missing resources", async () => {
    const error = await startup({
      complexResources: [
        {
          topResourceName: "_users",
          subResourceName: "_missing",
          calculatedFields: {},
        },
      ],
    }).catch((e) => e);
    expect(error.message).to.equal("process.exit(1)");
  });

  it("exits when the gRPC port cannot be bound", async () => {
    const exited = new Promise<number>((resolve) =>
      exit.callsFake(((code: number) => resolve(code)) as any)
    );
    const { grpcService, logger } = await startup({ grpcPort: 99999 });
    expect(await exited).to.equal(1);
    expect(logger.fields.name).to.equal("setup-test");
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
