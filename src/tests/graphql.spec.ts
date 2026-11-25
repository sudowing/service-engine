import { expect } from "chai";
import "mocha";
import sinon from "sinon";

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
