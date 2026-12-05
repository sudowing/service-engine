import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "chai";
import Joi from "joi";
import "mocha";
import sinon from "sinon";

import * as cnst from "../const";

import * as utils from "../utils";

import * as mocks from "./mocks";

describe("utils", () => {
  describe("typecastFn", () => {
    const fn = utils.typecastFn;

    it("typecase string", () => {
      const castString = fn("string");
      expect(castString("some_string")).to.equal("some_string");
      expect(castString("123")).to.equal("123");
      expect(castString("true")).to.equal("true");
    });

    it("typecase number", () => {
      const castNumber = fn("number");
      expect(castNumber("123")).to.equal(123);
      expect(castNumber("-123")).to.equal(-123);
      expect(castNumber("12.34")).to.equal(12.34);
      expect(castNumber("-0.978")).to.equal(-0.978);
      expect(castNumber("0b110011010")).to.equal(410);
      expect(castNumber("0o4732")).to.equal(2522);
      expect(castNumber("0xb7e8")).to.equal(47080);
      expect(castNumber("2e3")).to.equal(2000);
      expect(castNumber("2e-3")).to.equal(0.002);
      expect(isNaN(castNumber("some_string"))).to.equal(true);
    });

    it("typecase boolean", () => {
      const castBoolean = fn("boolean");
      expect(castBoolean("")).to.equal(false);
      expect(castBoolean("0")).to.equal(false);
      expect(castBoolean("f")).to.equal(false);
      expect(castBoolean("false")).to.equal(false);
      expect(castBoolean("true")).to.equal(true);
    });

    it("typecase other", () => {
      const fnArg = () => true;
      const args = [
        "some_string",
        "123",
        "true",
        "123",
        "-123",
        "12.34",
        "-0.978",
        "0b110011010",
        "0o4732",
        "0xb7e8",
        "2e3",
        "2e-3",
        "some_string",
        "",
        "0",
        "f",
        "false",
        "true",
        null,
        undefined,
        Infinity,
        fnArg,
      ];
      args.forEach((arg) => {
        expect(fn("{}")(arg)).to.equal(arg);
        expect(fn("null")(arg)).to.equal(arg);
        expect(fn("")(arg)).to.equal(arg);
      });
    });
  });

  describe("validator modifications", () => {
    const original = mocks.testKeyedTable;
    const bizarro = utils.modifyValidator(original, "read");
    const alpha = "string";
    const bravo = 123;
    const charlie = true;
    const mike = "a string";
    const recordValid = { alpha, bravo, charlie, mike };
    const recordBadTypes = { alpha: 123, bravo: false, charlie: "some string" };

    const getMessage = (item: any) => item.error.details[0].message;

    it("original works as expected", () => {
      const noAlpha = original.validate({ bravo, charlie });
      expect(noAlpha.error).to.equal(undefined);

      const noBravo = original.validate({ alpha, charlie });
      expect(noBravo.error).to.equal(undefined);

      const noCharlie = original.validate({ alpha, bravo });
      expect(noCharlie.error).to.equal(undefined);

      const success = original.validate(recordValid);
      expect(success.error).to.equal(undefined);

      const failure1 = original.validate({ ...recordBadTypes });
      expect(getMessage(failure1)).to.equal('"alpha" must be a string');

      const failure2 = original.validate({ ...recordBadTypes, alpha });
      expect(getMessage(failure2)).to.equal('"bravo" must be a number');

      const failure3 = original.validate({ ...recordBadTypes, alpha, bravo });
      expect(getMessage(failure3)).to.equal('"charlie" must be a boolean');
    });

    it("modified (requirements removed)", () => {
      const noAlpha = bizarro.validate({ bravo, charlie });
      expect(getMessage(noAlpha)).to.equal('"alpha" is required');

      const noBravo = bizarro.validate({ alpha, charlie });
      expect(getMessage(noBravo)).to.equal('"bravo" is required');

      const noCharlie = bizarro.validate({ alpha, bravo });
      expect(getMessage(noCharlie)).to.equal('"charlie" is required');

      const success = bizarro.validate(recordValid);
      expect(success.error).to.equal(undefined);

      const failure1 = bizarro.validate({ ...recordBadTypes });
      expect(getMessage(failure1)).to.equal('"alpha" must be a string');

      const failure2 = bizarro.validate({ ...recordBadTypes, alpha });
      expect(getMessage(failure2)).to.equal('"bravo" must be a number');

      const failure3 = bizarro.validate({ ...recordBadTypes, alpha, bravo });
      expect(getMessage(failure3)).to.equal('"charlie" must be a boolean');
    });
  });

  // P25: fields removed for an operation were still accepted, because only
  // Joi's `_ids._byKey` index was pruned (validation reads `$_terms.keys`)
  describe("modifyValidator removes fields for real", () => {
    const validator = Joi.object({
      id: Joi.number().invalid(cnst.SYMBOL_UNIQUE_KEY_COMPONENT),
      created_at: Joi.string().invalid(cnst.SYMBOL_CREATE_DISABLED),
      owner: Joi.string().invalid(cnst.SYMBOL_UPDATE_DISABLED),
      name: Joi.string(),
    });
    const unknownField = (schema, payload) =>
      schema.validate(payload).error?.details[0];

    it("rejects a create-disabled field on create", () => {
      const create = utils.modifyValidator(validator, cnst.CREATE);
      expect(unknownField(create, { created_at: "x" })).to.include({
        type: "object.unknown",
        message: '"created_at" is not allowed',
      });
      expect(create.validate({ id: 1, name: "n" }).error).to.equal(undefined);
    });

    it("rejects an update-disabled field on update, and requires the key", () => {
      const update = utils.modifyValidator(validator, cnst.UPDATE);
      expect(unknownField(update, { id: 1, owner: "x" })).to.include({
        type: "object.unknown",
      });
      expect(unknownField(update, { name: "n" })).to.include({
        type: "any.required",
      });
    });

    it("keeps delete to the key, still accepting (and ignoring) other fields", () => {
      const remove = utils.modifyValidator(validator, cnst.DELETE);
      expect([
        ...remove[cnst.UNDERSCORE_IDS][cnst.UNDERSCORE_BYKEY].keys(),
      ]).to.deep.equal(["id"]);
      expect(remove.validate({ id: 1, name: "extra" }).error).to.equal(
        undefined
      );
      expect(unknownField(remove, { name: "extra" })).to.include({
        type: "any.required",
      });
    });

    it("leaves the original validator untouched", () => {
      utils.modifyValidator(validator, cnst.CREATE);
      expect(validator.validate({ created_at: "x" }).error).to.equal(undefined);
    });
  });

  describe("some validatorInspector", () => {
    const fn = utils.validatorInspector;

    it("inspect original validator", async () => {
      const describeOriginal = fn(
        utils.modifyValidator(mocks.testKeyedTable, "read"),
        []
      );
      Object.entries(mocks.initDescribeOriginal).forEach(
        async ([key, value]) => {
          const { type, required, geoqueryType, softDeleteFlag } = value;
          expect(describeOriginal[key].type).to.equal(type);
          expect(describeOriginal[key].required).to.equal(required);
          expect(describeOriginal[key].geoqueryType).to.equal(geoqueryType);
          expect(describeOriginal[key].softDeleteFlag).to.equal(softDeleteFlag);
          expect(describeOriginal[key].typecast).to.equal(
            utils.typecastFn(type)
          );

          // this is asyncValidate now
          const validation = await describeOriginal[key].validate(
            mocks.validationInputs.input[type]
          );

          expect(validation).to.equal(mocks.validationInputs.output[type]);
        }
      );
    });

    it("inspect mutated validator", async () => {
      const describeBizarro = fn(mocks.testKeyedTable, []);
      Object.entries(mocks.initDescribeBizarro).forEach(
        async ([key, value]) => {
          const { type, required, geoqueryType, softDeleteFlag } = value;
          expect(describeBizarro[key].type).to.equal(type);
          expect(describeBizarro[key].required).to.equal(required);
          expect(describeBizarro[key].geoqueryType).to.equal(geoqueryType);
          expect(describeBizarro[key].softDeleteFlag).to.equal(softDeleteFlag);
          expect(describeBizarro[key].typecast).to.equal(
            utils.typecastFn(type)
          );

          // this is asyncValidate now
          const validation = await describeBizarro[key].validate(
            mocks.validationInputs.input[type]
          );
          expect(validation).to.equal(mocks.validationInputs.output[type]);
        }
      );
    });
  });

  describe("errorMessageInvalidValue", () => {
    it("replaces `value` with field", () => {
      const field = "atlanta";
      const message = "go braves";

      const fn = utils.errorMessageInvalidValue;
      expect(fn(field, message)).to.equal("'atlanta': go braves");
    });
  });

  describe("generateSearchQueryError", () => {
    const fn = utils.generateSearchQueryError;
    const error = "play ball";
    const field = "braves";
    const type = "type";
    const operation = "operation";
    const payload = { error, field, type, operation };

    it("thrown error", () => {
      const message = fn(payload);
      expect(message).to.equal("'braves': play ball");
    });
    it("unsupported field", () => {
      const message = fn({ ...payload, error: undefined, type: undefined });
      expect(message).to.equal(
        "'braves' is not a supported property on this resource"
      );
    });
    it("unsupported operation", () => {
      const message = fn({ ...payload, error: undefined });
      expect(message).to.equal("'operation' operation not supported");
    });
  });

  describe("badArgsLengthError", () => {
    it("enforces defined arg lengths", () => {
      const fn = utils.badArgsLengthError;
      expect(fn("range", [1, 2, 3])).to.equal(
        "'range' operation requires 2 args. 3 were provided."
      );
    });
  });

  describe("validArgsforOperation", () => {
    it("reports defined arg lengths", () => {
      const fn = utils.validArgsforOperation;
      expect(fn("range", [1, 2, 3])).to.equal(false);
      expect(fn("range", [1, 2])).to.equal(true);
      expect(fn("not a real operation", [1, 2])).to.equal(true);
    });
  });

  describe("supportMultipleValues", () => {
    it("reports defined arg lengths", () => {
      const fn = utils.supportMultipleValues;
      expect(fn("does not support multiple values")).to.equal(false);
      expect(fn("in")).to.equal(true);
    });
  });

  describe("supportedOperation", () => {
    it("reports supported operations", () => {
      const fn = utils.supportedOperation;
      expect(fn("does not support multiple values")).to.equal(false);
      expect(fn("in")).to.equal(true);
    });
  });

  describe("parseFieldAndOperation", () => {
    it("parses field and operations", () => {
      const fn = utils.parseFieldAndOperation;
      const product1 = fn("field");
      expect(product1.field).to.equal("field");
      expect(product1.operation).to.equal("equal");

      const product2 = fn("field.in");
      expect(product2.field).to.equal("field");
      expect(product2.operation).to.equal("in");
    });
  });

  describe("searchQueryParser", () => {
    const fn = utils.searchQueryParser;

    it("produces errors and components as expected (now async!)", async () => {
      const { errors, components } = await fn(
        mocks.testTable,
        mocks.exampleSearchQuery,
        mocks.apiType01
      );

      const checkForMocksinTestResults = (
        mockedEntries: string[],
        testResults: any[]
      ) => {
        const testResultsStringified = testResults.map((item) =>
          JSON.stringify(item)
        );
        mockedEntries.forEach((entry) => {
          expect(testResultsStringified.includes(entry)).to.equal(true);
        });
      };

      // ensure all expected mocks are present in the retults
      checkForMocksinTestResults(mocks.exampleParsedSearchQuery.errors, errors);
      checkForMocksinTestResults(
        mocks.exampleParsedSearchQuery.components,
        components
      );
    });
  });

  // P4: redacted fields are never rendered (`fields` can't select them) but
  // stay queryable: filters, read conditions and orderBy
  describe("redacted fields", () => {
    const validator = Joi.object({
      id: Joi.number().integer().invalid(cnst.SYMBOL_UNIQUE_KEY_COMPONENT),
      handle: Joi.string(),
      secret: Joi.string(),
    });
    const redacted = ["secret"];

    it("can't be selected with `fields`, on any interface", () => {
      for (const [apiType, fields] of [
        ["REST", "id,secret"],
        ["GRAPHQL", ["id", "secret"]],
      ] as const) {
        const { errors } = utils.queryContextParser(
          validator,
          { fields } as any,
          apiType,
          redacted
        );
        // the same error as a column that doesn't exist
        expect(errors, apiType).to.deep.equal([
          {
            field: "fields",
            error:
              "'fields' in context does not support submitted fields: secret",
          },
        ]);
      }
    });

    it("can still be used in orderBy", () => {
      const { errors, context } = utils.queryContextParser(
        validator,
        { fields: "id,handle", orderBy: "secret:desc" },
        "REST",
        redacted
      );
      expect(errors).to.deep.equal([]);
      expect(context.orderBy).to.deep.equal([
        { column: "secret", order: "desc" },
      ]);
    });

    it("can still be filtered on and used as a read condition", async () => {
      const { schema, meta, report } = utils.validationExpander(
        validator,
        redacted
      );
      const { errors, components } = await meta.searchQueryParser(
        { "secret.like": "s%" },
        "REST"
      );
      expect(errors).to.deep.equal([]);
      expect(components[0]).to.include({ field: "secret", operation: "like" });
      expect(
        await schema.read.validateAsync({ id: 1, secret: "s1" })
      ).to.deep.equal({ id: 1, secret: "s1" });
      // ...while never being part of what is rendered by default
      for (const operation of ["create", "read", "update", "search"]) {
        expect(report[operation], operation).to.not.have.property("secret");
      }
    });
  });

  // P8: page and limit are whole numbers of 1 or more; anything else is a
  // context error whose message explains the rule
  describe("pagination", () => {
    const validator = Joi.object({ id: Joi.number() });

    it("accepts whole numbers of 1 or more from every interface", () => {
      for (const [apiType, page, limit] of [
        ["REST", "2", "10"],
        ["GRAPHQL", 2, 10],
        ["GRPC", 2, 10],
      ] as const) {
        const { errors, context } = utils.queryContextParser(
          validator,
          { page, limit } as any,
          apiType,
          [],
          50
        );
        expect(errors, apiType).to.deep.equal([]);
        expect([context.page, context.limit], apiType).to.deep.equal([2, 10]);
      }
    });

    it("rejects zero, negatives, fractions and non-numbers", () => {
      for (const [apiType, bad] of [
        ["REST", ["0", "-1", "1.5", "abc", ""]],
        ["GRAPHQL", [0, -1, 1.5]],
      ] as const) {
        for (const value of bad) {
          const { errors, context } = utils.queryContextParser(
            validator,
            { page: value, limit: value } as any,
            apiType,
            [],
            50
          );
          expect(
            errors.map(({ field }) => field),
            `${apiType} ${value}`
          ).to.deep.equal(["page", "limit"]);
          expect(context.page).to.equal(undefined);
          expect(context.limit).to.equal(undefined);
        }
      }
    });

    it("explains the rule, the value received and the cap", () => {
      expect(utils.paginationError("limit", "-1", 250)).to.equal(
        `'limit' must be a whole number of 1 or more (received "-1"). Values above 250 are capped at 250.`
      );
      expect(utils.paginationError("page", 0)).to.equal(
        "'page' must be a whole number of 1 or more (received 0). Pages start at 1."
      );
      expect(utils.paginationError("limit", "x")).to.contain(
        "Values above the service's page limit are capped."
      );
    });
  });

  // P12
  describe("query-string edge cases", () => {
    it("castNumber treats an empty value as invalid, not 0", () => {
      expect(utils.castNumber("")).to.be.a("string").and.contain("NaN");
      expect(utils.castNumber("  ")).to.be.a("string");
      expect(utils.castNumber("0")).to.equal(0);
      expect(utils.castNumber(0)).to.equal(0);
    });

    it("contextTransformer combines repeated lists and lower-cases directions", () => {
      expect(utils.contextTransformer("fields", ["a", "b,c"])).to.deep.equal([
        "a",
        "b",
        "c",
      ]);
      expect(
        utils.contextTransformer("orderBy", ["a:DESC", "b"])
      ).to.deep.equal([
        { column: "a", order: "desc" },
        { column: "b", order: "asc" },
      ]);
    });
  });

  describe("validate helpers", () => {
    it("derive operation specific validators", async () => {
      const original = mocks.testKeyedTable;
      for (const op of ["create", "read", "update", "delete"]) {
        expect(Joi.isSchema(utils.validate[op](original)), op).to.equal(true);
      }
      expect(utils.validate.search(original)).to.equal(original);
      // read requires every key component
      const error = await utils.validate
        .read(original)
        .validateAsync({ mike: "x" })
        .catch((e) => e);
      expect(error.message).to.contain('"alpha" is required');
    });

    it("joiKeyComponent / joiRequired", () => {
      const keyed = utils.joiKeyComponent(Joi.number(), true);
      expect(
        (keyed as any)._invalids.has(cnst.SYMBOL_UNIQUE_KEY_COMPONENT)
      ).to.equal(true);
      const plain = Joi.string();
      expect(utils.joiKeyComponent(plain, false)).to.equal(plain);
      expect(utils.joiRequired(plain, true)).to.equal(plain);
    });
  });

  describe("separator spelling", () => {
    it("normalizes the legacy `seperator` key to `separator`", () => {
      expect(
        utils.normalizeContextAliases({ seperator: "|", page: 2 })
      ).to.deep.equal({ separator: "|", page: 2 });
      // the canonical spelling wins when both are sent
      expect(
        utils.normalizeContextAliases({ seperator: "|", separator: ";" })
      ).to.deep.equal({ separator: ";" });
      const input = { seperator: "|" };
      utils.normalizeContextAliases(input);
      expect(input).to.deep.equal({ seperator: "|" });
      expect(utils.normalizeContextAliases(undefined)).to.equal(undefined);
    });

    it("parses either spelling from REST context", () => {
      for (const key of ["separator", "seperator"]) {
        const { context, errors } = utils.queryContextParser(
          mocks.testTable,
          { [key]: "|" },
          "REST"
        );
        expect(errors, key).to.deep.equal([]);
        expect(context.separator, key).to.equal("|");
        expect(context, key).to.not.have.property("seperator");
      }
    });

    it("keeps the misspelled exports as aliases", () => {
      expect(utils.getFirstIfSeperated).to.equal(utils.getFirstIfSeparated);
      expect(utils.seperateByKeyPrefix).to.equal(utils.separateByKeyPrefix);
      expect(cnst.COMPLEX_RESOLVER_SEPERATOR).to.equal(
        cnst.COMPLEX_RESOLVER_SEPARATOR
      );
      expect(cnst.SEPARATOR).to.equal("separator");
      expect(cnst.SEARCH_QUERY_CONTEXT).to.have.property("separator");
      expect(cnst.SEARCH_QUERY_CONTEXT).to.not.have.property("seperator");
    });
  });

  describe("payload & naming helpers", () => {
    it("removeContextKeys drops context keys from a payload", () => {
      expect(
        utils.removeContextKeys({ page: 1, limit: 2 }, { page: 3, a: 1 })
      ).to.deep.equal({ a: 1 });
    });

    it("nameRestEndpointGetRecords builds resource & record paths", () => {
      expect(utils.nameRestEndpointGetRecords("users")).to.deep.equal({
        resourceEndpoint: "/service/users",
        uniqueEndpoint: "/service/users/record",
      });
      expect(
        utils.nameRestEndpointGetRecords("users", "debug").uniqueEndpoint
      ).to.equal("/debug/users/record");
    });

    it("transformNameforResolver namespaces complex resources", () => {
      expect(utils.transformNameforResolver("public_users")).to.equal(
        "PublicUsers"
      );
      expect(utils.transformNameforResolver("public_a:public_b_c")).to.equal(
        "PublicA_subquery_PublicBC"
      );
      expect(utils.getFirstIfSeperated("a:b")).to.equal("a");
      expect(utils.getFirstIfSeperated("a")).to.equal("a");
    });

    it("contextTransformer parses REST context values", () => {
      expect(utils.contextTransformer("separator", "|")).to.equal("|");
      expect(utils.contextTransformer("seperator", "|")).to.equal("|");
      expect(utils.contextTransformer("fields", "a,b")).to.deep.equal([
        "a",
        "b",
      ]);
      expect(utils.contextTransformer("orderBy", "a:desc,b")).to.deep.equal([
        { column: "a", order: "desc" },
        { column: "b", order: "asc" },
      ]);
      expect(utils.contextTransformer("distinct", "false")).to.equal(false);
      expect(utils.contextTransformer("page", "3")).to.equal(3);
      expect(utils.contextTransformer("notWhere", "")).to.equal(true);
      expect(utils.contextTransformer("unknown", "x")).to.equal(false);
    });

    it("parseGraphQLInput / gqlParsePayload map GraphQL & gRPC search input", () => {
      expect(
        utils.gqlParsePayload({
          equal: { a: 1 },
          in: { b: [1, 2] },
          not_range: { c: { min: 1, max: 5 } },
          geo: {
            radius_pt: { long: 1, lat: 2, meters: 3 },
            bbox_area: { xMin: 1, yMin: 2, xMax: 3, yMax: 4 },
            polygon_area: "POLYGON((0 0,1 1,1 0,0 0))",
          },
        })
      ).to.deep.equal({
        "a.equal": 1,
        "b.in": [1, 2],
        "c.not_range": [1, 5],
        "pt.geo_radius": [1, 2, 3],
        "area.geo_bbox": [1, 2, 3, 4],
        "area.geo_polygon": "POLYGON((0 0,1 1,1 0,0 0))",
      });
    });

    it("keeps underscores in geo column names", () => {
      expect(
        utils.parseGraphQLInput("radius_home_pt", "geo", {
          long: 1,
          lat: 2,
          meters: 3,
        })
      ).to.deep.equal(["home_pt.geo_radius", [1, 2, 3]]);
    });

    it("accepts range input as { min, max } (GraphQL) or [min, max] (gRPC)", () => {
      expect(
        utils.parseGraphQLInput("a", "range", { min: 1, max: 5 })
      ).to.deep.equal(["a.range", [1, 5]]);
      expect(utils.parseGraphQLInput("a", "not_range", [1, 5])).to.deep.equal([
        "a.not_range",
        [1, 5],
      ]);
    });

    // P9: arrays stay arrays, so an element containing the separator is
    // still one value (it was joined and split again)
    it("keeps in/not_in arrays as arrays, whatever the separator", () => {
      expect(
        utils.gqlParsePayload(
          { in: { a: [1, 2] }, not_in: { b: ["x;y", "z"] } },
          ";"
        )
      ).to.deep.equal({ "a.in": [1, 2], "b.not_in": ["x;y", "z"] });
      expect(utils.parseGraphQLInput("a", "in", ["p,q"])).to.deep.equal([
        "a.in",
        ["p,q"],
      ]);
    });

    it("searchQueryParser splits text lists but not arrays", async () => {
      const validator = Joi.object({ handle: Joi.string() });
      const split = await utils.searchQueryParser(
        validator,
        { "handle.in": "a,b" },
        "REST"
      );
      expect(split.components[0].value).to.deep.equal(["a", "b"]);
      const kept = await utils.searchQueryParser(
        validator,
        { "handle.in": ["a,b", "c"] } as any,
        "GRAPHQL"
      );
      expect(kept.components[0].value).to.deep.equal(["a,b", "c"]);
      const empty = await utils.searchQueryParser(
        validator,
        { "handle.range": ["a", undefined] } as any,
        "GRAPHQL"
      );
      expect(empty.errors[0].error).to.equal(
        "'handle': 'range' values can't be empty"
      );
    });

    it("stringValues joins array values with the separator", () => {
      expect(utils.stringValues("|")({ a: [1, 2], b: "x" })).to.deep.equal({
        a: "1|2",
        b: "x",
      });
      expect(utils.stringValues(undefined)({ a: [1, 2] })).to.deep.equal({
        a: "1,2",
      });
      expect(utils.stringValues(",")(undefined)).to.deep.equal({});
    });

    it("wktToGeoJSON converts hex WKB and passes nulls through", () => {
      expect(
        utils.wktToGeoJSON("0101000000000000000000F03F0000000000000040")
      ).to.deep.equal({ type: "Point", coordinates: [1, 2] });
      expect(utils.wktToGeoJSON(null)).to.equal(null);
    });
  });

  describe("permissions", () => {
    it("permit() chains bitwise CRUD flags", () => {
      expect(utils.permit().get()).to.equal(0);
      expect(utils.permit().create().get()).to.equal(cnst.PERMIT_CREATE);
      expect(utils.permit().read().update().get()).to.equal(
        cnst.PERMIT_READ | cnst.PERMIT_UPDATE
      );
      expect(utils.permit().delete().get()).to.equal(cnst.PERMIT_DELETE);
      expect(utils.permit().crud().get()).to.equal(cnst.PERMIT_CRUD);
      expect(utils.permit().crud().none().get()).to.equal(0);
    });

    it("permitted() prefers resource permissions over system permissions", () => {
      const allow = utils.permitted({
        systemPermissions: cnst.PERMIT_CRUD,
        resourcePermissions: utils.extractPermissions({
          ro: utils.permit().read(),
          none: utils.permit().none(),
        }),
      });
      expect(allow("ro", "search")).to.equal(true);
      expect(allow("ro", "create")).to.equal(false);
      expect(allow("none", "read")).to.equal(false);
      expect(allow("other", "delete")).to.equal(true);
      expect(allow("other", "bogus")).to.equal(false);
    });

    it("supportsReturnOnCreateAndUpdate only for pg & mssql", () => {
      expect(
        ["pg", "mssql", "mysql2", "sqlite3", "oracledb", "redshift"].filter(
          utils.supportsReturnOnCreateAndUpdate
        )
      ).to.deep.equal(["pg", "mssql"]);
    });
  });

  describe("initPostProcessing", () => {
    it("leaves non-mysql configs untouched", () => {
      const config = { client: "pg" };
      expect(utils.initPostProcessing(config)).to.equal(config);
    });

    it("unwraps mysql raw results (rows, fields) to rows", () => {
      const { postProcessResponse } = utils.initPostProcessing({
        client: "mysql2",
      });
      const rows = [{ a: 1 }];
      expect(postProcessResponse([rows, [{ name: "a" }]], {})).to.equal(rows);
      expect(postProcessResponse(rows, {})).to.equal(rows);
      expect(postProcessResponse(3, {})).to.equal(3);
    });
  });

  // P11: JSON columns are google.protobuf.Value
  // P16: `${schema}_${table}` names can collide; startup only warns
  describe("resourceNameCollisions", () => {
    const row = (resource_schema: string, resource_name: string) => ({
      resource_schema,
      resource_name,
    });

    it("reports resources published under the same name, and which one is used", () => {
      expect(
        utils.resourceNameCollisions([
          // one row per column: a resource appears many times
          row("a_b", "c"),
          row("a_b", "c"),
          row("public", "users"),
          row("a", "b_c"),
          row("a", "b_c"),
        ])
      ).to.deep.equal([
        {
          publishedName: "a_b_c",
          resources: ["a_b.c", "a.b_c"],
          used: "a.b_c",
        },
      ]);
    });

    it("reports nothing when every name is unique", () => {
      expect(
        utils.resourceNameCollisions([
          row("public", "users"),
          row("public", "posts"),
          row("", "logs"), // sqlite: no schema
        ])
      ).to.deep.equal([]);
    });
  });

  describe("encodeValue", () => {
    it("encodes every JSON value kind", () => {
      expect(utils.encodeValue({ a: [1, null, "x", false] })).to.deep.equal({
        structValue: {
          fields: {
            a: {
              listValue: {
                values: [
                  { numberValue: 1 },
                  { nullValue: "NULL_VALUE" },
                  { stringValue: "x" },
                  { boolValue: false },
                ],
              },
            },
          },
        },
      });
      expect(utils.encodeValue([1, 2])).to.deep.equal({
        listValue: { values: [{ numberValue: 1 }, { numberValue: 2 }] },
      });
      expect(utils.encodeValue("abc")).to.deep.equal({ stringValue: "abc" });
      expect(utils.encodeValue(0)).to.deep.equal({ numberValue: 0 });
      expect(utils.encodeValue(true)).to.deep.equal({ boolValue: true });
    });

    it("leaves a SQL NULL unset and rejects values JSON can't hold", () => {
      expect(utils.encodeValue(null)).to.equal(null);
      expect(utils.encodeValue(undefined)).to.equal(null);
      expect(() => utils.encodeValue({ n: BigInt(1) })).to.throw(
        "cannot encode bigint as google.protobuf.Value"
      );
    });
  });

  describe("protobuf struct encoding", () => {
    it("encodes every JSON value kind", () => {
      const when = new Date("2020-01-02T03:04:05.000Z");
      expect(
        utils.encodeStruct({
          n: 1,
          s: "x",
          b: true,
          z: null,
          u: undefined,
          d: when,
          o: { k: "v" },
          l: [1, "a"],
        })
      ).to.deep.equal({
        fields: {
          n: { numberValue: 1 },
          s: { stringValue: "x" },
          b: { boolValue: true },
          z: { nullValue: null },
          u: { nullValue: undefined },
          d: { stringValue: "2020-01-02T03:04:05.000Z" },
          o: { structValue: { fields: { k: { stringValue: "v" } } } },
          l: {
            listValue: {
              values: [{ numberValue: 1 }, { stringValue: "a" }],
            },
          },
        },
      });
      expect(utils.encodeStruct(null)).to.deep.equal({ fields: null });
    });

    it("rejects unsupported values", () => {
      expect(() => utils.encodeStruct({ f: () => 1 })).to.throw(
        "not supported"
      );
    });
  });

  describe("modular migrations", () => {
    let dir: string;
    before(() => {
      dir = mkdtempSync(join(tmpdir(), "se-migrations-"));
      for (const [direction, file, sql] of [
        ["up", "002_second.sql", "create index i on t (a);"],
        ["up", "001_first.sql", "create table t (a int);"],
        ["down", "001_drop.sql", "drop table t;"],
      ]) {
        mkdirSync(join(dir, "sql", "abc123", direction), { recursive: true });
        writeFileSync(join(dir, "sql", "abc123", direction, file), sql);
      }
      mkdirSync(join(dir, "sql", "empty", "up"), { recursive: true });
    });
    after(() => rmSync(dir, { recursive: true, force: true }));

    it("genNextMigrationName builds timestamp_id_name", () => {
      const date = new Date("2021-02-03T04:05:06.789Z");
      expect(
        utils.genNextMigrationName({
          date,
          id: "abc123",
          args: ["Add", "Users"],
        })
      ).to.equal("20210203040506_abc123_add_users");
      expect(
        utils.genNextMigrationName({ date, id: "abc123", args: [] })
      ).to.equal(`20210203040506_abc123_${cnst.DEFAULT_MIGRATION_SCRIPT_NAME}`);
    });

    it("modularMigration runs the sorted sql files for a migration id", () => {
      const { up, down } = utils.modularMigration(
        dir,
        join(dir, "20210203040506_abc123_add_users.js")
      );
      const raw = sinon.stub().returnsThis();
      const knex = { schema: { raw } };
      up(knex);
      expect(raw.args.map(([sql]) => sql)).to.deep.equal([
        "create table t (a int);",
        "create index i on t (a);",
      ]);
      raw.resetHistory();
      down(knex);
      expect(raw.args.map(([sql]) => sql)).to.deep.equal(["drop table t;"]);
    });

    it("sorts up/down files with POSIX and Windows separators (O30)", () => {
      const sorted = [
        "/app/sql/abc/up/001.sql",
        "/app/sql/abc/down/001.sql",
        "C:\\app\\sql\\abc\\up\\002.sql",
        "C:\\app\\sql\\abc\\down\\002.sql",
      ].reduce(utils.reducerSqlContent, { up: [], down: [] });
      expect(sorted).to.deep.equal({
        up: ["/app/sql/abc/up/001.sql", "C:\\app\\sql\\abc\\up\\002.sql"],
        down: ["/app/sql/abc/down/001.sql", "C:\\app\\sql\\abc\\down\\002.sql"],
      });
    });

    it("migrations without sql files are a no-op", () => {
      const { up } = utils.modularMigration(dir, join(dir, "1_empty_x.js"));
      const knex = { schema: { raw: sinon.fake() } };
      expect(up(knex)).to.equal(knex);
      expect(knex.schema.raw.called).to.equal(false);
    });
  });
});
