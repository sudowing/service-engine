import { expect } from "chai";
import "mocha";

import { getDatabaseResources } from "../dialects";
import dialectTypes from "./fixtures/dialect-types.json";
import * as mssql from "../dialects/mssql";
import * as mysql from "../dialects/mysql";
import * as oracle from "../dialects/oracle";
import * as postgres from "../dialects/postgres";
import * as redshift from "../dialects/redshift";
import * as sqlite3 from "../dialects/sqlite3";

// Every database type each dialect maps (each `case` label plus default-path
// samples such as varchar(n), decimal(p,s), geometry(Type,srid) and unknown
// types) -> Joi validator, GraphQL scalar & proto scalar. Generated from the
// 1.9.1 release and verified identical for this one: any change here alters
// the generated validators, GraphQL schema or .proto.
const expected: Record<string, Record<string, any>> = dialectTypes;

const modules = { postgres, redshift, mysql, mssql, oracle, sqlite3 };

const describeJoi = (schema: any) => {
  const d = schema.describe();
  return {
    type: d.type,
    rules: (d.rules || []).map(
      (r: any) => `${r.name}${r.args ? JSON.stringify(r.args) : ""}`
    ),
    invalid: [...((schema._invalids && schema._invalids._values) || [])]
      .map((v: any) => (typeof v === "symbol" ? v.description : v))
      .sort(),
  };
};

describe("dialects", () => {
  for (const [name, dialect] of Object.entries(modules)) {
    describe(name, () => {
      it("maps every database type to Joi, GraphQL & proto types", () => {
        const types = Object.keys(expected[name]);
        expect(types.length).to.be.greaterThan(15);
        for (const type of types) {
          expect(
            {
              joi: describeJoi(dialect.joiBase(type)),
              graphql: dialect.toSchemaScalar(type),
              proto: dialect.toProtoScalar(type),
            },
            `${name}: ${JSON.stringify(type)}`
          ).to.deep.equal(expected[name][type]);
        }
      });

      it("builds survey & version queries that skip the migration tables", () => {
        const config = dialect.dialect({ migrationTable: "custom_migrations" });
        expect(config.dbSurveyQuery).to.match(/resource_column_name/i);
        expect(config.versionQuery).to.match(/db_version/i);
        expect(config.joiBase).to.equal(dialect.joiBase);
        expect(config.toSchemaScalar).to.equal(dialect.toSchemaScalar);
        expect(config.toProtoScalar).to.equal(dialect.toProtoScalar);
        if (name !== "mssql") {
          expect(config.dbSurveyQuery).to.contain("custom_migrations");
        }
      });
    });
  }

  // P29: SQLite gives a view's expression columns (count(id) as n) no
  // declared type; validated as text, numeric filters never matched
  describe("sqlite3 untyped view columns", () => {
    it("compare canonical numbers as numbers, in views only", () => {
      const view = sqlite3.joiBase("", "view");
      expect(view.type).to.equal("string"); // published type unchanged
      expect(view.validate("2").value).to.equal(2);
      expect(view.validate("-1").value).to.equal(-1);
      expect(view.validate("2.5").value).to.equal(2.5);
      for (const text of ["007", "abc", "1e3", " 2", ""]) {
        expect(view.validate(text).value, JSON.stringify(text)).to.equal(text);
      }
      // tables are writable: their untyped values stay strings ("2" is never
      // stored as 2)
      expect(sqlite3.joiBase("", "table").validate("2").value).to.equal("2");
      expect(sqlite3.joiBase("").validate("2").value).to.equal("2");
    });
  });

  describe("getDatabaseResources", () => {
    const db = (client: string, tableName?: string) =>
      ({ client: { config: { client, migrations: { tableName } } } }) as any;

    it("selects the dialect from the knex client", () => {
      for (const client of [
        "pg",
        "redshift",
        "sqlite3",
        "mysql",
        "mysql2",
        "mssql",
        "oracledb",
      ]) {
        const resources = getDatabaseResources({
          db: db(client, "migrations"),
        });
        expect(resources.dbSurveyQuery, client).to.be.a("string");
        expect(resources.versionQuery, client).to.be.a("string");
      }
    });

    it("only queries geometry_columns on postgres", () => {
      expect(
        getDatabaseResources({ db: db("pg") }).dbGeometryColumns
      ).to.contain("geometry_columns");
      expect(
        getDatabaseResources({ db: db("redshift") }).dbGeometryColumns
      ).to.equal(undefined);
    });

    it("does not require a migrations config", () => {
      const noMigrations = { client: { config: { client: "sqlite3" } } } as any;
      expect(
        getDatabaseResources({ db: noMigrations }).dbSurveyQuery
      ).to.contain("not in ('', '_lock')");
    });

    it("rejects unsupported clients", () => {
      expect(() => getDatabaseResources({ db: db("cockroachdb") })).to.throw(
        /unsupported db engine/
      );
    });
  });
});
