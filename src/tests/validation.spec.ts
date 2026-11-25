import { expect } from "chai";
import "mocha";

import * as cnst from "../const";
import * as utils from "../utils";
import * as validation from "../validation";

// the prebuilt Joi validators carry the symbol flags the framework inspects
describe("validation", () => {
  const report = (schema) =>
    utils.reducerValidatorInspector({}, { id: "field", schema }).field;

  it("flags unique key components by type", () => {
    for (const [schema, type] of [
      [validation.JOI_UNIQUE_KEY_COMPONENT_STRING, "string"],
      [validation.JOI_UNIQUE_KEY_COMPONENT_NUMBER, "number"],
      [validation.JOI_UNIQUE_KEY_COMPONENT_BOOLEAN, "boolean"],
    ] as const) {
      expect(report(schema)).to.include({ type, keyComponent: true });
    }
  });

  it("flags geo query fields and soft delete flags", () => {
    expect(report(validation.JOI_GEOFIELD_POINT).geoqueryType).to.equal(
      cnst.POINT
    );
    expect(report(validation.JOI_GEOFIELD_POLYGON).geoqueryType).to.equal(
      cnst.POLYGON
    );
    expect(report(validation.JOI_SOFT_DELETE_FLAG).softDeleteFlag).to.equal(
      true
    );
  });

  it("still validates ordinary values", async () => {
    expect(
      await validation.JOI_UNIQUE_KEY_COMPONENT_NUMBER.validateAsync(5)
    ).to.equal(5);
    const error =
      await validation.JOI_UNIQUE_KEY_COMPONENT_NUMBER.validateAsync("x").catch(
        (e) => e
      );
    expect(error.message).to.contain("must be a number");
  });
});
