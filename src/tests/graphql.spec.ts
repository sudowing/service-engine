import { expect } from "chai";
import Joi from "joi";
import { knex } from "knex";
import knexPostgis from "knex-postgis";
import "mocha";
import sinon from "sinon";

import { Resource } from "../class";
import * as cnst from "../const";
import { toSchemaScalar } from "../dialects/sqlite3";
import * as gql from "../graphql";

describe("graphql", () => {
  describe("formatLegacyError", () => {
    it("mirrors custom extensions under `exception` like apollo-server@2", () => {
      const formatted = gql.formatLegacyError({
        message: "HTTP_STATUS.BAD_REQUEST",
        extensions: {
          detail: { errorType: "context_errors" },
          reqId: "abc",
          code: "BAD_USER_INPUT",
          stacktrace: ["line 1"],
        },
      });
      expect(formatted.extensions).to.deep.equal({
        detail: { errorType: "context_errors" },
        reqId: "abc",
        code: "BAD_USER_INPUT",
        exception: {
          detail: { errorType: "context_errors" },
          reqId: "abc",
          stacktrace: ["line 1"],
        },
      });
    });

    it("produces an empty `exception` when there are no custom extensions", () => {
      const formatted = gql.formatLegacyError({
        message: "Syntax Error",
        extensions: { code: "GRAPHQL_PARSE_FAILED" },
      });
      expect(formatted.extensions).to.deep.equal({
        code: "GRAPHQL_PARSE_FAILED",
        exception: {},
      });
    });
  });

  describe("gqlModule", () => {
    it("only publishes resolvers the permissions allow", async () => {
      const db = knex({ client: "sqlite3", useNullAsDefault: true });
      const resource = new Resource({
        db,
        st: knexPostgis(db),
        logger: { debug() {}, info() {}, error() {} } as any,
        name: "_items",
        validator: Joi.object({
          id: Joi.number().invalid(cnst.SYMBOL_UNIQUE_KEY_COMPONENT),
          name: Joi.string(),
        }),
        schemaResource: { resource_schema: "", resource_name: "items" },
        supportsReturn: false,
        pageLimit: 10,
      });
      const column = (type: string, primarykey: number) => ({
        resource_type: "table",
        notnull: primarykey,
        type,
        primarykey,
      });
      const { AppModule } = await gql.gqlModule({
        dbResources: {
          _items: { id: column("integer", 1), name: column("text", 0) },
        },
        Resources: [["_items", resource]],
        toSchemaScalar,
        hardDelete: true,
        metadata: {},
        supportsReturn: false,
        permissions: {
          systemPermissions: cnst.PERMIT_CRUD,
          resourcePermissions: { _items: cnst.PERMIT_READ },
        },
      });
      const { Query, Mutation } = AppModule.resolvers[1] as any;
      expect(Object.keys(Query).sort()).to.deep.equal([
        "ReadItems",
        "SearchItems",
      ]);
      // Create* was pruned from Query instead of Mutation (O11)
      expect(Object.keys(Mutation)).to.deep.equal([]);
      await db.destroy();
    });

    // P26: a parse failure carries its SDL instead of writing debug files
    it("rejects SDL it can't parse with the code and the SDL", async () => {
      const db = knex({ client: "sqlite3", useNullAsDefault: true });
      const resource = new Resource({
        db,
        st: knexPostgis(db),
        logger: { debug() {}, info() {}, error() {} } as any,
        name: "_items",
        validator: Joi.object({ "1col": Joi.string() }),
        schemaResource: { resource_schema: "", resource_name: "items" },
        supportsReturn: false,
        pageLimit: 10,
      });
      const error: any = await gql
        .gqlModule({
          dbResources: {
            _items: {
              "1col": { resource_type: "table", notnull: 0, type: "text" },
            },
          },
          Resources: [["_items", resource]],
          toSchemaScalar,
          hardDelete: true,
          metadata: {},
          supportsReturn: false,
          permissions: {
            systemPermissions: cnst.PERMIT_READ,
            resourcePermissions: {},
          },
        })
        .catch((e) => e);
      expect(error.code).to.equal("INVALID_GRAPHQL_SCHEMA");
      expect(error.sdl).to.contain("1col");
      await db.destroy();
    });
  });

  describe("graphqlMiddleware", () => {
    const apolloServer: any = {
      assertStarted: sinon.fake(),
      executeHTTPGraphQLRequest: sinon.fake.resolves({
        status: 200,
        headers: new Map([["content-type", "application/json"]]),
        body: { kind: "complete", string: '{"data":{}}' },
      }),
    };
    const context = sinon.fake.returns({ reqId: "r" });
    const middleware = gql.graphqlMiddleware(
      apolloServer,
      "/app/graphql/",
      context
    );
    const ctx = (path: string, method = "POST", extra = {}) =>
      ({
        path,
        method,
        headers: { "content-type": "application/json" },
        querystring: "",
        request: { body: { query: "{ a }" } },
        set: sinon.fake(),
        ...extra,
      }) as any;

    it("only handles the exact graphql path", async () => {
      const next = sinon.fake();
      await middleware(ctx("/app/graphql"), next);
      expect(next.calledOnce).to.equal(true);
      expect(apolloServer.executeHTTPGraphQLRequest.called).to.equal(false);
    });

    it("answers OPTIONS with a bare 204", async () => {
      const c = ctx("/app/graphql/", "OPTIONS");
      await middleware(c, sinon.fake());
      expect(c.status).to.equal(204);
      expect(c.body).to.equal("");
    });

    it("serves the apollo health check", async () => {
      const c = ctx(gql.APOLLO_HEALTH_CHECK_PATH, "GET");
      await middleware(c, sinon.fake());
      expect(c.body).to.deep.equal({ status: "pass" });
    });

    it("hands requests to Apollo with headers, query string and context", async () => {
      const c = ctx("/app/graphql/", "GET", {
        querystring: "query=%7Ba%7D",
        headers: { accept: ["application/json", "text/plain"] },
      });
      await middleware(c, sinon.fake());
      const { httpGraphQLRequest, context: ctxFn } =
        apolloServer.executeHTTPGraphQLRequest.lastCall.args[0];
      expect(httpGraphQLRequest.method).to.equal("GET");
      expect(httpGraphQLRequest.search).to.equal("?query=%7Ba%7D");
      expect(httpGraphQLRequest.headers.get("accept")).to.equal(
        "application/json, text/plain"
      );
      expect(await ctxFn()).to.deep.equal({ reqId: "r" });
      expect(c.status).to.equal(200);
      expect(c.body).to.equal('{"data":{}}');
      expect(c.set.calledWith("content-type", "application/json")).to.equal(
        true
      );
    });
  });
});
