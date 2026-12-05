import type { Knex } from "knex";

import type { TDialect } from "./databases";

/**
 * Creates the same sample schema & data on every dialect through knex's
 * schema builder: keyed tables, an unkeyed table, a read-only table, a view
 * (used as the top resource of a complex resource) and, on postgres, PostGIS
 * geometry columns.
 */

const dropView = async (db: Knex, dialect: TDialect, name: string) => {
  if (dialect === "oracledb") {
    await db.raw(
      `BEGIN EXECUTE IMMEDIATE 'DROP VIEW "${name}"'; EXCEPTION WHEN OTHERS THEN NULL; END;`
    );
  } else {
    await db.raw("drop view if exists ??", [name]);
  }
};

export const seed = async (db: Knex, dialect: TDialect) => {
  await dropView(db, dialect, "i001_post_counts");
  for (const table of [
    "big_ids",
    "docs",
    "places",
    "ro_items",
    "logs",
    "posts",
    "users",
  ]) {
    await db.schema.dropTableIfExists(table);
  }

  await db.schema.createTable("users", (t) => {
    t.integer("id").primary();
    t.string("handle", 50).notNullable();
    t.string("email", 100);
    t.float("score");
    t.boolean("active");
    t.string("secret", 20);
  });
  await db.schema.createTable("posts", (t) => {
    t.integer("id").primary();
    t.integer("user_id");
    t.string("title", 100);
    t.integer("views");
  });
  await db.schema.createTable("logs", (t) => {
    t.string("msg", 20);
    t.integer("level");
  });
  await db.schema.createTable("ro_items", (t) => {
    t.integer("id").primary();
    t.string("name", 50);
  });
  const view = db("posts")
    .select("user_id", db.raw("count(??) as ??", ["id", "n"]))
    .groupBy("user_id");
  await db.raw(`create view ?? as ${view.toString()}`, ["i001_post_counts"]);

  await db("users").insert([
    {
      id: 1,
      handle: "alpha",
      email: "a@x.io",
      score: 1.5,
      active: true,
      secret: "s1",
    },
    {
      id: 2,
      handle: "bravo",
      email: "b@x.io",
      score: 2.5,
      active: false,
      secret: "s2",
    },
    {
      id: 3,
      handle: "charlie",
      email: null,
      score: 3.5,
      active: true,
      secret: "s3",
    },
  ]);
  await db("posts").insert([
    { id: 1, user_id: 1, title: "p1", views: 10 },
    { id: 2, user_id: 1, title: "p2", views: 0 },
    { id: 3, user_id: 2, title: "p3", views: 5 },
  ]);
  await db("logs").insert([
    { msg: "m1", level: 1 },
    { msg: "m2", level: 2 },
    { msg: "m0", level: 0 },
  ]);
  await db("ro_items").insert([{ id: 1, name: "thing" }]);

  // P11: a JSON column holding every kind of JSON value (and SQL NULL), on
  // the dialects with a native JSON type
  if (dialect === "pg" || dialect === "mysql2") {
    await db.schema.createTable("docs", (t) => {
      t.integer("id").primary();
      if (dialect === "pg") t.jsonb("doc");
      else t.json("doc");
    });
    const docs = [{ a: 1, b: [true, null, "x"] }, [1, 2], "abc", 5, true];
    await db("docs").insert([
      ...docs.map((doc, i) => ({ id: i + 1, doc: JSON.stringify(doc) })),
      { id: 6, doc: null },
    ]);
  }

  if (dialect === "pg") {
    // P17: bigint keys past 2^53 (and range types) on every interface
    await db.raw(
      "create table big_ids (id bigint primary key, span int8range, label text)"
    );
    await db.raw(
      "insert into big_ids values (42, '[1,10)', 'small'), (9007199254740993, '[5,6)', 'past 2^53')"
    );
    await db.raw(
      "create table places (id integer primary key, name varchar(50), pt geometry(Point, 4326), area geometry(Polygon, 4326), home_pt geometry(Point, 4326))"
    );
    await db.raw(`insert into places values
      (1, 'white house', ST_SetSRID(ST_MakePoint(-77.0365, 38.8977), 4326), ST_GeomFromText('POLYGON((-77.04 38.89, -77.03 38.89, -77.03 38.90, -77.04 38.90, -77.04 38.89))', 4326), ST_SetSRID(ST_MakePoint(-77.0365, 38.8977), 4326)),
      (2, 'capitol', ST_SetSRID(ST_MakePoint(-77.0091, 38.8899), 4326), ST_GeomFromText('POLYGON((-77.02 38.88, -77.00 38.88, -77.00 38.90, -77.02 38.90, -77.02 38.88))', 4326), ST_SetSRID(ST_MakePoint(-77.0091, 38.8899), 4326)),
      (3, 'times square', ST_SetSRID(ST_MakePoint(-73.9855, 40.7580), 4326), ST_GeomFromText('POLYGON((-73.99 40.75, -73.98 40.75, -73.98 40.76, -73.99 40.76, -73.99 40.75))', 4326), ST_SetSRID(ST_MakePoint(-73.9855, 40.7580), 4326))`);
  }
};
