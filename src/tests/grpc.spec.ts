import { status as GrpcStatus } from "@grpc/grpc-js";
import { expect } from "chai";
import "mocha";
import sinon from "sinon";

import * as grpc from "../grpc";
import { grpcMethodGenerator, withErrorGuard } from "../grpc/methods";
import { packageDefinitionFromString } from "../grpc/proto";

describe("grpc", () => {
  it("exports the module", () => {
    expect(typeof grpc).to.equal("object");
  });

  // P3: grpc-js ignores the promise a handler returns, so an escaping error
  // was an unhandled rejection that ended the process
  describe("withErrorGuard", () => {
    const logger = () => ({ error: sinon.fake() });
    const unary = (handler) =>
      new Promise<any>((resolve) => {
        const log = logger();
        withErrorGuard({ M: handler }, log).M({}, (err, res) =>
          resolve({ err, res, log })
        );
      });

    it("answers INTERNAL for a synchronous throw", async () => {
      const { err, log } = await unary(() => {
        throw new Error("sync");
      });
      expect(err.code).to.equal(GrpcStatus.INTERNAL);
      expect(JSON.parse(err.details)).to.deep.equal({
        message: "INTERNAL_SERVER_ERROR",
        detail: "sync",
      });
      expect(log.error.calledOnce).to.equal(true);
    });

    it("answers INTERNAL for a rejected promise", async () => {
      const { err } = await unary(async () => {
        throw new Error("async");
      });
      expect(err.code).to.equal(GrpcStatus.INTERNAL);
    });

    it("passes results through and answers only once", async () => {
      const callback = sinon.fake();
      withErrorGuard(
        {
          M: async (_call, cb) => {
            cb(null, { ok: true });
            throw new Error("after answering");
          },
        },
        logger()
      ).M({}, callback);
      await new Promise((r) => setImmediate(r));
      expect(callback.callCount).to.equal(1);
      expect(callback.firstCall.args).to.deep.equal([null, { ok: true }]);
    });

    it("ends a streaming call with the error", async () => {
      const call: any = { emit: sinon.fake() };
      withErrorGuard(
        {
          Watch: () => {
            throw new Error("stream");
          },
        },
        logger()
      ).Watch(call);
      expect(call.emit.firstCall.args[0]).to.equal("error");
      expect(call.emit.firstCall.args[1].code).to.equal(GrpcStatus.INTERNAL);
    });
  });

  // P14: the package definition is built in memory, with no file on disk
  describe("packageDefinitionFromString", () => {
    const proto = (imports: string) => `
      syntax = "proto3";
      package service;
      ${imports}
      message Row { optional google.protobuf.Struct doc = 1; optional float n = 2; }
      service App { rpc Get(Row) returns (Row); }`;

    it("builds a loadable definition with well-known type imports", () => {
      const definition = packageDefinitionFromString(
        proto('import "google/protobuf/struct.proto";')
      );
      expect(definition).to.have.property("service.App");
      expect(definition).to.have.property("google.protobuf.Struct");
      expect(Object.keys((definition as any)["service.App"])).to.deep.equal([
        "Get",
      ]);
    });

    it("rejects imports it can't resolve", () => {
      expect(() =>
        packageDefinitionFromString(
          proto('import "google/protobuf/struct.proto"; import "mine/x.proto";')
        )
      ).to.throw("unsupported proto import: mine/x.proto");
    });
  });

  describe("grpcMethodGenerator", () => {
    it("answers INTERNAL with the request id when the service call throws", async () => {
      const resource: any = {
        report: { search: { id: {} } },
        hasSubquery: false,
        logger: { error: sinon.fake() },
        search: async () => {
          throw new Error("middleware bug");
        },
      };
      const err: any = await new Promise((resolve) =>
        grpcMethodGenerator({})(resource, true)("search")(
          { request: {} },
          resolve
        )
      );
      expect(err.code).to.equal(GrpcStatus.INTERNAL);
      const details = JSON.parse(err.details);
      expect(details).to.include({
        message: "INTERNAL_SERVER_ERROR",
        detail: "middleware bug",
      });
      expect(details.reqId).to.match(/^[0-9a-f-]{36}$/);
      expect(resource.logger.error.calledOnce).to.equal(true);
    });
  });
});
