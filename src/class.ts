import type * as bunyan from "bunyan";
import type * as Joi from "joi";
import type { Knex } from "knex";
import type KnexPostgis from "knex-postgis";

import * as cnst from "./const";
import * as database from "./database";
import * as ts from "./interfaces";
import * as util from "./utils";

type TResourceInput =
  ts.IParamsProcessBase | ts.IParamsProcessWithSearch | ts.IParamsProcessDelete;

type TToQuery = (args: any) => Knex.QueryBuilder | Promise<any>;

/**
 * @description Search context keys that only make sense on the outermost
 * query. They are stripped when a resource is used as the subquery of a
 * complex resource.
 */
/** the paging column knex's Oracle compiler adds when a query has an offset */
const ORACLE_ROWNUM = "ROWNUM_";

const SUBQUERY_EXCLUDED_CONTEXT_KEYS = [
  "separator",
  "orderBy",
  "distinct",
  "page",
  "limit",
] as const;

/**
 * @description Logs a rejected call and returns it in the
 * `{ errorType, error }` shape every interface (REST, GraphQL, gRPC) expects.
 * @param {ts.IClassResource} caller
 * @param {string} operation
 * @param {string} requestId
 * @param {string} errorType returned to the caller
 * @param {object} detail logged; `errors` (or `error`) is returned
 * @param {string} [logMessage=errorType]
 * @returns {ts.IRejectResource}
 */
const reject = (
  caller: ts.IClassResource,
  operation: string,
  requestId: string,
  errorType: string,
  detail: { errors?: any; error?: any },
  logMessage: string = errorType
): ts.IRejectResource => {
  caller.logger.error(
    { requestId, resource: caller.name, operation, ...detail },
    logMessage
  );
  return util.rejectResource(errorType, detail.errors ?? detail.error);
};

/**
 * @description Final step shared by every operation: log the response and
 * wrap it as a resolved resource. The SQL is rendered to text only when the
 * caller asked for it (`includeSql`): then once, as `sqlString`, shared by the
 * log line and the interface's response.
 * @param {ts.IClassResource} caller
 * @param {string} operation
 * @param {string} requestId
 * @param {*} result
 * @param {boolean} [includeSql=false]
 * @returns {ts.IResolveResource}
 */
const resolve = (
  caller: ts.IClassResource,
  operation: string,
  requestId: string,
  result: { sql: any; context: ts.ISearchQueryContext; query: any },
  includeSql: boolean = false
): ts.IResolveResource => {
  const sqlString: string | undefined = includeSql
    ? result.sql.toString()
    : undefined;
  caller.logger.info(
    {
      requestId,
      resource: caller.name,
      operation,
      ...(includeSql ? { sql: sqlString } : {}),
    },
    cnst.RESOURCE_RESPONSE
  );
  return util.resolveResource(includeSql ? { ...result, sqlString } : result);
};

/**
 * @description Builds the create/read/update/delete handler for a resource.
 * Each handler parses the request context, validates the payload (one record
 * or many) against the operation's Joi schema and returns the knex query it
 * would run. Nothing is executed against the database here.
 * @param {string} operation
 * @param {Joi.Schema} schema operation specific validator
 * @param {string[]} fields fields returned when the caller requests none
 * @param {TToQuery} toQuery query builder from `./database`
 * @param {ts.IClassResource} caller
 */
export const genericResourceCall =
  (
    operation: string,
    schema: Joi.Schema,
    fields: string[],
    toQuery: TToQuery,
    caller: ts.IClassResource
  ) =>
  async (input: TResourceInput): ts.TAsyncResourceResponse => {
    const { requestId } = input;
    caller.logger.debug(
      { ...input, resource: caller.name, operation },
      cnst.RESOURCE_CALL
    );

    const { context, errorType, error } = caller.contextParser(input);
    if (error) {
      return reject(caller, operation, requestId, errorType, { errors: error });
    }
    context.fields = context.fields || fields;

    let query: any;
    try {
      query = await util.validateOneOrMany(schema, input.payload);
    } catch (validationError) {
      return reject(caller, operation, requestId, cnst.VALIDATION_ERROR, {
        error: validationError,
      });
    }

    // an update must change something besides the key
    if (operation === cnst.UPDATE && !Array.isArray(query)) {
      const keys = caller.meta.uniqueKeyComponents;
      if (!Object.keys(query).some((field) => !keys.includes(field))) {
        return reject(caller, operation, requestId, cnst.VALIDATION_ERROR, {
          error: util.emptyUpdateError(query, keys),
        });
      }
    }

    const sql = toQuery({
      ...caller.queryBase(),
      query,
      context,
      hardDelete: !!(input as ts.IParamsProcessDelete).hardDelete,
      supportsReturn: caller.supportsReturn,
    });

    return resolve(
      caller,
      operation,
      requestId,
      { sql, context, query },
      input.includeSql
    );
  };

/**
 * @description Converts PostGIS geometry columns (returned as hex encoded
 * WKB) to GeoJSON. Only fields the report flags as geo query types are
 * converted. Non-array results (e.g. delete counts) pass through untouched.
 * @param {ts.IValidatorInspectorReport} report
 * @param {*} records
 */
export const transformGeoRecords = (
  report: ts.IValidatorInspectorReport,
  records: any
) => {
  if (!Array.isArray(records) || !records.length) return records;

  const geoFields = Object.keys(records[0]).filter(
    (field) => report[field] && report[field].geoqueryType
  );
  if (!geoFields.length) return records;

  return records.map((record) => {
    for (const field of geoFields) {
      record[field] = util.wktToGeoJSON(record[field]);
    }
    return record;
  });
};

/**
 * @description Returns boolean columns stored as 0/1 (SQLite) as true/false,
 * matching their published boolean type. Only numeric values in fields the
 * report types as boolean are converted; nulls pass through.
 * @param {ts.IValidatorInspectorReport} report
 * @param {*} records
 */
export const transformBooleanRecords = (
  report: ts.IValidatorInspectorReport,
  records: any
) => {
  if (!Array.isArray(records) || !records.length) return records;

  const booleanFields = Object.keys(records[0]).filter(
    (field) => report[field] && report[field].type === "boolean"
  );
  if (!booleanFields.length) return records;

  return records.map((record) => {
    for (const field of booleanFields) {
      if (typeof record[field] === "number") {
        record[field] = record[field] !== 0;
      }
    }
    return record;
  });
};

/**
 * @description Removes the `ROWNUM_` column knex adds to an Oracle query with
 * an offset (`select row_.*, ROWNUM rownum_ ...`): it is paging machinery,
 * not data. A resource that really has a `ROWNUM_` column keeps it.
 * @param {ts.IValidatorInspectorReport} report
 * @param {*} records
 */
export const transformOracleRecords = (
  report: ts.IValidatorInspectorReport,
  records: any
) => {
  if (!Array.isArray(records) || !records.length) return records;
  if (report[ORACLE_ROWNUM] || !(ORACLE_ROWNUM in records[0])) return records;

  return records.map((record) => {
    delete record[ORACLE_ROWNUM];
    return record;
  });
};

/**
 * @description One database resource (table, view, materialized view), or a
 * complex resource (one resource queried over the results of another).
 * Turns service calls from every interface into validated knex queries.
 */
export class Resource implements ts.IClassResource {
  public db: Knex;
  public st: KnexPostgis.KnexPostgis;
  public logger: bunyan;
  public name: string;
  public validator: Joi.Schema;
  public schemaResource: ts.ISchemaResource;
  public middlewareFn?: ts.IObjectTransformer;
  public hasSubquery: boolean;
  public subResourceName?: string;
  public aggregationFn?: ts.TKnexSubQuery;
  public geoFields?: ts.IObjectGeoFields;
  public supportsReturn: boolean;
  public pageLimit: number;
  public redactedFields: string[];

  public schema: ts.IValidationExpanderSchema;
  public report: ts.IValidationExpanderReport;
  public meta: ts.IValidationExpanderMeta;
  public generics: ts.TResponseGenerics;

  constructor({
    db,
    st,
    logger,
    name,
    validator,
    schemaResource,
    middlewareFn,
    subResourceName,
    aggregationFn,
    geoFields,
    supportsReturn,
    pageLimit,
    redactedFields,
  }: ts.IClassResourceConstructor) {
    this.db = db;
    this.st = st;
    this.logger = logger;
    this.name = name;
    this.validator = validator;
    this.schemaResource = schemaResource;
    this.middlewareFn = middlewareFn;
    this.hasSubquery = !!subResourceName;
    this.subResourceName = subResourceName;
    this.aggregationFn = aggregationFn;
    this.geoFields = geoFields;
    this.supportsReturn = supportsReturn;
    this.pageLimit = pageLimit;
    this.redactedFields = redactedFields || [];

    const { schema, report, meta } = util.validationExpander(
      validator,
      this.redactedFields
    );
    this.schema = schema;
    this.report = report;
    this.meta = meta;

    // handlers are built once per resource, not per call
    const keys = meta.uniqueKeyComponents;
    const handler = (operation: string, toQuery: TToQuery) =>
      genericResourceCall(
        operation,
        schema[operation],
        Object.keys(report[operation]),
        toQuery,
        this
      );
    this.generics = {
      create: handler(cnst.CREATE, database.toCreateQuery),
      read: handler(cnst.READ, database.toReadQuery),
      update: handler(cnst.UPDATE, database.toUpdateQuery(keys)),
      delete: handler(cnst.DELETE, database.toDeleteQuery(keys)),
    };
  }

  queryBase() {
    return {
      db: this.db,
      st: this.st,
      resource: this.name,
      schemaResource: this.schemaResource,
    };
  }

  /**
   * @description Parses the caller supplied context (fields, orderBy, page,
   * ...) against this resource's validator. Redacted fields can't be
   * selected in `fields` (never rendered) but stay usable in `orderBy`.
   * Legacy key spellings (`seperator`) are accepted. Always returns a fresh context;
   * `errorType`/`error` are set when the context references unknown fields.
   * @param {ts.IParamsProcessBase} input
   * @returns {ts.IResourceContextParserResponse}
   */
  contextParser(
    input: ts.IParamsProcessBase
  ): ts.IResourceContextParserResponse {
    if (!input.context) {
      return {
        errorType: undefined,
        error: undefined,
        context: { ...cnst.SEARCH_QUERY_CONTEXT },
      };
    }

    const { errors, context } = util.queryContextParser(
      this.validator,
      util.normalizeContextAliases(input.context),
      input.apiType,
      this.redactedFields,
      this.pageLimit
    );
    const rejection = errors.length
      ? util.rejectResource(cnst.CONTEXT_ERRORS, errors)
      : { errorType: undefined, error: undefined };

    return { ...rejection, context };
  }

  create(input: ts.IParamsProcessBase) {
    return this.generics.create(input);
  }

  read(input: ts.IParamsProcessBase) {
    return this.generics.read(input);
  }

  update(input: ts.IParamsProcessWithSearch) {
    return this.generics.update(input);
  }

  delete(input: ts.IParamsProcessDelete) {
    return this.generics.delete(input);
  }

  /**
   * @description Builds a search query from `field.operation=value` pairs.
   * With `subqueryContext` the resource is the inner query of a complex
   * resource, so pagination, ordering and distinct are omitted. `subquery` &
   * `aggregationFn` are set when it is the outer query of a complex resource.
   * The caller's `input` is not modified.
   * @param {ts.IParamsProcessBase} input
   * @param {ts.ISubqueryOptions} [options]
   * @returns {ts.TAsyncResourceResponse}
   */
  async search(
    input: ts.IParamsProcessBase,
    { subqueryContext, ...subqueryOptions }: ts.ISubqueryOptions = {}
  ): ts.TAsyncResourceResponse {
    const { requestId, apiType } = input;
    const operation = subqueryContext ? cnst.SUBQUERY : cnst.SEARCH;

    this.logger.debug(
      { ...input, resource: this.name, operation },
      cnst.RESOURCE_CALL
    );

    const { context, errorType, error } = this.contextParser(input);
    context.fields = context.fields || Object.keys(this.report.search);
    // validated by the context parser (a whole number >= 1, or absent);
    // above the maximum it is capped
    context.limit = Math.min(context.limit || this.pageLimit, this.pageLimit);

    if (error) {
      return reject(this, operation, requestId, errorType, { errors: error });
    }

    // a REST filter sent twice arrives as an array: multi-value operations
    // (in, not_in, ...) combine it; a single-value operation can't (it used
    // to search for the joined text, e.g. handle = 'alpha,bravo')
    if (apiType === "REST") {
      const repeated = Object.entries(input.payload || {})
        .filter(([, value]) => Array.isArray(value))
        .map(([key]) => util.parseFieldAndOperation(key))
        .filter(({ operation }) => !util.supportMultipleValues(operation))
        .map(({ field, operation }) => ({
          field,
          error: `'${field}' was sent more than once; the '${operation}' operation takes a single value`,
        }));
      if (repeated.length) {
        return reject(this, operation, requestId, cnst.CONTEXT_ERRORS, {
          errors: repeated,
        });
      }
    }

    // REST lists are text (`id.in=1,2`; a repeated key arrives as an array
    // and is joined), split on the separator by the parser. GraphQL & gRPC
    // send typed arrays, which stay arrays: joining them and splitting again
    // broke values containing the separator (P9: ["alpha,bravo"] became two
    // values)
    const { separator } = context;
    const payload =
      apiType === "REST"
        ? util.stringValues(separator)(input.payload)
        : input.payload || {};

    if (subqueryContext) {
      for (const key of SUBQUERY_EXCLUDED_CONTEXT_KEYS) {
        delete context[key];
      }
    }

    // parse with the request separator even when it was stripped from a
    // subquery's context above
    const { errors, components } = await this.meta.searchQueryParser(
      this.middlewareFn ? this.middlewareFn(payload) : payload,
      apiType,
      { ...context, separator }
    );
    if (errors.length) {
      return reject(
        this,
        operation,
        requestId,
        cnst.CONTEXT_ERRORS,
        { errors },
        cnst.VALIDATION_ERROR
      );
    }

    const sql = database.toSearchQuery({
      ...this.queryBase(),
      context,
      components,
      subqueryOptions,
      geoFields: this.geoFields,
      keyFields: this.meta.uniqueKeyComponents,
      supportsReturn: true,
    });

    return resolve(
      this,
      operation,
      requestId,
      { sql, query: components, context },
      input.includeSql && !subqueryContext // a subquery is part of its parent's SQL
    );
  }

  /**
   * @description Post-processes database records before they are returned.
   * PostGIS geometries arrive as WKB and are converted to GeoJSON; SQLite
   * booleans arrive as 0/1 and are returned as true/false; Oracle's paging
   * column `ROWNUM_` is removed.
   * @param {any[]} records
   */
  transformRecords(records: any[]) {
    switch (this.db.client.config.client) {
      case "pg":
        return transformGeoRecords(this.report.search, records);
      case "sqlite3":
        return transformBooleanRecords(this.report.search, records);
      case "oracledb":
        return transformOracleRecords(this.report.search, records);
      default:
        return records;
    }
  }
}
