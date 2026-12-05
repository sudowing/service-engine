import { expect } from "chai";
import { knex } from "knex";
import knexPostgis from "knex-postgis";
import "mocha";

import * as database from "../database";

// SQL is compiled only (no connection); expected strings match the output of
// the knex 0.20 based 1.x releases byte for byte.

const schemaResource = { resource_schema: "public", resource_name: "places" };
const geoFields = {
  geom: { srid: 4326, type: "POLYGON" },
  pt: { srid: 4326, type: "POINT" },
};
const components: any[] = [
  { field: "name", operation: "equal", value: "x" },
  { field: "n", operation: "gt", value: 1 },
  { field: "n", operation: "gte", value: 1 },
  { field: "n", operation: "lt", value: 9 },
  { field: "n", operation: "lte", value: 9 },
  { field: "name", operation: "like", value: "a%" },
  { field: "name", operation: "not", value: "b" },
  { field: "n", operation: "range", value: [1, 5] },
  { field: "n", operation: "not_range", value: [6, 7] },
  { field: "n", operation: "in", value: [1, 2] },
  { field: "n", operation: "not_in", value: [3] },
  { field: "d", operation: "null" },
  { field: "e", operation: "not_null" },
];
const context = (overrides = {}) => ({
  fields: ["name", "n"],
  orderBy: [{ column: "n", order: "desc" }],
  limit: 10,
  page: 3,
  ...overrides,
});

const setup = (client: string) => {
  const db = knex({ client, useNullAsDefault: true });
  return {
    db,
    base: {
      db,
      st: knexPostgis(db),
      resource: "public_places",
      schemaResource,
      geoFields,
      supportsReturn: false,
    },
  };
};

describe("database", () => {
  describe("sqlSchemaResource", () => {
    it("omits empty schemas (sqlite)", () => {
      expect(database.sqlSchemaResource(schemaResource)).to.equal(
        "public.places"
      );
      expect(
        database.sqlSchemaResource({
          resource_schema: "",
          resource_name: "places",
        })
      ).to.equal("places");
    });
  });

  describe("toSearchQuery (postgres)", () => {
    const { base } = setup("pg");

    it("compiles every search operation with ordering & paging", () => {
      const sql = database.toSearchQuery({
        ...base,
        components,
        context: context(),
        subqueryOptions: {},
      } as any);
      expect(sql.toString()).to.equal(
        `select "name", "n" from "public"."places" where ("name" = 'x' and "n" > 1 and "n" >= 1 and "n" < 9 and "n" <= 9 and "name" like 'a%' and "name" <> 'b' and "n" between 1 and 5 and "n" not between 6 and 7 and ("n") in (1, 2) and ("n") not in (3) and "d" is null and "e" is not null) order by "n" desc limit 10 offset 20`
      );
    });

    it("compiles PostGIS bbox, radius and polygon queries with the column srid", () => {
      const sql = database.toSearchQuery({
        ...base,
        components: [
          {
            field: "geom",
            operation: "geo_bbox",
            value: ["-1", "-2", "3", "4"],
          },
          { field: "pt", operation: "geo_radius", value: [-77.1, 38.9, 1000] },
          {
            field: "geom",
            operation: "geo_polygon",
            value: "POLYGON((0 0,1 1,1 0,0 0))",
          },
        ],
        context: context(),
        subqueryOptions: {},
      } as any);
      expect(sql.toString()).to.equal(
        `select "name", "n" from "public"."places" where (ST_intersects("geom", ST_MakeEnvelope(-1, -2, 3, 4, 4326)) and "pt" && ST_Expand(ST_SetSRID(ST_MakePoint(-77.1, 38.9), 4326), 0.011658236740783735) and ST_DWithin("pt"::geography, (ST_SetSRID(ST_MakePoint(-77.1, 38.9), 4326))::geography, 1000) and ST_intersects("geom", ST_geomFromText('POLYGON((0 0,1 1,1 0,0 0))', 4326))) order by "n" desc limit 10 offset 20`
      );
    });

    it("measures radius searches in meters for every SRID (O1)", () => {
      const radius = (srid: number) =>
        database
          .toSearchQuery({
            ...base,
            geoFields: { pt: { srid, type: "POINT" } },
            components: [
              { field: "pt", operation: "geo_radius", value: [1, 2, 500] },
            ],
            context: { fields: ["name"] },
            subqueryOptions: {},
          } as any)
          .toString();
      // projected SRIDs: point in the column SRID, both sides to geography
      expect(radius(3857)).to.equal(
        `select "name" from "public"."places" where (ST_DWithin(ST_Transform("pt", 4326)::geography, ST_Transform(ST_SetSRID(ST_MakePoint(1, 2), 3857), 4326)::geography, 500))`
      );
      // no reference system: distance in the column's native units
      expect(radius(0)).to.equal(
        `select "name" from "public"."places" where (ST_DWithin("pt", ST_SetSRID(ST_MakePoint(1, 2), 0), 500))`
      );
    });

    it("supports distinct and omits limit when there is none (subqueries)", () => {
      const distinct = database.toSearchQuery({
        ...base,
        components: [],
        context: context({
          distinct: true,
          orderBy: undefined,
          page: undefined,
        }),
        subqueryOptions: {},
      } as any);
      expect(distinct.toString()).to.equal(
        `select distinct "name", "n" from "public"."places" limit 10`
      );

      const sub = database.toSearchQuery({
        ...base,
        components: components.slice(0, 1),
        context: { fields: ["name"] },
        subqueryOptions: {},
      } as any);
      expect(sub.toString()).to.equal(
        `select "name" from "public"."places" where ("name" = 'x')`
      );
    });
  });

  describe("complex resources & counts", () => {
    for (const [client, expected] of [
      [
        "pg",
        `select "name", "n" from (select "name", count(id) as "n" from (select "name", "n" from "public"."places" where ("name" = 'x' and "n" > 1)) as "top_main" group by "name") as "top_complex" where ("n" >= 2) order by "n" desc limit 10 offset 20`,
      ],
      [
        // oracle does not accept `as` for subquery aliases
        "oracledb",
        `select * from (select row_.*, ROWNUM rownum_ from (select "name", "n" from (select "name", count(id) as "n" from (select "name", "n" from "public"."places" where ("name" = 'x' and "n" > 1)) "top_main" group by "name") "top_complex" where ("n" >= 2) order by "n" desc) row_ where rownum <= 30) where rownum_ > 20`,
      ],
    ]) {
      it(`wraps the subquery and applies calculated fields (${client})`, () => {
        const { db, base } = setup(client);
        const subquery = database.toSearchQuery({
          ...base,
          components: components.slice(0, 2),
          context: { fields: ["name", "n"] },
          subqueryOptions: {},
        } as any);
        const aggregationFn = database.aggregationFnBuilder(db)(
          { n: "count(id)" },
          ["name"]
        );
        const sql = database.toSearchQuery({
          ...base,
          components: [{ field: "n", operation: "gte", value: 2 }],
          context: context(),
          subqueryOptions: { subquery, aggregationFn },
        } as any);
        expect(sql.toString()).to.equal(expected);
        // P20: the subquery's values are bound parameters, not SQL text
        const { sql: text, bindings } = sql.toSQL();
        expect(text).to.not.contain("'x'");
        expect(bindings.slice(0, 3)).to.deep.equal(["x", 1, 2]);
      });
    }

    // P10: aliases are quoted on every dialect so the outer query's quoted
    // references match (a mixed-case name broke on pg / Oracle)
    it("quotes calculated-field aliases on every dialect", () => {
      for (const [client, alias] of [
        ["pg", `count(id) as "Total"`],
        ["mysql2", "count(id) as `Total`"],
        ["mssql", "count(id) as [Total]"],
        ["oracledb", `count(id) as "Total"`],
      ]) {
        const { db } = setup(client);
        const inner = db.select(["name", "Total"]).from("places");
        const sql = database
          .aggregationFnBuilder(db)({ Total: "count(id)" }, ["name"])(inner)
          .toString();
        expect(sql, client).to.contain(alias);
      }
    });

    it("computes unselected filter / order columns inside, selects requested outside", () => {
      const { db, base } = setup("pg");
      const aggregationFn = database.aggregationFnBuilder(db)(
        { n: "count(id)" },
        ["name"]
      );
      const sql = database
        .toSearchQuery({
          ...base,
          components: [{ field: "n", operation: "gte", value: 2 }],
          context: {
            fields: ["name"],
            orderBy: [{ column: "n", order: "desc" }],
          },
          subqueryOptions: {
            subquery: db("places").select("*"),
            aggregationFn,
          },
        } as any)
        .toString();
      expect(sql).to.match(
        /^select "name" from \(select "name", count\(id\) as "n" from/
      );
      expect(sql).to.contain(`where ("n" >= 2) order by "n" desc`);
    });

    it("genCountQuery counts a copy without ordering or pagination", () => {
      const { db, base } = setup("pg");
      const search = database.toSearchQuery({
        ...base,
        components: components.slice(0, 3),
        context: context({ page: 3 }),
        subqueryOptions: {},
      } as any);
      const before = search.toString();
      expect(database.genCountQuery(db, search).toString()).to.equal(
        `select count(*) as "count" from (select "name", "n" from "public"."places" where ("name" = 'x' and "n" > 1 and "n" >= 1)) as "count_query"`
      );
      // P20: the count's values are bound parameters, not SQL text
      const { sql: text, bindings } = database
        .genCountQuery(db, search)
        .toSQL();
      expect(text).to.equal(
        `select count(*) as "count" from (select "name", "n" from "public"."places" where ("name" = ? and "n" > ? and "n" >= ?)) as "count_query"`
      );
      expect(bindings).to.deep.equal(["x", 1, 1]);
      // P19: the search query is untouched, so both can run at once
      expect(search.toString()).to.equal(before);
      expect(before).to.match(/order by "n" desc limit \d+ offset \d+$/);
    });
  });

  // P27: SQL Server rejects OFFSET without ORDER BY
  describe("default page order (SQL Server)", () => {
    const search = (client: string, overrides: any = {}, extra: any = {}) => {
      const { base } = setup(client);
      return database
        .toSearchQuery({
          ...base,
          components: [],
          context: context({
            orderBy: undefined,
            limit: 2,
            page: 2,
            ...overrides,
          }),
          subqueryOptions: {},
          keyFields: ["id"],
          ...extra,
        } as any)
        .toString();
    };

    it("orders pages past the first by the primary key", () => {
      expect(search("mssql")).to.equal(
        "select [name], [n] from [public].[places] order by [id] asc offset 2 rows fetch next 2 rows only"
      );
    });

    it("falls back to the first selected column without a key", () => {
      expect(search("mssql", {}, { keyFields: [] })).to.contain(
        "order by [name] asc offset 2 rows"
      );
    });

    it("orders DISTINCT queries by selected columns only", () => {
      expect(search("mssql", { distinct: true })).to.contain(
        "order by [name] asc offset 2 rows"
      );
      expect(
        search("mssql", { distinct: true, fields: ["id", "name"] })
      ).to.contain("order by [id] asc offset 2 rows");
    });

    it("changes nothing else", () => {
      // page 1 compiles to TOP, which needs no order
      expect(search("mssql", { page: 1 })).to.equal(
        "select top (2) [name], [n] from [public].[places]"
      );
      // an explicit order wins
      expect(
        search("mssql", { orderBy: [{ column: "n", order: "desc" }] })
      ).to.contain("order by [n] desc offset 2 rows");
      // other dialects accept OFFSET without ORDER BY
      expect(search("pg")).to.equal(
        `select "name", "n" from "public"."places" limit 2 offset 2`
      );
    });

    it("defaultPageOrder picks the key, else the first selected column", () => {
      const order = database.defaultPageOrder;
      expect(
        order({ fields: ["a"], keyFields: ["k"], selectedOnly: false })
      ).to.deep.equal([{ column: "k" }]);
      expect(
        order({ fields: ["a"], keyFields: ["k"], selectedOnly: true })
      ).to.deep.equal([{ column: "a" }]);
      expect(
        order({
          fields: ["k", "j", "a"],
          keyFields: ["k", "j"],
          selectedOnly: true,
        })
      ).to.deep.equal([{ column: "k" }, { column: "j" }]);
      expect(order({ selectedOnly: false })).to.deep.equal([]);
    });
  });

  describe("create / read / update / delete", () => {
    it("returns fields on insert/update only when the dialect supports it", () => {
      const { base } = setup("pg");
      const create = database.toCreateQuery({
        ...base,
        query: [{ name: "a", n: 1 }],
        context: { fields: ["name", "n"] },
        supportsReturn: true,
      } as any);
      expect(create.toString()).to.equal(
        `insert into "public"."places" ("n", "name") values (1, 'a') returning "name", "n"`
      );
      const update = database.toUpdateQuery(["id"])({
        ...base,
        query: { id: 1, name: "z" },
        context: { fields: ["id", "name"] },
        supportsReturn: false,
      } as any);
      expect(update.toString()).to.equal(
        `update "public"."places" set "name" = 'z' where "id" = 1`
      );
    });

    it("reads by key", () => {
      const { base } = setup("mssql");
      expect(
        database
          .toReadQuery({
            ...base,
            query: { id: 1 },
            context: { fields: ["name"] },
          } as any)
          .toString()
      ).to.equal("select [name] from [public].[places] where [id] = 1");
    });

    it("refuses updates and deletes without key conditions (O24)", () => {
      const { base } = setup("pg");
      expect(() =>
        database.toUpdateQuery([])({
          ...base,
          query: { name: "z" },
          context: { fields: ["name"] },
        } as any)
      ).to.throw(/without key conditions/);
      expect(() =>
        database.toDeleteQuery([])({
          ...base,
          query: { name: "z" },
          hardDelete: true,
        } as any)
      ).to.throw(/without key conditions/);
    });

    it("hard deletes by key, and refuses the removed soft delete (O15)", () => {
      const { base } = setup("pg");
      const hard = database.toDeleteQuery(["id"])({
        ...base,
        query: { id: 1, name: "ignored" },
        hardDelete: true,
      } as any);
      expect(hard.toString()).to.equal(
        `delete from "public"."places" where "id" = 1`
      );

      // callers that relied on soft delete get an error, never a silent
      // permanent delete
      for (const hardDelete of [false, undefined]) {
        expect(() =>
          database.toDeleteQuery(["id"])({
            ...base,
            query: { id: 1 },
            hardDelete,
          } as any)
        ).to.throw(/soft delete\) was removed in 2.0/);
      }
    });
  });
});
