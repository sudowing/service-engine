import type { Knex } from "knex";

import * as cnst from "./const";
import * as ts from "./interfaces";

/* tslint:disable */

// sqlite doesnt have schemas and as such this will break the knex querybuilder
export const sqlSchemaResource = ({
  resource_schema,
  resource_name,
}): string =>
  resource_schema === ""
    ? resource_name
    : `${resource_schema}.${resource_name}`;

/**
 * @description Radius search measured in meters. The point is given in the
 * column's SRID (long/lat for 4326).
 * - SRID 4326: exact distance on the spheroid via `geography`, behind a
 *   bounding-box prefilter (`&&`) that can use the column's geometry index.
 *   The box is sized from the latitude so it always contains the radius.
 * - other SRIDs: both sides are transformed to 4326 before measuring.
 * - SRID 0 (no reference system): meters cannot be computed; the distance is
 *   applied in the column's native units.
 * @param {Knex.QueryBuilder} sql
 * @param {string} field
 * @param {number} srid
 * @param {number} long
 * @param {number} lat
 * @param {number} meters
 */
export const radiusSearch = (
  sql: Knex.QueryBuilder,
  field: string,
  srid: number,
  long: number,
  lat: number,
  meters: number
) => {
  const point = "ST_SetSRID(ST_MakePoint(?, ?), ?)";
  if (Number(srid) === cnst.SRID_WGS84) {
    const cosLat = Math.max(Math.cos((lat * Math.PI) / 180), 1e-6);
    const degrees =
      1.01 *
      Math.max(
        meters / cnst.METERS_PER_DEGREE_LATITUDE_MIN,
        meters / (cnst.METERS_PER_DEGREE_LONGITUDE_EQUATOR * cosLat)
      );
    sql
      .andWhereRaw(`?? && ST_Expand(${point}, ?)`, [
        field,
        long,
        lat,
        srid,
        degrees,
      ])
      .andWhereRaw(`ST_DWithin(??::geography, (${point})::geography, ?)`, [
        field,
        long,
        lat,
        srid,
        meters,
      ]);
  } else if (Number(srid) > 0) {
    sql.andWhereRaw(
      `ST_DWithin(ST_Transform(??, ${cnst.SRID_WGS84})::geography, ST_Transform(${point}, ${cnst.SRID_WGS84})::geography, ?)`,
      [field, long, lat, srid, meters]
    );
  } else {
    sql.andWhereRaw(`ST_DWithin(??, ${point}, ?)`, [
      field,
      long,
      lat,
      srid,
      meters,
    ]);
  }
};

/**
 * @description The ORDER BY used when a page past the first is requested
 * without one, on dialects that require it (SQL Server: OFFSET / FETCH needs
 * ORDER BY). Prefers the primary key, which is stable. A DISTINCT or
 * complex-resource query can only order by selected columns, so there the
 * key is used only if it was selected; otherwise the first selected column.
 * @param {*} params
 * @returns {{ column: string }[]}
 */
export const defaultPageOrder = ({
  fields = [],
  keyFields = [],
  selectedOnly,
}: {
  fields?: string[];
  keyFields?: string[];
  selectedOnly: boolean;
}): { column: string }[] => {
  const usableKey =
    keyFields.length &&
    (!selectedOnly || keyFields.every((key) => fields.includes(key)));
  const columns = usableKey ? keyFields : fields.slice(0, 1);
  return columns.map((column) => ({ column }));
};

export const toSearchQuery = ({
  db,
  st,
  resource,
  components,
  context,
  schemaResource,
  subqueryOptions: { subquery, aggregationFn },
  geoFields,
  keyFields,
}: ts.IParamsToSearchQuery) => {
  const prefix = subquery ? "top_" : "";
  const offset = ((context.page || 1) - 1) * (context.limit || 100);

  // subqueries are nested as query builders, so their values stay bound
  // parameters (they used to be rendered to text with the values inlined).
  // knex writes the alias per dialect (Oracle takes no `as`).
  const main: any = subquery
    ? subquery.as(`${prefix}main`)
    : sqlSchemaResource(schemaResource);

  let query;
  if (!aggregationFn) {
    // db_lookup: select or distinct
    const db_lookup = context.distinct
      ? db.distinct(context.fields)
      : db.select(context.fields);
    query = db_lookup.from(main);
  } else {
    // complex resource: the aggregation also computes the columns the outer
    // query filters or orders on, and the outer query selects only the
    // requested columns. A redacted calculated field (never rendered) stays
    // usable in filters and orderBy; with `select *` it either leaked or,
    // when not selected, was never computed (SQL error).
    const fields: string[] = context.fields || [];
    const referenced = [
      ...components.map(({ field }) => field),
      ...(context.orderBy || []).map(({ column }) => column),
    ].filter((field) => !fields.includes(field));
    const inner = db.select([...fields, ...new Set(referenced)]).from(main);
    const outer = context.distinct ? db.distinct(fields) : db.select(fields);
    query = outer.from(aggregationFn(inner).as(`${prefix}complex`));
  }

  return (
    query
      // notWhere where/notWhere
      // statementContext and/or
      .where((sql) => {
        for (const { field, operation, value } of components) {
          if (cnst.BASIC_QUERY_OPERATIONS.get(operation)) {
            sql.andWhere(
              field,
              cnst.BASIC_QUERY_OPERATIONS.get(operation),
              value
            );
          } else if (operation === cnst.RANGE) {
            sql.whereBetween(field, [value[0], value[1]]);
          } else if (operation === cnst.NOT_RANGE) {
            sql.whereNotBetween(field, [value[0], value[1]]);
          } else if (operation === cnst.IN) {
            sql.whereIn([field], value as any[]);
          } else if (operation === cnst.NOT_IN) {
            sql.whereNotIn([field], value as any[]);
          } else if (operation === cnst.NULL) {
            sql.whereNull(field);
          } else if (operation === cnst.NOT_NULL) {
            sql.whereNotNull(field);
          } else if (operation === cnst.GEO_BBOX) {
            // long, lat, long, lat | bottom-left, top-right | prob matters which hemisphere
            const [xMin, yMin, xMax, yMax] = (value as string[]).map(
              parseFloat
            );

            sql.andWhere(
              st.intersects(
                field,
                st.makeEnvelope(xMin, yMin, xMax, yMax, geoFields[field].srid)
              )
            );
          } else if (operation === cnst.GEO_RADIUS) {
            // long lat to match order in bbox
            const [long, lat, meters] = (value as number[]).map(Number);
            radiusSearch(sql, field, geoFields[field].srid, long, lat, meters);
          } else if (operation === cnst.GEO_POLYGON) {
            // TODO: eval this
            sql.andWhere(
              st.intersects(
                field,
                st.geomFromText(value as string, geoFields[field].srid)
              )
            );
          }
        }

        return sql;
      })
      .orderBy(
        // SQL Server rejects OFFSET without ORDER BY: pages past the first
        // get a default order (page 1 compiles to TOP and needs none)
        !context.orderBy?.length &&
          offset > 0 &&
          db.client.config.client === "mssql"
          ? defaultPageOrder({
              fields: context.fields,
              keyFields,
              selectedOnly: !!(context.distinct || aggregationFn),
            })
          : context.orderBy || []
      )
      .modify((sql) => {
        // subqueries intentionally carry no limit; avoid knex's invalid-limit warning
        if (context.limit !== undefined) sql.limit(context.limit);
      })
      .offset(offset)
  );
};

export const toCreateQuery = ({
  db,
  st,
  resource,
  query,
  context,
  schemaResource,
  supportsReturn,
}: ts.IParamsToQueryBase) => {
  return db
    .insert(query, supportsReturn ? context.fields : undefined)
    .into(sqlSchemaResource(schemaResource)); // fields exists. was set in generic
};

export const toReadQuery = ({
  db,
  st,
  resource,
  query,
  context,
  schemaResource,
}: ts.IParamsToQueryBase) =>
  db
    .from(sqlSchemaResource(schemaResource))
    .select(context.fields)
    .where(query); // fields exists. was set in generic

export const toUpdateQuery =
  (keys: string[]) =>
  ({
    db,
    st,
    resource,
    query,
    context,
    searchQuery,
    schemaResource,
    supportsReturn,
  }: ts.IParamsToQueryWithSearch) => {
    const { pk, values } = Object.entries(query).reduce(
      (bundle, [key, value]) => {
        const data = keys.includes(key) ? bundle.pk : bundle.values;
        data[key] = value;
        return bundle;
      },
      { pk: {}, values: {} }
    );

    if (!Object.keys(pk).length) {
      throw new Error(cnst.REFUSED_UNKEYED_WRITE);
    }
    return db(sqlSchemaResource(schemaResource))
      .where(pk) // pull only keys from query || ensure it's being done upstream
      .update(values, supportsReturn ? context.fields : undefined); // remove keys & cannot update fields from query && fields exists. was set in generic
  };

export const toDeleteQuery =
  (keys: string[]) =>
  ({
    db,
    st,
    resource,
    query,
    searchQuery,
    hardDelete,
    schemaResource,
  }: ts.IParamsToDeleteQueryWithSearch) => {
    const { pk }: any = Object.entries(query).reduce(
      (bundle, [key, value]) => {
        const data = keys.includes(key) ? bundle.pk : bundle.values;
        data[key] = value;
        return bundle;
      },
      { pk: {}, values: {} }
    );

    // soft delete (flipping a hard-coded `active` column) was removed in 2.0
    // (bug O15). Refuse rather than silently hard delete for callers that
    // relied on it by not passing `hardDelete`.
    if (!hardDelete) {
      throw new Error(cnst.SOFT_DELETE_REMOVED);
    }
    if (!Object.keys(pk).length) {
      throw new Error(cnst.REFUSED_UNKEYED_WRITE);
    }
    return db(sqlSchemaResource(schemaResource)).where(pk).delete();
  };

export const aggregationFnBuilder =
  (db: Knex) =>
  (calculatedFields: any, groupBy?: string[]) =>
  (knex_query: Knex.QueryBuilder): Knex.QueryBuilder => {
    // the alias is a quoted identifier on every dialect, matching how the
    // outer query selects, filters and orders by it. Unquoted, Oracle
    // upper-cases it and Postgres lower-cases it, so a mixed-case name
    // (`Total`) no longer matched the quoted reference.
    const defineCalculatedFields = (arr: string[]): (string | Knex.Raw)[] =>
      arr.map((item) =>
        calculatedFields[item]
          ? db.raw(`${calculatedFields[item]} as ??`, [item])
          : item
      );

    // replace field name with calculation def before executing.
    // knex exposes no public API to rewrite selected columns, so this reaches
    // into the (stable since 0.x, still present in 3.x) `_statements` array.
    const builder = knex_query as Knex.QueryBuilder & { _statements: any[] };
    builder._statements = builder._statements.map(({ grouping, value }) => ({
      grouping,
      value: grouping !== "columns" ? value : defineCalculatedFields(value),
    }));
    return groupBy ? knex_query.groupBy(groupBy) : knex_query;
  };

/**
 * @description The count for a search, built from the search's own
 * (already validated) query: a copy without ordering and pagination, wrapped
 * in `count(*)`. The search query itself is not modified, so both can run at
 * the same time.
 * @param {Knex} db
 * @param {Knex.QueryBuilder} knex_query the search query
 * @returns {Knex.QueryBuilder}
 */
export const genCountQuery = (
  db,
  knex_query: Knex.QueryBuilder
): Knex.QueryBuilder => {
  // pagination would count one page; ordering is wasted work (and SQL Server
  // rejects ORDER BY in a derived table without TOP / OFFSET)
  const counted = knex_query
    .clone()
    .clear("order")
    .clear("limit")
    .clear("offset");

  // nested as a builder: the search's values stay bound parameters
  const count_query = db.from(counted.as("count_query"));
  // this is needed to make the db result mysql/postgres agnostic
  return count_query.count("* as count");
};
